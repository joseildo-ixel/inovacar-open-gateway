import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { bootstrap } from './main';

jest.mock('helmet', () => jest.fn(() => jest.fn()));

describe('application bootstrap', () => {
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalPort = process.env.PORT;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
    jest.restoreAllMocks();
  });

  it('configures security, validation, OpenAPI, and default listener settings', async () => {
    delete process.env.CORS_ORIGIN;
    delete process.env.PORT;
    const app = {
      use: jest.fn(),
      enableCors: jest.fn(),
      useGlobalPipes: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
    };
    const createApp = jest.spyOn(NestFactory, 'create').mockResolvedValue(app as never);
    const createDocument = jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue({} as never);
    const setupSwagger = jest.spyOn(SwaggerModule, 'setup').mockImplementation(() => undefined);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await bootstrap();

    expect(createApp).toHaveBeenCalledTimes(1);
    expect(app.use).toHaveBeenCalledTimes(1);
    expect(helmet).toHaveBeenCalledWith({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com'],
          imgSrc: [
            "'self'",
            'https://*.tile.openstreetmap.org',
            'https://server.arcgisonline.com',
            'data:',
          ],
        },
      },
    });
    expect(app.enableCors).toHaveBeenCalledWith({ origin: 'http://localhost:3000' });
    expect(app.useGlobalPipes).toHaveBeenCalledWith(expect.objectContaining({
      validatorOptions: expect.objectContaining({ whitelist: true, forbidNonWhitelisted: true }),
    }));
    expect(createDocument).toHaveBeenCalled();
    expect(setupSwagger).toHaveBeenCalledWith('api/docs', app, {});
    expect(app.listen).toHaveBeenCalledWith(3000, '0.0.0.0');
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('uses the configured CORS origin and port', async () => {
    process.env.CORS_ORIGIN = 'https://example.test';
    process.env.PORT = '4312';
    const app = {
      use: jest.fn(),
      enableCors: jest.fn(),
      useGlobalPipes: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
    };
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app as never);
    jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue({} as never);
    jest.spyOn(SwaggerModule, 'setup').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await bootstrap();

    expect(app.enableCors).toHaveBeenCalledWith({ origin: 'https://example.test' });
    expect(app.listen).toHaveBeenCalledWith('4312', '0.0.0.0');
  });
});
