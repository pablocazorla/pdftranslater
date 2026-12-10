import { useRef, useState } from 'react';

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSOR = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};
const MIN = 2; // pt
const half = (v) => Math.round(v * 2) / 2;

/**
 * Color del fondo alrededor de una zona de la vista (el más frecuente en su borde), para
 * proponerlo al dibujar un rectángulo. Devuelve "#RRGGBB" o null.
 */
export function sampleColor(img, page, rect) {
  try {
    if (!img?.naturalWidth) return null;
    const sx = img.naturalWidth / page.width;
    const sy = img.naturalHeight / page.height;
    const pad = 2;
    const x0 = Math.max(0, Math.floor((rect[0] - pad) * sx));
    const y0 = Math.max(0, Math.floor((rect[1] - pad) * sy));
    const x1 = Math.min(img.naturalWidth, Math.ceil((rect[2] + pad) * sx));
    const y1 = Math.min(img.naturalHeight, Math.ceil((rect[3] + pad) * sy));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w < 1 || h < 1) return null;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const votes = new Map();
    const sums = new Map();
    const add = (x, y) => {
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      votes.set(k, (votes.get(k) || 0) + 1);
      const s = sums.get(k) || [0, 0, 0];
      sums.set(k, [s[0] + r, s[1] + g, s[2] + b]);
    };
    for (let x = 0; x < w; x++) {
      add(x, 0);
      add(x, h - 1);
    }
    for (let y = 1; y < h - 1; y++) {
      add(0, y);
      add(w - 1, y);
    }
    let best = null;
    for (const [k, n] of votes) if (!best || n > best[1]) best = [k, n];
    const [r, g, b] = sums.get(best[0]).map((v) => Math.round(v / best[1]));
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  } catch {
    return null;
  }
}

/**
 * Rectángulos de fondo sobre la hoja traducida: se ven, se seleccionan, se mueven y se
 * redimensionan con tiradores. Con «drawing» activo, arrastrar sobre la hoja crea uno nuevo.
 */
export default function ShapeLayer({ page, shapes, selected, onSelect, onChange, drawing, onCreate, sheetRef, imgRef }) {
  const [live, setLive] = useState(null); // { id, rect } durante un arrastre (o id 'new' al dibujar)
  const drag = useRef(null);
  const pct = (v, total) => `${(v / total) * 100}%`;
  const toPt = (e) => {
    const r = sheetRef.current.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * page.width, ((e.clientY - r.top) / r.height) * page.height];
  };
  const clampRect = ([x0, y0, x1, y1]) => [Math.max(0, x0), Math.max(0, y0), Math.min(page.width, x1), Math.min(page.height, y1)];

  // --- dibujar uno nuevo
  const drawStart = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const p = toPt(e);
    drag.current = { kind: 'new', p0: p };
    e.currentTarget.setPointerCapture(e.pointerId);
    setLive({ id: 'new', rect: [p[0], p[1], p[0], p[1]] });
  };
  const drawMove = (e) => {
    const d = drag.current;
    if (d?.kind !== 'new') return;
    const p = toPt(e);
    setLive({
      id: 'new',
      rect: clampRect([Math.min(d.p0[0], p[0]), Math.min(d.p0[1], p[1]), Math.max(d.p0[0], p[0]), Math.max(d.p0[1], p[1])]).map(half),
    });
  };
  const drawEnd = () => {
    const d = drag.current;
    drag.current = null;
    const r = live?.rect;
    setLive(null);
    if (d?.kind !== 'new' || !r || r[2] - r[0] < MIN || r[3] - r[1] < MIN) return;
    onCreate(r, sampleColor(imgRef.current, page, r) || '#FFFFFF');
  };

  // --- mover / redimensionar uno existente
  const editStart = (e, sh, handle) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(sh.id);
    drag.current = {
      kind: handle || 'move',
      id: sh.id,
      p0: toPt(e),
      r0: sh.rect,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const editMove = (e) => {
    const d = drag.current;
    if (!d || d.kind === 'new') return;
    const [px, py] = toPt(e);
    let dx = px - d.p0[0];
    let dy = py - d.p0[1];
    if (!d.moved && Math.hypot(dx, dy) < 1) return;
    d.moved = true;
    let [x0, y0, x1, y1] = d.r0;
    if (d.kind === 'move') {
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      dx = Math.max(-x0, Math.min(page.width - x1, dx));
      dy = Math.max(-y0, Math.min(page.height - y1, dy));
      x0 += dx;
      x1 += dx;
      y0 += dy;
      y1 += dy;
    } else {
      if (d.kind.includes('w')) x0 = Math.min(x0 + dx, x1 - MIN);
      if (d.kind.includes('e')) x1 = Math.max(x1 + dx, x0 + MIN);
      if (d.kind.includes('n')) y0 = Math.min(y0 + dy, y1 - MIN);
      if (d.kind.includes('s')) y1 = Math.max(y1 + dy, y0 + MIN);
      [x0, y0, x1, y1] = clampRect([x0, y0, x1, y1]);
    }
    setLive({ id: d.id, rect: [x0, y0, x1, y1].map(half) });
  };
  const editEnd = () => {
    const d = drag.current;
    drag.current = null;
    const r = live?.rect;
    setLive(null);
    if (!d || d.kind === 'new' || !d.moved || !r) return;
    const sh = shapes.find((s) => s.id === d.id);
    if (sh) onChange({ ...sh, rect: r });
  };
  const onKeyDown = (e, sh) => {
    const step = e.shiftKey ? 10 : 1;
    const v = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }[e.key];
    if (!v) return;
    e.preventDefault();
    e.stopPropagation();
    const [x0, y0, x1, y1] = sh.rect;
    const dx = Math.max(-x0, Math.min(page.width - x1, v[0]));
    const dy = Math.max(-y0, Math.min(page.height - y1, v[1]));
    onChange({ ...sh, rect: [x0 + dx, y0 + dy, x1 + dx, y1 + dy] });
  };

  const box = (r) => ({
    left: pct(r[0], page.width),
    top: pct(r[1], page.height),
    width: pct(r[2] - r[0], page.width),
    height: pct(r[3] - r[1], page.height),
  });

  return (
    <>
      {shapes.map((sh) => {
        const sel = selected === sh.id;
        const r = live?.id === sh.id ? live.rect : sh.rect;
        return (
          <div
            key={sh.id}
            role="button"
            tabIndex={0}
            data-nopan
            data-shape={sh.id}
            aria-label={`${sh.fill === 'original' ? 'Zona con la imagen original' : `Rectángulo de fondo ${sh.color}`}. Arrastra para moverlo; flechas: 1 pt, Mayús+flechas: 10 pt.`}
            title="Rectángulo de fondo: arrastra para moverlo"
            onPointerDown={(e) => editStart(e, sh)}
            onPointerMove={editMove}
            onPointerUp={editEnd}
            onPointerCancel={editEnd}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => onKeyDown(e, sh)}
            className="absolute cursor-move touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            style={{
              ...box(r),
              // durante el arrastre se ve el color en la nueva posición (el PDF llega después)
              background: live?.id === sh.id && sh.fill !== 'original' ? sh.color : 'transparent',
              outline: `${sel ? 2 : 1}px dashed ${sel ? 'var(--color-proof)' : 'rgba(255,255,255,.85)'}`,
              boxShadow: sel ? 'none' : '0 0 0 1px rgba(0,0,0,.35)',
              zIndex: sel ? 5 : 0, // sin seleccionar, debajo de las cajas de texto
            }}
          >
            {sel &&
              HANDLES.map((h) => (
                <span
                  key={h}
                  data-nopan
                  aria-hidden
                  onPointerDown={(e) => editStart(e, sh, h)}
                  onPointerMove={editMove}
                  onPointerUp={editEnd}
                  onPointerCancel={editEnd}
                  className="absolute size-2.5 touch-none rounded-[1px] border border-white bg-proof"
                  style={{
                    cursor: CURSOR[h],
                    left: h.includes('w') ? -5 : h.includes('e') ? 'calc(100% - 5px)' : 'calc(50% - 5px)',
                    top: h.includes('n') ? -5 : h.includes('s') ? 'calc(100% - 5px)' : 'calc(50% - 5px)',
                  }}
                />
              ))}
            {sel && live?.id === sh.id && (
              <span className="pointer-events-none absolute -top-6 left-0 rounded-[2px] bg-proof px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white tabular-nums">
                {Math.round(r[2] - r[0])} × {Math.round(r[3] - r[1])} pt
              </span>
            )}
          </div>
        );
      })}
      {drawing && (
        <div
          data-nopan
          data-shape-canvas
          aria-label="Arrastra para dibujar un rectángulo de fondo"
          onPointerDown={drawStart}
          onPointerMove={drawMove}
          onPointerUp={drawEnd}
          onPointerCancel={drawEnd}
          className="absolute inset-0 cursor-crosshair touch-none"
          style={{ zIndex: 7 }}
        >
          {live?.id === 'new' && (
            <span className="pointer-events-none absolute border border-dashed border-proof bg-proof/15" style={box(live.rect)}>
              <span className="absolute -top-6 left-0 rounded-[2px] bg-proof px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white tabular-nums">
                {Math.round(live.rect[2] - live.rect[0])} × {Math.round(live.rect[3] - live.rect[1])} pt
              </span>
            </span>
          )}
        </div>
      )}
    </>
  );
}
