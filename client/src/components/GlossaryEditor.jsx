import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { api } from '../api/client.js';
import { Alert, Button, inputCls } from './ui.jsx';

/** Glosario único (juegos de mesa, español): se incluye en las instrucciones para la IA. */
export default function GlossaryEditor() {
  const qc = useQueryClient();
  const { data: g } = useQuery({ queryKey: ['glossary'], queryFn: () => api('/api/glossary') });
  const [rows, setRows] = useState([]);
  const [keep, setKeep] = useState('');
  const [filter, setFilter] = useState('');
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (g) {
      setRows(g.entries.map((e) => ({ ...e, forbid: (e.forbid || []).join(', ') })));
      setKeep((g.keep || []).join(', '));
      setMsg(null);
    }
  }, [g]);
  const upd = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      await api('/api/glossary', {
        method: 'PUT',
        body: {
          ...g,
          keep: keep.split(',').map((s) => s.trim()).filter(Boolean),
          entries: rows.filter((r) => r.term.trim() && r.target.trim()).map((r) => ({ ...r, forbid: r.forbid.split(',').map((s) => s.trim()).filter(Boolean) })),
        },
      });
      qc.invalidateQueries({ queryKey: ['glossary'] });
      qc.invalidateQueries({ queryKey: ['exchange'] });
      setMsg({ tone: 'ok', text: 'Glosario guardado. Se incluirá en las próximas instrucciones que copies para la IA.' });
    } catch (e) {
      setMsg({ tone: 'error', text: e.message });
    } finally {
      setSaving(false);
    }
  };
  const shown = rows.map((r, i) => [r, i]).filter(([r]) => !filter || `${r.term} ${r.target}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b border-rule p-4">
        <p className="text-sm text-ink-soft">Juegos de mesa (base, español). La IA usa siempre estos términos; solo se le envían los que aparecen en el PDF.</p>
        <input className={inputCls} placeholder="Buscar término" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Buscar término" />
      </div>
      <div className="scroll-thin flex-1 overflow-y-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-paper text-left text-xs text-ink-soft">
            <tr>
              <th className="px-3 py-2 font-medium">Inglés</th>
              <th className="px-1 py-2 font-medium">Traducción</th>
              <th className="px-1 py-2 font-medium">Nunca usar</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {shown.map(([r, i]) => (
              <tr key={i} className="border-t border-rule" title={r.note || ''}>
                <td className="py-1 pl-3">
                  <input className="w-full bg-transparent py-1 focus:outline-none" value={r.term} onChange={(e) => upd(i, 'term', e.target.value)} aria-label="Término en inglés" />
                </td>
                <td className="px-1 py-1">
                  <input className="w-full bg-transparent py-1 focus:outline-none" value={r.target} onChange={(e) => upd(i, 'target', e.target.value)} aria-label="Traducción" />
                </td>
                <td className="px-1 py-1">
                  <input className="w-full bg-transparent py-1 text-ink-soft focus:outline-none" value={r.forbid} onChange={(e) => upd(i, 'forbid', e.target.value)} aria-label="Formas prohibidas" />
                </td>
                <td>
                  <button type="button" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} className="rounded p-1 text-ink-soft hover:text-proof" aria-label={`Quitar ${r.term}`}>
                    <X className="size-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="p-3">
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => setRows((r) => [...r, { term: '', target: '', forbid: '' }])}>
            Añadir término
          </Button>
        </div>
        <label className="block px-4 pb-4 text-sm">
          <span className="mb-1 block font-medium">No traducir nunca</span>
          <input className={inputCls} value={keep} onChange={(e) => setKeep(e.target.value)} placeholder="Nombres propios separados por comas" />
        </label>
      </div>
      <div className="space-y-3 border-t border-rule p-4">
        {msg && <Alert tone={msg.tone === 'ok' ? 'warn' : 'error'}>{msg.text}</Alert>}
        <Button size="sm" onClick={save} busy={saving}>
          Guardar glosario
        </Button>
      </div>
    </div>
  );
}
