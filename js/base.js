/**
 * base.js: o que os aplicativos usam em comum: guardar dados, escrever tempos e números, e abrir folhas na tela.
 */
import { h } from './window-manager.js';

export const store = {
  get(k, fallback, area = localStorage) { try { const v = area.getItem(k); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v, area = localStorage) { try { area.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k, area = localStorage) { try { area.removeItem(k); } catch { /* sem armazenamento */ } },
};

export function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  const hh = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
export const fmtCount = n => new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export function ago(iso) {
  const s = (Date.now() - new Date(iso)) / 1000, rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'always' });
  for (const [u, n] of [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]]) if (s >= n) return rtf.format(-Math.floor(s / n), u);
  return 'agora';
}
export const decode = html => new DOMParser().parseFromString(html || '', 'text/html').documentElement.textContent;

/** Folha 2D presa à tela (fora do 3D), usada quando o iPhone precisa de um toque real. */
export function openSheet(card) {
  const el = h('div', { class: 'sheet' }, card);
  document.getElementById('sheets').append(el);
  return { el, close: () => el.remove() };
}
