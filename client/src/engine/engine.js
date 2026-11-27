/**
 * Cliente del motor PDF (en la página). Arranca el Web Worker, ejecuta las órdenes de
 * una en una y permite cancelar la que está en curso (reiniciando el worker).
 */
let worker = null;
let seq = 0;
let current = null; // { reqId, jobId, resolve, reject, onEvent }
let chain = Promise.resolve();
let state = { state: 'idle', msg: '' };
const statusListeners = new Set();

function setState(s) {
  state = s;
  for (const fn of statusListeners) fn(state);
}

function failCurrent(err) {
  const c = current;
  current = null;
  c?.reject(err);
}

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    if (data.type === 'status') return setState({ state: data.state, msg: data.msg });
    if (!current || data.reqId !== current.reqId) return;
    if (data.type === 'event') current.onEvent?.(data.ev);
    else if (data.type === 'result') {
      const c = current;
      current = null;
      c.resolve(data.done);
    } else if (data.type === 'error') failCurrent(new Error(data.message));
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    const msg = e.message || 'El motor PDF se detuvo inesperadamente (¿falta memoria?).';
    reset();
    setState({ state: 'error', msg });
    failCurrent(new Error(msg));
  };
  setState({ state: 'loading', msg: 'Descargando el motor PDF…' });
  worker.postMessage({ type: 'init' });
  return worker;
}

function reset() {
  worker?.terminate();
  worker = null;
  setState({ state: 'idle', msg: '' });
}

/** Empieza a cargar el motor en segundo plano (la primera vez descarga unos 22 MB). */
export const warmUp = () => ensureWorker();

export const engineState = () => state;
export function onEngineState(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

/**
 * Ejecuta una orden de pdftr. Las órdenes se encolan y se ejecutan de una en una.
 * @param {string} cmd extract | render | qa | preview | fit | fonts-check | info
 * @param {{jobId?: string, args?: string[], input?: object, onEvent?: (ev:object)=>void}} opts
 * @returns {Promise<object>} evento "done" de la orden
 */
export function run(cmd, { jobId, args = [], input, onEvent } = {}) {
  const task = () =>
    new Promise((resolve, reject) => {
      const w = ensureWorker();
      const reqId = ++seq;
      current = { reqId, jobId, resolve, reject, onEvent };
      w.postMessage({ type: 'run', reqId, cmd, jobId, args, input });
    });
  const p = chain.then(task, task);
  chain = p.catch(() => {});
  return p;
}

/** Cancela la orden en curso de ese trabajo (si la hay). El motor se reinicia. */
export function cancel(jobId) {
  if (!current || current.jobId !== jobId) return false;
  reset();
  failCurrent(Object.assign(new Error('Cancelado'), { cancelled: true }));
  return true;
}
