/**
 * install.js: convite para pôr o Orbiva na Tela de Início.
 * No iPhone só a pessoa pode fazer isso, pelo botão Compartilhar, então o aviso mostra onde tocar.
 * Dentro de outros apps (Google, Instagram…) nem isso existe: ali o caminho é abrir no Safari.
 * No Android há dois jeitos: o app completo (APK) e o atalho que o próprio Chrome instala.
 */
import { h, icon, iconButton } from './window-manager.js';
import { ANDROID, APP, IOS } from './device.js';

const ua = navigator.userAgent, ios = IOS, APPS = /GSA\/|FBAN|FBAV|Instagram|Line\/|TikTok|musical_ly|Snapchat|Twitter|Pinterest|WhatsApp|Telegram/i;
export const installed = () => APP || navigator.standalone === true || matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches;
/** safari | chrome (e outros navegadores do iOS) | inside (navegador dentro de um app) | android | none */
export function place() {
  if (installed()) return 'none'; if (!ios) return !ANDROID ? 'none' : /; wv\)/.test(ua) || APPS.test(ua) ? 'inside' : 'android';
  if (APPS.test(ua)) return 'inside';
  if (/CriOS|FxiOS|EdgiOS|OPT\/|DuckDuckGo|Brave/.test(ua)) return 'chrome'; return 'safari';
}

const SHARE = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14.500V3.200M8.200 6.800L12 3l3.800 3.800"/><path d="M8.400 9.600H6.800A1.800 1.800 0 005 11.400v7.800A1.800 1.800 0 006.800 21h10.400a1.800 1.800 0 001.800-1.800v-7.800a1.800 1.800 0 00-1.800-1.800h-1.600"/></svg>';
const ADD = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.600" y="3.600" width="16.800" height="16.800" rx="4.600"/><path d="M12 8.200v7.600M8.200 12h7.600"/></svg>';
const MORE = '<svg class="ic dots" viewBox="0 0 24 24" aria-label="três pontos"><circle cx="5.500" cy="12" r="1.900"/><circle cx="12" cy="12" r="1.900"/><circle cx="18.500" cy="12" r="1.900"/></svg>';

export class Install {
  constructor() { this.where = place(); addEventListener('beforeinstallprompt', e => { e.preventDefault(); this.ask = e; this.where = 'android'; this.#pill(); }); addEventListener('appinstalled', () => { this.close(); this.pill?.remove(); }); }
  /** Chamado na tela inicial: abre o aviso sozinho e deixa um botão para revê-lo. */
  offer() { if (this.where === 'none') return; this.#pill(); setTimeout(() => { if (document.getElementById('boot') && !this.entering) this.open(); }, 1500); }
  #pill() { if (this.pill || !document.getElementById('boot-install')) return; this.pill = h('button', { class: 'bt-install', html: ADD, on: { click: () => this.open() } }, ANDROID ? 'Instalar no Android' : 'Instalar na Tela de Início'); document.getElementById('boot-install').append(this.pill); }

  open() {
    if (this.el) return; const inside = this.where === 'inside', android = this.where === 'android';
    const step = (ic, title, text) => h('li', {}, h('span', { class: 'ins-ic', html: ic }), h('div', {}, h('b', { html: title }), text ? h('small', { html: text }) : null)), mini = '<img src="assets/icon-180.png" alt="">';
    const steps = inside ? [step(MORE, 'Abra o menu deste app', 'Costuma ser um botão com três pontos'), step(icon('globe'), `Escolha <em>Abrir no ${ANDROID ? 'navegador' : 'Safari'}</em>`, `Ou copie o link abaixo e cole no ${ANDROID ? 'Chrome' : 'Safari'}`)]
      : android ? [step(icon('phone'), 'Baixe e abra o <em>orbiva.apk</em>', 'O Android vai avisar que ele não veio da Play Store. Permita só para este navegador'), step(ADD, 'Prefere sem baixar nada?', this.ask ? 'Use o atalho: ele abre direto pelo Chrome' : `No menu ${MORE} do Chrome, escolha <em>Adicionar à tela inicial</em>`)]
      : [step(SHARE, 'Toque em <em>Compartilhar</em>', this.where === 'safari' ? `Se não achar, toque antes em ${MORE} perto do endereço` : 'Fica ao lado do endereço, no alto da tela'), step(ADD, 'Escolha <em>Adicionar à Tela de Início</em>', 'Role a lista para baixo se precisar'), step(mini, 'Toque em <em>Adicionar</em>', 'Depois abra o Orbiva pelo ícone novo')];
    const go = inside ? h('button', { class: 'btn primary big', on: { click: async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText(location.origin + location.pathname); b.textContent = 'Link copiado'; } catch { b.textContent = location.host; } } } }, 'Copiar o link') : android ? [h('a', { class: 'btn primary big', href: 'orbiva.apk', download: 'orbiva.apk' }, 'Baixar o app (APK)'), this.ask ? h('button', { class: 'btn big', on: { click: async () => { this.ask.prompt(); await this.ask.userChoice; this.close(); } } }, 'Só criar o atalho') : null] : null;
    this.el = h('div', { id: 'install', on: { click: e => { if (e.target === this.el) this.close(); } } }, h('section', { class: 'ins-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ins-title' }, iconButton('close', 'Fechar', () => this.close()),
      h('header', {}, h('img', { src: 'assets/icon-180.png', alt: '', width: 84, height: 84 }), h('div', {}, h('h2', { id: 'ins-title', text: inside ? `Abra no ${ANDROID ? 'Chrome' : 'Safari'}` : 'Tenha o Orbiva como app' }), h('p', { text: inside ? 'Este navegador não consegue instalar o Orbiva nem abrir em tela cheia.' : 'Tela cheia de verdade, sem as barras do navegador, com ícone próprio.' }))),
      h('ol', {}, steps), ...[go].flat(),
      h('button', { class: 'btn big', on: { click: () => this.close() } }, inside ? 'Continuar aqui mesmo' : 'Agora não'),
      ios && !inside ? h('p', { class: 'ins-note', text: 'O app guarda os dados dele separados do Safari. A chave do YouTube e a sala escaneada precisam ser feitas de novo lá, uma vez só.' }) : null));
    document.body.append(this.el); requestAnimationFrame(() => requestAnimationFrame(() => this.el?.classList.add('show')));
  }
  close() { const el = this.el; if (!el) return; this.el = null; el.classList.remove('show'); setTimeout(() => el.remove(), 420); }
}
