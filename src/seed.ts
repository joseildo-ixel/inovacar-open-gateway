import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ImoveisService } from './imoveis.service';

export async function seed() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const imoveisService = app.get(ImoveisService);
  await imoveisService.executarSeed();
  await app.close();
}

if (require.main === module) {
  void seed();
}
