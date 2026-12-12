import { NestFactory } from '@nestjs/core';
import { ImoveisService } from './imoveis.service';
import { seed } from './seed';

describe('seed command', () => {
  afterEach(() => jest.restoreAllMocks());

  it('runs the service seed operation and closes the Nest context', async () => {
    const imoveisService = { executarSeed: jest.fn().mockResolvedValue(undefined) };
    const app = {
      get: jest.fn().mockReturnValue(imoveisService),
      close: jest.fn().mockResolvedValue(undefined),
    };
    const createContext = jest.spyOn(NestFactory, 'createApplicationContext')
      .mockResolvedValue(app as never);

    await seed();

    expect(createContext).toHaveBeenCalledTimes(1);
    expect(app.get).toHaveBeenCalledWith(ImoveisService);
    expect(imoveisService.executarSeed).toHaveBeenCalledTimes(1);
    expect(app.close).toHaveBeenCalledTimes(1);
  });
});
