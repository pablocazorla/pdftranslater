import { useEffect, useRef, useState } from 'react';

/** Petición JSON con manejo de errores en español. */
export async function api(path, { method = 'GET', body, signal } = {}) {
  const init = { method, signal, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error('No hay conexión con el servidor. Comprueba que esté en marcha (npm run dev).');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

/**
 * Sube un PDF mostrando el progreso de subida.
 * @returns {Promise<object>} trabajo creado
 */
export function uploadPdf(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/jobs');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* vacío */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Error ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('No se pudo subir el archivo. Comprueba la conexión con el servidor.'));
    xhr.send(fd);
  });
}

/** Estado del trabajo en vivo por SSE. */
export function useJobEvents(id, onJob) {
  const [live, setLive] = useState({ progress: null, warnings: [] });
  const cb = useRef(onJob);
  cb.current = onJob;
  useEffect(() => {
    if (!id) return undefined;
    const es = new EventSource(`/api/jobs/${id}/events`);
    es.addEventListener('job', (e) => cb.current?.(JSON.parse(e.data)));
    es.addEventListener('progress', (e) => setLive((l) => ({ ...l, progress: JSON.parse(e.data) })));
    es.addEventListener('warning', (e) => setLive((l) => ({ ...l, warnings: [...l.warnings, JSON.parse(e.data).msg].slice(-20) })));
    return () => es.close();
  }, [id]);
  return live;
}

export const previewUrl = (id, page, variant, dpi, v) => `/api/jobs/${id}/pages/${page}/preview?variant=${variant}&dpi=${dpi}&v=${encodeURIComponent(v || '')}`;
