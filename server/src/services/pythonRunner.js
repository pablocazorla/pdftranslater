import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { config, ROOT } from '../config.js';

/**
 * Ejecuta `python -I -m pdftr <cmd> ...` y procesa el progreso JSON-lines.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{onEvent?: (e:object)=>void, signal?: AbortSignal, timeoutMs?: number, input?: object|string}} opts
 * @returns {Promise<object>} evento "done"
 */
export function runPython(cmd, args = [], { onEvent, signal, timeoutMs = config.stageTimeoutMs, input } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, FONTS_DIR: config.fontsDir, PYTHONIOENCODING: 'utf-8' };
    for (const [k, v] of Object.entries(config.pythonEnv)) if (v !== undefined && v !== '') env[k] = v;
    const child = spawn(config.pythonBin, ['-I', '-m', 'pdftr', cmd, ...args], {
      cwd: ROOT,
      env,
      stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    if (input !== undefined) child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
    let done = null;
    let errEvent = null;
    let stderr = '';
    let settled = false;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(v);
    };
    const onAbort = () => {
      child.kill('SIGTERM');
      finish(reject, Object.assign(new Error('Cancelado'), { cancelled: true }));
    };
    signal?.addEventListener('abort', onAbort);
    if (signal?.aborted) onAbort();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(reject, new Error(`Tiempo agotado en la etapa "${cmd}"`));
    }, timeoutMs);

    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.event === 'done') done = ev;
      else if (ev.event === 'error') errEvent = ev;
      else onEvent?.(ev);
    });
    child.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on('error', (e) =>
      finish(reject, new Error(`No se pudo ejecutar Python (${config.pythonBin}): ${e.message}. Ejecuta "npm run setup".`)),
    );
    child.on('close', (code) => {
      if (errEvent) return finish(reject, Object.assign(new Error(errEvent.message), { trace: errEvent.trace }));
      if (code !== 0 || !done) {
        const msg = stderr.trim().split('\n').slice(-3).join(' ') || `código ${code}`;
        return finish(reject, new Error(`Error en el motor PDF (${cmd}): ${msg}`));
      }
      finish(resolve, done);
    });
  });
}
