import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ThrottlerModule } from '@nestjs/throttler';
import { join } from 'path';
import { Imovel } from './imovel.entity';
import { ImoveisService } from './imoveis.service';
import { ImoveisController } from './imoveis.controller';
import { PortalController } from './portal.controller';
import { RedisCacheService } from './redis.service';
import { RedisThrottlerStorage, ThrottlerRedisModule } from './redis-throttler.storage';
import { ApiKeysService } from './api-keys';
import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';
import { generalLimit } from './api-profiles';
import { buildDatabaseOptions } from './database.config';
import { DatabaseTimeoutFilter } from './db-timeout.filter';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(process.cwd(), 'public'),
      exclude: ['/api/{*path}'],
    }),
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerRedisModule],
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        throttlers: [{ ttl: 60000, limit: generalLimit }],
        storage,
      }),
    }),
    TypeOrmModule.forRoot(buildDatabaseOptions()),
    TypeOrmModule.forFeature([Imovel]),
  ],
  controllers: [ImoveisController, HealthController, PortalController],
  providers: [
    ImoveisService,
    HealthService,
    RedisCacheService,
    ApiKeysService,
    { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
    { provide: APP_FILTER, useClass: DatabaseTimeoutFilter },
  ],
})
export class AppModule {}