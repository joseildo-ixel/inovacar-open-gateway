import { ExecutionContext } from '@nestjs/common';
import { DATABASE_PROBE_TIMEOUT_MS, HealthService, READINESS_CACHE_MS, REDIS_PROBE_TIMEOUT_MS } from './health.service';
import { MONITORING_LIMIT_PER_MINUTE, MonitoringRateGuard } from './monitoring';

const never = () => new Promise<never>(() => undefined);

describe('HealthService', () => {
  const repository = { query: jest.fn() };
  const redis = { ping: jest.fn() };
  let service: HealthService;

  beforeEach(() => {
    jest.useFakeTimers();
    repository.query.mockReset().mockResolvedValue([]);
    redis.ping.mockReset().mockResolvedValue(true);
    service = new HealthService(repository as never, redis as never);
  });
  afterEach(() => jest.useRealTimers());

  it('pronto quando banco e Redis respondem', async () => {
    await expect(service.readiness()).resolves.toEqual({ status: 'ready', checks: { database: 'up', redis: 'up' } });
  });

  it('não está pronto sem o banco, sem expor o erro', async () => {
    repository.query.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:5432 password=x'));
    const result = await service.readiness();
    expect(result).toEqual({ status: 'not_ready', checks: { database: 'down', redis: 'up' } });
  });

  it('continua pronto sem Redis (há fallback)', async () => {
    redis.ping.mockRejectedValue(new Error('down'));
    await expect(service.readiness()).resolves.toEqual({ status: 'ready', checks: { database: 'up', redis: 'degraded' } });
  });

  it('corta dependências travadas nos timeouts', async () => {
    repository.query.mockImplementation(never);
    redis.ping.mockImplementation(never);
    const result = service.readiness();
    await jest.advanceTimersByTimeAsync(Math.max(DATABASE_PROBE_TIMEOUT_MS, REDIS_PROBE_TIMEOUT_MS));
    await expect(result).resolves.toEqual({ status: 'not_ready', checks: { database: 'down', redis: 'degraded' } });
  });

  it('não acumula consultas no banco travado', async () => {
    repository.query.mockImplementation(never);
    for (let i = 0; i < 5; i += 1) {
      void service.readiness();
      await jest.advanceTimersByTimeAsync(READINESS_CACHE_MS * 3);
    }
    expect(repository.query).toHaveBeenCalledTimes(1);
  });

  it('reaproveita o resultado na janela curta e volta a consultar depois', async () => {
    await Promise.all([service.readiness(), service.readiness(), service.readiness()]);
    expect(repository.query).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(READINESS_CACHE_MS);
    await service.readiness();
    expect(repository.query).toHaveBeenCalledTimes(2);
  });
});

describe('MonitoringRateGuard', () => {
  afterEach(() => jest.useRealTimers());

  it('limita por IP e libera na janela seguinte', () => {
    jest.useFakeTimers();
    const guard = new MonitoringRateGuard();
    const setHeader = jest.fn();
    const contextFor = (ip: string) =>
      ({ switchToHttp: () => ({ getRequest: () => ({ ip }), getResponse: () => ({ setHeader }) }) }) as unknown as ExecutionContext;
    for (let i = 0; i < MONITORING_LIMIT_PER_MINUTE; i += 1) expect(guard.canActivate(contextFor('a'))).toBe(true);
    expect(() => guard.canActivate(contextFor('a'))).toThrow('Muitas sondagens');
    expect(setHeader).toHaveBeenCalledWith('Retry-After', 60);
    expect(guard.canActivate(contextFor('b'))).toBe(true);
    jest.advanceTimersByTime(60_000);
    expect(guard.canActivate(contextFor('a'))).toBe(true);
  });
});
