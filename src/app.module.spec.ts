describe('AppModule configuration', () => {
  const originalDbSsl = process.env.DB_SSL;
  const originalDbSslRejectUnauthorized = process.env.DB_SSL_REJECT_UNAUTHORIZED;

  afterEach(() => {
    if (originalDbSsl === undefined) delete process.env.DB_SSL;
    else process.env.DB_SSL = originalDbSsl;
    if (originalDbSslRejectUnauthorized === undefined) delete process.env.DB_SSL_REJECT_UNAUTHORIZED;
    else process.env.DB_SSL_REJECT_UNAUTHORIZED = originalDbSslRejectUnauthorized;
  });

  it('loads the application module with default database configuration', () => {
    delete process.env.DB_SSL;
    delete process.env.DB_SSL_REJECT_UNAUTHORIZED;

    jest.isolateModules(() => {
      const { AppModule } = require('./app.module') as typeof import('./app.module');
      expect(Reflect.getMetadata('imports', AppModule)).toHaveLength(4);
      expect(Reflect.getMetadata('controllers', AppModule)).toHaveLength(2);
    });
  });

  it('loads the module with SSL and configurable certificate verification', () => {
    process.env.DB_SSL = 'true';
    process.env.DB_SSL_REJECT_UNAUTHORIZED = 'false';

    jest.isolateModules(() => {
      const { AppModule } = require('./app.module') as typeof import('./app.module');
      expect(Reflect.getMetadata('providers', AppModule)).toHaveLength(5);
    });
  });
});
