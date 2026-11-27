/** Trabajos guardados en el navegador y bus de eventos (sustituye a job.json y a los SSE). */
import { del, delFiles, get, getAll, put } from './db.js';

export const newId = () => crypto.randomUUID();
export const getJob = (id) => get('jobs', id);

export async function listJobs() {
  const jobs = await getAll('jobs');
  return jobs.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function putJob(job) {
  await put('jobs', job.id, job);
  return job;
}

export async function deleteJob(id) {
  await del('jobs', id);
  await delFiles(id);
}

// Serializa operaciones por clave (lectura-modificación-escritura).
const locks = new Map();
export async function withLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  let release;
  const next = new Promise((r) => (release = r));
  locks.set(key, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === next) locks.delete(key);
  }
}

export function updateJob(id, mutate) {
  return withLock(`job:${id}`, async () => {
    const job = await getJob(id);
    if (!job) throw new Error('Trabajo no encontrado');
    const res = (await mutate(job)) || job;
    res.updatedAt = new Date().toISOString();
    await put('jobs', id, res);
    return res;
  });
}

// ---- eventos por trabajo: job (estado completo), progress, warning
const listeners = new Map();
export function publish(id, type, data) {
  for (const fn of listeners.get(id) || []) fn({ type, data });
}
export function subscribe(id, fn) {
  if (!listeners.has(id)) listeners.set(id, new Set());
  listeners.get(id).add(fn);
  return () => listeners.get(id)?.delete(fn);
}
