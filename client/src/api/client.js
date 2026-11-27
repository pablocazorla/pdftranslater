/**
 * Acceso de la interfaz a los trabajos. Todo ocurre en este navegador: el motor PDF corre
 * en un Web Worker y los datos se guardan en IndexedDB (no hay servidor).
 */
import { useEffect, useRef, useState } from 'react';
import { engineState, onEngineState, warmUp } from '../engine/engine.js';
import { getPreview, subscribe } from '../engine/jobs.js';

export * from '../engine/jobs.js';
export { warmUp };

/** Estado del motor PDF: { state: 'idle'|'loading'|'ready'|'error', msg }. */
export function useEngineState() {
  const [s, setS] = useState(engineState);
  useEffect(() => onEngineState(setS), []);
  return s;
}

/** Estado del trabajo en vivo (sustituye a los SSE del servidor). */
export function useJobEvents(id, onJob) {
  const [live, setLive] = useState({ progress: null, warnings: [] });
  const cb = useRef(onJob);
  cb.current = onJob;
  useEffect(() => {
    if (!id) return undefined;
    setLive({ progress: null, warnings: [] });
    return subscribe(id, ({ type, data }) => {
      if (type === 'job') cb.current?.(data);
      else if (type === 'progress') setLive((l) => ({ ...l, progress: data }));
      else if (type === 'warning') setLive((l) => ({ ...l, warnings: [...l.warnings, data.msg].slice(-20) }));
    });
  }, [id]);
  return live;
}

/**
 * Vista PNG de una página como URL de objeto.
 * @returns {string|false|undefined} URL; false si no hay vista; undefined mientras se carga
 *          (mientras se carga una versión nueva se mantiene la anterior).
 */
export function usePreview(jobId, page, variant, dpi, version, enabled = true) {
  const [url, setUrl] = useState(undefined);
  const current = useRef(null);
  useEffect(() => {
    if (!enabled || !jobId || !page) return undefined;
    let alive = true;
    getPreview(jobId, variant, page, dpi)
      .then((png) => {
        if (!alive) return;
        const next = png ? URL.createObjectURL(new Blob([png], { type: 'image/png' })) : false;
        if (current.current) URL.revokeObjectURL(current.current);
        current.current = next || null;
        setUrl(next);
      })
      .catch(() => alive && setUrl(false));
    return () => {
      alive = false;
    };
  }, [jobId, page, variant, dpi, version, enabled]);
  useEffect(
    () => () => {
      if (current.current) URL.revokeObjectURL(current.current);
    },
    [],
  );
  return enabled ? url : undefined;
}
