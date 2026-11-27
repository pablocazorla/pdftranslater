import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config } from './config.js';
import jobsRoutes from './routes/jobs.js';
import metaRoutes from './routes/meta.js';
import { recoverInterrupted } from './services/jobManager.js';
import { cleanupOld, ensureDirs, listJobs } from './services/store.js';

export async function buildApp({ logger = true } = {}) {
  await ensureDirs();
  const app = Fastify({
    logger: logger ? { level: process.env.LOG_LEVEL || 'info', transport: undefined } : false,
    bodyLimit: 5 * 1024 * 1024,
  });
  if (!config.production) await app.register(cors, { origin: [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/] });
  await app.register(multipart, { limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 5 } });

  // límite simple de subidas por IP (protección básica)
  const hits = new Map();
  app.addHook('onRequest', async (req, reply) => {
    if (req.method !== 'POST' || req.url !== '/api/jobs') return;
    const now = Date.now();
    const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
    arr.push(now);
    hits.set(req.ip, arr);
    if (arr.length > 20) return reply.code(429).send({ error: 'Demasiadas subidas; espera un minuto' });
  });

  app.setErrorHandler((err, req, reply) => {
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) req.log.error(err);
    const msg = err.code === 'FST_REQ_FILE_TOO_LARGE' ? `El archivo supera el máximo de ${config.maxUploadMb} MB` : err.message;
    reply.code(err.code === 'FST_REQ_FILE_TOO_LARGE' ? 413 : code).send({ error: msg });
  });

  await app.register(metaRoutes);
  await app.register(jobsRoutes);

  if (fs.existsSync(config.clientDist)) {
    await app.register(fastifyStatic, { root: config.clientDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'No encontrado' });
      return reply.sendFile('index.html');
    });
  }
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await buildApp();
  await recoverInterrupted(await listJobs());
  await cleanupOld();
  setInterval(() => cleanupOld().catch(() => {}), 3600_000).unref();
  await app.listen({ port: config.port, host: config.host });
}
