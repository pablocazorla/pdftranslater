import { Loader2 } from 'lucide-react';

const VARIANTS = {
  primary: 'bg-ink text-sheet hover:bg-[#2a355a] disabled:bg-ink-soft',
  proof: 'bg-proof text-white hover:bg-[#a30e27] disabled:opacity-60',
  ghost: 'text-ink hover:bg-ink/5 disabled:opacity-50',
  danger: 'text-proof hover:bg-proof-soft disabled:opacity-50',
  line: 'border border-ink/25 text-ink hover:border-ink hover:bg-sheet disabled:opacity-50',
  onDark: 'border border-white/25 text-white hover:bg-white/10 disabled:opacity-50',
};

export function Button({ variant = 'primary', busy = false, icon: Icon, children, className = '', size = 'md', ...props }) {
  const sz = size === 'sm' ? 'h-8 px-2.5 text-sm gap-1.5' : 'h-10 px-4 gap-2';
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center rounded-[3px] font-medium transition-colors disabled:cursor-not-allowed ${sz} ${VARIANTS[variant]} ${className}`}
      disabled={busy || props.disabled}
      {...props}
    >
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
}

export const inputCls =
  'w-full rounded-[3px] border border-rule bg-sheet px-3 py-2 text-ink placeholder:text-ink-soft/70 focus:border-ink focus:outline-none';

export function Dot({ color, title }) {
  return <span title={title} className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color }} />;
}

export function Alert({ tone = 'error', children }) {
  const cls = tone === 'error' ? 'border-proof bg-proof-soft text-[#7d0b1e]' : 'border-tight bg-[#fbefd2] text-[#6b4a00]';
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`border-l-4 px-3 py-2 text-sm ${cls}`}>
      {children}
    </div>
  );
}
