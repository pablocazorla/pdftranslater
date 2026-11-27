import { useQuery } from '@tanstack/react-query';
import { getReport } from '../api/client.js';
import { fmtNum, ISSUE_LABEL } from '../lib/format.js';

export default function QaReport({ jobId, version, onGo, stale, busy, onVerify }) {
  const { data, isLoading } = useQuery({ queryKey: ['report', jobId, version], queryFn: () => getReport(jobId) });
  if (isLoading) return <p className="p-4 text-sm text-ink-soft">Cargando informe…</p>;
  const qa = data?.qa;
  if (!qa) return <p className="p-4 text-sm text-ink-soft">El informe se genera al terminar de maquetar el PDF.</p>;
  const s = qa.summary;
  const r = data.render?.summary || {};
  const groups = {};
  for (const i of qa.issues) (groups[i.type] ||= []).push(i);
  const facts = [
    ['Textos compuestos', fmtNum(r.units)],
    ['Caben sin cambios', fmtNum(r.ok)],
    ['Ajustados (letra o interlineado)', fmtNum(r.tight)],
    ['Reducidos al mínimo', fmtNum(r.shrunk)],
    ['Desbordes', fmtNum(r.overflow)],
    ['Arte modificado fuera del texto', `${(s.art_diff_ratio * 100).toFixed(2)} %`],
    ['Tamaño respecto al original', `${(s.size_ratio * 100).toFixed(0)} %`],
    // qpdf no existe en el navegador: la fila solo aparece si hay resultado
    ...(s.qpdf_ok === null || s.qpdf_ok === undefined ? [] : [['Validación del PDF', s.qpdf_ok ? 'correcta' : 'con errores']]),
  ];
  return (
    <div className="scroll-thin h-full space-y-6 overflow-y-auto p-4">
      {stale && (
        <div className="flex items-center justify-between gap-3 border-l-4 border-tight bg-[#fbefd2] px-3 py-2 text-sm text-[#6b4a00]">
          <span>Hubo cambios desde la última verificación completa. Las cifras de ajuste sí están al día.</span>
          <button type="button" disabled={busy} onClick={onVerify} className="shrink-0 font-medium underline underline-offset-2 disabled:opacity-50">
            Verificar ahora
          </button>
        </div>
      )}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 text-sm">
        {facts.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-ink-soft">{k}</dt>
            <dd className="text-right font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {!qa.issues.length && <p className="text-sm">No se encontraron problemas.</p>}
      {Object.entries(groups).map(([type, list]) => (
        <section key={type}>
          <h3 className="font-cond text-lg font-semibold">
            {ISSUE_LABEL[type] || type} <span className="font-sans text-sm font-normal text-ink-soft">({list.length})</span>
          </h3>
          {type === 'image_text' && <p className="mb-1 text-xs text-ink-soft">Texto dentro de ilustraciones: no se puede traducir automáticamente.</p>}
          <ul className="divide-y divide-rule border-y border-rule">
            {list.slice(0, 60).map((i, k) => (
              <li key={k}>
                <button type="button" onClick={() => onGo(i.page, i.unit)} className="w-full px-1 py-1.5 text-left text-sm hover:bg-sheet">
                  <span className="mr-2 text-ink-soft tabular-nums">p.{i.page ?? '–'}</span>
                  {i.text ? <span className="line-clamp-1 inline">{i.text}</span> : i.msg}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
