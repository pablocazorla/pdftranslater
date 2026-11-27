import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const jobsDir = () => path.join(config.dataDir, 'jobs');
export const isValidId = (id) => typeof id === 'string' && UUID_RE.test(id);

export function jobPath(id, ...parts) {
  if (!isValidId(id)) throw Object.assign(new Error('Identificador de trabajo inválido'), { statusCode: 400 });
  return path.join(jobsDir(), id, ...parts);
}

export async function ensureDirs() {
  await fs.mkdir(jobsDir(), { recursive: true });
  await fs.mkdir(path.join(config.dataDir, 'cache'), { recursive: true });
}

export const newId = () => crypto.randomUUID();

export async function readJson(file, fallback = undefined) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Escritura atómica (archivo temporal + rename). */
export async function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 1), 'utf8');
  await fs.rename(tmp, file);
}

// Serializa operaciones por clave (p. ej. lectura-modificación-escritura de translations.json).
const genericLocks = new Map();
export async function withLock(key, fn) {
  const prev = genericLocks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  genericLocks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (genericLocks.get(key) === next) genericLocks.delete(key);
  }
}

// Serializa las escrituras de job.json por trabajo para evitar condiciones de carrera.
const locks = new Map();
export async function updateJob(id, mutate) {
  const prev = locks.get(id) || Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  locks.set(id, prev.then(() => next));
  await prev;
  try {
    const file = jobPath(id, 'job.json');
    const job = (await readJson(file)) || {};
    const res = (await mutate(job)) || job;
    res.updatedAt = new Date().toISOString();
    await writeJson(file, res);
    return res;
  } finally {
    release();
    if (locks.get(id) === next) locks.delete(id);
  }
}

export const getJob = (id) => readJson(jobPath(id, 'job.json'));

export async function listJobs() {
  let entries = [];
  try {
    entries = await fs.readdir(jobsDir());
  } catch {
    return [];
  }
  const jobs = [];
  for (const e of entries) {
    if (!isValidId(e)) continue;
    const j = await readJson(path.join(jobsDir(), e, 'job.json'));
    if (j) jobs.push(j);
  }
  return jobs.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function deleteJob(id) {
  await fs.rm(jobPath(id), { recursive: true, force: true });
}

export const exists = (p) => fss.existsSync(p);

export async function cleanupOld() {
  const limit = Date.now() - config.jobTtlHours * 3600_000;
  for (const j of await listJobs()) {
    const t = Date.parse(j.updatedAt || j.createdAt || 0);
    const busy = ['queued', 'analyzing', 'rendering', 'qa'].includes(j.status);
    if (!busy && t && t < limit) await deleteJob(j.id).catch(() => {});
  }
}
