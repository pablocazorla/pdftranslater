import { Check } from 'lucide-react';
import { STAGES } from '../lib/format.js';

/** Etapas del proceso (es una secuencia real, por eso se numeran). */
export default function Stepper({ status, stage }) {
  const order = STAGES.map((s) => s.key);
  const doneAll = status === 'done';
  const current = stage || status;
  const idx = doneAll ? order.length : Math.max(0, order.indexOf(current));
  const failed = status === 'failed' || status === 'cancelled';
  return (
    <ol className="flex items-center gap-1 text-sm" aria-label="Etapas">
      {STAGES.map((s, i) => {
        const state = i < idx ? 'done' : i === idx && !doneAll ? (failed ? 'failed' : 'active') : 'todo';
        return (
          <li key={s.key} className="flex items-center gap-1" aria-current={state === 'active' ? 'step' : undefined}>
            <span
              className={`flex size-6 items-center justify-center rounded-full border font-cond text-[13px] font-semibold ${
                state === 'done'
                  ? 'border-ink bg-ink text-sheet'
                  : state === 'active'
                    ? 'border-proof text-proof'
                    : state === 'failed'
                      ? 'border-proof bg-proof text-white'
                      : 'border-rule text-ink-soft'
              }`}
            >
              {state === 'done' ? <Check className="size-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={`pr-2 ${state === 'todo' ? 'text-ink-soft' : 'text-ink'} ${state === 'active' ? 'font-medium' : ''}`}>{s.label}</span>
            {i < STAGES.length - 1 && <span className="mr-2 hidden h-px w-6 bg-rule sm:block" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}
