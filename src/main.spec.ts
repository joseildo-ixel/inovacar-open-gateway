import { NestFactory } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { bootstrap } from './main';

jest.mock('helmet', () => jest.fn(() => jest.fn()));

describe('application bootstrap', () => {
  const originalCorsOrigin = process.env.CORS_ORIGIN;
  const originalPort = process.env.PORT;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAuditSalt = process.env.AUDIT_IP_SALT;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    if (originalCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = originalCorsOrigin;
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalAuditSalt === undefined) delete process.env.AUDIT_IP_SALT;
    else process.env.AUDIT_IP_SALT = originalAuditSalt;
    jest.restoreAllMocks();
  });

  it('configures security, validation, OpenAPI, and default listener settings', async () => {
    delete process.env.CORS_ORIGIN;
    delete process.env.PORT;
    const app = {
      set: jest.fn(),
      use: jest.fn(),
      enableCors: jest.fn(),
      useGlobalPipes: jest.fn(),
      enableShutdownHooks: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
    };
    const createApp = jest.spyOn(NestFactory, 'create').mockResolvedValue(app as never);
    const createDocument = jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue({} as never);
    const setupSwagger = jest.spyOn(SwaggerModule, 'setup').mockImplementation(() => undefined);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await bootstrap();

    expect(createApp).toHaveBeenCalledTimes(1);
    expect(app.set).toHaveBeenCalledWith('trust proxy', false);
    expect(app.use).toHaveBeenCalledTimes(1);
    const estilos = jest.mocked(helmet).mock.calls.map((call) => {
      const csp = (call[0] as { contentSecurityPolicy: { directives: Record<string, string[]> } })
        .contentSecurityPolicy.directives;
      expect(csp.scriptSrc).toEqual(["'self'"]);
      expect(JSON.stringify(csp)).not.toContain('unpkg');
      return csp.styleSrc;
    });
    // portal sem unsafe-inline; somente a documentação Swagger aceita estilos inline
    expect(estilos).toEqual([["'self'"], ["'self'", "'unsafe-inline'"]]);
    expect(app.enableCors).toHaveBeenCalledWith({
      origin: 'http://localhost:3000',
      methods: ['GET', 'HEAD', 'OPTIONS'],
      exposedHeaders: expect.arrayContaining(['X-Cache', 'X-Truncated', 'X-Total-Count', 'Retry-After']),
    });
    expect(app.useGlobalPipes).toHaveBeenCalledWith(expect.objectContaining({
      validatorOptions: expect.objectContaining({ whitelist: true, forbidNonWhitelisted: true }),
    }));
    expect(createDocument).toHaveBeenCalled();
    expect(setupSwagger).toHaveBeenCalledWith('api/docs', app, {});
    expect(app.enableShutdownHooks).toHaveBeenCalledTimes(1);
    expect(app.listen).toHaveBeenCalledWith(3000, '0.0.0.0');
    expect(log).toHaveBeenCalledTimes(2);
  });

  it('uses the configured CORS origin and port', async () => {
    process.env.CORS_ORIGIN = 'https://example.test';
    process.env.PORT = '4312';
    const app = {
      set: jest.fn(),
      use: jest.fn(),
      enableCors: jest.fn(),
      useGlobalPipes: jest.fn(),
      enableShutdownHooks: jest.fn(),
      listen: jest.fn().mockResolvedValue(undefined),
    };
    jest.spyOn(NestFactory, 'create').mockResolvedValue(app as never);
    jest.spyOn(SwaggerModule, 'createDocument').mockReturnValue({} as never);
    jest.spyOn(SwaggerModule, 'setup').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);

    await bootstrap();

    expect(app.enableCors).toHaveBeenCalledWith({
      origin: 'https://example.test',
      methods: ['GET', 'HEAD', 'OPTIONS'],
      exposedHeaders: expect.arrayContaining(['X-Cache', 'X-Truncated', 'X-Total-Count', 'Retry-After']),
    });
    expect(app.listen).toHaveBeenCalledWith('4312', '0.0.0.0');
  });

  it('fails fast in production when AUDIT_IP_SALT is missing or blank', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.AUDIT_IP_SALT;
    const createApp = jest.spyOn(NestFactory, 'create');

    await expect(bootstrap()).rejects.toThrow(
      'AUDIT_IP_SALT é obrigatório em ambiente de produção',
    );
    process.env.AUDIT_IP_SALT = '  ';
    await expect(bootstrap()).rejects.toThrow(
      'AUDIT_IP_SALT é obrigatório em ambiente de produção',
    );
    expect(createApp).not.toHaveBeenCalled();
  });
});
