import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Trash2 } from 'lucide-react';
import { createJob, deleteJob, listJobs, MAX_UPLOAD_MB, storageEstimate, useEngineState } from '../api/client.js';
import { Alert, Button, Dot } from '../components/ui.jsx';
import { ACTIVE, fmtBytes, fmtDate, STATUS_LABEL } from '../lib/format.js';

function Dropzone({ file, setFile, maxMb, disabled }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const [err, setErr] = useState('');
  const take = (f) => {
    setErr('');
    if (!f) return;
    if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) return setErr('El archivo tiene que ser un PDF.');
    if (f.size > maxMb * 1024 * 1024) return setErr(`El archivo pesa ${fmtBytes(f.size)}; el máximo es ${maxMb} MB.`);
    setFile(f);
  };
  return (
    <div className="mx-auto w-full max-w-[420px] [--crop-color:var(--color-proof)]">
      <div
        role="button"
        tabIndex={0}
        aria-label="Elegir PDF para traducir"
        aria-disabled={disabled}
        onClick={() => !disabled && input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !disabled && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) take(e.dataTransfer.files?.[0]);
        }}
        className={`crop flex aspect-[595/794] cursor-pointer flex-col justify-between bg-sheet p-8 shadow-[0_1px_0_#c3ccd6,0_18px_40px_-24px_rgba(27,36,64,.45)] transition-colors ${
          over ? 'bg-[#fff5f6] outline-2 outline-dashed outline-proof' : ''
        }`}
      >
        <div className="space-y-2" aria-hidden>
          {[92, 100, 84, 96, 58].map((w, i) => (
            <div key={i} className="h-2 rounded-full bg-rule/60" style={{ width: `${w}%` }} />
          ))}
        </div>
        <div className="text-center">
          {file ? (
            <>
              <p className="font-cond text-2xl font-semibold break-all text-ink">{file.name}</p>
              <p className="mt-1 text-sm text-ink-soft">{fmtBytes(file.size)}. Haz clic para cambiarlo.</p>
            </>
          ) : (
            <>
              <FileUp className="mx-auto size-9 text-proof" aria-hidden />
              <p className="mt-3 font-cond text-2xl font-semibold">Suelta aquí el reglamento en PDF</p>
              <p className="mt-1 text-sm text-ink-soft">o haz clic para elegirlo (hasta {maxMb} MB)</p>
            </>
          )}
        </div>
        <div className="space-y-2" aria-hidden>
          <div className="grid grid-cols-3 gap-2">
            <div className="aspect-square rounded-sm bg-rule/40" />
            <div className="aspect-square rounded-sm bg-rule/40" />
            <div className="aspect-square rounded-sm bg-rule/40" />
          </div>
          {[100, 70].map((w, i) => (
            <div key={i} className="h-2 rounded-full bg-rule/60" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
      <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => take(e.target.files?.[0])} />
      {err && (
        <div className="mt-6">
          <Alert>{err}</Alert>
        </div>
      )}
    </div>
  );
}

function RecentJobs() {
  const qc = useQueryClient();
  const { data: jobs = [] } = useQuery({ queryKey: ['jobs'], queryFn: listJobs, refetchInterval: 5000 });
  const { data: storage } = useQuery({ queryKey: ['storage', jobs.length], queryFn: storageEstimate });
  const navigate = useNavigate();
  if (!jobs.length) return null;
  const remove = async (e, id) => {
    e.stopPropagation();
    if (!window.confirm('¿Borrar este trabajo y sus archivos?')) return;
    await deleteJob(id);
    qc.invalidateQueries({ queryKey: ['jobs'] });
  };
  const color = (s) => (s === 'done' ? 'var(--color-good)' : s === 'failed' ? 'var(--color-proof)' : ACTIVE.includes(s) ? 'var(--color-tight)' : 'var(--color-ink-soft)');
  return (
    <section className="mx-auto max-w-[1100px] px-5 pb-16">
      <h2 className="font-cond text-2xl font-semibold">Trabajos recientes</h2>
      <p className="text-sm text-ink-soft">
        Se guardan solo en este navegador; nada sale de tu equipo.
        {storage?.usage ? ` Ocupan ${fmtBytes(storage.usage)}.` : ''}
      </p>
      <ul className="mt-4 divide-y divide-rule border-y border-rule">
        {jobs.map((j) => (
          <li key={j.id}>
            <div
              role="link"
              tabIndex={0}
              onClick={() => navigate(`/jobs/${j.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && navigate(`/jobs/${j.id}`)}
              className="flex cursor-pointer items-center gap-4 px-2 py-3 hover:bg-sheet"
            >
              <Dot color={color(j.status)} />
              <span className="min-w-0 flex-1 truncate font-medium">{j.filename}</span>
              <span className="w-36 text-sm">{STATUS_LABEL[j.status] || j.status}</span>
              <span className="hidden w-32 text-sm text-ink-soft md:inline">{fmtDate(j.createdAt)}</span>
              <button type="button" onClick={(e) => remove(e, j.id)} className="rounded p-1.5 text-ink-soft hover:bg-proof-soft hover:text-proof" aria-label={`Borrar ${j.filename}`}>
                <Trash2 className="size-4" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function Home() {
  const navigate = useNavigate();
  const engine = useEngineState();
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const start = async () => {
    setErr('');
    setBusy(true);
    try {
      const job = await createJob(file);
      navigate(`/jobs/${job.id}`);
    } catch (e) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <>
      <section className="mx-auto grid max-w-[1100px] items-start gap-12 px-5 pt-12 pb-16 lg:grid-cols-[1fr_1fr] lg:gap-16 lg:pt-16">
        <div className="lg:order-2">
          <Dropzone file={file} setFile={setFile} maxMb={MAX_UPLOAD_MB} disabled={busy} />
        </div>
        <div className="lg:order-1">
          <h1 className="font-cond text-5xl leading-[0.95] font-bold tracking-tight text-ink sm:text-6xl">
            El mismo reglamento,
            <br />
            en español.
          </h1>
          <p className="mt-4 max-w-[52ch] text-[17px] text-ink-soft">
            Elige un PDF en inglés. Se traduce cada texto y se recompone en su caja original: ilustraciones, colores, íconos y diagramas quedan intactos.
          </p>
          <ol className="mt-8 max-w-[52ch] space-y-3 text-[15px]">
            {[
              'Elige el PDF: se analizan todos sus textos.',
              'Copia el mensaje con los textos y pégalo en Claude, ChatGPT o Gemini.',
              'Pega aquí su respuesta: cada texto se maqueta en su sitio, en español latinoamericano.',
            ].map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-ink font-cond text-[13px] font-semibold">{i + 1}</span>
                <span className="pt-0.5">{t}</span>
              </li>
            ))}
          </ol>

          {engine.state === 'error' && (
            <div className="mt-6">
              <Alert>No se pudo cargar el motor PDF: {engine.msg} Recarga la página para intentarlo de nuevo.</Alert>
            </div>
          )}
          {err && (
            <div className="mt-6">
              <Alert>{err}</Alert>
            </div>
          )}
          <div className="mt-8 flex items-center gap-4">
            <Button variant="proof" icon={FileUp} disabled={!file || engine.state === 'error'} busy={busy} onClick={start} className="h-12 px-6 text-[16px]">
              {busy ? 'Leyendo el PDF…' : 'Analizar PDF'}
            </Button>
            {!file && <span className="text-sm text-ink-soft">Primero elige un PDF.</span>}
          </div>
          <p className="mt-4 text-sm text-ink-soft" aria-live="polite">
            {engine.state === 'loading'
              ? 'Preparando el motor PDF en tu navegador. La primera vez descarga unos 22 MB; después queda guardado.'
              : engine.state === 'ready'
                ? 'Motor PDF listo. El PDF se procesa en tu equipo, sin subirlo a ningún servidor.'
                : 'El PDF se procesa en tu equipo, sin subirlo a ningún servidor.'}
          </p>
        </div>
      </section>
      <RecentJobs />
    </>
  );
}
