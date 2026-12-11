import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardCopy, Copy, Languages, Move, Palette, RotateCcw, SkipForward, Trash2, Undo2 } from 'lucide-react';
import { duplicateUnit, fitUnit, getFontMap, patchUnit } from '../api/client.js';
import { FIT, KEEP_REASON, UNIT_STATUS } from '../lib/format.js';
import FontPicker from './FontPicker.jsx';
import { Alert, Button, Dot, inputCls } from './ui.jsx';

const visible = (t) => (t || '').replace(/<br\s*\/?>/g, '\n');
const stored = (t) => t.replace(/\n/g, '<br>');
const plainLen = (t) => (t || '').replace(/<[^>]+>|⟦a\d+⟧/g, '').length;
const markersOf = (t) => (t || '').match(/⟦a\d+⟧/g) || [];
/** Texto original legible: íconos como ◆ y sin etiquetas (el carácter real del ícono confunde). */
const readable = (src) =>
  (src || '')
    .replace(/⟦a\d+⟧/g, '◆')
    .replace(/<br\s*\/?>/g, ' / ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
const numbersOf = (t) => (t || '').replace(/⟦a\d+⟧/g, ' ').replace(/<[^>]+>/g, ' ').match(/\d+/g) || [];
const fmtPt = (n) => new Intl.NumberFormat('es', { maximumFractionDigits: 1 }).format(n);

/** Un texto está pendiente si se traduce, aún no tiene traducción y no se eliminó. */
export const isPending = (u) => u.translate && !u.text && !u.deleted;

/** Combina cambios en los ajustes del texto (null borra el ajuste). */
function mergeOverride(current, changes) {
  const o = { ...(current || {}) };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || v === '') delete o[k];
    else o[k] = v;
  }
  return Object.keys(o).length ? o : null;
}

/** Medición en vivo: cómo cabría el texto en su caja (se pide al motor con retardo). */
function useLiveFit(jobId, unitId, text, size, width, height, role, enabled) {
  const [fit, setFit] = useState(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!enabled || !text.trim()) {
      setFit(null);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const override = mergeOverride(null, { size: size ? Number(size) : null, width: width ? Number(width) : null, height: height ? Number(height) : null, role });
        const r = await fitUnit(jobId, unitId, { text: stored(text), override: override || undefined });
        if (alive) setFit(r);
      } catch {
        if (alive) setFit(null);
      } finally {
        if (alive) setLoading(false);
      }
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [jobId, unitId, text, size, width, height, role, enabled]);
  return { fit, loading };
}

/** Color y familia tipográfica del texto en el PDF traducido. Se aplican al momento.
 *  `preview`: texto y ajustes del editor (aún sin guardar) para la muestra de fuentes. */
function StyleRow({ jobId, unit, locked, onPatch, preview }) {
  const { data: map } = useQuery({ queryKey: ['fontmap'], queryFn: getFontMap });
  const original = (unit.style.color || '#000000').toLowerCase();
  const saved = (unit.override?.color || original).toLowerCase();
  const [color, setColor] = useState(saved);
  useEffect(() => setColor(saved), [saved, unit.id]);
  const apply = (changes) => onPatch({ override: mergeOverride(unit.override, changes) });
  // el selector de color avisa con cada movimiento: se guarda cuando se detiene
  useEffect(() => {
    if (color === saved) return undefined;
    const t = setTimeout(() => apply({ color: color === original ? null : color.toUpperCase() }), 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-3 text-xs">
      <Palette className="size-4 text-ink-soft" aria-hidden />
      <span className="text-ink-soft">Estilo</span>
      <label className="flex items-center gap-1.5" title="Color del texto">
        <input
          type="color"
          value={color}
          disabled={locked}
          onChange={(e) => setColor(e.target.value.toLowerCase())}
          className="h-7 w-9 cursor-pointer rounded-[2px] border border-rule bg-paper p-0.5 disabled:opacity-50"
          aria-label="Color del texto"
        />
        <span className="font-mono tabular-nums text-ink-soft">{color.toUpperCase()}</span>
      </label>
      {unit.override?.color && (
        <button type="button" disabled={locked} onClick={() => apply({ color: null })} className="font-medium text-proof underline underline-offset-2 disabled:opacity-50">
          Color original
        </button>
      )}
      <FontPicker
        jobId={jobId}
        unit={unit}
        map={map}
        text={preview.text}
        override={{ ...mergeOverride(unit.override, preview.override), color: color.toUpperCase() }}
        value={unit.override?.role || ''}
        locked={locked}
        onChange={(role) => apply({ role })}
      />
    </div>
  );
}

function FitLine({ fit, loading, size }) {
  if (!fit) return loading ? <p className="text-xs text-ink-soft">Midiendo…</p> : null;
  const info = FIT[fit.status] || FIT.ok;
  let msg;
  if (fit.status === 'ok') msg = `Cabe en su caja${fit.lines > 1 ? ` (${fit.lines} líneas)` : ''}, a ${fmtPt(fit.size)} pt.`;
  else if (fit.status === 'tight') msg = `Cabe ajustando la letra al ${Math.round(fit.fontScale * 100)} % (${fmtPt(fit.size)} pt).`;
  else if (fit.status === 'skipped') msg = 'Este texto se coloca sobre una curva; se ajusta solo.';
  else msg = `No cabe bien: la letra baja al ${Math.round(fit.fontScale * 100)} %. Acórtalo a unos ${fit.targetChars} caracteres${size ? '' : ' o reduce el tamaño'}.`;
  return (
    <p className="flex items-start gap-2 text-xs" aria-live="polite">
      <span className="pt-1">
        <Dot color={info.color} />
      </span>
      <span className={fit.status === 'shrunk' || fit.status === 'overflow' ? 'text-[#7d0b1e]' : 'text-ink-soft'}>
        {msg}
        {loading ? ' …' : ''}
      </span>
    </p>
  );
}

function UnitEditor({ jobId, unit, pageCount, locked, onChanged, onNext, onMove, onResetMove, onOpen }) {
  const [text, setText] = useState(visible(unit.text));
  const [size, setSize] = useState(unit.override?.size || '');
  const [width, setWidth] = useState(unit.override?.width || '');
  const [height, setHeight] = useState(unit.override?.height || '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    setText(visible(unit.text));
    setSize(unit.override?.size || '');
    setWidth(unit.override?.width || '');
    setHeight(unit.override?.height || '');
    setErr('');
  }, [unit.id, unit.text, unit.override?.size, unit.override?.width, unit.override?.height]);
  useEffect(() => {
    ref.current?.focus();
  }, [unit.id]);

  const dirty =
    stored(text) !== (unit.text || '') ||
    String(size || '') !== String(unit.override?.size || '') ||
    String(width || '') !== String(unit.override?.width || '') ||
    String(height || '') !== String(unit.override?.height || '');
  const { fit, loading } = useLiveFit(jobId, unit.id, text, size, width, height, unit.override?.role, unit.translate && !unit.deleted && unit.kind !== 'path');
  // tamaño que se aplica en automático: el de la medición en vivo o, si no hay, el del
  // último maquetado (o el original, si aún no se maquetó)
  const autoSize = (() => {
    if (fit?.size) return fit.size;
    const base = unit.style.size;
    return unit.fit?.fontScale ? base * unit.fit.fontScale : base;
  })();
  const boxWidth = Math.round((unit.bbox[2] - unit.bbox[0]) * 2) / 2;
  const boxHeight = Math.round((unit.bbox[3] - unit.bbox[1]) * 2) / 2;
  const srcMarkers = markersOf(unit.source);
  const missing = srcMarkers.filter((m) => !text.includes(m));
  const tNums = numbersOf(stored(text));
  const srcNums = numbersOf(unit.source).filter((n) => !tNums.includes(n));

  const patch = async (body) => {
    setSaving(true);
    setErr('');
    try {
      await patchUnit(jobId, unit.id, body);
      onChanged();
      return true;
    } catch (e) {
      setErr(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const save = async (andNext = false) => {
    if (!dirty) {
      if (andNext) onNext(unit.id);
      return;
    }
    // se conserva el resto de ajustes (posición, color, fuente) al cambiar tamaño, ancho o alto
    const ok = await patch({
      ...(stored(text) !== (unit.text || '') ? { text: stored(text) } : {}),
      override: mergeOverride(unit.override, { size: size ? Number(size) : null, width: width ? Number(width) : null, height: height ? Number(height) : null }),
    });
    if (ok && andNext) onNext(unit.id);
  };

  // Duplicar: la copia aparece algo desplazada y queda seleccionada para moverla
  const duplicate = async () => {
    setSaving(true);
    setErr('');
    try {
      const copy = await duplicateUnit(jobId, unit.id);
      onChanged();
      if (copy) onOpen(copy.page, copy.id);
    } catch (e) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };
  const [pageTo, setPageTo] = useState(String(unit.page));
  useEffect(() => setPageTo(String(unit.page)), [unit.id, unit.page]);
  const moveToPage = async () => {
    const n = Number(pageTo);
    if (!Number.isInteger(n) || n === unit.page) return;
    if (await patch({ page: n })) onOpen(n, unit.id);
  };

  /** Inserta texto en la posición del cursor. */
  const insert = (s) => {
    const el = ref.current;
    const a = el?.selectionStart ?? text.length;
    const b = el?.selectionEnd ?? text.length;
    const next = text.slice(0, a) + s + text.slice(b);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + s.length, a + s.length);
    });
  };
  /** Envuelve la selección con una etiqueta (<b> o <i>). */
  const wrap = (tag) => {
    const el = ref.current;
    const a = el?.selectionStart ?? 0;
    const b = el?.selectionEnd ?? 0;
    const next = `${text.slice(0, a)}<${tag}>${text.slice(a, b)}</${tag}>${text.slice(b)}`;
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + tag.length + 2, b + tag.length + 2);
    });
  };

  return (
    <div className="space-y-3 border-t border-rule bg-sheet p-4">
      <div>
        <p className="mb-1 text-xs text-ink-soft">
          {unit.clone ? 'Copia de este texto original' : 'Original'}
          {unit.ocr ? ` · leído con OCR (confianza ${Math.round(unit.ocr.conf)} %)` : ''}
        </p>
        <p className="text-sm leading-snug text-ink select-text">{readable(unit.source)}</p>
        {unit.ocr?.missed && (
          <p className="mt-2 text-xs text-proof">
            Puede que el OCR no haya leído todo el texto de esta caja: compáralo con la página original y completa la traducción si falta algo.
          </p>
        )}
      </div>
      {unit.deleted ? (
        <div className="space-y-2">
          <p className="text-sm">Este texto se eliminó: no aparece en el PDF traducido.</p>
          <Button size="sm" variant="line" icon={Undo2} disabled={locked || saving} onClick={() => patch({ delete: false })}>
            Restaurar texto
          </Button>
        </div>
      ) : unit.translate ? (
        <>
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft">
              <span>Traducción</span>
              <span className="tabular-nums">
                {plainLen(stored(text))} / {plainLen(unit.source)} caracteres (original)
              </span>
            </div>
            <div className="mb-1 flex flex-wrap gap-1">
              <button type="button" onClick={() => wrap('b')} className="rounded-[2px] border border-rule px-2 py-0.5 text-xs font-bold hover:border-ink" title="Negrita: envuelve la selección">
                N
              </button>
              <button type="button" onClick={() => wrap('i')} className="rounded-[2px] border border-rule px-2 py-0.5 text-xs italic hover:border-ink" title="Cursiva: envuelve la selección">
                C
              </button>
              {srcMarkers.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => insert(` ${m} `)}
                  className={`rounded-[2px] border px-2 py-0.5 text-xs ${missing.includes(m) ? 'border-proof text-proof' : 'border-rule text-ink-soft'} hover:border-ink`}
                  title="Insertar el ícono en la posición del cursor"
                >
                  + ícono {m.slice(1, -1)}
                </button>
              ))}
              <button type="button" onClick={() => setText(visible(unit.source))} className="ml-auto inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-xs text-ink-soft hover:text-ink" title="Copiar el texto original para editarlo">
                <ClipboardCopy className="size-3.5" aria-hidden />
                Copiar original
              </button>
            </div>
            <textarea
              ref={ref}
              value={text}
              placeholder="Escribe aquí la traducción…"
              aria-label="Traducción"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  save(true);
                }
              }}
              rows={Math.min(12, Math.max(3, Math.ceil(Math.max(text.length, unit.plain.length) / 46)))}
              className={`${inputCls} font-sans text-[15px] leading-snug`}
            />
          </div>
          <FitLine fit={fit} loading={loading} size={size} />
          {(missing.length > 0 || srcNums.length > 0) && text.trim() && (
            <ul className="space-y-0.5 text-xs text-[#6b4a00]">
              {missing.length > 0 && <li>Falta {missing.length === 1 ? 'el ícono' : 'los íconos'} {missing.join(' ')}: si no lo pones, se dibuja en su sitio original.</li>}
              {srcNums.length > 0 && <li>El original tiene {srcNums.length === 1 ? 'el número' : 'los números'} {[...new Set(srcNums)].join(', ')} y no aparece{srcNums.length === 1 ? '' : 'n'} en tu traducción.</li>}
            </ul>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-ink-soft">
              Tamaño (pt){!size && <span className="ml-1 text-ink-soft/80">· auto</span>}
              <input
                type="number"
                min="3"
                max="99"
                step="0.5"
                value={size}
                placeholder={autoSize ? fmtPt(autoSize) : 'auto'}
                title={`Vacío: tamaño automático${autoSize ? `, ahora ${fmtPt(autoSize)} pt` : ''} (el original es de ${fmtPt(unit.style.size)} pt). Escribe un número para fijarlo.`}
                onChange={(e) => setSize(e.target.value)}
                className={`${inputCls} mt-1 block h-9 w-24 py-0`}
              />
            </label>
            {unit.kind !== 'path' && (
              <label className="text-xs text-ink-soft">
                Ancho (pt)
                <input
                  type="number"
                  min="5"
                  max="2000"
                  step="1"
                  value={width}
                  placeholder={String(boxWidth)}
                  title={`Vacío: el ancho de la caja original (${boxWidth} pt), que puede crecer hacia el espacio libre. También puedes arrastrar el borde de la caja en la página traducida.`}
                  onChange={(e) => setWidth(e.target.value)}
                  className={`${inputCls} mt-1 block h-9 w-24 py-0`}
                />
              </label>
            )}
            {unit.kind !== 'path' && (
              <label className="text-xs text-ink-soft">
                Alto (pt)
                <input
                  type="number"
                  min="3"
                  max="2000"
                  step="1"
                  value={height}
                  placeholder={String(boxHeight)}
                  title={`Vacío: el alto de la caja original (${boxHeight} pt), que puede crecer hacia el espacio libre. Con un alto fijo, si el texto no cabe se reduce la letra. También puedes arrastrar el borde inferior de la caja en la página traducida.`}
                  onChange={(e) => setHeight(e.target.value)}
                  className={`${inputCls} mt-1 block h-9 w-24 py-0`}
                />
              </label>
            )}
            <Button size="sm" onClick={() => save(false)} busy={saving} disabled={!dirty || locked}>
              Guardar
            </Button>
            <Button size="sm" variant="proof" icon={SkipForward} onClick={() => save(true)} disabled={saving || locked} title="Guardar y pasar al siguiente texto pendiente (Ctrl+Enter)">
              Guardar y siguiente
            </Button>
            {unit.previous && (
              <Button size="sm" variant="ghost" icon={Undo2} disabled={locked || saving} onClick={() => patch({ restore: true })}>
                Deshacer
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-rule pt-3 text-xs">
            <Move className="size-4 text-ink-soft" aria-hidden />
            <span className="text-ink-soft">Posición</span>
            {[
              [ArrowLeft, -1, 0, 'Mover 1 pt a la izquierda'],
              [ArrowRight, 1, 0, 'Mover 1 pt a la derecha'],
              [ArrowUp, 0, -1, 'Mover 1 pt hacia arriba'],
              [ArrowDown, 0, 1, 'Mover 1 pt hacia abajo'],
            ].map(([Icon, x, y, label]) => (
              <button
                key={label}
                type="button"
                disabled={locked}
                onClick={(e) => onMove(unit.id, x * (e.shiftKey ? 10 : 1), y * (e.shiftKey ? 10 : 1))}
                className="rounded-[2px] border border-rule p-1 text-ink-soft hover:border-ink hover:text-ink disabled:opacity-50"
                aria-label={label}
                title={`${label} (Mayús: 10 pt)`}
              >
                <Icon className="size-3.5" aria-hidden />
              </button>
            ))}
            <span className="tabular-nums text-ink-soft">
              {unit.override?.dx || unit.override?.dy ? `${fmtPt(unit.override?.dx || 0)}, ${fmtPt(unit.override?.dy || 0)} pt` : 'original'}
            </span>
            {Boolean(unit.override?.dx || unit.override?.dy) && (
              <button type="button" disabled={locked} onClick={() => onResetMove(unit.id)} className="font-medium text-proof underline underline-offset-2 disabled:opacity-50">
                Restablecer
              </button>
            )}
          </div>
          <StyleRow
            jobId={jobId}
            unit={unit}
            locked={locked}
            onPatch={patch}
            preview={{ text: stored(text), override: { size: size ? Number(size) : null, width: width ? Number(width) : null, height: height ? Number(height) : null } }}
          />
          <p className="text-xs text-ink-soft">También puedes arrastrar la caja seleccionada sobre la página traducida, o moverla con las flechas del teclado. Ctrl+Enter guarda y pasa al siguiente pendiente. Al guardar, la página se vuelve a maquetar sola con el tamaño adecuado.</p>
          {unit.clone && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-ink-soft">
                Página de la copia
                <input
                  type="number"
                  min="1"
                  max={pageCount}
                  step="1"
                  value={pageTo}
                  disabled={locked}
                  onChange={(e) => setPageTo(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && moveToPage()}
                  className={`${inputCls} mt-1 block h-9 w-20 py-0`}
                />
              </label>
              <Button size="sm" variant="line" disabled={locked || saving || Number(pageTo) === unit.page} onClick={moveToPage}>
                Llevar a esa página
              </Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2 border-t border-rule pt-3">
            {unit.kind !== 'path' && (
              <Button size="sm" variant="line" icon={Copy} disabled={locked || saving} onClick={duplicate} title="Crea una copia de este texto, con su traducción y ajustes, para ponerla en otro lugar">
                Duplicar
              </Button>
            )}
            {!unit.clone && (
              <Button size="sm" variant="ghost" icon={RotateCcw} disabled={locked || saving} onClick={() => patch({ keep: true })}>
                Dejar en inglés
              </Button>
            )}
            <Button size="sm" variant="danger" icon={Trash2} disabled={locked || saving} onClick={() => patch({ delete: true })}>
              {unit.clone ? 'Eliminar copia' : 'Eliminar texto'}
            </Button>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <p className="text-sm">
            Este texto se mantiene como en el original{unit.reasonKeep ? ` (${KEEP_REASON[unit.reasonKeep] || unit.reasonKeep})` : ''}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="line" icon={Languages} disabled={locked || saving} onClick={() => patch({ keep: false })}>
              Traducir este texto
            </Button>
            <Button size="sm" variant="danger" icon={Trash2} disabled={locked || saving} onClick={() => patch({ delete: true })}>
              Eliminar texto
            </Button>
          </div>
        </div>
      )}
      {unit.notes?.length > 0 && (
        <ul className="space-y-1 text-xs text-[#6b4a00]">
          {unit.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}
      {err && <Alert>{err}</Alert>}
    </div>
  );
}

export default function UnitPanel({ jobId, units, allUnits, pageCount, selected, onSelect, locked, onChanged, onNext, onMove, onResetMove, onOpen }) {
  const listRef = useRef(null);
  const [onlyPending, setOnlyPending] = useState(false);
  useEffect(() => {
    if (!selected) return;
    listRef.current?.querySelector(`[data-unit="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const totals = useMemo(() => {
    const tr = (allUnits || units).filter((u) => u.translate && !u.clone); // las copias no cuentan
    return { total: tr.length, done: tr.filter((u) => !isPending(u)).length };
  }, [allUnits, units]);
  const tr = units.filter((u) => u.translate && (!onlyPending || isPending(u) || u.id === selected));
  const kept = units.filter((u) => !u.translate);
  const pct = totals.total ? Math.round((100 * totals.done) / totals.total) : 100;

  const row = (u) => {
    const fit = FIT[u.fit?.status];
    const sel = selected === u.id;
    const pending = isPending(u);
    return (
      <li key={u.id} data-unit={u.id} className={sel ? 'bg-sheet' : ''}>
        <button
          type="button"
          onClick={() => onSelect(sel ? null : u.id)}
          aria-expanded={sel}
          className={`flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-sheet ${sel ? 'shadow-[inset_3px_0_0_var(--color-proof)]' : ''}`}
        >
          <span className="pt-1.5">
            {u.deleted ? (
              <Trash2 className="size-3 text-proof" aria-label="Eliminado" />
            ) : pending ? (
              <span title="Pendiente" className="inline-block size-2.5 rounded-full border-2 border-ink-soft" />
            ) : (
              <Dot color={u.translate ? (u.status === 'needs_review' ? 'var(--color-tight)' : fit?.color || 'var(--color-rule)') : 'var(--color-rule)'} title={fit?.label} />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`line-clamp-2 text-sm leading-snug ${u.deleted ? 'text-ink-soft line-through' : u.translate && !pending ? '' : 'text-ink-soft'}`}>
              {u.text && u.translate ? readable(u.text) : readable(u.source)}
            </span>
            <span className="mt-0.5 block text-xs text-ink-soft">
              {u.deleted
                ? UNIT_STATUS.deleted
                : u.clone
                ? 'Copia'
                : u.translate
                ? pending
                  ? 'Pendiente de traducir'
                  : [UNIT_STATUS[u.status] || 'Traducido', fit && u.fit.status !== 'ok' ? `${fit.label} (${Math.round(u.fit.fontScale * 100)} %)` : null].filter(Boolean).join(', ')
                : KEEP_REASON[u.reasonKeep] || 'sin traducir'}
            </span>
          </span>
        </button>
        {sel && (
          <UnitEditor
            jobId={jobId}
            unit={u}
            pageCount={pageCount}
            locked={locked}
            onChanged={onChanged}
            onNext={onNext}
            onMove={onMove}
            onResetMove={onResetMove}
            onOpen={onOpen || ((_, uid) => onSelect(uid))}
          />
        )}
      </li>
    );
  };
  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-rule px-4 py-3">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span>
            <span className="font-medium tabular-nums">
              {totals.done} de {totals.total}
            </span>{' '}
            textos traducidos
          </span>
          <label className="flex items-center gap-1.5 text-xs text-ink-soft">
            <input type="checkbox" className="size-3.5 accent-[#c4122f]" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
            Solo pendientes
          </label>
        </div>
        <div className="h-1 w-full bg-rule" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Textos traducidos">
          <div className="h-full bg-good transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        {totals.done < totals.total && (
          <button type="button" onClick={() => onNext(null)} className="text-xs font-medium text-proof underline underline-offset-2">
            Ir al siguiente pendiente
          </button>
        )}
      </div>
      <div ref={listRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {!units.length && <p className="p-4 text-sm text-ink-soft">Esta página no tiene textos.</p>}
        {units.length > 0 && !tr.length && onlyPending && <p className="p-4 text-sm text-ink-soft">No quedan textos pendientes en esta página.</p>}
        <ul className="divide-y divide-rule">{tr.map(row)}</ul>
        {kept.length > 0 && !onlyPending && (
          <details className="border-t border-rule">
            <summary className="cursor-pointer px-4 py-2.5 text-sm text-ink-soft hover:bg-sheet">{kept.length} textos que se mantienen (números, símbolos)</summary>
            <ul className="divide-y divide-rule">{kept.map(row)}</ul>
          </details>
        )}
      </div>
    </div>
  );
}
