import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { fitUnit } from '../api/client.js';
import { FIT } from '../lib/format.js';
import { Dot } from './ui.jsx';

const FONTS_URL = `${import.meta.env.BASE_URL}engine/fonts/`;
// variante del mapa de fuentes → descriptores CSS
const VARIANTS = {
  regular: ['400', 'normal'],
  italic: ['400', 'italic'],
  semibold: ['600', 'normal'],
  semiboldItalic: ['600', 'italic'],
  bold: ['700', 'normal'],
  boldItalic: ['700', 'italic'],
};
const WEIGHT = { regular: 400, semibold: 600, bold: 700 };
const registered = new Map(); // familia CSS → true

const hash = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** Nombre legible de una familia a partir de su archivo: "PirataOne-Regular.ttf" → "Pirata One". */
export const familyName = (file) =>
  (file || '')
    .split('/')
    .pop()
    .replace(/\.(ttf|otf)$/i, '')
    .replace(/-[^-]*$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2'); // "EBGaramond" → "EB Garamond"

export const roleFamily = (map, role) => {
  const v = map?.roles?.[role];
  return v ? familyName(v.regular || Object.values(v)[0]) : role;
};

/** Registra en el navegador las fuentes de una familia del mapa y devuelve su nombre CSS. */
function cssFamily(map, role) {
  const variants = map?.roles?.[role];
  if (!variants) return 'inherit';
  const family = `pdftr-${role}-${hash(JSON.stringify(variants))}`;
  if (!registered.has(family)) {
    registered.set(family, true);
    for (const [key, file] of Object.entries(variants)) {
      if (!VARIANTS[key]) continue;
      const [weight, style] = VARIANTS[key];
      const url = FONTS_URL + file.split('/').map(encodeURIComponent).join('/');
      const face = new FontFace(family, `url("${url}")`, { weight, style });
      document.fonts.add(face);
      face.load().catch(() => {});
    }
  }
  return family;
}

/** Texto con su marcado (<b>, <i>, <br>, íconos) como elementos, para la muestra. */
function Sample({ markup }) {
  const parts = (markup || '').split(/(<\/?b>|<\/?i>|<br\s*\/?>|⟦a\d+⟧)/);
  let b = false;
  let i = false;
  const out = [];
  parts.forEach((p, k) => {
    if (p === '<b>') b = true;
    else if (p === '</b>') b = false;
    else if (p === '<i>') i = true;
    else if (p === '</i>') i = false;
    else if (/^<br/.test(p)) out.push(' ');
    else if (/^⟦a\d+⟧$/.test(p)) out.push(<span key={k}>◆</span>);
    else if (p)
      out.push(
        <span key={k} style={{ ...(b ? { fontWeight: 700 } : {}), ...(i ? { fontStyle: 'italic' } : {}) }}>
          {p.replace(/&lt;/g, '<').replace(/&gt;/g, '>')}
        </span>,
      );
  });
  return out;
}

function fitLabel(r) {
  if (!r) return null;
  if (r.status === 'skipped') return { color: FIT.ok.color, text: 'Sobre la curva' };
  const f = FIT[r.status] || FIT.ok;
  return { color: f.color, text: r.status === 'ok' ? 'Cabe' : `${f.label} (${Math.round(r.fontScale * 100)} %)` };
}

/**
 * Elegir la fuente de un texto viendo antes cómo queda: cada opción muestra el propio texto
 * escrito con esa fuente y si cabe en su caja.
 * @param {{jobId, unit, text, override, map, value, onChange, locked}} props
 *   text: traducción (con marcado) tal como está en el editor; override: ajustes actuales
 *   (tamaño, ancho…) para medir; value: rol elegido o '' (como el original).
 */
export default function FontPicker({ jobId, unit, text, override, map, value, onChange, locked }) {
  const [open, setOpen] = useState(false);
  const [fits, setFits] = useState({});
  const listRef = useRef(null);
  // la familia del original ya es la primera opción: no se repite
  const roles = Object.keys(map?.roles || {}).filter((r) => r !== unit.style.role || value === r);
  const options = [{ role: '', family: unit.style.role }, ...roles.map((r) => ({ role: r, family: r }))];
  useEffect(() => {
    if (open) listRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open]);
  const sample = text || unit.text || unit.source;
  const color = override?.color || unit.style.color;

  // medir cómo cabe el texto con cada fuente (en el motor, de una en una)
  const key = JSON.stringify([sample, override?.size, override?.width, override?.height]);
  useEffect(() => {
    if (!open || !map) return undefined;
    let alive = true;
    setFits({});
    (async () => {
      for (const o of options) {
        if (!alive) return;
        const ov = { ...(override || {}), role: o.role || undefined };
        delete ov.color;
        const r = await fitUnit(jobId, unit.id, { text: sample, override: ov }).catch(() => null);
        if (alive) setFits((f) => ({ ...f, [o.role]: r }));
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, map, key, jobId, unit.id]);

  const current = options.find((o) => o.role === (value || '')) || options[0];
  const baseWeight = unit.style.bold ? WEIGHT[unit.style.weight] || 700 : 400;
  const sampleStyle = (role) => ({
    fontFamily: `${cssFamily(map, role)}, var(--font-sans)`,
    fontWeight: baseWeight,
    fontStyle: unit.style.italic ? 'italic' : 'normal',
    color,
  });

  return (
    <div className="w-full">
      <button
        type="button"
        disabled={locked || !map}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`Fuente: ${roleFamily(map, current.family)}. Ver opciones`}
        className="flex w-full items-center justify-between gap-2 rounded-[3px] border border-rule bg-paper px-2.5 py-1.5 text-left text-xs hover:border-ink disabled:opacity-50"
      >
        <span>
          <span className="text-ink-soft">Fuente </span>
          <span className="font-medium">{roleFamily(map, current.family)}</span>
          {!value && <span className="text-ink-soft"> (como el original)</span>}
        </span>
        {open ? <ChevronUp className="size-3.5" aria-hidden /> : <ChevronDown className="size-3.5" aria-hidden />}
      </button>
      {open && map && (
        <ul ref={listRef} className="mt-1 divide-y divide-rule rounded-[3px] border border-rule bg-paper" role="listbox" aria-label="Fuentes">
          {options.map((o) => {
            const sel = o.role === (value || '');
            const f = fitLabel(fits[o.role]);
            return (
              <li key={o.role || 'original'}>
                <button
                  type="button"
                  role="option"
                  aria-selected={sel}
                  onClick={() => {
                    if (!sel) onChange(o.role || null);
                    setOpen(false);
                  }}
                  className={`block w-full px-2.5 py-2 text-left hover:bg-sheet ${sel ? 'bg-sheet' : ''}`}
                >
                  <span className="flex items-center gap-2 text-xs text-ink-soft">
                    {sel ? <Check className="size-3.5 text-ink" aria-hidden /> : <span className="size-3.5" />}
                    <span className="font-medium text-ink">{roleFamily(map, o.family)}</span>
                    {!o.role && <span>como el original</span>}
                    <span className="ml-auto flex items-center gap-1.5">
                      {f ? (
                        <>
                          <Dot color={f.color} />
                          {f.text}
                        </>
                      ) : (
                        'Midiendo…'
                      )}
                    </span>
                  </span>
                  <span className="mt-1 line-clamp-2 block pl-5.5 text-[17px] leading-snug" style={sampleStyle(o.family)}>
                    <Sample markup={sample} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
