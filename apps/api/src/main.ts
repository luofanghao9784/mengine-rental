import 'reflect-metadata';
import path from 'node:path';
import dotenv from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { applyHttpSecurity } from './common/http-security';
import { assertProcessSecurity } from './common/security-env';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

async function bootstrap() {
  assertProcessSecurity();

  const trustProxy = process.env.TRUST_PROXY === 'true' || process.env.TRUST_PROXY === '1';
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: false, bodyLimit: 20 * 1024 * 1024, maxParamLength: 2048, trustProxy }),
    // Nest stores the exact JSON bytes on req.rawBody. The IoT webhook HMAC is over those bytes.
    { rawBody: true },
  );

  await applyHttpSecurity(app.getHttpAdapter().getInstance());

  const port = Number(process.env.API_PORT || 4000);
  await app.listen(port, '0.0.0.0');
  console.log(`[mengine-api] NestJS Fastify listening on http://127.0.0.1:${port}`);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exit(1);
});
