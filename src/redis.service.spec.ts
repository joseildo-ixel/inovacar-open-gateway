import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { RedisCacheService } from './redis.service';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn() }));

describe('RedisCacheService', () => {
  let service: RedisCacheService;
  let client: {
    on: jest.Mock;
    get: jest.Mock;
    set: jest.Mock;
    scan: jest.Mock;
    unlink: jest.Mock;
    ping: jest.Mock;
    quit: jest.Mock;
  };
  let callbacks: Record<string, () => void>;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.REDIS_URL;
    delete process.env.REDIS_HOST;
    delete process.env.REDIS_PORT;
    callbacks = {};
    client = {
      on: jest.fn((event: string, callback: () => void) => {
        callbacks[event] = callback;
      }),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      scan: jest.fn()
        .mockResolvedValueOnce(['4', ['cache:a', 'cache:b']])
        .mockResolvedValueOnce(['0', []]),
      unlink: jest.fn().mockResolvedValue(2),
      ping: jest.fn().mockResolvedValue('PONG'),
      quit: jest.fn().mockResolvedValue('OK'),
    };
    client.get.mockReset().mockResolvedValue(null);
    jest.mocked(Redis).mockImplementation(() => client as never);
    service = new RedisCacheService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the disconnected cache fallback and tracks cache misses', async () => {
    service.onModuleInit();

    await expect(service.get('absent')).resolves.toBeNull();
    await service.set('key', { value: 1 });
    await service.invalidateByPrefix('cache:');
    await expect(service.ping()).resolves.toBe(false);
    expect(service.getStats()).toEqual({ hits: 0, misses: 1, errors: 0 });
    expect(client.set).not.toHaveBeenCalled();
    expect(client.scan).not.toHaveBeenCalled();
  });

  it('parses cached values, counts hits and misses, and writes values with expiry', async () => {
    service.onModuleInit();
    callbacks.connect();
    client.get.mockResolvedValueOnce('{"value":7}').mockResolvedValueOnce(null);

    await expect(service.get<{ value: number }>('present')).resolves.toEqual({ value: 7 });
    await expect(service.get('absent')).resolves.toBeNull();
    await service.set('saved', { value: 8 }, 60);
    await service.invalidateByPrefix('cache:');

    expect(client.set).toHaveBeenCalledWith('saved', '{"value":8}', 'EX', 60);
    expect(client.scan).toHaveBeenCalledTimes(2);
    expect(client.unlink).toHaveBeenCalledWith('cache:a', 'cache:b');
    expect(await service.ping()).toBe(true);
    expect(service.getStats()).toEqual({ hits: 1, misses: 1, errors: 0 });
  });

  it('falls back safely when Redis commands or cached JSON fail', async () => {
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    service.onModuleInit();
    callbacks.connect();
    client.get.mockReset().mockImplementation((key: string) => {
      if (key === 'bad-json') return Promise.resolve('{invalid json');
      return Promise.reject(new Error('redis get failed'));
    });
    client.set.mockReset().mockRejectedValue(new Error('redis set failed'));
    client.scan.mockReset().mockRejectedValue(new Error('redis scan failed'));
    client.ping.mockReset().mockRejectedValue(new Error('redis ping failed'));

    await expect(service.get('bad-json')).resolves.toBeNull();
    await expect(service.get('error')).resolves.toBeNull();
    await service.set('error', {});
    await service.invalidateByPrefix('broken:');
    await expect(service.ping()).resolves.toBe(false);

    expect(service.getStats()).toEqual({ hits: 1, misses: 2, errors: 5 });
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('broken:'));
  });

  it('clears connection state on errors, records the error, and closes the client', async () => {
    service.onModuleInit();
    callbacks.connect();
    callbacks.error();

    await expect(service.get('not-connected')).resolves.toBeNull();
    await service.onModuleDestroy();

    expect(service.getStats()).toEqual({ hits: 0, misses: 1, errors: 1 });
    expect(client.quit).toHaveBeenCalledTimes(1);
  });

  it('supports URL configuration and warns if client construction throws', async () => {
    process.env.REDIS_URL = 'redis://cache.test:6379';
    service.onModuleInit();
    expect(Redis).toHaveBeenCalledWith(process.env.REDIS_URL, expect.objectContaining({
      maxRetriesPerRequest: 1,
    }));

    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.mocked(Redis).mockImplementationOnce(() => {
      throw new Error('redis unavailable');
    });
    new RedisCacheService().onModuleInit();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('Redis indisponível'));
  });
});
