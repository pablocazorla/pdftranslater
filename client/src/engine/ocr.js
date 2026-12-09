/**
 * OCR en el navegador con Tesseract.js (WebAssembly en sus propios Web Workers).
 *
 * Se usa con los PDF cuyo texto está convertido en trazos: el motor rasteriza esas páginas
 * (ocr-prep), aquí se reconocen, y el resultado vuelve al motor (ocr-apply), que crea los
 * textos. Todo se sirve desde /engine/ocr (sin CDN) y solo se descarga si hace falta.
 */
const BASE = new URL(`${import.meta.env.BASE_URL}engine/ocr/`, self.location.origin).href;
let schedulerPromise = null;

async function getScheduler() {
  if (!schedulerPromise) {
    schedulerPromise = (async () => {
      const { createScheduler, createWorker, OEM, PSM } = await import('tesseract.js');
      const scheduler = createScheduler();
      // dos trabajadores en equipos con varios núcleos (cada uno usa ~100 MB)
      const n = Math.min(2, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
      for (let i = 0; i < n; i++) {
        const w = await createWorker('eng', OEM.LSTM_ONLY, {
          workerPath: `${BASE}worker.min.js`,
          corePath: BASE,
          langPath: BASE,
          gzip: true,
          cacheMethod: 'none', // la caché del navegador ya guarda el modelo
          workerBlobURL: false,
        });
        // «texto disperso»: con maquetaciones de cajas, íconos y columnas encuentra más
        // texto que el modo automático; los párrafos los arma luego el motor
        await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '0' });
        scheduler.addWorker(w);
      }
      return scheduler;
    })().catch((e) => {
      schedulerPromise = null;
      throw new Error(`No se pudo cargar el OCR: ${e?.message || e}`);
    });
  }
  return schedulerPromise;
}

/** Resultado de Tesseract.js → párrafos [{lines:[{words:[{text, conf, bbox}]}]}] (píxeles). */
function toParagraphs(blocks) {
  const out = [];
  for (const b of blocks || []) {
    for (const p of b.paragraphs || []) {
      const lines = (p.lines || []).map((l) => ({
        words: (l.words || [])
          .filter((w) => w.text && w.text.trim())
          .map((w) => ({ text: w.text, conf: w.confidence, bbox: [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1] })),
      }));
      out.push({ lines: lines.filter((l) => l.words.length) });
    }
  }
  return out;
}

/**
 * Reconoce las páginas preparadas por el motor.
 * @param {{pages:number[], dpi:number, inverted?:number[]}} prep  resultado de «ocr-prep»
 * @param {(page:number, inverted:boolean) => Promise<Uint8Array>} readPng  devuelve el PNG de cada página
 * @param {(done:number, total:number, page:number) => void} onProgress
 * @param {AbortSignal} signal
 * @returns {Promise<{dpi:number, pages:Object, inverted:Object}>} entrada de «ocr-apply»
 */
export async function recognizePages(prep, readPng, onProgress, signal) {
  const scheduler = await getScheduler();
  const result = { dpi: prep.dpi, pages: {}, inverted: {} };
  // páginas imagen: además de la imagen normal, una invertida (texto claro sobre bandas y
  // cajas oscuras); el motor se queda con la mejor lectura de cada zona
  const inverted = new Set(prep.inverted || []);
  const jobs = prep.pages.flatMap((pno) => [[pno, false], ...(inverted.has(pno) ? [[pno, true]] : [])]);
  let done = 0;
  onProgress?.(0, jobs.length, prep.pages[0]);
  await Promise.all(
    jobs.map(async ([pno, inv]) => {
      const png = await readPng(pno, inv);
      if (signal?.aborted) return;
      const { data } = await scheduler.addJob('recognize', new Blob([png], { type: 'image/png' }), {}, { blocks: true, text: false });
      (inv ? result.inverted : result.pages)[String(pno)] = toParagraphs(data.blocks);
      done += 1;
      onProgress?.(done, jobs.length, pno);
    }),
  );
  if (signal?.aborted) throw Object.assign(new Error('Cancelado'), { cancelled: true });
  return result;
}

/** Libera los trabajadores del OCR (memoria) al terminar o cancelar. */
export async function releaseOcr() {
  const p = schedulerPromise;
  schedulerPromise = null;
  if (p) await (await p.catch(() => null))?.terminate();
}
