/**
 * virtual-keyboard.js
 *   textField()        campo de texto das janelas 3D
 *   NativeInput        folha 2D com <input> real: teclado do iPhone, autocorreção e colar
 *   VirtualKeyboard    teclado flutuante no espaço, usado com a pinça
 *
 * Regra: toque real no campo abre o teclado do iPhone; pinça abre o teclado flutuante.
 */
import { h, icon, SpatialPanel, PX } from './window-manager.js';

const LETTERS = ['qwertyuiop', 'asdfghjklç', 'zxcvbnm'];
const SYMBOLS = ['1234567890', '@#&*()-_+=', '/:;"\'!?%'];
const ACCENTS = { '´': 'áéíóú', '~': 'ãõñ', '^': 'âêô', '`': 'à' };
const ACCENT_BASE = { '´': 'aeiou', '~': 'aon', '^': 'aeo', '`': 'a' };

export function textField(sys, { placeholder = '', value = '', iconName = 'search', label = placeholder, onSubmit, onInput }) {
  const span = h('span');
  const el = h('div', { class: 'field', role: 'textbox', tabindex: '0', 'aria-label': label, data: { tap: '' } });
  if (iconName) el.innerHTML = icon(iconName);
  el.append(span);
  const field = {
    el, placeholder, label,
    get value() { return value; },
    set(v, notify = true) {
      value = v;
      span.textContent = v || placeholder;
      el.classList.toggle('empty', !v);
      if (notify) onInput?.(v);
    },
    submit() { onSubmit?.(value.trim()); },
  };
  field.set(value, false);
  el.addEventListener('click', e => ((e.isTrusted || e.fromTouch) ? sys.nativeInput : sys.keyboard).open(field));
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sys.nativeInput.open(field); } });
  return field;
}

/** Lê a área de transferência; no iOS só funciona a partir de um toque real. */
export async function readClipboard() {
  if (!navigator.clipboard?.readText) throw new Error('sem suporte');
  return (await navigator.clipboard.readText()).trim();
}

export class NativeInput {
  constructor(sys) {
    this.sys = sys;
    const $ = id => document.getElementById(id);
    this.form = $('native-sheet'); this.input = $('native-input'); this.label = $('native-label');
    this.form.addEventListener('submit', e => { e.preventDefault(); this.close(true); });
    this.form.addEventListener('pointerdown', e => { if (e.target === this.form) { e.preventDefault(); this.close(false); } });
    this.input.addEventListener('input', () => this.field?.set(this.input.value));
    this.input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') this.close(false); });
    $('native-paste').addEventListener('click', async () => {
      try {
        const t = await readClipboard();
        this.input.setRangeText(t, this.input.selectionStart, this.input.selectionEnd, 'end');
        this.field?.set(this.input.value);
      } catch { this.sys.toast('Não foi possível colar', 'Toque e segure no campo e escolha Colar.', 'warn'); }
      this.input.focus();
    });
  }
  /** Precisa ser síncrono dentro do toque: é o que faz o iOS abrir o teclado. */
  open(field) {
    this.sys.keyboard.close();
    this.field = field;
    this.label.textContent = field.label;
    this.input.placeholder = field.placeholder;
    this.input.value = field.value;
    this.form.hidden = false;
    this.input.focus();
    this.input.setSelectionRange(field.value.length, field.value.length);
  }
  close(submit) {
    if (this.form.hidden) return;
    this.input.blur();
    this.form.hidden = true;
    window.scrollTo(0, 0);                 // o Safari desloca a página quando o teclado abre
    const f = this.field; this.field = null;
    if (submit) f?.submit();
  }
}

export class VirtualKeyboard {
  constructor(sys) {
    this.sys = sys;
    this.shift = false; this.symbols = false; this.dead = '';
    this.text = h('span');
    this.preview = h('div', { class: 'vk-preview' }, this.text, h('i'));
    this.rows = h('div');
    this.el = h('div', { class: 'vk' }, h('div', { class: 'vk-seg' },
      h('div', { class: 'vk-top' }, this.preview,
        h('button', { class: 'btn', html: icon('phone') + 'iPhone', 'aria-label': 'Usar o teclado do iPhone', on: { click: e => this.#toNative(e) } }),
        h('button', { class: 'btn', html: icon('close'), 'aria-label': 'Fechar teclado', on: { click: () => this.close() } })),
      this.rows));
    this.panel = new SpatialPanel(sys, this.el, { tilt: .28, lambda: 16 });
    this.#draw();
    this.el.addEventListener('pointerdown', e => { const k = e.target.closest?.('.key'); k?.classList.add('pressed'); setTimeout(() => k?.classList.remove('pressed'), 110); });
  }

  get isOpen() { return this.panel.shown; }

  open(field) {
    this.field?.el.classList.remove('editing');
    this.field = field;
    field.el.classList.add('editing');
    this.preview.dataset.ph = field.placeholder;
    this.shift = !field.value; this.symbols = false; this.dead = '';
    this.#draw(); this.#show();
    if (!this.isOpen) { this.layout(true); this.panel.show(true); this.sys.sound.play('menuOpen'); }
  }
  close() {
    if (!this.isOpen) return;
    this.field?.el.classList.remove('editing');
    this.panel.show(false); this.sys.sound.play('menuClose');
  }

  /** Encostado na parte de baixo da tela, à frente das janelas. */
  layout(instant) {
    const { W, H, f, portrait } = this.sys.view;
    const w = portrait ? 640 : 900, hh = 362;
    this.el.style.width = w + 'px'; const { wm, box } = this.sys; if (box.on) { this.panel.place({ yaw: wm.baseYaw, pitch: wm.basePitch - .46, dist: 1.2 }, instant); return; }
    const s = Math.min(W * .96 / w, H * .56 / hh);
    const down = H / 2 - hh * s / 2 - H * .03;
    this.panel.place({ yaw: this.sys.wm.baseYaw, pitch: this.sys.wm.basePitch - Math.atan(down / f), dist: Math.min(f * PX / s, this.sys.wm.R * .86) }, instant);
  }

  #toNative(e) {
    const f = this.field;
    if (this.sys.box.on || !(e.isTrusted || e.fromTouch)) { this.sys.toast('Toque com o dedo', 'O iOS só abre o teclado do iPhone com um toque real.', 'phone'); return; }
    this.sys.nativeInput.open(f);
  }

  #draw() {
    const key = (label, act, cls = '', data = {}) => h('button', { class: 'key ' + cls, html: label.length > 20 ? label : null, text: label.length > 20 ? null : label, 'aria-label': data.name || label, data, on: { click: act } });
    const ch = c => key(this.shift && !this.symbols ? c.toUpperCase() : c, () => this.#type(this.shift && !this.symbols ? c.toUpperCase() : c));
    const set = this.symbols ? SYMBOLS : LETTERS;
    const rows = [
      ...(this.symbols ? [] : [[...'1234567890'].map(ch)]),
      [...set[0]].map(ch),
      [...set[1]].map(ch),
      [
        this.symbols ? null : key(icon('shift'), () => { this.shift = !this.shift; this.#draw(); }, 'fn w2' + (this.shift ? ' on' : ''), { name: 'Maiúsculas' }),
        ...[...set[2]].map(ch),
        ...(this.symbols ? [] : ['´', '~'].map(a => key(a, () => { this.dead = this.dead === a ? '' : a; this.#draw(); }, 'fn' + (this.dead === a ? ' on' : '')))),
        key(icon('backspace'), () => this.#erase(), 'fn w2', { repeat: '', name: 'Apagar' }),
      ],
      [
        key(this.symbols ? 'ABC' : '?123', () => { this.symbols = !this.symbols; this.#draw(); }, 'fn w2'),
        key(',', () => this.#type(',')),
        ...(this.symbols ? ['^', '`'].map(a => key(a, () => { this.dead = this.dead === a ? '' : a; this.symbols = false; this.#draw(); }, 'fn')) : []),
        key('espaço', () => this.#type(' '), 'space fn'),
        key('.', () => this.#type('.')),
        key('.com', () => this.#type('.com'), 'fn'),
        key('Ir', () => { const f = this.field; this.close(); f?.submit(); }, 'go w3'),
      ],
    ];
    this.rows.replaceChildren(...rows.map(r => h('div', { class: 'vk-row' }, r)));
  }

  #type(c) {
    if (this.dead) {
      const i = ACCENT_BASE[this.dead].indexOf(c.toLowerCase());
      if (i >= 0) { const a = ACCENTS[this.dead][i]; c = c === c.toUpperCase() ? a.toUpperCase() : a; } else if (c === ' ') c = this.dead;
      this.dead = ''; this.shift = false; this.#draw();
    } else if (this.shift && c.trim()) { this.shift = false; this.#draw(); }
    this.field.set(this.field.value + c); this.#show();
  }
  #erase() { this.field.set([...this.field.value].slice(0, -1).join('')); this.#show(); }
  #show() { this.text.textContent = this.field.value; this.preview.classList.toggle('has', !!this.field.value); }

  update(dt) { this.panel.update(dt); }
}
