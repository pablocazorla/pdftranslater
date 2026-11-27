import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { api } from '../api/client.js';
import { Alert, Button, inputCls } from './ui.jsx';

const VARIANTS = [
  ['regular', 'Normal'],
  ['italic', 'Cursiva'],
  ['semibold', 'Seminegrita'],
  ['semiboldItalic', 'Seminegrita cursiva'],
  ['bold', 'Negrita'],
  ['boldItalic', 'Negrita cursiva'],
];

export default function FontMapEditor({ originalFonts, busy, onRerender }) {
  const qc = useQueryClient();
  const { data: map } = useQuery({ queryKey: ['fontmap'], queryFn: () => api('/api/fonts/map') });
  const { data: files = [] } = useQuery({ queryKey: ['fontfiles'], queryFn: () => api('/api/fonts/files') });
  const { data: check } = useQuery({ queryKey: ['fontcheck'], queryFn: () => api('/api/fonts/check') });
  const [m, setM] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (map) setM(structuredClone(map));
  }, [map]);
  if (!m) return <p className="p-4 text-sm text-ink-soft">Cargando fuentes…</p>;

  const roles = Object.keys(m.roles);
  const roleOf = (name) => {
    for (const ov of m.overrides || []) if (new RegExp(ov.match, 'i').test(name)) return ov.file ? `archivo ${ov.file}` : ov.role;
    for (const r of m.rules) if (new RegExp(r.match, 'i').test(name)) return r.role;
    return m.defaultRole;
  };
  const setRule = (i, k, v) => setM((x) => ({ ...x, rules: x.rules.map((r, j) => (j === i ? { ...r, [k]: v } : r)) }));
  const setVariant = (role, key, file) =>
    setM((x) => {
      const v = { ...x.roles[role] };
      if (file) v[key] = file;
      else delete v[key];
      return { ...x, roles: { ...x.roles, [role]: v } };
    });
  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      await api('/api/fonts/map', { method: 'PUT', body: m });
      qc.invalidateQueries({ queryKey: ['fontmap'] });
      qc.invalidateQueries({ queryKey: ['fontcheck'] });
      setMsg({ tone: 'ok', text: 'Guardado. Vuelve a maquetar para ver el cambio.' });
    } catch (e) {
      setMsg({ tone: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };
  const missing = Object.entries(check?.report || {}).filter(([, v]) => !v.ok);

  return (
    <div className="flex h-full flex-col">
      <div className="scroll-thin flex-1 space-y-6 overflow-y-auto p-4 text-sm">
        <p className="text-ink-soft">
          Las fuentes del PDF están incrustadas solo con las letras del inglés (sin ñ ni tildes), así que cada una se sustituye por una fuente libre del mismo estilo. Para usar
          tus propias fuentes con licencia, colócalas en <code>fonts/custom/</code> y asígnalas aquí.
        </p>
        {originalFonts.length > 0 && (
          <section>
            <h3 className="font-cond text-lg font-semibold">En este PDF</h3>
            <ul className="mt-1 space-y-0.5">
              {originalFonts.map((f) => (
                <li key={f} className="flex justify-between gap-3">
                  <span>{f}</span>
                  <span className="text-ink-soft">{roleOf(f)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h3 className="font-cond text-lg font-semibold">Reglas de asignación</h3>
          <p className="text-xs text-ink-soft">Se aplican en orden; el texto del nombre admite expresiones regulares. Lo que no coincide usa «{m.defaultRole}».</p>
          <div className="mt-2 space-y-2">
            {m.rules.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <input className={`${inputCls} h-9 py-0`} value={r.match} onChange={(e) => setRule(i, 'match', e.target.value)} aria-label="Nombre de fuente original" />
                <select className={`${inputCls} h-9 w-32 py-0`} value={r.role} onChange={(e) => setRule(i, 'role', e.target.value)} aria-label="Estilo sustituto">
                  {roles.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <button type="button" className="rounded p-1 text-ink-soft hover:text-proof" onClick={() => setM((x) => ({ ...x, rules: x.rules.filter((_, j) => j !== i) }))} aria-label="Quitar regla">
                  <X className="size-4" />
                </button>
              </div>
            ))}
            <Button size="sm" variant="ghost" icon={Plus} onClick={() => setM((x) => ({ ...x, rules: [...x.rules, { match: '', role: roles[0] }] }))}>
              Añadir regla
            </Button>
          </div>
        </section>
        {roles.map((role) => (
          <section key={role}>
            <h3 className="font-cond text-lg font-semibold">Estilo «{role}»</h3>
            <div className="mt-1 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5">
              {VARIANTS.map(([key, label]) => (
                <div key={key} className="contents">
                  <span className="text-ink-soft">{label}</span>
                  <select className={`${inputCls} h-8 py-0 text-sm`} value={m.roles[role][key] || ''} onChange={(e) => setVariant(role, key, e.target.value)} aria-label={`${role} ${label}`}>
                    <option value="">(usar la más parecida)</option>
                    {files.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </section>
        ))}
        {missing.length > 0 && (
          <Alert tone="warn">
            A estas fuentes les faltan caracteres del español: {missing.map(([f, v]) => `${f} (${v.missing || v.error})`).join('; ')}. Se usará la fuente de respaldo para esos caracteres.
          </Alert>
        )}
      </div>
      <div className="space-y-3 border-t border-rule p-4">
        {msg && <Alert tone={msg.tone === 'ok' ? 'warn' : 'error'}>{msg.text}</Alert>}
        <div className="flex gap-2">
          <Button size="sm" onClick={save} busy={saving}>
            Guardar fuentes
          </Button>
          <Button size="sm" variant="line" disabled={busy} onClick={onRerender}>
            Volver a maquetar
          </Button>
        </div>
      </div>
    </div>
  );
}
