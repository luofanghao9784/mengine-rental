import { Readable } from 'node:stream';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';
import { buildCorsOptions } from './security-env';

const IOT_WEBHOOK_PATH = /^\/api\/v1\/iot\/webhooks\/[^/]+$/;

export function buildHelmetOptions(env: NodeJS.ProcessEnv = process.env) {
  return {
    global: true,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' as const },
    frameguard: { action: 'deny' as const },
    referrerPolicy: { policy: 'no-referrer' as const },
    hsts: env.NODE_ENV === 'production',
  };
}

export function registerIotWebhookRawBody(fastify: FastifyInstance): void {
  fastify.addHook('preParsing', async (request, _reply, payload) => {
    const path = request.url.split('?')[0] ?? '';
    if (request.method !== 'POST' || !IOT_WEBHOOK_PATH.test(path)) {
      return payload;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of payload) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks);
    request.rawBody = raw;
    return Readable.from(raw);
  });
}

export async function applyHttpSecurity(fastify: FastifyInstance, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await fastify.register(helmet, buildHelmetOptions(env));
  await fastify.register(cors, buildCorsOptions(env));
  registerIotWebhookRawBody(fastify);
}
