import { useEffect, useRef, useState } from 'react';
import { previewUrl } from '../api/client.js';
import { FIT } from '../lib/format.js';

function boxColor(u) {
  if (!u.translate) return 'rgba(77,88,115,.55)';
  if (!u.text) return 'rgba(255,255,255,.9)';
  if (u.status === 'needs_review') return 'var(--color-tight)';
  return FIT[u.fit?.status]?.color || 'var(--color-ink-soft)';
}

function Sheet({ src, hiSrc, alt, page, units, showBoxes, selected, onSelect, useOut, onLoad, onMove }) {
  const [loaded, setLoaded] = useState(false);
  const [drag, setDrag] = useState(null); // arrastre en curso { id, dx, dy } en pt
  const dragRef = useRef(null);
  const sheetRef = useRef(null);
  const suppressClick = useRef(false);
  const [failed, setFailed] = useState(false);
  const [hiLoaded, setHiLoaded] = useState(false);
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [src]);
  useEffect(() => setHiLoaded(false), [hiSrc]);
  return (
    <div className="crop w-full text-white/40" style={{ aspectRatio: `${page.width} / ${page.height}` }}>
      <div ref={sheetRef} className="relative h-full w-full bg-[#56637a]">
        {!failed && (
          <img
            src={src}
            alt={alt}
            onLoad={() => {
              setLoaded(true);
              onLoad?.();
            }}
            onError={() => setFailed(true)}
            className={`absolute inset-0 h-full w-full select-none transition-opacity duration-200 ${loaded ? 'opacity-100' : 'opacity-0'}`}
            draggable={false}
          />
        )}
        {hiSrc && !failed && (
          <img
            src={hiSrc}
            alt=""
            aria-hidden
            onLoad={() => setHiLoaded(true)}
            className={`absolute inset-0 h-full w-full select-none transition-opacity duration-200 ${hiLoaded ? 'opacity-100' : 'opacity-0'}`}
            draggable={false}
          />
        )}
        {failed && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white/80">Aún no hay vista para esta página.</div>}
        {showBoxes &&
          units.map((u) => {
            const sel = selected === u.id;
            const movable = Boolean(useOut && onMove && sel && u.translate);
            // Posición en el PDF traducido: caja del último maquetado sin su desplazamiento,
            // más el desplazamiento actual (aunque aún no esté maquetado) y el arrastre en curso.
            let b = u.bbox;
            let ghost = null; // zona ya maquetada que se muestra desplazada mientras llega el PDF nuevo
            if (useOut) {
              const base = u.outBbox || u.bbox;
              const [rx, ry] = u.outBbox ? u.fit?.offset || [0, 0] : [0, 0];
              const ox = (u.override?.dx || 0) - rx + (drag?.id === u.id ? drag.dx : 0);
              const oy = (u.override?.dy || 0) - ry + (drag?.id === u.id ? drag.dy : 0);
              b = [base[0] + ox, base[1] + oy, base[2] + ox, base[3] + oy];
              if ((ox || oy) && u.outBbox && u.translate) ghost = base;
            }
            const bw = Math.max(b[2] - b[0], 1);
            const bh = Math.max(b[3] - b[1], 1);
            const startDrag = (e) => {
              if (!movable || e.button !== 0) return;
              e.stopPropagation();
              const rect = sheetRef.current.getBoundingClientRect();
              dragRef.current = { id: u.id, x: e.clientX, y: e.clientY, scale: rect.width / page.width, dx: 0, dy: 0, moved: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            };
            const moveDrag = (e) => {
              const d = dragRef.current;
              if (!d || d.id !== u.id) return;
              let dx = (e.clientX - d.x) / d.scale;
              let dy = (e.clientY - d.y) / d.scale;
              if (e.shiftKey) {
                // Mayús: solo en horizontal o en vertical
                if (Math.abs(dx) > Math.abs(dy)) dy = 0;
                else dx = 0;
              }
              if (!d.moved && Math.hypot(dx, dy) * d.scale < 3) return;
              d.moved = true;
              d.dx = Math.round(dx * 2) / 2;
              d.dy = Math.round(dy * 2) / 2;
              setDrag({ id: u.id, dx: d.dx, dy: d.dy });
            };
            const endDrag = () => {
              const d = dragRef.current;
              dragRef.current = null;
              setDrag(null);
              if (d?.moved && (d.dx || d.dy)) {
                suppressClick.current = true;
                onMove(u.id, d.dx, d.dy);
              }
            };
            const onKeyDown = (e) => {
              if (!movable) return;
              const step = e.shiftKey ? 10 : e.altKey ? 0.5 : 1;
              const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
              const v = map[e.key];
              if (!v) return;
              e.preventDefault();
              e.stopPropagation();
              onMove(u.id, v[0], v[1]);
            };
            return (
              <button
                key={u.id}
                type="button"
                data-unit-box={u.id}
                {...(movable ? { 'data-nopan': '' } : {})}
                title={movable ? 'Arrastra para mover (Mayús: solo horizontal o vertical). Flechas: 1 pt; Mayús+flechas: 10 pt.' : u.plain.slice(0, 80)}
                aria-label={movable ? `Mover texto: ${u.plain.slice(0, 40)}. Usa las flechas para desplazarlo.` : `Texto: ${u.plain.slice(0, 40)}`}
                onClick={() => {
                  if (suppressClick.current) {
                    suppressClick.current = false;
                    return;
                  }
                  onSelect(u.id);
                }}
                onPointerDown={startDrag}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onKeyDown}
                className={`absolute rounded-[1px] transition-[background-color] ${movable ? 'cursor-move touch-none' : ''}`}
                style={{
                  left: `${(b[0] / page.width) * 100}%`,
                  top: `${(b[1] / page.height) * 100}%`,
                  width: `${((b[2] - b[0]) / page.width) * 100}%`,
                  height: `${((b[3] - b[1]) / page.height) * 100}%`,
                  outline: `${sel ? 2 : 1}px ${u.translate && !u.text ? 'dashed' : 'solid'} ${boxColor(u)}`,
                  background: sel ? 'rgba(196,18,47,.12)' : 'transparent',
                  outlineOffset: '1px',
                  zIndex: sel ? 2 : 1,
                }}
              >
                {ghost && (
                  <span className="pointer-events-none absolute inset-0 overflow-hidden opacity-90" aria-hidden>
                    <img
                      src={hiLoaded && hiSrc ? hiSrc : src}
                      alt=""
                      draggable={false}
                      className="absolute max-w-none select-none"
                      style={{
                        width: `${(page.width / bw) * 100}%`,
                        height: `${(page.height / bh) * 100}%`,
                        left: `${(-ghost[0] / bw) * 100}%`,
                        top: `${(-ghost[1] / bh) * 100}%`,
                      }}
                    />
                  </span>
                )}
                {movable && drag?.id === u.id && (
                  <span className="pointer-events-none absolute -top-6 left-0 rounded-[2px] bg-proof px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white tabular-nums">
                    {drag.dx >= 0 ? '+' : ''}
                    {drag.dx} , {drag.dy >= 0 ? '+' : ''}
                    {drag.dy} pt
                  </span>
                )}
              </button>
            );
          })}
      </div>
    </div>
  );
}

/** Mesa de luz: original y traducción, lado a lado o con deslizador. */
/** Resolución de la vista según el zoom (las imágenes nítidas se cargan encima de la base). */
function hiDpi(zoom, side) {
  const z = side ? zoom / 2 : zoom;
  if (z <= 1.05) return null;
  return z <= 1.5 ? 150 : 200;
}

export default function PageViewer({ jobId, page, units, version, hasOut, selected, onSelect, mode, showBoxes, zoom = 1, onMove }) {
  const [split, setSplit] = useState(50);
  const wrap = useRef(null);
  const dpi = 110;
  const orig = previewUrl(jobId, page.index, 'orig', dpi, 'o');
  const out = previewUrl(jobId, page.index, 'out', dpi, version);
  const effective = hasOut ? mode : 'orig';
  const hd = hiDpi(zoom, effective === 'side');
  const origHi = hd ? previewUrl(jobId, page.index, 'orig', hd, 'o') : null;
  const outHi = hd ? previewUrl(jobId, page.index, 'out', hd, version) : null;
  // ancho de una hoja: 720 px a zoom 100 %; al reducir nunca supera el contenedor
  const sheetStyle = { width: 720 * zoom, maxWidth: zoom <= 1 ? '100%' : 'none' };

  if (effective === 'slider') {
    const drag = (clientX) => {
      const r = wrap.current?.getBoundingClientRect();
      if (r) setSplit(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)));
    };
    return (
      <div className="mx-auto" style={sheetStyle}>
        <div
          ref={wrap}
          data-nopan
          className="relative cursor-ew-resize touch-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drag(e.clientX);
          }}
          onPointerMove={(e) => e.buttons && drag(e.clientX)}
        >
          <Sheet src={out} hiSrc={outHi} alt={`Página ${page.index} traducida`} page={page} units={[]} />
          <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
            <img src={orig} alt={`Página ${page.index} original`} className="absolute inset-0 h-full w-full select-none" draggable={false} />
            {origHi && <img src={origHi} alt="" aria-hidden className="absolute inset-0 h-full w-full select-none" draggable={false} />}
          </div>
          <div className="absolute inset-y-0 w-0.5 bg-proof" style={{ left: `${split}%` }} aria-hidden>
            <span className="absolute top-1/2 -left-[11px] flex h-8 w-6 -translate-y-1/2 items-center justify-center rounded-sm bg-proof text-xs text-white">⇔</span>
          </div>
        </div>
        <label className="mt-3 flex items-center gap-3 text-sm text-white/80">
          <span>Original</span>
          <input type="range" min="0" max="100" value={split} onChange={(e) => setSplit(Number(e.target.value))} className="flex-1 accent-[#c4122f]" aria-label="Proporción original / traducido" />
          <span>Traducido</span>
        </label>
      </div>
    );
  }

  if (effective === 'side') {
    return (
      <div className="mx-auto grid grid-cols-1 gap-10 md:grid-cols-2" style={{ width: `${zoom * 100}%`, maxWidth: zoom <= 1 ? '100%' : 'none' }}>
        <figure>
          <figcaption className="mb-3 text-sm text-white/70">Original</figcaption>
          <Sheet src={orig} hiSrc={origHi} alt={`Página ${page.index} original`} page={page} units={units} showBoxes={showBoxes} selected={selected} onSelect={onSelect} />
        </figure>
        <figure>
          <figcaption className="mb-3 text-sm text-white/70">Traducido</figcaption>
          <Sheet src={out} hiSrc={outHi} alt={`Página ${page.index} traducida`} page={page} units={units} showBoxes={showBoxes} selected={selected} onSelect={onSelect} useOut onMove={onMove} />
        </figure>
      </div>
    );
  }

  const variantOrig = effective === 'orig';
  return (
    <div className="mx-auto" style={sheetStyle}>
      <Sheet
        src={variantOrig ? orig : out}
        hiSrc={variantOrig ? origHi : outHi}
        alt={`Página ${page.index}`}
        page={page}
        units={units}
        showBoxes={showBoxes}
        selected={selected}
        onSelect={onSelect}
        useOut={!variantOrig}
        onMove={variantOrig ? undefined : onMove}
      />
    </div>
  );
}
