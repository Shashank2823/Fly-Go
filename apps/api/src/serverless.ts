import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap/configure-app';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let ready: Promise<Handler> | null = null;

async function bootstrap(): Promise<Handler> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });
  app.useLogger(app.get(Logger));
  configureApp(app);
  await app.init();
  return app.getHttpAdapter().getInstance() as Handler;
}

/**
 * Serverless entry point (Vercel Function, see /api/index.js). The Nest app is built once per
 * function instance and reused by every request that instance serves; a failed start is retried
 * on the next request instead of leaving the instance broken.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= bootstrap().catch((err: unknown) => {
    ready = null;
    throw err;
  });
  (await ready)(req, res);
}
