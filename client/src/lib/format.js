export const STAGES = [
  { key: 'analyzing', label: 'Analizar' },
  { key: 'rendering', label: 'Maquetar' },
  { key: 'qa', label: 'Verificar' },
];

export const STATUS_LABEL = {
  queued: 'En cola',
  analyzing: 'Analizando el PDF',
  rendering: 'Maquetando',
  qa: 'Verificando',
  done: 'Listo',
  failed: 'Error',
  cancelled: 'Cancelado',
};

export const ACTIVE = ['queued', 'analyzing', 'rendering', 'qa'];

export const FIT = {
  ok: { label: 'Cabe', color: 'var(--color-good)' },
  tight: { label: 'Ajustado', color: 'var(--color-tight)' },
  shrunk: { label: 'Reducido al mínimo', color: 'var(--color-proof)' },
  overflow: { label: 'Desborda', color: 'var(--color-proof)' },
  skipped: { label: 'Sin tocar', color: 'var(--color-ink-soft)' },
};

export const UNIT_STATUS = {
  edited: 'Traducido a mano',
  imported: 'Importado del JSON',
  needs_review: 'Revisar',
  keep: 'Se mantiene en inglés',
  deleted: 'Eliminado',
};

export const KEEP_REASON = {
  numeric: 'número',
  symbol: 'símbolo',
  url: 'dirección web',
  tiny: 'texto decorativo',
  decor: 'rótulo del dibujo',
};

export const ISSUE_LABEL = {
  art_changed: 'Cambio en el arte',
  untranslated: 'Sin traducir',
  english_residue: 'Posible inglés',
  shrunk: 'Reducido al mínimo',
  overflow: 'Desborde',
  image_text: 'Texto en imagen',
  atom_unmoved: 'Ícono no reubicado',
  atom_missing_marker: 'Ícono en su sitio original',
  pdf_invalid: 'PDF con errores',
  page_size: 'Tamaño de página',
};

export function fmtBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function fmtNum(n) {
  return new Intl.NumberFormat('es').format(n || 0);
}
