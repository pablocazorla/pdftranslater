import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ClipboardCopy, Download, Upload } from 'lucide-react';
import { applyExchange, downloadExchange, getExchange } from '../api/client.js';
import { fmtNum } from '../lib/format.js';
import { Alert, Button, inputCls } from './ui.jsx';

/** Copia al portapapeles (con alternativa para navegadores sin API de portapapeles). */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function CopyButton({ text, label, variant = 'primary', icon = ClipboardCopy }) {
  const [state, setState] = useState('idle');
  return (
    <Button
      size="sm"
      variant={variant}
      icon={state === 'ok' ? Check : icon}
      onClick={async () => {
        setState((await copyText(text)) ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 2200);
      }}
    >
      {state === 'ok' ? 'Copiado' : state === 'fail' ? 'No se pudo copiar' : label}
    </Button>
  );
}

const PART_OPTIONS = [1, 2, 3, 4, 6, 8, 12];

export default function ExchangePanel({ jobId, locked, onApplied, onGo }) {
  const qc = useQueryClient();
  const [parts, setParts] = useState('auto');
  const [onlyPending, setOnlyPending] = useState(false);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [report, setReport] = useState(null);
  const reportRef = useRef(null);
  useEffect(() => {
    if (report) reportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [report]);
  const { data: ex, isLoading } = useQuery({
    queryKey: ['exchange', jobId, parts, onlyPending],
    queryFn: () => getExchange(jobId, { parts: parts === 'auto' ? 'auto' : Number(parts), onlyPending }),
  });

  const apply = async () => {
    setBusy(true);
    setErr('');
    setReport(null);
    try {
      const r = await applyExchange(jobId, pasted);
      setReport(r);
      if (r.applied) setPasted('');
      qc.invalidateQueries({ queryKey: ['exchange', jobId] });
      onApplied();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const issues = report ? [...report.errors.map((x) => ({ ...x, kind: 'error' })), ...report.warnings.map((x) => ({ ...x, kind: 'warn' }))] : [];

  return (
    <div className="scroll-thin h-full space-y-6 overflow-y-auto p-4 text-sm">
      {ex && (
        <div>
          <p>
            <span className="font-medium tabular-nums">
              {fmtNum(ex.translated)} de {fmtNum(ex.total)}
            </span>{' '}
            textos traducidos
          </p>
          <div className="mt-1.5 h-1 w-full bg-rule" aria-hidden>
            <div className="h-full bg-good" style={{ width: `${ex.total ? (100 * ex.translated) / ex.total : 0}%` }} />
          </div>
        </div>
      )}

      <section className="space-y-3">
        <h3 className="font-cond text-xl font-semibold">1. Copia los textos para tu IA</h3>
        <p className="text-ink-soft">
          Pega el mensaje en Claude, ChatGPT, Gemini u otra IA. Incluye las instrucciones y un JSON compacto con los textos del PDF ({'{"4.1":"texto en inglés", …}'}; «4.1» es
          página 4, texto 1). La IA devuelve las mismas claves con la traducción, sin repetir el inglés.
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-2">
            Partes
            <select
              className={`${inputCls} h-8 w-40 py-0`}
              value={parts}
              onChange={(e) => setParts(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}
              aria-label="Número de partes"
            >
              <option value="auto">Automático{ex ? ` (${ex.autoParts})` : ''}</option>
              {PART_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" className="size-3.5 accent-[#c4122f]" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
            Solo los pendientes
          </label>
        </div>
        <p className="text-xs text-ink-soft">
          En automático, cada parte se calcula para que la respuesta de la IA quepa con holgura en una sola respuesta (unos {fmtNum(Math.round((ex?.safeResponseChars || 36000) / 1000))} mil
          caracteres). Si aun así se corta, pega lo que llegó: se aprovechan las traducciones completas y luego puedes pedir solo las pendientes.
        </p>
        {isLoading && <p className="text-ink-soft">Preparando…</p>}
        {ex && ex.exported === 0 && <p>No hay textos {onlyPending ? 'pendientes' : ''} para exportar.</p>}
        {ex?.exported > 0 && (
          <ul className="divide-y divide-rule border-y border-rule">
            {ex.parts.map((p) => (
              <li key={p.index} className="space-y-2 py-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{ex.parts.length > 1 ? `Parte ${p.index} de ${ex.parts.length}` : 'Mensaje completo'}</span>
                  <span className="text-right text-xs text-ink-soft tabular-nums">
                    {ex.parts.length > 1 && `págs. ${p.pages[0]}–${p.pages[1]}, `}
                    {fmtNum(p.count)} textos
                    <br />
                    envío {fmtNum(Math.round((p.prompt.length + p.chars) / 1000))} mil car., respuesta ≈{fmtNum(Math.round(p.estimatedResponse / 1000))} mil
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <CopyButton text={`${p.prompt}\n\n${p.json}`} label="Copiar instrucciones + JSON" variant="proof" />
                  <CopyButton text={p.json} label="Solo JSON" variant="line" />
                  <CopyButton text={p.prompt} label="Solo instrucciones" variant="ghost" />
                </div>
              </li>
            ))}
          </ul>
        )}
        {ex?.exported > 0 && (
          <button
            type="button"
            onClick={() => downloadExchange(jobId, { onlyPending }).catch((e) => setErr(e.message))}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-soft underline underline-offset-2 hover:text-ink"
          >
            <Download className="size-3.5" aria-hidden />
            Descargar el JSON completo como archivo
          </button>
        )}
      </section>

      <section className="space-y-3">
        <h3 className="font-cond text-xl font-semibold">2. Pega la respuesta de la IA</h3>
        <p className="text-ink-soft">
          Pega la respuesta tal cual, aunque traiga texto o un bloque de código alrededor. Si dividiste en partes, pega cada respuesta y aplícala por separado. También se acepta el formato
          anterior ({'{"texts":[…]}'}).
        </p>
        <textarea
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          rows={8}
          placeholder={'{"2.6":"Objetivo del juego","2.7":"…"}'}
          aria-label="JSON traducido"
          className={`${inputCls} font-mono text-xs leading-snug`}
          spellCheck={false}
        />
        <Button variant="proof" icon={Upload} busy={busy} disabled={!pasted.trim() || locked} onClick={apply}>
          Aplicar traducciones y maquetar
        </Button>
        {err && <Alert>{err}</Alert>}
        {report && (
          <div ref={reportRef} className="space-y-2" aria-live="polite">
            {report.truncated && (
              <Alert tone="warn">
                La respuesta venía cortada: se aprovecharon las {fmtNum(report.applied)} traducciones completas. Faltan {fmtNum(report.pending)}; marca «Solo los pendientes» arriba
                y copia de nuevo para pedírselas a la IA.
                {!onlyPending && report.pending > 0 && (
                  <button type="button" className="ml-1 font-medium underline underline-offset-2" onClick={() => setOnlyPending(true)}>
                    Marcar ahora
                  </button>
                )}
              </Alert>
            )}
            <Alert tone={report.errors.length ? 'error' : 'warn'}>
              {report.applied
                ? `Se aplicaron ${fmtNum(report.applied)} traducciones; el PDF se está maquetando de nuevo. Llevas ${fmtNum(report.translated)} de ${fmtNum(report.total)}.`
                : 'No había traducciones nuevas que aplicar.'}
              {report.empty > 0 && ` ${fmtNum(report.empty)} textos vinieron sin traducir.`}
              {report.unchanged > 0 && ` ${fmtNum(report.unchanged)} ya estaban igual.`}
              {report.unknown.length > 0 && ` Se ignoraron ${report.unknown.length} claves que no existen en este PDF (${report.unknown.slice(0, 5).join(', ')}${report.unknown.length > 5 ? '…' : ''}).`}
              {report.errors.length > 0 && ` ${report.errors.length} traducciones tienen problemas (revísalas abajo).`}
            </Alert>
            {issues.length > 0 && (
              <ul className="divide-y divide-rule border-y border-rule">
                {issues.slice(0, 80).map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => onGo(x.page, x.id)} className="w-full px-1 py-1.5 text-left hover:bg-sheet">
                      <span className={`mr-2 tabular-nums ${x.kind === 'error' ? 'text-proof' : 'text-ink-soft'}`}>{x.key}</span>
                      <span className="text-xs">{x.msgs.join('; ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
