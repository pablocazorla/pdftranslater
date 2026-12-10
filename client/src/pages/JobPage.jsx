import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Eye, EyeOff, Hammer, Square, MoveHorizontal, RectangleHorizontal, ZoomIn, ZoomOut } from 'lucide-react';
import { cancelJob, deleteShape, downloadPdf, getJob, getUnits, patchUnit, rerender as rerenderJob, saveShape, useJobEvents, usePreview } from '../api/client.js';
import FontMapEditor from '../components/FontMapEditor.jsx';
import GlossaryEditor from '../components/GlossaryEditor.jsx';
import PageViewer from '../components/PageViewer.jsx';
import QaReport from '../components/QaReport.jsx';
import Stepper from '../components/Stepper.jsx';
import { Alert, Button } from '../components/ui.jsx';
import UnitPanel from '../components/UnitPanel.jsx';
import ExchangePanel from '../components/ExchangePanel.jsx';
import ShapePanel from '../components/ShapePanel.jsx';
import { ACTIVE, fmtNum, STATUS_LABEL } from '../lib/format.js';

const TABS = [
  ['json', 'JSON'],
  ['texts', 'Textos'],
  ['report', 'Informe'],
  ['glossary', 'Glosario'],
  ['fonts', 'Fuentes'],
];
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const ZMIN = 0.5;
const ZMAX = 4;
const clampZoom = (z) => Math.round(Math.max(ZMIN, Math.min(ZMAX, z)) * 100) / 100;

function readZoom() {
  try {
    return clampZoom(Number(localStorage.getItem('pdftr.zoom')) || 1);
  } catch {
    return 1;
  }
}

const MODES = [
  ['side', 'Lado a lado'],
  ['slider', 'Comparar'],
  ['out', 'Traducido'],
];

/** Miniatura de una página en la barra lateral. */
function Thumb({ jobId, page, current, hasOut, version, onClick }) {
  const src = usePreview(jobId, page.index, hasOut ? 'out' : 'orig', 60, hasOut ? version : 'o');
  return (
    <button type="button" onClick={onClick} aria-current={current ? 'page' : undefined} className="block w-full text-center">
      {src ? (
        <img src={src} alt="" className={`w-full ${current ? 'outline-2 outline-offset-2 outline-proof' : 'opacity-80 hover:opacity-100'}`} style={{ aspectRatio: `${page.width}/${page.height}` }} />
      ) : (
        <span className={`block w-full bg-white/10 ${current ? 'outline-2 outline-offset-2 outline-proof' : ''}`} style={{ aspectRatio: `${page.width}/${page.height}` }} />
      )}
      <span className="mt-1 block text-xs text-white/70 tabular-nums">{page.index}</span>
    </button>
  );
}

async function loadJob(id) {
  const j = await getJob(id);
  if (!j) throw new Error('No se encontró este trabajo en este navegador. Los trabajos se guardan solo en el navegador donde se crearon.');
  return j;
}

function ProgressPanel({ job, live }) {
  const p = live.progress && ACTIVE.includes(job.status) ? live.progress : job.progress || {};
  const pct = p.pct ?? 0;
  return (
    <div className="mx-auto max-w-2xl px-5 py-16">
      <p className="font-cond text-[88px] leading-none font-bold tabular-nums text-ink" aria-live="polite">
        {pct}
        <span className="text-5xl text-ink-soft"> %</span>
      </p>
      <div className="mt-4 h-1.5 w-full bg-rule" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-proof transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-3 text-ink-soft">{p.msg || STATUS_LABEL[job.status]}</p>
      {job.stats && (
        <p className="mt-8 text-sm text-ink-soft">
          {fmtNum(job.pages)} páginas, {fmtNum(job.stats.translatable)} textos a traducir ({fmtNum(job.stats.chars)} caracteres).
        </p>
      )}
      {live.warnings.length > 0 && (
        <ul className="mt-6 space-y-1 text-sm text-[#6b4a00]">
          {live.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function JobPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState(null); // se decide al cargar el trabajo
  const [mode, setMode] = useState('side');
  const [showBoxes, setShowBoxes] = useState(true);
  const [actionErr, setActionErr] = useState('');
  const [drawing, setDrawing] = useState(false); // dibujando un rectángulo de fondo
  const [drawFill, setDrawFill] = useState('color'); // relleno de los rectángulos nuevos
  const [selectedShape, setSelectedShape] = useState(null);

  const { data: job, error } = useQuery({ queryKey: ['job', id], queryFn: () => loadJob(id) });
  const live = useJobEvents(id, (j) => qc.setQueryData(['job', id], j));
  const analyzed = Boolean(job?.stats);
  const hasOut = Boolean(job?.renderedAt);
  const busy = job ? ACTIVE.includes(job.status) : false;
  // Trabajos "con cualquier IA": se abre directamente la pestaña del intercambio JSON
  // Al abrir un trabajo se muestra el intercambio JSON (es la forma de traducir)
  const activeTab = tab ?? 'json';
  const version = job?.renderedAt || '';

  const [zoom, setZoomState] = useState(readZoom);
  const viewport = useRef(null);
  const anchor = useRef(null); // punto que debe quedar fijo al cambiar el zoom

  /** Cambia el zoom manteniendo fijo el punto (x, y) del visor (por defecto, el centro). */
  const setZoom = useCallback((next, point) => {
    setZoomState((prev) => {
      const z = clampZoom(typeof next === 'function' ? next(prev) : next);
      const el = viewport.current;
      if (el && z !== prev) {
        const r = el.getBoundingClientRect();
        const px = point ? point.x - r.left : el.clientWidth / 2;
        const py = point ? point.y - r.top : el.clientHeight / 2;
        anchor.current = { px, py, cx: el.scrollLeft + px, cy: el.scrollTop + py, ratio: z / prev };
      }
      try {
        localStorage.setItem('pdftr.zoom', String(z));
      } catch {
        /* sin almacenamiento */
      }
      return z;
    });
  }, []);
  const zoomStep = useCallback((dir) => setZoom((z) => (dir > 0 ? ZOOM_STEPS.find((s) => s > z + 0.001) ?? ZMAX : [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? ZMIN)), [setZoom]);

  // Ctrl/⌘ + rueda (o pellizco en el trackpad): zoom hacia el cursor. Listener nativo no
  // pasivo (para evitar el zoom de toda la página), enganchado cuando el visor aparece.
  const wheelCleanup = useRef(null);
  const viewportRef = useCallback(
    (el) => {
      wheelCleanup.current?.();
      wheelCleanup.current = null;
      viewport.current = el;
      if (!el) return;
      const onWheel = (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        const f = Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004);
        setZoom((z) => z * f, { x: e.clientX, y: e.clientY });
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      wheelCleanup.current = () => el.removeEventListener('wheel', onWheel);
    },
    [setZoom],
  );

  // Arrastrar para desplazarse (mano). Botón izquierdo cuando hay zoom; botón central siempre.
  // Si el puntero se movió, se anula el clic para no seleccionar una caja por accidente.
  const pan = useRef(null);
  const [canPan, setCanPan] = useState(false);
  const [panning, setPanning] = useState(false);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return undefined;
    const update = () => setCanPan(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  });
  const onPanDown = (e) => {
    const el = viewport.current;
    if (!el) return;
    const middle = e.button === 1;
    if (!middle && (e.button !== 0 || !canPan || e.target.closest('[data-nopan], input, textarea, select'))) return;
    if (middle) e.preventDefault();
    pan.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop, moved: false, id: e.pointerId };
  };
  const onPanMove = (e) => {
    const p = pan.current;
    const el = viewport.current;
    if (!p || !el) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && Math.hypot(dx, dy) < 4) return;
    if (!p.moved) {
      p.moved = true;
      setPanning(true);
      el.setPointerCapture?.(p.id);
    }
    el.scrollLeft = p.sl - dx;
    el.scrollTop = p.st - dy;
  };
  const onPanUp = () => {
    const p = pan.current;
    pan.current = null;
    if (!p?.moved) return;
    setPanning(false);
    const stop = (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
  };

  /** Zoom para que la página ocupe todo el ancho del visor. */
  const fitWidth = () => {
    const el = viewport.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    // "Lado a lado": el 100 % ya ocupa todo el ancho (dos hojas)
    setZoom(mode === 'side' && hasOut ? 1 : avail / 720);
    requestAnimationFrame(() => {
      el.scrollLeft = 0;
    });
  };

  useLayoutEffect(() => {
    const a = anchor.current;
    const el = viewport.current;
    if (!a || !el) return;
    anchor.current = null;
    el.scrollLeft = a.cx * a.ratio - a.px;
    el.scrollTop = a.cy * a.ratio - a.py;
  }, [zoom]);

  const { data: unitsData } = useQuery({
    queryKey: ['units', id, version, busy && !hasOut],
    queryFn: () => getUnits(id),
    enabled: analyzed,
    placeholderData: (prev) => prev,
  });
  // Solo se bloquea la edición mientras se analiza; maquetando se puede seguir editando
  const locked = ['queued', 'analyzing'].includes(job?.status);
  const rendering = ['rendering', 'qa'].includes(job?.status);
  const refreshUnits = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['units', id] });
    qc.invalidateQueries({ queryKey: ['job', id] });
  }, [qc, id]);

  const pages = unitsData?.pages || [];
  const pageInfo = pages.find((p) => p.index === page) || pages[0];
  const pageUnits = useMemo(() => (unitsData?.units || []).filter((u) => u.page === pageInfo?.index), [unitsData, pageInfo]);
  const pageShapes = useMemo(() => (unitsData?.shapes || []).filter((sh) => sh.page === pageInfo?.index), [unitsData, pageInfo]);
  const shape = pageShapes.find((sh) => sh.id === selectedShape) || null;
  const originalFonts = useMemo(() => [...new Set((unitsData?.units || []).map((u) => u.style.font))].sort(), [unitsData]);

  const goPage = useCallback(
    (n, unit = null) => {
      const max = pages.length || job?.pages || 1;
      const p = Math.max(1, Math.min(max, n));
      setParams((s) => {
        const x = new URLSearchParams(s);
        x.set('page', String(p));
        return x;
      });
      setSelected(unit);
      setSelectedShape(null);
      setDrawing(false);
      if (unit) setTab('texts');
    },
    [pages.length, job?.pages, setParams],
  );

  // Mover cajas de texto: se muestra al instante (actualización optimista) y se guarda en orden;
  // al guardar, la página se vuelve a maquetar sola.
  const offsets = useRef({}); // uid -> {dx, dy} más reciente (evita carreras al pulsar flechas seguidas)
  const saveChain = useRef(Promise.resolve());
  const moveUnit = useCallback(
    (uid, ddx, ddy) => {
      const unit = (unitsData?.units || []).find((u) => u.id === uid);
      if (!unit) return;
      const prev = offsets.current[uid] || { dx: unit.override?.dx || 0, dy: unit.override?.dy || 0 };
      const next = { dx: Math.round((prev.dx + ddx) * 10) / 10, dy: Math.round((prev.dy + ddy) * 10) / 10 };
      offsets.current[uid] = next;
      const override = { ...(unit.override || {}), ...next };
      qc.setQueriesData({ queryKey: ['units', id] }, (data) =>
        data ? { ...data, units: data.units.map((u) => (u.id === uid ? { ...u, override: { ...(u.override || {}), ...next } } : u)) } : data,
      );
      saveChain.current = saveChain.current
        .then(() => patchUnit(id, uid, { override }))
        .then(() => qc.invalidateQueries({ queryKey: ['job', id] }))
        .catch((e) => setActionErr(e.message));
    },
    [unitsData, qc, id],
  );
  // Cambiar el ancho o el alto de la caja (arrastrando sus tiradores): mismo guardado
  // inmediato que al mover. «size» es { width } o { height }.
  const resizeUnit = useCallback(
    (uid, size) => {
      const unit = (unitsData?.units || []).find((u) => u.id === uid);
      if (!unit) return;
      const override = { ...(unit.override || {}), ...(offsets.current[uid] || {}), ...size };
      qc.setQueriesData({ queryKey: ['units', id] }, (data) =>
        data ? { ...data, units: data.units.map((u) => (u.id === uid ? { ...u, override } : u)) } : data,
      );
      saveChain.current = saveChain.current
        .then(() => patchUnit(id, uid, { override }))
        .then(() => qc.invalidateQueries({ queryKey: ['job', id] }))
        .catch((e) => setActionErr(e.message));
    },
    [unitsData, qc, id],
  );
  const resetMove = useCallback(
    (uid) => {
      const unit = (unitsData?.units || []).find((u) => u.id === uid);
      const cur = offsets.current[uid] || { dx: unit?.override?.dx || 0, dy: unit?.override?.dy || 0 };
      if (cur.dx || cur.dy) moveUnit(uid, -cur.dx, -cur.dy);
    },
    [unitsData, moveUnit],
  );
  // Rectángulos de fondo: se muestran al instante y se guardan en orden (la página se vuelve
  // a maquetar sola)
  const setShapesLocal = useCallback((fn) => qc.setQueriesData({ queryKey: ['units', id] }, (data) => (data ? { ...data, shapes: fn(data.shapes || []) } : data)), [qc, id]);
  const updateShape = useCallback(
    (sh) => {
      setShapesLocal((list) => list.map((x) => (x.id === sh.id ? sh : x)));
      saveChain.current = saveChain.current
        .then(() => saveShape(id, sh))
        .then(() => qc.invalidateQueries({ queryKey: ['job', id] }))
        .catch((e) => setActionErr(e.message));
    },
    [setShapesLocal, qc, id],
  );
  const createShape = useCallback(
    (rect, color) => {
      setDrawing(false);
      saveChain.current = saveChain.current
        .then(() => saveShape(id, { page: pageInfo.index, rect, color, fill: drawFill }))
        .then((saved) => {
          setShapesLocal((list) => [...list.filter((x) => x.id !== saved.id), saved]);
          setSelected(null);
          setSelectedShape(saved.id);
          setTab('texts');
          qc.invalidateQueries({ queryKey: ['job', id] });
        })
        .catch((e) => setActionErr(e.message));
    },
    [setShapesLocal, qc, id, pageInfo, drawFill],
  );
  const removeShape = useCallback(
    (sid) => {
      setShapesLocal((list) => list.filter((x) => x.id !== sid));
      setSelectedShape(null);
      saveChain.current = saveChain.current
        .then(() => deleteShape(id, sid))
        .then(() => qc.invalidateQueries({ queryKey: ['job', id] }))
        .catch((e) => setActionErr(e.message));
    },
    [setShapesLocal, qc, id],
  );
  const selectShape = useCallback((sid) => {
    setSelectedShape(sid);
    if (sid) {
      setSelected(null);
      setTab('texts');
    }
  }, []);

  // al recargar las unidades guardadas, su desplazamiento pasa a ser la referencia
  useEffect(() => {
    offsets.current = {};
  }, [unitsData]);

  /** Selecciona el siguiente texto pendiente de traducir (en orden de lectura, saltando de página). */
  const nextPending = useCallback(
    (fromId) => {
      const all = unitsData?.units || [];
      const start = fromId ? all.findIndex((u) => u.id === fromId) : all.findIndex((u) => u.page === page) - 1;
      const order = [...all.slice(start + 1), ...all.slice(0, start + 1)];
      // el texto recién guardado puede figurar aún como pendiente: se excluye
      const n = order.find((u) => u.translate && !u.text && !u.deleted && u.id !== fromId);
      if (n) goPage(n.page, n.id);
      else setSelected(null);
    },
    [unitsData, page, goPage],
  );

  useEffect(() => {
    const onKey = (e) => {
      if (/input|textarea|select/i.test(e.target.tagName)) return;
      if (e.key === 'ArrowRight') goPage(page + 1);
      if (e.key === 'ArrowLeft') goPage(page - 1);
      if (e.key === 'Escape') {
        setSelected(null);
        setSelectedShape(null);
        setDrawing(false);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedShape && !locked) {
        e.preventDefault();
        removeShape(selectedShape);
      }
      if (e.key === '+' || e.key === '=') zoomStep(1);
      if (e.key === '-') zoomStep(-1);
      if (e.key === '0') setZoom(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [page, goPage, zoomStep, setZoom, selectedShape, locked, removeShape]);

  const act = async (fn) => {
    setActionErr('');
    try {
      await fn();
      qc.invalidateQueries({ queryKey: ['job', id] });
    } catch (e) {
      setActionErr(e.message);
    }
  };
  const rerender = () => act(() => rerenderJob(id));

  if (error) {
    return (
      <div className="mx-auto max-w-xl px-5 py-16">
        <Alert>{error.message}</Alert>
        <Link to="/" className="mt-6 inline-block text-proof underline">
          Volver al inicio
        </Link>
      </div>
    );
  }
  if (!job) return <p className="p-8 text-ink-soft">Cargando…</p>;

  const showWorkspace = analyzed && pageInfo && !(busy && !hasOut);

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] flex-col lg:h-[calc(100vh-3.5rem-1px)] lg:min-h-0">
      {/* Barra del trabajo */}
      <div className="border-b border-rule bg-paper">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3">
          <Link to="/" className="rounded p-1 text-ink-soft hover:text-ink" aria-label="Volver al inicio">
            <ArrowLeft className="size-5" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate font-cond text-2xl leading-tight font-semibold">{job.filename}</h1>
            <p className="text-xs text-ink-soft">{STATUS_LABEL[job.status]}</p>
          </div>
          <div className="mx-auto hidden lg:block">
            <Stepper status={job.status} stage={job.progress?.stage} />
          </div>
          <div className="ml-auto flex items-center gap-2">
            {rendering && hasOut && (
              <span className="flex items-center gap-2 text-sm text-ink-soft" aria-live="polite">
                <span className="size-2 animate-pulse rounded-full bg-tight" aria-hidden />
                Maquetando…
              </span>
            )}
            {busy && !(rendering && hasOut) && (
              <Button variant="line" icon={Square} onClick={() => act(() => cancelJob(id))}>
                Cancelar
              </Button>
            )}
            {(job.dirty || job.status === 'cancelled' || job.status === 'failed') && !busy && (
              <Button variant="line" icon={Hammer} onClick={rerender}>
                {job.status === 'cancelled' || job.status === 'failed' ? 'Reintentar' : 'Aplicar cambios'}
              </Button>
            )}
            <Button variant="proof" icon={Download} disabled={!hasOut} onClick={() => act(() => downloadPdf(id))}>
              Descargar PDF
            </Button>
          </div>
        </div>
      </div>

      {(job.error || actionErr) && (
        <div className="mx-auto w-full max-w-[1600px] px-5 pt-3">
          <Alert>{actionErr || job.error}</Alert>
        </div>
      )}
      {job.dirty && !busy && (
        <div className="mx-auto w-full max-w-[1600px] px-5 pt-3">
          <Alert tone="warn">Hay cambios sin aplicar al PDF. Pulsa «Aplicar cambios» para volver a maquetarlo (unos segundos).</Alert>
        </div>
      )}

      {!showWorkspace ? (
        <ProgressPanel job={job} live={live} />
      ) : (
        <div className="grid flex-1 grid-cols-1 lg:min-h-0 lg:grid-cols-[1fr_400px] lg:grid-rows-[minmax(0,1fr)]">
          {/* Mesa de luz */}
          <section className="flex min-w-0 flex-col bg-table lg:min-h-0" aria-label="Visor de páginas">
            <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-5 py-2.5 text-white">
              <div className="flex items-center gap-1">
                <Button variant="onDark" size="sm" icon={ChevronLeft} onClick={() => goPage(page - 1)} disabled={page <= 1} aria-label="Página anterior" />
                <span className="w-24 text-center text-sm tabular-nums">
                  Página {pageInfo.index} de {pages.length}
                </span>
                <Button variant="onDark" size="sm" icon={ChevronRight} onClick={() => goPage(page + 1)} disabled={page >= pages.length} aria-label="Página siguiente" />
              </div>
              {hasOut && (
                <div className="flex rounded-[3px] border border-white/20 p-0.5" role="group" aria-label="Modo de vista">
                  {MODES.map(([k, l]) => (
                    <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={`rounded-[2px] px-2.5 py-1 text-sm ${mode === k ? 'bg-white text-ink' : 'text-white/80 hover:text-white'}`}>
                      {l}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1" role="group" aria-label="Zoom">
                <Button variant="onDark" size="sm" icon={ZoomOut} onClick={() => zoomStep(-1)} disabled={zoom <= ZMIN} aria-label="Alejar" title="Alejar (−)" />
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="h-8 w-14 rounded-[3px] text-center text-sm tabular-nums text-white/90 hover:bg-white/10"
                  title="Volver al 100 % (0)"
                  aria-label={`Zoom ${Math.round(zoom * 100)} %. Volver al 100 %`}
                >
                  {Math.round(zoom * 100)} %
                </button>
                <Button variant="onDark" size="sm" icon={ZoomIn} onClick={() => zoomStep(1)} disabled={zoom >= ZMAX} aria-label="Acercar" title="Acercar (+)" />
                <Button variant="onDark" size="sm" icon={MoveHorizontal} onClick={fitWidth} aria-label="Ajustar al ancho" title="Ajustar al ancho">
                  <span className="hidden xl:inline">Ajustar</span>
                </Button>
              </div>
              <Button
                variant="onDark"
                size="sm"
                icon={RectangleHorizontal}
                aria-pressed={drawing}
                disabled={!hasOut || locked || mode === 'slider'}
                onClick={() => {
                  setDrawing((v) => !v);
                  setSelectedShape(null);
                }}
                className={drawing ? '!bg-white !text-ink' : ''}
                title={mode === 'slider' ? 'Cambia a «Lado a lado» o «Traducido» para dibujar' : 'Dibuja un rectángulo de color detrás de los textos (Esc para salir)'}
              >
                Rectángulo
              </Button>
              <Button variant="onDark" size="sm" icon={showBoxes ? EyeOff : Eye} onClick={() => setShowBoxes((v) => !v)}>
                {showBoxes ? 'Ocultar cajas' : 'Mostrar cajas'}
              </Button>
            </div>
            {drawing && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-white/10 bg-white/5 px-5 py-2 text-sm text-white/90">
                <div role="radiogroup" aria-label="Relleno del rectángulo" className="flex overflow-hidden rounded-[3px] border border-white/25">
                  {[
                    ['color', 'Color'],
                    ['original', 'Imagen original'],
                  ].map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={drawFill === v}
                      onClick={() => setDrawFill(v)}
                      className={`px-3 py-1 text-xs ${drawFill === v ? 'bg-white text-ink' : 'text-white/85 hover:bg-white/10'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p role="status">
                  {drawFill === 'original'
                    ? 'Arrastra sobre la página traducida: en esa zona se verá la página original, detrás de los textos. Esc para salir.'
                    : 'Arrastra sobre la página traducida para dibujar el rectángulo. Se propone el color del fondo que lo rodea. Esc para salir.'}
                </p>
              </div>
            )}
            <div className="flex min-h-0 flex-1">
              <nav className="scroll-thin hidden w-28 shrink-0 space-y-4 overflow-y-auto border-r border-white/10 px-4 py-5 md:block" aria-label="Páginas">
                {pages.map((p) => (
                  <Thumb key={p.index} jobId={id} page={p} current={p.index === page} hasOut={hasOut} version={version} onClick={() => goPage(p.index)} />
                ))}
              </nav>
              <div
                ref={viewportRef}
                onPointerDown={onPanDown}
                onPointerMove={onPanMove}
                onPointerUp={onPanUp}
                onPointerCancel={onPanUp}
                onAuxClick={(e) => e.button === 1 && e.preventDefault()}
                className={`scroll-viewer max-h-[85vh] min-w-0 flex-1 overflow-auto px-6 py-8 md:px-12 lg:max-h-none ${canPan ? 'can-pan' : ''} ${panning ? 'panning' : ''}`}
              >
                <PageViewer
                  jobId={id}
                  page={pageInfo}
                  units={pageUnits}
                  version={version}
                  hasOut={hasOut}
                  selected={selected}
                  onSelect={(uid) => {
                    setSelected(uid);
                    setSelectedShape(null);
                    setTab('texts');
                  }}
                  mode={mode}
                  showBoxes={showBoxes}
                  zoom={zoom}
                  onMove={locked ? undefined : moveUnit}
                  onResize={locked ? undefined : resizeUnit}
                  shapeProps={locked ? undefined : { shapes: pageShapes, selected: selectedShape, onSelect: selectShape, onChange: updateShape, drawing, onCreate: createShape }}
                />
              </div>
            </div>
          </section>

          {/* Panel lateral */}
          <aside className="flex min-h-[60vh] flex-col border-l border-rule bg-paper lg:min-h-0">
            <div className="flex border-b border-rule" role="tablist">
              {TABS.map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === k}
                  onClick={() => setTab(k)}
                  className={`flex-1 py-3 text-sm font-medium ${activeTab === k ? 'text-ink shadow-[inset_0_-2px_0_var(--color-proof)]' : 'text-ink-soft hover:text-ink'}`}
                >
                  {l}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1">
              {activeTab === 'texts' && shape && (
                <ShapePanel shape={shape} page={pageInfo} locked={locked} onChange={updateShape} onDelete={() => removeShape(shape.id)} onClose={() => setSelectedShape(null)} />
              )}
              {activeTab === 'texts' && !shape && (
                <div className="flex h-full flex-col">
                  {pageShapes.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-rule px-4 py-2.5 text-xs">
                      <RectangleHorizontal className="size-4 text-ink-soft" aria-hidden />
                      <span className="text-ink-soft">Rectángulos de fondo:</span>
                      {pageShapes.map((sh, i) => (
                        <button
                          key={sh.id}
                          type="button"
                          onClick={() => selectShape(sh.id)}
                          className="flex items-center gap-1.5 rounded-[3px] border border-rule px-2 py-1 hover:border-ink"
                          aria-label={`Editar rectángulo ${i + 1}`}
                        >
                          <span className="inline-block size-3 rounded-[2px] border border-ink/20" style={{ background: sh.fill === 'original' ? 'repeating-linear-gradient(45deg, #888 0 2px, #fff 2px 4px)' : sh.color }} aria-hidden />
                          {i + 1}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="min-h-0 flex-1">
                    <UnitPanel
                      jobId={id}
                      units={pageUnits}
                      allUnits={unitsData?.units}
                      pageCount={pages.length}
                      selected={selected}
                      onSelect={setSelected}
                      onOpen={(n, uid) => {
                        refreshUnits();
                        goPage(n, uid);
                      }}
                      locked={locked}
                      onChanged={refreshUnits}
                      onNext={nextPending}
                      onMove={moveUnit}
                      onResetMove={resetMove}
                    />
                  </div>
                </div>
              )}
              {activeTab === 'json' && <ExchangePanel jobId={id} locked={locked} onApplied={refreshUnits} onGo={goPage} />}
              {activeTab === 'report' && <QaReport jobId={id} version={version} onGo={goPage} stale={job.qaStale} busy={busy} onVerify={rerender} />}
              {activeTab === 'glossary' && <GlossaryEditor />}
              {activeTab === 'fonts' && <FontMapEditor originalFonts={originalFonts} busy={busy} onRerender={rerender} />}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
