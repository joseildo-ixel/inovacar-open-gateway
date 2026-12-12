import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ImoveisService } from './imoveis.service';

async function seed() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const imoveisService = app.get(ImoveisService);
  await imoveisService.executarSeed();
  await app.close();
}

void seed();
