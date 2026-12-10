import { useEffect, useRef, useState } from 'react';
import { Pipette, RectangleHorizontal, Trash2, X } from 'lucide-react';
import { Button, inputCls } from './ui.jsx';

const fmt = (n) => String(Math.round(n * 2) / 2);

/** Edición de un rectángulo de fondo: relleno (color o imagen original), posición y tamaño, eliminar. */
export default function ShapePanel({ shape, page, locked, onChange, onDelete, onClose }) {
  const [color, setColor] = useState(shape.color.toLowerCase());
  const [vals, setVals] = useState(null); // x, y, ancho, alto mientras se escriben
  const latest = useRef(shape); // el rectángulo más reciente (el color se guarda con retardo)
  latest.current = shape;
  useEffect(() => setColor(shape.color.toLowerCase()), [shape.color, shape.id]);
  useEffect(() => setVals(null), [shape.rect, shape.id]);
  // el selector de color avisa con cada movimiento: se guarda cuando se detiene
  useEffect(() => {
    if (color.toUpperCase() === shape.color) return undefined;
    const t = setTimeout(() => onChange({ ...latest.current, color: color.toUpperCase() }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);

  const [x0, y0, x1, y1] = shape.rect;
  const cur = vals || {
    x: fmt(x0),
    y: fmt(y0),
    w: fmt(x1 - x0),
    h: fmt(y1 - y0),
  };
  const commit = () => {
    if (!vals) return;
    const n = Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, Number(String(v).replace(',', '.'))]));
    if (![n.x, n.y, n.w, n.h].every(Number.isFinite) || n.w < 1 || n.h < 1) {
      setVals(null);
      return;
    }
    const x = Math.max(0, Math.min(page.width - 1, n.x));
    const y = Math.max(0, Math.min(page.height - 1, n.y));
    onChange({
      ...shape,
      rect: [x, y, Math.min(page.width, x + n.w), Math.min(page.height, y + n.h)],
    });
  };
  const field = (k, label) => (
    <label className="block">
      <span className="text-xs text-ink-soft">{label}</span>
      <input
        inputMode="decimal"
        value={cur[k]}
        disabled={locked}
        onChange={(e) => setVals({ ...cur, [k]: e.target.value })}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        className={`${inputCls} mt-1 py-1.5 tabular-nums`}
        aria-label={`${label} (pt)`}
      />
    </label>
  );
  const original = shape.fill === 'original';
  const eyedropper = typeof window !== 'undefined' && 'EyeDropper' in window;
  const pick = async () => {
    try {
      const r = await new window.EyeDropper().open();
      if (r?.sRGBHex) setColor(r.sRGBHex.toLowerCase());
    } catch {
      /* cancelado */
    }
  };

  return (
    <div className="space-y-5 p-5" data-shape-panel>
      <div className="flex items-start gap-3">
        <RectangleHorizontal className="mt-0.5 size-5 text-ink-soft" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="font-cond text-xl font-semibold">Rectángulo de fondo</h2>
          <p className="mt-1 text-sm text-ink-soft">{original ? 'Deja ver la página original en esa zona (recupera el dibujo).' : 'Tapa lo que hay debajo.'} Siempre queda detrás de los textos.</p>
        </div>
        <button type="button" onClick={onClose} className="rounded p-1 text-ink-soft hover:text-ink" aria-label="Cerrar">
          <X className="size-4" />
        </button>
      </div>

      <div>
        <p className="text-sm font-medium" id="shape-fill">
          Relleno
        </p>
        <div role="radiogroup" aria-labelledby="shape-fill" className="mt-2 inline-flex overflow-hidden rounded-[3px] border border-rule">
          {[
            ['color', 'Color'],
            ['original', 'Imagen original'],
          ].map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={(shape.fill || 'color') === v}
              disabled={locked}
              onClick={() => (shape.fill || 'color') !== v && onChange({ ...latest.current, fill: v })}
              className={`px-3 py-1.5 text-sm disabled:opacity-50 ${(shape.fill || 'color') === v ? 'bg-ink text-paper' : 'hover:bg-ink/5'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {original && <p className="mt-2 text-xs text-ink-soft">Útil cuando el OCR tomó parte de un dibujo por texto: dibuja el rectángulo sobre esa zona y elimina el texto que sobre.</p>}
      </div>

      {!original && (
        <div>
          <p className="text-sm font-medium">Color</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="color"
              value={color}
              disabled={locked}
              onChange={(e) => setColor(e.target.value.toLowerCase())}
              className="h-9 w-12 cursor-pointer rounded-[2px] border border-rule bg-paper p-0.5 disabled:opacity-50"
              aria-label="Color del rectángulo"
            />
            <span className="font-mono text-sm tabular-nums text-ink-soft">{color.toUpperCase()}</span>
            {eyedropper && (
              <Button variant="line" size="sm" icon={Pipette} disabled={locked} onClick={pick} title="Tomar un color de la pantalla">
                Cuentagotas
              </Button>
            )}
          </div>
          <p className="mt-2 text-xs text-ink-soft">Al dibujarlo se propone el color del fondo que lo rodea.</p>
        </div>
      )}

      <div>
        <p className="text-sm font-medium">Posición y tamaño (pt)</p>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {field('x', 'X')}
          {field('y', 'Y')}
          {field('w', 'Ancho')}
          {field('h', 'Alto')}
        </div>
        <p className="mt-2 text-xs text-ink-soft">También se mueve arrastrándolo o con las flechas, y se redimensiona con sus tiradores.</p>
      </div>

      <div className="flex gap-2 border-t border-rule pt-4">
        <Button variant="danger" icon={Trash2} disabled={locked} onClick={onDelete}>
          Eliminar rectángulo
        </Button>
      </div>
    </div>
  );
}
