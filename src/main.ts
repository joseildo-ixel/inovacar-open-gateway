import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { Logger, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import type { NextFunction, Request, Response } from 'express';
import { resolveTrustProxy } from './trust-proxy';
import { productionWarnings, resolveCorsOrigin } from './cors';
import { stableEtag } from './http-cache';

const securityHeaders = (styleSrc: string[]) =>
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc,
        fontSrc: ["'self'", 'data:'], // nenhuma fonte externa no portal nem no Swagger
        imgSrc: [
          "'self'",
          'data:',
          'blob:',
          'https://*.tile.openstreetmap.org',
          'https://*.tile.opentopomap.org',
          'https://*.basemaps.cartocdn.com',
          'https://server.arcgisonline.com',
        ],
      },
    },
  });

/** Configuração de segurança e transporte compartilhada entre produção e testes. */
export function configureApp(app: NestExpressApplication): void {
  app.set('trust proxy', resolveTrustProxy(process.env.TRUST_PROXY));
  app.set('etag', stableEtag);
  // S-17: o portal não usa nada inline nem de CDN. Só o Swagger UI precisa de estilos inline.
  const portalHeaders = securityHeaders(["'self'"]);
  const docsHeaders = securityHeaders(["'self'", "'unsafe-inline'"]);
  app.use((req: Request, res: Response, next: NextFunction) =>
    (/^\/api\/docs(\/|$)/i.test(req.path ?? '') ? docsHeaders : portalHeaders)(req, res, next));
  app.enableCors({
    origin: resolveCorsOrigin(process.env.CORS_ORIGIN),
    methods: ['GET', 'HEAD', 'OPTIONS'], // a API é somente leitura
    exposedHeaders: [
      'X-Cache', 'X-Truncated', 'X-Total-Count', 'Content-Disposition',
      'Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset',
    ],
  });
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }));
}

export async function bootstrap() {
  if (process.env.NODE_ENV === 'production' && !process.env.AUDIT_IP_SALT?.trim()) {
    throw new Error('AUDIT_IP_SALT é obrigatório em ambiente de produção');
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  for (const warning of productionWarnings(process.env)) new Logger('Configuracao').warn(warning);
  app.enableShutdownHooks(); // SIGTERM encerra pool do banco, Redis e conexões em andamento

  const config = new DocumentBuilder()
    .setTitle('InovaCAR Open Gateway API')
    .setDescription(
      'API pública granular e dicionário de dados interativo do Cadastro Ambiental Rural (CAR), em conformidade com a LGPD e padrões e-PING.',
    )
    .setVersion('1.0.0')
    .addApiKey({ type: 'apiKey', name: 'X-API-Key', in: 'header', description: 'Opcional. Chave pessoal (perfil pesquisador, instituicao_financeira ou administrador) com cota maior. Sem chave, o acesso anônimo continua disponível.' }, 'api-key')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');
  console.log(`API rodando em http://localhost:${port}`);
  console.log(`Swagger e Dicionário de Dados em http://localhost:${port}/api/docs`);
}
if (require.main === module) {
  void bootstrap();
}
