/**
 * window-manager.js
 *   Componentes (h, icon, slider, toggle, segmented, makeDrag)
 *   SpatialPanel         elemento DOM ancorado em yaw/pitch/distância ao redor do usuário
 *   WindowManager        até 4 janelas lado a lado, sem uma cobrir a outra: foco, arraste 3D, redimensionar, minimizar
 *   InteractionManager   transforma mãos e toques em cliques, arrastes e rolagem
 */
import * as THREE from 'three';
import { StageObject } from './stage.js';
import { HOLD_MENU_S } from './hand-tracking.js';
import { wrapPi } from './gyroscope.js';
import { TAPPABLE, pickAt } from './aim.js';
import { art } from './app-icons.js';
import { buzz } from './device.js';

/** Metros por pixel CSS dentro do espaço 3D. */
export const PX = .0016;
const MAX_WINDOWS = 4, GAP = .045;                                // folga entre janelas vizinhas, em radianos
/** Com mais janelas abertas o conjunto recua um pouco, para as vizinhas aparecerem no canto do olho. */
const BACK = [1, 1.1, 1.18, 1.24];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const damp = (cur, goal, lambda, dt) => cur + (goal - cur) * (1 - Math.exp(-lambda * dt));

/* ------------------------------------------------------------------ ícones */

const txt = (s, y = 15.4) => `<text x="12" y="${y}" text-anchor="middle" font-size="7.4" font-weight="800" fill="currentColor" stroke="none">${s}</text>`;
const ICONS = {
  gyro: '<circle cx="12" cy="12" r="2.4"/><ellipse cx="12" cy="12" rx="9.4" ry="4"/><ellipse cx="12" cy="12" rx="4" ry="9.4"/>',
  camera: '<rect x="3" y="7" width="18" height="13" rx="3.6"/><circle cx="12" cy="13.5" r="3.6"/><path d="M8.4 7l1.5-2.6h4.2L15.6 7"/>',
  audio: '<path d="M4 9.6v4.8h3.4L12 18.4V5.6L7.4 9.6z"/><path d="M15.4 9.2a4 4 0 010 5.6M18 6.6a7.6 7.6 0 010 10.8"/>',
  mute: '<path d="M4 9.6v4.8h3.4L12 18.4V5.6L7.4 9.6z"/><path d="M16 9.6l4.8 4.8M20.800 9.6L16 14.4"/>',
  back10: `<path d="M12 4.6a8 8 0 11-7.700 5.700"/><path d="M12.600 1.600L9.200 4.700l3.400 3.100"/>${txt('10', 15.4)}`,
  fwd10: `<path d="M12 4.600a8 8 0 107.700 5.700"/><path d="M11.400 1.600l3.400 3.100-3.400 3.100"/>${txt('10', 15.4)}`,
  home: '<path d="M4 10.600L12 4l8 6.600V19a1.600 1.600 0 01-1.600 1.600h-3.800v-5.800H9.400v5.800H5.600A1.600 1.600 0 014 19z"/>',
  flame: '<path d="M12 3c.6 3.700 5.600 5.800 5.600 11A5.600 5.600 0 0112 20.600 5.600 5.600 0 016.400 14c0-2.300 1.200-3.700 2.400-4.900.2 1.600.9 2.500 1.900 2.900C10 9 10.700 5.300 12 3z"/>',
  shorts: '<rect x="6.400" y="2.800" width="11.200" height="18.400" rx="3.600"/><path d="M10.600 9.200v5.600l4.400-2.800z"/>',
  star: '<path d="M12 3.600l2.600 5.300 5.800.8-4.200 4.100 1 5.800L12 16.900l-5.200 2.700 1-5.800L3.600 9.700l5.800-.8z"/>',
  history: '<path d="M4.200 12a7.900 7.900 0 107.800-7.900A8 8 0 005.300 7.700"/><path d="M4.600 3.900v4.200h4.200M12 7.800V12l3 1.900"/>',
  search: '<circle cx="10.800" cy="10.800" r="6.400"/><path d="M15.600 15.600l4.800 4.800"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.900v2.600M12 18.500v2.600M21.100 12h-2.600M5.500 12H2.900M18.400 5.600l-1.800 1.800M7.400 16.600l-1.800 1.800M18.400 18.400l-1.800-1.800M7.400 7.400L5.600 5.600"/><circle cx="12" cy="12" r="6.500"/>',
  close: '<path d="M6.400 6.400l11.200 11.200M17.600 6.400L6.400 17.600"/>',
  minus: '<path d="M6 12h12"/>', plus: '<path d="M12 5.500v13M5.500 12h13"/>',
  resize: '<path d="M14 4.800h5.200V10M10 19.200H4.800V14M19 5l-5.800 5.800M5 19l5.800-5.800"/>',
  heart: '<path d="M12 20S4 15.200 4 9.500A4.300 4.300 0 0112 7.300a4.300 4.300 0 018 2.200C20 15.200 12 20 12 20z"/>',
  curve: '<path d="M3.600 6.200c5.400 2 11.400 2 16.800 0v11.600c-5.400-2-11.400-2-16.800 0z"/>',
  prev: '<path d="M18.600 5.800v12.400l-9-6.200z"/><path d="M5.800 5.800v12.400"/>',
  info: '<circle cx="12" cy="12" r="8.600"/><path d="M12 11.200v5.200M12 7.700v.1"/>',
  cc: '<rect x="3.200" y="5.400" width="17.600" height="13.200" rx="3"/><path d="M10.600 10.600a2 2 0 100 2.800M16.900 10.600a2 2 0 100 2.800"/>',
  skip: '<path d="M5.400 5.800v12.400l9-6.200z"/><path d="M18.200 5.800v12.400"/>',
  modes: '<rect x="3" y="3.600" width="8" height="7" rx="2"/><rect x="13.400" y="3.600" width="7.600" height="7" rx="2"/><rect x="3" y="13.400" width="18" height="7" rx="2"/>',
  cinema: '<rect x="2.800" y="5" width="18.400" height="11.600" rx="2"/><path d="M7.600 20h8.800"/>',
  wifi: '<path d="M3 9.500a13.400 13.400 0 0118 0M6.200 13a8.600 8.600 0 0111.600 0M9.300 16.300a4 4 0 015.400 0"/><circle cx="12" cy="19.300" r=".6" fill="currentColor"/>',
  nowifi: '<path d="M3 9.500a13.400 13.400 0 0118 0M9.300 16.300a4 4 0 015.400 0M4 4l16 16"/>',
  battery: '<rect x="2.600" y="7.400" width="16.400" height="9.200" rx="2.800"/><path d="M21.600 10.600v2.800"/>',
  scan: '<path d="M4 8.400V6a2 2 0 012-2h2.400M15.600 4H18a2 2 0 012 2v2.400M20 15.600V18a2 2 0 01-2 2h-2.400M8.400 20H6a2 2 0 01-2-2v-2.400"/><path d="M12 7.600l4 2.200v4.400l-4 2.200-4-2.200V9.800z"/><path d="M8.200 9.900L12 12l3.800-2.100M12 12v4.200"/>',
  chair: '<path d="M7 3.600v9.800M17 3.600v9.800M7 6.400h10M6 13.400h12v2.600H6zM7.400 16v4.600M16.600 16v4.600"/>',
  recenter: '<circle cx="12" cy="12" r="6.800"/><circle cx="12" cy="12" r="1.500" fill="currentColor"/><path d="M12 2.600v3.400M12 18v3.400M2.600 12H6M18 12h3.400"/>',
  gun: '<path d="M3 7.600h15.600l1.800 1.400v3H11l-1.400 2.400H8.200L6.800 19H3.400l1.800-7H3z"/><path d="M11 12v1.200a1.800 1.800 0 01-1.800 1.800M15.600 7.600V5.800"/>',
  globe: '<circle cx="12" cy="12" r="8.800"/><path d="M3.400 12h17.200M12 3.200c5 5 5 12.600 0 17.600-5-5-5-12.600 0-17.600z"/>',
  cube: '<path d="M12 3l7.800 4.400v9.200L12 21l-7.800-4.400V7.400z"/><path d="M4.400 7.600L12 12l7.600-4.400M12 12v8.800"/>',
  pen: '<path d="M4 20l1-4.200L15.800 5a2.200 2.200 0 013.200 3.200L8.200 19z"/><path d="M13.800 7l3.200 3.200"/>',
  widgets: '<rect x="3.600" y="3.600" width="7" height="7" rx="2"/><rect x="13.400" y="3.600" width="7" height="7" rx="2"/><rect x="3.600" y="13.400" width="7" height="7" rx="2"/><circle cx="16.900" cy="16.900" r="3.500"/>',
  vr: '<path d="M5.400 7h13.200A2.900 2.900 0 0121.500 10v4.200a2.900 2.900 0 01-2.900 2.900h-2.300c-.9 0-1.700-.4-2.200-1.100l-.9-1.200a1.500 1.500 0 00-2.400 0l-.9 1.200c-.5.700-1.300 1.100-2.200 1.100H5.400a2.900 2.900 0 01-2.900-2.900V10A2.900 2.900 0 015.400 7z"/>',
  eye: '<path d="M2.600 12S6 5.800 12 5.800 21.400 12 21.400 12 18 18.200 12 18.200 2.600 12 2.600 12z"/><circle cx="12" cy="12" r="2.800"/>',
  back: '<path d="M14.800 5.600L8.400 12l6.400 6.400"/>', forward: '<path d="M9.200 5.600l6.400 6.400-6.400 6.400"/>',
  reload: '<path d="M19.600 12a7.600 7.600 0 11-2.300-5.400"/><path d="M19.800 3.600v4.200h-4.200"/>',
  external: '<path d="M10 5H6.400A1.900 1.900 0 004.500 6.900v10.700a1.900 1.900 0 001.900 1.900h10.700a1.900 1.900 0 001.900-1.900V14M13.600 4.500h5.900v5.900M19 5l-8 8"/>',
  trash: '<path d="M4.600 7h14.800M9.400 7V4.600h5.200V7M6.600 7l.9 12.600h9L17.400 7M10.300 10.800v5M13.700 10.800v5"/>',
  lock: '<rect x="5" y="10.6" width="14" height="9.800" rx="2.800"/><path d="M8.200 10.600V7.800a3.800 3.800 0 017.600 0v2.800M12 14.400v2.200"/>', fill: '<rect x="2.800" y="6" width="18.400" height="12" rx="2.400"/><path d="M9.600 10L6.600 12l3 2M14.400 10l3 2-3 2"/>',
  queue: '<path d="M4 6.400h12M4 11.400h12M4 16.400h7M18 13v6.400M14.800 16.200h6.400"/>', mini: '<rect x="2.800" y="4.800" width="18.400" height="14.400" rx="2.800"/><rect x="11.800" y="11.200" width="6.800" height="5.200" rx="1.200" fill="currentColor"/>', expand: '<path d="M13.600 4.800h5.600v5.600M10.400 19.200H4.800v-5.600M19 5l-6 6M5 19l6-6"/>',
  mic: '<rect x="9" y="3" width="6" height="11.200" rx="3"/><path d="M5.600 11.600a6.400 6.400 0 0012.800 0M12 18v3"/>', apps: '<rect x="4" y="4" width="6.400" height="6.400" rx="2"/><rect x="13.600" y="4" width="6.400" height="6.400" rx="2"/><rect x="4" y="13.600" width="6.400" height="6.400" rx="2"/><path d="M16.800 13.600v6.400M13.600 16.800H20"/>',
  saber: '<path d="M10 14L20 4M4 20l3.400-3.400M6.600 13.600l3.800 3.800M14.600 14.600l5 5M4.400 4.400l5 5"/>', hoop: '<rect x="3.600" y="3.600" width="16.800" height="10.400" rx="2"/><ellipse cx="12" cy="12.600" rx="4.400" ry="1.300"/><path d="M8 13.200l1.200 6.600M16 13.200l-1.200 6.600M10.600 14l2.800 5.800M13.400 14l-2.800 5.800"/>',
  paw: '<path d="M12 12.200c2.600 0 5 2.800 5 5.200 0 1.800-1.400 2.600-2.800 2.200-1.400-.4-3-.4-4.400 0-1.400.4-2.800-.4-2.800-2.200 0-2.400 2.400-5.200 5-5.200z"/><ellipse cx="6" cy="10.600" rx="1.600" ry="2"/><ellipse cx="18" cy="10.600" rx="1.600" ry="2"/><ellipse cx="9.400" cy="6.400" rx="1.600" ry="2.200"/><ellipse cx="14.600" cy="6.400" rx="1.600" ry="2.200"/>',
  photo: '<rect x="3.400" y="4.600" width="17.200" height="14.800" rx="3"/><circle cx="8.600" cy="9.600" r="1.700"/><path d="M4 17.400l5-4.600 3.200 2.800 3.600-3.800 4.600 4.600"/>', note: '<path d="M5 4.600h14v9.800L14 19.400H5z"/><path d="M19 14.400h-5v5M8.400 9h7M8.400 12.400h4"/>',
  world: '<circle cx="12" cy="12" r="5.800"/><path d="M6.600 9.800C3.600 11.800 2 14 2.800 15.200c1.200 1.900 6.600.7 11.800-2.500S22.200 6.400 21.200 4.800c-.7-1.100-3.200-1-6.200 0"/>', moon: '<path d="M20 14.2A8.2 8.2 0 0 1 9.8 4a8.2 8.2 0 1 0 10.2 10.2z"/>', bone: '<path d="M7.200 9.400a2.300 2.300 0 10-3.400 2.800 2.300 2.300 0 103 3.200l7.800-4.600a2.300 2.300 0 103.800-2 2.300 2.300 0 10-3.200-3.600z"/>',
  bed: '<path d="M3 19v-6.400h18V19M3 16.400h18M5 12.600V7.400a1.600 1.600 0 011.600-1.600h10.800A1.600 1.600 0 0119 7.400v5.200"/><path d="M7.600 12.600v-1.400a1.200 1.200 0 011.200-1.200h2v2.600M13.200 12.600V10h2a1.200 1.200 0 011.200 1.200v1.400"/>', rotate: '<rect x="8.400" y="6.600" width="7.200" height="10.800" rx="1.800"/><path d="M4 9.600A8.600 8.600 0 0112 3.400M20 14.400a8.600 8.600 0 01-8 6.200M10.200 1.800L12.200 3.400l-1.600 2M13.800 22.200l-2-1.600 1.600-2"/>', move: '<path d="M12 3v18M3 12h18M9.400 5.600L12 3l2.600 2.600M9.400 18.400L12 21l2.600-2.600M5.600 9.400L3 12l2.600 2.600M18.400 9.400L21 12l-2.600 2.600"/>', tune: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.200"/><circle cx="9" cy="17" r="2.200"/>',
  fruit: '<path d="M12 7.400c-4.400-2.400-8 .6-8 5.200 0 4.400 3.200 8 5.600 8 1 0 1.600-.5 2.400-.5s1.400.5 2.400.5c2.400 0 5.600-3.600 5.600-8 0-4.600-3.600-7.600-8-5.200z"/><path d="M12 7.400c0-2.200 1-3.800 3-4.600M3 21L21 5"/>',
  ghost: '<path d="M5 20V11a7 7 0 0114 0v9l-2.300-2-2.300 2-2.400-2-2.400 2-2.300-2z"/><path d="M9.600 10.600v1.600M14.400 10.600v1.600"/>',
  glove: '<path d="M7 14.400V8.600A4.600 4.600 0 0111.600 4h2A5.400 5.400 0 0119 9.400c0 2.600-1 4-2 5.200v2.200H7z"/><path d="M7 13.600a3 3 0 010-5.600M7.600 20h9M10.600 9.600h3.400"/>',
  bowling: '<circle cx="8.600" cy="15" r="5.800"/><path d="M7 12.600h.1M9.800 12h.1M8.800 14.600h.1"/><path d="M16.800 3c1.300 0 2 1.100 2 2.400 0 1.500-.9 2-.9 3.600 0 2.200 2.300 3.600 2.300 7 0 2-.7 3.400-1.400 4.600h-3"/>',
  dart: '<circle cx="11" cy="13" r="8"/><circle cx="11" cy="13" r="4"/><path d="M11 13l8-8M16.600 4.600V7.400h2.800l2-2.200h-2.600V2.600z"/>',
  golf: '<path d="M9 18V3.400l8.600 3.800L9 11"/><ellipse cx="9" cy="18.600" rx="6" ry="2"/><circle cx="18" cy="18.400" r="1.500"/>',
  drum: '<ellipse cx="12" cy="10" rx="8" ry="3.200"/><path d="M4 10v6.400c0 1.800 3.600 3.200 8 3.200s8-1.400 8-3.200V10M8 12.800v6M16 12.800v6M3 3l6.600 6M21 3l-6.600 6"/>',
  piano: '<rect x="3" y="5" width="18" height="14" rx="2.200"/><path d="M9 19v-6M15 19v-6M7.400 5v7.600h3.200V5M13.400 5v7.600h3.200V5"/>',
  clay: '<path d="M7 9.600C7 6 9 3.600 12 3.600s5 2.400 5 6c0 2.600-2 3-2 5s2 2 2 3.600H7c0-1.600 2-1.600 2-3.600s-2-2.400-2-5z"/><path d="M4 20.600h16M9.400 7.600c.6-1 1.400-1.400 2.600-1.400"/>',
  planet: '<circle cx="12" cy="12" r="5"/><ellipse cx="12" cy="12" rx="10" ry="3.200" transform="rotate(-20 12 12)"/>',
  fish: '<path d="M3 12c2.600-4 6-5.600 9.600-5.600 3 0 5.400 2 6.400 5.600-1 3.600-3.400 5.600-6.400 5.600C9 17.600 5.600 16 3 12z" transform="translate(2.500 0)"/><path d="M5.600 12L2 8v8zM17.400 10.600h.1"/>',
  ruler: '<path d="M3.400 15.400L15.400 3.400l5.200 5.200-12 12z"/><path d="M7 12l2 2M10 9l2.600 2.600M13 6l2 2"/>',
  breathe: '<circle cx="12" cy="12" r="2.600"/><path d="M12 9.400C9 7.400 9 4.600 12 2.800c3 1.800 3 4.600 0 6.600zM12 14.600c3 2 3 4.800 0 6.600-3-1.800-3-4.600 0-6.600zM9.400 12c-2 3-4.800 3-6.600 0 1.800-3 4.600-3 6.600 0zM14.600 12c2-3 4.800-3 6.600 0-1.800 3-4.600 3-6.600 0z"/>',
  store: '<path d="M4.600 9.600V19a1.600 1.600 0 001.600 1.600h11.600a1.600 1.600 0 001.600-1.600V9.600M3 7l1.800-3.600h14.400L21 7c0 1.600-1.200 2.800-3 2.800S15 8.600 15 7c0 1.600-1.200 2.800-3 2.800S9 8.600 9 7c0 1.600-1.200 2.800-3 2.800S3 8.600 3 7z"/><path d="M9.600 20.600v-6h4.800v6"/>',
  palette: '<path d="M12 3.400a8.600 8.600 0 100 17.200c1.300 0 1.800-1 1.400-2-.6-1.500.2-2.900 1.900-2.900h2.300a3 3 0 003-3C20.600 7.400 16.800 3.400 12 3.400z"/><path d="M8 12.600h.1M9.200 8.200h.1M14 7.200h.1M17.200 10.600h.1" stroke-width="2.600"/>',
  table: '<path d="M3 8.500h18M5.500 8.500V19M18.500 8.500V19M3 8.500l2-3.500h14l2 3.500"/>',
  tree: '<path d="M12 3l5 6.500h-2.600l4 5.500H5.600l4-5.500H7zM12 15v6"/>',
  undo: '<path d="M8.400 5L4.400 9l4 4"/><path d="M4.600 9h9.600a5 5 0 010 10H9"/>',
  keyboard: '<rect x="2.600" y="6" width="18.800" height="12" rx="2.600"/><path d="M6.400 10h.1M9.600 10h.1M12.800 10h.1M16 10h.1M8 14h8"/>',
  clipboard: '<rect x="5.400" y="4.800" width="13.200" height="16" rx="2.600"/><path d="M9.200 4.800V3.200h5.600v1.600M9 11h6M9 15h4"/>',
  key: '<circle cx="8" cy="15.600" r="4.200"/><path d="M11 12.600l8.400-8.400M16 7.600l2.800 2.800"/>',
  phone: '<rect x="6.600" y="2.600" width="10.800" height="18.800" rx="2.800"/><path d="M10.800 18.400h2.400"/>',
  shift: '<path d="M12 4l7.600 8h-4v7H8.400v-7h-4z"/>', backspace: '<path d="M8.400 5.600h11a1.600 1.600 0 011.600 1.600v9.600a1.600 1.600 0 01-1.600 1.600h-11L2.800 12zM11.400 9.400l5 5M16.400 9.400l-5 5"/>',
  warn: '<path d="M12 3.800l9 15.800H3z"/><path d="M12 10v4.200M12 16.900v.1"/>', hand: '<path d="M8 12V5.600a1.500 1.500 0 013 0V11m0-.8V4.300a1.500 1.500 0 013 0V11m0-5a1.500 1.500 0 013 0v7.600c0 4.200-2 7-6 7-3 0-4.400-1.300-5.900-4L3.600 13c-.8-1.500 1.200-2.700 2.300-1.400L8 14"/>',
  check: '<path d="M5 12.600l4.600 4.600L19.400 7"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M18.400 5.600L17 7M7 17l-1.400 1.400"/>',
  calendar: '<rect x="4" y="5.400" width="16" height="15" rx="3"/><path d="M4 10h16M8.400 3.400v3.400M15.600 3.400v3.400"/>', clock: '<circle cx="12" cy="12" r="8.600"/><path d="M12 7v5l3.400 2"/>',
  cpu: '<rect x="6.400" y="6.400" width="11.200" height="11.200" rx="2.400"/><path d="M9.600 3v3M14.400 3v3M9.600 18v3M14.400 18v3M3 9.600h3M3 14.400h3M18 9.600h3M18 14.400h3"/>',
  user: '<circle cx="12" cy="8.400" r="3.800"/><path d="M4.600 20c.7-4 3.600-6 7.400-6s6.700 2 7.400 6"/>', link: '<path d="M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1"/>',
  news: '<rect x="3.600" y="5" width="16.800" height="14.400" rx="2.600"/><path d="M7 9h4.600v4H7zM14.600 9h2.600M14.600 13h2.600M7 16.200h10.200"/>', sun: '<circle cx="12" cy="12" r="4.200"/><path d="M12 3v2.200M12 18.800V21M3 12h2.200M18.800 12H21M5.600 5.600l1.600 1.600M16.800 16.800l1.600 1.600M18.400 5.600l-1.600 1.600M7.200 16.800l-1.600 1.600"/>', coin: '<circle cx="12" cy="12" r="8.600"/><path d="M14.800 9.200c-.6-1-1.600-1.400-2.800-1.400-1.600 0-2.900.8-2.900 2.100 0 3 5.900 1.200 5.900 4.200 0 1.300-1.300 2.100-3 2.100-1.300 0-2.400-.5-3-1.500M12 6.200v11.600"/>',
  bolt: '<path d="M13 3L5.600 13.200h5.200L10 21l7.800-10.600h-5.400z"/>', timer: '<circle cx="12" cy="13.400" r="7.600"/><path d="M12 9.400v4l2.600 1.600M9.600 3h4.800"/>', smile: '<circle cx="12" cy="12" r="8.600"/><path d="M8.400 13.600c.8 1.700 2.100 2.500 3.600 2.500s2.800-.8 3.600-2.500M9 9.600v.4M15 9.600v.4"/>', music: '<circle cx="7.400" cy="17.400" r="2.800"/><circle cx="17" cy="15.400" r="2.800"/><path d="M10.200 17.400V6.200l9.600-2v11.200"/>',
  comment: '<path d="M4 6.600A2.600 2.600 0 016.600 4h10.800A2.600 2.600 0 0120 6.600v7.200a2.600 2.600 0 01-2.600 2.600H11L6.600 20v-3.600A2.600 2.600 0 014 13.800z"/>',
};
const FILLED = {
  play: '<path d="M7 4.700v14.600c0 .9 1 1.500 1.800 1l11.300-7.300c.7-.5.7-1.500 0-2L8.800 3.700C8 3.200 7 3.800 7 4.700z"/>',
  pause: '<rect x="6" y="4.200" width="4.400" height="15.600" rx="1.500"/><rect x="13.600" y="4.200" width="4.400" height="15.600" rx="1.500"/>',
  heartOn: '<path d="M12 20.600S3.400 15.500 3.400 9.500A4.900 4.900 0 0112 6.500a4.900 4.900 0 018.600 3C20.600 15.500 12 20.600 12 20.600z"/>',
};
/** Ícones de dois tons: a primeira forma ganha um preenchimento leve. Só os que têm corpo fechado. */
const DUO = new Set('gyro camera audio mute home flame shorts star search gear heart curve modes cinema battery gun globe cube pen widgets vr eye trash lock fill mini mic apps hoop paw photo note world moon fruit ghost glove bowling dart golf drum piano clay planet fish ruler store palette tree keyboard clipboard key phone shift backspace warn sun calendar clock cpu user comment hand recenter'.split(' '));
export const icon = name => FILLED[name]
  ? `<svg class="ic fill" viewBox="0 0 24 24" aria-hidden="true">${FILLED[name]}</svg>`
  : `<svg class="ic${DUO.has(name) ? ' duo' : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

/* ------------------------------------------------------------------ componentes */

/** Cria um elemento. props: class, text, html, on:{}, data:{}, atributos comuns. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v;       // só com marcação do próprio sistema
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'data') Object.assign(el.dataset, v);
    else if (k === 'style' && typeof v === 'object') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k != null && k !== false));
  if (tag === 'button' && !props.type) el.type = 'button';
  return el;
}

export const iconButton = (name, label, onClick, cls = 'icon-btn') =>
  h('button', { class: cls, html: icon(name), 'aria-label': label, title: label, on: { click: onClick } });

/** Arraste único para dedo, mouse e pinça. Os handlers recebem {id, source, x, y, hand}. */
export function makeDrag(el, handlers) {
  el.dataset.drag = '';
  el.__drag = handlers;
  el.addEventListener('pointerdown', e => {
    if (e.button) return;
    const p = { id: 't' + e.pointerId, source: 'touch', x: e.clientX, y: e.clientY };
    if (handlers.start(p) === false) return;
    e.preventDefault(); e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch { /* ponteiro já solto */ }
    const move = ev => { if (ev.pointerId === e.pointerId) { p.x = ev.clientX; p.y = ev.clientY; handlers.move?.(p); } };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      for (const [n, f] of [['pointermove', move], ['pointerup', up], ['pointercancel', up]]) el.removeEventListener(n, f);
      handlers.end?.(p);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
  return el;
}

/** Slider que funciona com a janela inclinada: mede entre dois marcadores projetados. */
export function slider({ min = 0, max = 1, value = 0, label = '', onInput, onChange, onStart }) {
  const fill = h('div', { class: 'fillbar' }), buffer = h('div', { class: 'buffer' }), thumb = h('div', { class: 'thumb' });
  const a = h('span', { class: 'mark a' }), b = h('span', { class: 'mark b' });
  const el = h('div', { class: 'slider', role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': min, 'aria-valuemax': max },
    h('div', { class: 'track' }, buffer, fill, thumb, a, b));
  const api = {
    el, dragging: false, max, min,
    get value() { return value; },
    set(v, silent = true) {
      value = clamp(v, api.min, api.max);
      const k = api.max > api.min ? (value - api.min) / (api.max - api.min) * 100 : 0;
      fill.style.width = k + '%'; thumb.style.left = k + '%';
      el.setAttribute('aria-valuenow', Math.round(value * 100) / 100);
      if (!silent) onInput?.(value);
    },
    setMax(m) { api.max = m; el.setAttribute('aria-valuemax', m); },
    setBuffer(k) { buffer.style.width = clamp(k, 0, 1) * 100 + '%'; },
  };
  const at = q => {
    const p = window.horizon?.toScreen(q.x, q.y, el) ?? q;
    const A = a.getBoundingClientRect(), B = b.getBoundingClientRect();
    const dx = B.left - A.left, dy = B.top - A.top, len = dx * dx + dy * dy || 1;
    const k = clamp(((p.x - A.left) * dx + (p.y - A.top) * dy) / len, 0, 1);
    api.set(api.min + k * (api.max - api.min), false);
  };
  makeDrag(el, {
    start(p) { api.dragging = true; el.classList.add('dragging'); onStart?.(); at(p); },
    move: at,
    end() { api.dragging = false; el.classList.remove('dragging'); onChange?.(value); },
  });
  el.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (d) { e.preventDefault(); e.stopPropagation(); api.set(value + d * (api.max - api.min) / 20, false); onChange?.(value); }
  });
  api.set(value);
  return api;
}

export function toggle(on, label, onChange) {
  const el = h('button', { class: 'toggle' + (on ? ' on' : ''), role: 'switch', 'aria-checked': String(on), 'aria-label': label }, h('i'));
  el.addEventListener('click', () => { on = !on; el.classList.toggle('on', on); el.setAttribute('aria-checked', String(on)); onChange(on); });
  return el;
}

export function segmented(options, value, onChange) {
  const el = h('div', { class: 'seg', role: 'group' });
  const set = v => { value = v; for (const b of el.children) { b.classList.toggle('on', b.dataset.v === String(v)); b.setAttribute('aria-pressed', b.dataset.v === String(v)); } };
  for (const [v, label] of options) el.append(h('button', { text: label, data: { v }, on: { click: () => { if (String(value) !== String(v)) { set(v); onChange(v); } } } }));
  el.setValue = set; set(value);
  return el;
}

/* ------------------------------------------------------------------ painel espacial */

export class SpatialPanel {
  constructor(sys, el, { tilt = 0, lambda = 12 } = {}) {
    this.sys = sys; this.el = el; this.tilt = tilt; this.lambda = lambda;
    this.object = new StageObject(el);
    this.now = { yaw: 0, pitch: 0, dist: 2, scale: .84 };
    this.goal = { yaw: 0, pitch: 0, dist: 2, scale: 1 };
    this.shown = false; this.object.visible = false;
    this._e = new THREE.Euler(0, 0, 0, 'YXZ');
    sys.cssScene.add(this.object);
  }
  place(goal, instant) {
    Object.assign(this.goal, goal);
    this.goal.yaw = this.now.yaw + wrapPi(this.goal.yaw - this.now.yaw);     // caminho mais curto
    if (instant) Object.assign(this.now, this.goal);
  }
  /** from: pose de onde o painel sai (ao abrir) ou para onde vai (ao fechar), como o ícone do app. */
  show(on, instant = false, from = null) {
    if (on === this.shown) return;
    this.shown = on;
    clearTimeout(this._t);
    if (on) {
      this.object.visible = true;
      this.el.classList.add('fading');
      if (from) Object.assign(this.now, from); else if (!instant) this.now.scale = .84;
      requestAnimationFrame(() => requestAnimationFrame(() => this.shown && this.el.classList.remove('fading')));
      this.goal.scale = 1;
    } else {
      this.el.classList.add('fading');
      if (from) this.place(from); else this.goal.scale = .86;
      this._t = setTimeout(() => { this.object.visible = false; }, instant ? 0 : from ? 330 : 270);
    }
  }
  update(dt) {
    if (!this.object.visible) return;
    const n = this.now, g = this.goal, eye = this.sys.camera.position;
    for (const k in g) n[k] = damp(n[k], g[k], this.lambda, dt);
    this.fill = damp(this.fill || 0, this.full ? 1 : 0, 7, dt); if (this.full) this.ful = this.full; const F = this.fill > .001 && this.ful, grow = F ? 1 + (F.scale - 1) * this.fill : 1, pitch = n.pitch - (F ? F.drop * this.fill : 0);     // full: { scale, drop }, o vídeo enchendo a tela
    if (this.pose) {                                               // o cinema decide direção e inclinação por conta própria
      this.object.position.set(0, 0, -n.dist).applyQuaternion(this.pose).add(eye); this.object.quaternion.copy(this.face || this.pose); this.object.scale.setScalar(PX * n.scale * (this.size || 1)); return;
    }
    const cp = Math.cos(pitch);
    this.object.position.set(eye.x - Math.sin(n.yaw) * cp * n.dist, eye.y + Math.sin(pitch) * n.dist, eye.z - Math.cos(n.yaw) * cp * n.dist);
    this.object.quaternion.setFromEuler(this._e.set(pitch - this.tilt, n.yaw, 0));
    this.object.scale.setScalar(PX * n.scale * grow);
  }
  dispose() { clearTimeout(this._t); this.sys.cssScene.remove(this.object); this.el.remove(); }
}

/* ------------------------------------------------------------------ janelas */

class SpatialWindow {
  constructor(wm, opts) {
    Object.assign(this, { wm, id: opts.id, title: opts.title, opts });
    this.moved = false; this.resized = false; this.minimized = false; this.theater = false; this.mini = false; this.home = null;
    this.stage = h('div', { class: 'win-stage' });
    this.el = h('section', { class: 'win', data: { app: opts.id }, role: 'dialog', 'aria-label': opts.title }, this.stage);
    this.stage.append(...[].concat(opts.content));

    const grab = h('div', { class: 'win-grab', 'aria-label': 'Arrastar janela' }, h('i'));
    const size = h('button', { class: 'wb', html: icon('resize'), 'aria-label': 'Redimensionar' });
    this.bar = h('div', { class: 'win-bar' },
      h('button', { class: 'wb', html: icon('minus'), 'aria-label': 'Minimizar', on: { click: () => this.minimize() } }),
      grab,
      opts.resizable === false ? null : size,
      h('button', { class: 'wb close', html: icon('close'), 'aria-label': 'Fechar', on: { click: () => this.close() } }));
    this.el.append(this.bar);
    this.panel = new SpatialPanel(wm.sys, this.el);
    this.applySize();
    makeDrag(grab, this.#dragHandlers());
    makeDrag(size, this.#resizeHandlers());
    this.el.addEventListener('pointerdown', () => wm.focus(this), true);
  }

  applySize(size) {
    const s = size || this.size || this.opts.size(this.wm.sys.view.portrait);
    this.w = s.w; this.h = s.h;
    this.el.style.width = s.w + 'px'; this.el.style.height = s.h + 'px';
    this.opts.onResize?.(s.w, s.h);
  }

  #dragHandlers() {
    const sys = this.wm.sys;
    let off, dragged;
    return {
      start: p => {
        dragged = false;
        const a = sys.anglesAt(p.x, p.y), g = this.panel.now;
        off = { yaw: wrapPi(g.yaw - a.yaw), pitch: g.pitch - a.pitch, dist: g.dist, depth: p.hand?.depth };
        this.el.classList.add('dragging'); this.panel.lambda = 26; this.wm.focus(this); sys.sound.play('grab');
      },
      move: p => {
        const a = sys.anglesAt(p.x, p.y);
        const goal = { yaw: a.yaw + off.yaw, pitch: clamp(a.pitch + off.pitch, -1.2, 1.2) };
        if (this.mini) { this.follow = { yaw: wrapPi(goal.yaw - sys.gyro.yaw), pitch: goal.pitch - sys.gyro.pitch, own: true }; return; }
        // Aproximar ou afastar a mão traz ou empurra a janela.
        if (off.depth) goal.dist = clamp(off.dist * Math.pow(p.hand.depth / off.depth, 1.5), this.wm.R * .45, this.wm.R * 2.4);
        this.panel.place(goal); this.moved = true; dragged = true;
      },
      end: () => { this.el.classList.remove('dragging'); this.panel.lambda = 12; if (dragged && !this.mini) this.wm.drop(this); sys.sound.play('release'); },
    };
  }

  #resizeHandlers() {
    const sys = this.wm.sys;
    let s0;
    return {
      start: p => { s0 = { x: p.x, y: p.y, w: this.w, h: this.h }; sys.sound.play('grab'); this.wm.focus(this); },
      move: p => {
        const [dx, dy] = sys.unroll(p.x - s0.x, p.y - s0.y), k = this.panel.goal.dist / this.wm.R / this.wm.scale, o = this.opts;
        this.resized = true;
        // A janela cresce a partir do centro, por isso o fator 2.
        this.size = { w: Math.round(clamp(s0.w + dx * k * 2, o.minW || 460, o.maxW || 1500)), h: Math.round(clamp(s0.h + dy * k * 2, o.minH || 340, o.maxH || 1000)) };
        this.applySize(); this.wm.arrange();                    // as vizinhas abrem espaço enquanto esta cresce
      },
      end: () => sys.sound.play('release'),
    };
  }

  focus() { this.wm.focus(this); }
  minimize() {
    if (this.minimized) return;
    this.minimized = true; this.panel.show(false, false, this.wm.homeOf(this)); this.opts.onMinimize?.();
    this.wm.sys.sound.play('close'); this.wm.arrange(); this.wm.changed();
  }
  restore() {
    this.minimized = false; this.moved = false;
    this.wm.makeRoom(this); this.wm.bringToCenter(this);
    this.panel.show(true, false, this.wm.born(this)); this.opts.onRestore?.(); this.wm.sys.sound.play('open'); this.wm.changed();
  }
  close() {
    if (this.closed) return;
    this.closed = true; const keep = !!this.opts.keep?.();         // guardada: volta com o que tinha dentro, sem recarregar
    if (this.theater) this.wm.sys.setTheater(null);
    this.opts.onClose?.();
    this.panel.show(false, false, this.wm.homeOf(this));
    this.wm.sys.sound.play('close');
    this.wm.list = this.wm.list.filter(w => w !== this);
    if (!keep) setTimeout(() => this.panel.dispose(), 350);
    this.wm.arrange(); this.wm.changed();
  }
}

export class WindowManager {
  constructor(sys) {
    this.sys = sys;
    this.list = [];              // mais recente primeiro
    this.R = 2; this.scale = .5; this.hidden = false; this.baseYaw = 0; this.basePitch = 0;
    this.onchange = null; this.row = { left: [], mid: null, right: [] };
  }
  changed() { this.onchange?.(); }
  get(id) { return this.list.find(w => w.id === id); }
  get visible() { return this.list.filter(w => !w.minimized); }

  open(opts) {
    this.sys.windowOpened?.();
    const old = this.get(opts.id);
    if (old?.mini) { old.opts.onExpand?.(); return old; }
    if (old) { old.minimized ? old.restore() : (old.moved = false, this.bringToCenter(old)); return old; }
    const win = opts.reuse ? this.#revive(opts.reuse) : new SpatialWindow(this, opts);
    this.makeRoom(win);
    this.list.unshift(win); this.#toMid(win);
    this.arrange();
    const from = this.born(win);
    Object.assign(win.panel.now, win.panel.goal, from || { scale: .84 });
    win.panel.show(!this.hidden, false, from);
    this.focus(win); this.sys.sound.play('open'); this.changed();
    return win;
  }

  /** Monta uma janela sem mostrar. Ela aparece com open({ id, reuse }). */
  make(opts) { const win = new SpatialWindow(this, opts); win.closed = true; return win; }
  #revive(win) {
    Object.assign(win, { closed: false, minimized: false, moved: false, resized: false, theater: false, mini: false, home: null, follow: null, size: null });
    win.el.classList.remove('mini', 'idle', 'gone', 'playing'); win.pinned = false; Object.assign(win.panel, { full: null, fill: 0, lambda: 12, pose: null, face: null, size: 1 }); win.panel.object.front = 0; win.applySize(); return win;
  }

  /**
   * A janela nasce do ícone que foi tocado e volta para ele ao fechar. O lugar é guardado em relação ao
   * conjunto de janelas, porque a Dock pode já ter saído dali.
   */
  born(win) {
    const o = this.sys.takeOrigin?.(); if (!o) return null;
    win.home = { yaw: wrapPi(o.yaw - this.baseYaw), pitch: o.pitch - this.basePitch, dist: o.dist, px: o.px };
    const splash = h('div', { class: `win-splash ${o.color}`, html: art(o), 'aria-hidden': 'true' }); win.el.append(splash); setTimeout(() => splash.remove(), 620);
    return this.homeOf(win);
  }
  homeOf(win) {
    const a = win.home; if (!a || win.mini) return null;
    return { yaw: this.baseYaw + a.yaw, pitch: this.basePitch + a.pitch, dist: a.dist, scale: a.px / win.w * a.dist / (this.sys.view.f * PX) };
  }

  /** Com 4 janelas abertas, a mais antiga vai para a Dock. */
  makeRoom(except) {
    const others = this.visible.filter(w => w !== except && !w.mini);
    while (others.length >= MAX_WINDOWS) { const w = others.pop(); w.minimized = true; w.panel.show(false, false, this.homeOf(w)); w.opts.onMinimize?.(); this.sys.hint(`Cabem ${MAX_WINDOWS} janelas: ${w.title} foi guardada na Dock.`, 3200); }
  }
  bringToCenter(win) {
    this.list = [win, ...this.list.filter(w => w !== win)]; this.#toMid(win);
    this.arrange(); this.focus(win); this.changed();
  }
  focus(win) {
    if (this.focused === win && win.el.classList.contains('focus')) return;
    this.focused = win;
    for (const w of this.list) w.el.classList.toggle('focus', w === win);
    this.arrange();
  }

  /** Distância em que uma janela padrão cabe na tela, seja qual for o campo de visão. */
  relayout() {
    const { W, H, f, portrait } = this.sys.view;
    const base = portrait ? { w: 580, h: 820 } : { w: 1000, h: 560 };
    const top = (this.sys.view.top || 0) + 58;                                       // abaixo do botão de menu
    const room = portrait ? H - top - (this.sys.view.tight ? 14 : 220 * W * .92 / 580 + H * .035 + 8) : H * .87;
    const { sight } = this.sys.view, s = sight ? sight.W / base.w : Math.min(W * (portrait ? .92 : .95) / base.w, room / (base.h + 66), 1.1);       // no VR Box, a janela ocupa a parte da vista em que a lente é nítida
    this.R = f * PX / s; this.scale = s;
    // Centro do conjunto janela + barra; em retrato sobe para dar lugar à Dock.
    this.lift = portrait ? this.#hang(top, base.h * s / 2) : Math.atan(33 * s / f);
    for (const w of this.list) if (!w.resized && !w.theater && !w.mini) w.applySize();
    this.arrange();
  }

  /** Ângulo que encosta a borda de cima de um painel (meia altura em px) na linha `top` da tela. */
  #hang(top, half) { const { H, f } = this.sys.view; return Math.atan((H / 2 - top) / f) - Math.atan(half / f); }

  /* ---- fileira ---- */
  #docked(w) { return !w.closed && !w.minimized && !w.mini && !w.moved && !w.opts.anchor; }
  /** A janela vai para o meio; a que estava lá passa para o lado mais vazio. */
  #toMid(win) {
    if (win.opts.anchor) return; const r = this.row, i = r.left.indexOf(win), j = r.right.indexOf(win), old = r.mid; if (old === win) return;
    r.mid = win;
    if (i >= 0) { old ? r.left[i] = old : r.left.splice(i, 1); } else if (j >= 0) { old ? r.right[j] = old : r.right.splice(j, 1); }
    else if (old) (r.left.length <= r.right.length ? r.left : r.right).unshift(old);
  }
  #sync() {
    const r = this.row, live = w => this.#docked(w); r.left = r.left.filter(live); r.right = r.right.filter(live); if (r.mid && !live(r.mid)) r.mid = null;
    for (const w of this.list) if (live(w) && w !== r.mid && !r.left.includes(w) && !r.right.includes(w)) { if (!r.mid) r.mid = w; else (r.left.length <= r.right.length ? r.left : r.right).push(w); }
    if (!r.mid) r.mid = (r.left.length >= r.right.length ? r.left : r.right).shift() || null;                // fechou a do meio: a vizinha ocupa o lugar
    while (r.left.length > r.right.length + 1) r.right.push(r.left.pop()); while (r.right.length > r.left.length + 1) r.left.push(r.right.pop());
  }
  /** Meia largura e meia altura que uma janela ocupa na vista, em radianos, contando a barra de baixo. */
  #half(w, dist) { const k = PX * .5 / dist; return { x: Math.atan(w.w * k), y: Math.atan((w.h + 70) * k) }; }
  #hits(yaw, pitch, h, o) { const g = o.panel.goal, q = this.#half(o, g.dist); return Math.abs(wrapPi(yaw - g.yaw)) < h.x + q.x + GAP * .5 && Math.abs(pitch - g.pitch) < h.y + q.y; }

  /** Põe as janelas lado a lado. Cada uma começa onde a vizinha termina, então nenhuma cobre a outra. */
  arrange() {
    this.#sync(); const { top = 0, portrait, H } = this.sys.view, r = this.row, tools = this.visible.filter(w => w.opts.anchor === 'top' && !w.moved), free = this.visible.filter(w => w.moved && !w.mini && !w.theater);
    let wide = 0;
    for (const w of tools) {                   // paletas de ferramentas: no alto; o meio fica livre para o que elas criam
      const lift = this.#hang(portrait ? top + 58 : this.sys.view.sight ? (H - this.sys.view.sight.H) / 2 : H * .04, w.h * this.scale / 1.8), dist = this.R * (portrait ? 1.04 : .9);
      w.panel.place({ yaw: this.baseYaw, pitch: this.basePitch + lift, dist }); wide = Math.max(wide, this.#half(w, dist).x);
    }
    const n = (r.mid ? 1 : 0) + r.left.length + r.right.length + free.length, back = this.R * BACK[Math.min(n, BACK.length) - 1 || 0], pitch = this.basePitch + this.lift;
    const put = (w, yaw) => { if (!w.theater) w.panel.place({ yaw: this.baseYaw + yaw, pitch, dist: back * (w === this.focused && n > 1 ? .985 : 1) }); };
    const side = (list, s, edge) => {          // s: +1 esquerda, -1 direita
      for (const w of list) {
        const h = this.#half(w, back * .985); let yaw = edge + GAP + h.x;
        for (let t = 0; t < 4; t++) { const o = free.find(f => this.#hits(this.baseYaw + s * yaw, pitch, h, f)); if (!o) break; yaw = Math.max(yaw + .02, s * wrapPi(o.panel.goal.yaw - this.baseYaw) + this.#half(o, o.panel.goal.dist).x + GAP + h.x); }
        put(w, s * yaw); edge = yaw + h.x;
      }
    };
    const blocked = r.mid && (wide || free.some(f => this.#hits(this.baseYaw, pitch, this.#half(r.mid, back), f)));
    if (r.mid && !blocked) { put(r.mid, 0); const e = this.#half(r.mid, back * .985).x; side(r.left, 1, e); side(r.right, -1, e); }
    else { side(r.mid ? [r.mid, ...r.left] : r.left, 1, wide); side(r.right, -1, wide); }
  }

  /** Soltou uma janela arrastada: perto da fileira ela entra na ordem; longe, fica onde está, se não cobrir ninguém. */
  drop(win) {
    if (win.opts.anchor) return; const g = win.panel.goal, h = this.#half(win, g.dist), others = this.visible.filter(w => w !== win && !w.mini);
    const inRow = others.some(w => !w.moved && !w.opts.anchor) && Math.abs(g.pitch - this.basePitch - this.lift) < .3 && Math.abs(wrapPi(g.yaw - this.baseYaw)) < 1.9, over = others.some(o => this.#hits(g.yaw, g.pitch, h, o));
    if (!inRow && !over) { this.arrange(); return; }
    // Reconstrói a fileira pela posição de cada uma, da esquerda para a direita.
    win.moved = false; const r = this.row, all = [...r.left, r.mid, ...r.right].filter(w => w && w !== win), rel = w => wrapPi(w.panel.goal.yaw - this.baseYaw); all.push(win);
    all.sort((a, b) => rel(b) - rel(a)); const m = Math.floor((all.length - 1) / 2) + (all.length % 2 ? 0 : rel(all[Math.floor((all.length - 1) / 2)]) > -rel(all[Math.floor(all.length / 2)]) ? 1 : 0);
    r.mid = all[m]; r.left = all.slice(0, m).reverse(); r.right = all.slice(m + 1); this.arrange(); this.sys.sound.play('snap');
  }

  /** Gira o conjunto de janelas em torno da pessoa, sem mexer no mundo. */
  turn(d) { this.baseYaw += d; for (const w of this.list) { w.panel.goal.yaw += d; w.panel.now.yaw += d; } }

  /** Traz tudo de volta para a frente do usuário. */
  recenter(yaw, pitch) {
    this.baseYaw = yaw; this.basePitch = pitch;
    for (const w of this.list) w.moved = false;
    this.arrange();
  }

  setHidden(on) {
    this.hidden = on;
    for (const w of this.visible) w.panel.show(!on);
  }

  setTheater(win, on) {
    win.theater = on; win.el.classList.toggle('theater', on);
    for (const w of this.visible) if (w !== win) w.panel.show(!on);
    if (!on) { win.applySize(); win.moved = false; this.arrange(); }
  }

  /** Miniatura: sai do arco de janelas e acompanha o olhar num canto da vista. */
  setMini(win, on) {
    if (win.mini === on) return;
    win.mini = on; win.moved = false; win.follow = null; win.el.classList.toggle('mini', on); win.panel.lambda = on ? 5 : 12; if (!on) win.panel.place({ scale: 1 });
    win.applySize(on ? { w: MINI_W, h: MINI_W * 9 / 16 + 58 } : null);
    if (!on) { this.makeRoom(win); this.bringToCenter(win); } else { if (this.focused === win) { this.focused = null; win.el.classList.remove('focus'); } this.arrange(); }
    this.changed();
  }
  #corner(win) {
    const { sys } = this, { view, gyro } = sys, c = Math.abs(Math.cos(gyro.roll)), s = Math.abs(Math.sin(gyro.roll)), { W: vw, H: vh } = view.sight || view, W = vw * c + vh * s, H = vh * c + vw * s, k = this.scale;
    // Mede pela quina de fora: longe do centro a tela plana estica tudo, e a conta pelo meio passava da borda.
    const right = (W / 2 - 12 - view.inset * c) / view.f, high = (H / 2 - (view.portrait && c > .7 ? view.top + 62 : 14)) / view.f, side = Math.atan(right * Math.cos(Math.atan(high * Math.cos(Math.atan(right))))), half = Math.atan(win.w * k / 2 * Math.cos(side) / view.f), yaw = -Math.max(0, side - half);
    const top = Math.atan(high * Math.cos(side)), tall = Math.atan(win.h * k / 2 * Math.cos(yaw) / view.f);
    const o = win.follow?.own ? win.follow : { yaw, pitch: Math.max(0, top - tall) };
    win.panel.place({ yaw: gyro.yaw + o.yaw, pitch: clamp(gyro.pitch + o.pitch, -1.4, 1.4), dist: this.R * .82, scale: .82 * Math.cos(o.yaw) * Math.cos(o.pitch) });
  }

  update(dt) { for (const w of this.list) { if (w.mini && !w.closed && !w.pinned) this.#corner(w); w.panel.update(dt); } }
}

/* ------------------------------------------------------------------ interação */

const HAND_REACH = 34, HAND_STICK = 11, FINGER_REACH = 14;       // tolerância em volta de cada botão, em pixels da tela
const PALM_PAUSE_S = 1.1;                                       // palma parada até pausar um jogo
const DWELL_S = 1.1, GAZE_S = 1.35, MINI_W = 440;

export class InteractionManager {
  constructor(sys) {
    this.sys = sys;
    this.ptr = { left: this.#pointer('left'), right: this.#pointer('right'), gaze: this.#pointer('gaze') };
    this.momentum = [];
    this.tick = 0;
    this.#bindTouch();
  }
  #pointer(id) { return { id, source: 'hand', x: 0, y: 0, down: false, hover: null, ray: new THREE.Ray() }; }

  update(dt) {
    this.tick++;
    const { hands, state, box } = this.sys;
    for (const hand of box?.on ? [...hands.hands, box.gaze] : hands.hands) {
      const p = this.ptr[hand.side];
      p.hand = hand; p.x = hand.cursor.x; p.y = hand.cursor.y;
      const events = hand.events.splice(0);
      for (let i = events.length - 1; i >= 0; i--) if (this.sys.tour?.handEvent(events[i], hand)) events.splice(i, 1);
      if (state.gameCapture && hand.gaze) { hand.pointing = true; events.length = 0; if (hand.visible) this.#hover(p, hand, dt); else this.#setHover(p, p.over = null); continue; }
      // No filme as mãos descansam: uma pinça ou a palma aberta chamam os botões de volta.
      if (this.sys.cinema?.locked && !this.sys.cards.top) { hand.pointing = false; hand.hold = 0; if (events.includes('pinchstart') || events.includes('palm')) this.sys.cinema.wake(); continue; }
      // Escaneando a sala, só a palma aberta fala: ela abre as escolhas.
      if (this.sys.scan?.active && !this.sys.cards.top) { this.#setHover(p, null); hand.pointing = false; hand.hold = 0; if (events.includes('palm')) this.sys.scan.menu(); continue; }
      if (state.gameCapture) { this.#release(p, true); this.#setHover(p, null); hand.hold = 0; hand.pointing = false; if (!this.#gameHand(p, hand, events)) this.sys.arena?.handEvents(hand, events); continue; }
      hand.pointing = true;
      if (hand.visible) this.#hover(p, hand, dt); else p.over = null;
      for (const ev of events) {
        if (ev === 'appear') this.sys.sound.play('handOn');
        else if (ev === 'vanish') { this.#setHover(p, null); if (!hand.gaze) this.sys.sound.play('handOff'); }
        else if (ev === 'pinchstart') this.#down(p);
        else if (ev === 'pinchend') this.#release(p, false);
        else if (ev === 'pinchcancel') this.#release(p, true);
        else if (ev === 'palm') this.sys.toggleMenu();
      }
      if (p.down) this.#move(p, dt);
    }
    for (const ev of hands.pairEvents.splice(0)) {
      if (this.sys.tour?.handEvent(ev)) continue;
      if (state.gameCapture) { if (ev === 'join') this.sys.arena?.reload(); }
      else if (ev === 'doubletap') this.sys.toggleMode();
    }
    this.#inertia(dt);
  }

  /**
   * Num jogo a mão pertence a ele, menos em dois gestos: a palma aberta e parada pausa, e uma pinça em cima de um
   * botão do placar aperta o botão. Devolve true quando a mão foi usada aqui.
   */
  #gameHand(p, hand, events) {
    const { sys } = this, { arena } = sys; if (!arena || !hand.visible) { p.near?.classList.remove('near'); p.near = null; return false; }
    const k = arena.holding?.(hand) ? 0 : clamp((hand.palmTime - .3) / PALM_PAUSE_S, 0, 1), hud = this.hudEl ??= document.getElementById('arena-hud');
    if (k !== p.palm) { p.palm = k; hud.style.setProperty('--palm', Math.max(this.ptr.left.palm || 0, this.ptr.right.palm || 0).toFixed(2)); }
    if (k >= 1 && !p.paused) { p.paused = true; hand.palmLatched = true; p.palm = 0; hud.style.setProperty('--palm', 0); arena.pause(); return true; } if (!hand.palmTime) p.paused = false;
    if (arena.bars) return false;                                     // estes já cuidam dos próprios botões
    const s = hand.shown, U = Math.max(sys.view.W, sys.view.H), q = sys.toScreen((s[12] + s[24]) / 2 * U, (s[13] + s[25]) / 2 * U); let best = null, bd = sys.box.on ? 9 : 18;
    for (const b of hud.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (!r.width) continue; const d = Math.hypot(Math.max(r.left - q.x, 0, q.x - r.right), Math.max(r.top - q.y, 0, q.y - r.bottom)); if (d < bd) { bd = d; best = b; } }
    if (best !== p.near) { p.near?.classList.remove('near'); best?.classList.add('near'); p.near = best; }
    if (!best || !events.includes('pinchstart')) return false;
    best.classList.remove('near'); p.near = null; best.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); best.click(); sys.sound.play('click'); return true;
  }

  /** Alguma mão está com a mira sobre este elemento? */
  over(el) { return Object.values(this.ptr).some(p => p.hand?.visible && p.over && el.contains(p.over) && (!p.hand.gaze || p.hand.low)); }     // o olhar está sempre sobre alguma coisa: só conta na parte de baixo
  /**
   * Alguém está usando este elemento? Conta pinçar e passar a mira por ele. Mira esquecida em cima, só tremendo, não conta:
   * a referência acompanha a mão devagar, então só um movimento de verdade se afasta dela.
   */
  busy(el, dt) {
    let on = false; const r = el.getBoundingClientRect();
    for (const p of Object.values(this.ptr)) {
      if (!p.hand?.visible || !p.over || !el.contains(p.over) || (p.hand.gaze && !p.hand.low)) { p.rest = null; continue; }
      const q = this.sys.toScreen(p.x, p.y, el), x = (q.x - r.left) / (r.width || 1), y = (q.y - r.top) / (r.width || 1), o = p.rest; if (!o || o.el !== el) { p.rest = { el, x, y }; on = true; continue; }
      if (p.down || Math.hypot(x - o.x, y - o.y) > .035) on = true; const k = 1 - Math.exp(-dt / .7); o.x += (x - o.x) * k; o.y += (y - o.y) * k;
    }
    return on;
  }
  /** Um ponteiro deixou de existir. */
  drop(id) { const p = this.ptr[id]; this.#release(p, true); this.#setHover(p, p.over = null); if (p.hand) p.hand.visible = false; }

  /** No VR Box a vista tem menos pixels para o mesmo ângulo. O olhar é preciso e não precisa de tanta folga. */
  #reach(hand) { const k = hand?.gaze ? .3 : this.sys.box?.on ? .6 : 1; return { reach: HAND_REACH * k, stick: HAND_STICK * k }; }
  #hover(p, hand, dt) {
    if (p.down) return;
    if ((this.tick + (hand.side === 'left' ? 1 : 0)) % 2 === 0) {       // um teste a cada dois quadros por mão
      const { el, tap, snap } = pickAt(this.sys, p.x, p.y, { ...this.#reach(hand), keep: p.hover });
      this.#setHover(p, tap); p.over = el;
      const panel = el?.closest?.('#spatial');
      hand.snap = tap && !tap.matches('[data-drag]') ? snap : null;
      hand.hitDist = panel ? this.sys.wm.R * (el.closest('.card3d') ? .79 : .97) : 2;
      if (!el) { this.sys.rayFrom(p.x, p.y, p.ray); const d = this.sys.worldApp?.hover?.(p); if (d) hand.hitDist = d; }
    }
    this.#dwell(p, hand, dt);
  }
  /** Opcional: manter a mira parada num botão clica sozinho, sem pinça. */
  #dwell(p, hand, dt) {
    if (!(this.sys.settings.dwell || (hand.gaze && this.sys.settings.boxGaze)) || !p.hover || p.hover.matches('[data-drag]')) { p.dwell = 0; hand.hold = 0; return; }
    if (p.dwell < 0) return;
    // Uma folha abre bem no meio do olhar: o botão que caiu ali só conta depois que a cabeça se mexe.
    const card = this.sys.cards.top; if (hand.gaze && card && !card.awake) { const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.sys.camera.quaternion); card.look ??= d; if (card.look.angleTo(d) > .07) card.awake = true; else { p.dwell = 0; hand.hold = 0; return; } }
    const full = hand.gaze ? GAZE_S : DWELL_S; p.dwell = (p.dwell || 0) + dt; hand.hold = clamp((p.dwell - .3) / (full - .3), 0, 1);
    if (p.dwell >= full) { p.dwell = -1; hand.hold = 0; this.#click(p, p.hover); }
  }
  #setHover(p, el) {
    if (p.hover === el) return;
    const now = performance.now();
    if (p.hover) { p.hover.classList.remove('hover'); p.lastHover = p.hover; p.hoverEnd = now; }
    p.hover = el || null; p.hoverAt = now; p.dwell = 0;
    if (p.hand) { p.hand.hot = !!el; if (!el) p.hand.snap = null; }
    if (el) { el.classList.add('hover'); this.sys.sound.play('hover'); }
  }

  #down(p) {
    const now = performance.now();
    let { el, tap } = pickAt(this.sys, p.x, p.y, { ...this.#reach(p.hand), keep: p.hover });
    // Fechar os dedos empurra a mira. O botão que já estava destacado é o que a pessoa quis tocar.
    const aimed = p.hover?.isConnected ? now - p.hoverAt > 130 && p.hover : !this.sys.worldApp && p.lastHover?.isConnected && now - p.hoverEnd < 340 && p.lastHover;
    if (aimed && aimed !== tap && !(tap && aimed.contains(tap))) el = tap = aimed;
    Object.assign(p, { down: true, t0: now, sx: p.x, sy: p.y, lx: p.x, ly: p.y, moved: false, held: false, fired: false, drag: null, world: false, scroll: null, scrolled: 0, tap: null, target: el, vx: 0, vy: 0 });
    this.momentum = this.momentum.filter(m => !m.el.contains(el));
    const win = el?.closest?.('.win');
    if (win) this.sys.wm.focus(this.sys.wm.list.find(w => w.el === win) || this.sys.wm.focused);

    const drag = el?.closest?.('[data-drag]');
    if (drag?.__drag) { if (drag.__drag.start(p) !== false) p.drag = drag.__drag; return; }
    if (!el) {
      this.sys.rayFrom(p.x, p.y, p.ray);
      p.world = this.sys.worldApp ? !!this.sys.worldApp.down(p) : !!this.sys.env?.touch?.(p);
      if (p.world) return;
    }
    p.tap = tap; p.repeat = tap?.dataset.repeat != null;
    if (!tap) return;
    tap.classList.add('pressed'); setTimeout(() => tap.classList.remove('pressed'), 420);
    // Fora de uma lista não há o que rolar: o clique vale já ao encostar os dedos, sem esperar soltar.
    if (!findScroller(el, true) && !findScroller(el, false)) { p.fired = true; this.#click(p, tap); } else this.sys.sound.play('press');
  }

  #move(p, dt) {
    const hand = p.hand;
    if (p.drag) { p.drag.move?.(p); return; }
    if (p.world) { this.sys.rayFrom(p.x, p.y, p.ray); this.sys.worldApp?.move?.(p, dt); return; }
    const age = (performance.now() - p.t0) / 1000;
    if (p.fired) { if (p.repeat && age > .45 && performance.now() - (p.lastRepeat || 0) > 70) { p.lastRepeat = performance.now(); this.#click(p, p.tap); } return; }
    const dx = p.x - p.sx, dy = p.y - p.sy, slack = Math.max(this.sys.box?.on ? 9 : 18, Math.max(this.sys.view.W, this.sys.view.H) * .026);
    if (!p.moved && p.target && Math.hypot(dx, dy) > slack) {
      const [ex, ey] = this.sys.unroll(dx, dy), side = Math.abs(ex) > Math.abs(ey);
      p.scroll = findScroller(p.target, side) || findScroller(p.target, !side);
      if (p.scroll) { p.moved = true; hand.hold = 0; p.tap?.classList.remove('pressed'); }
      p.lx = p.x; p.ly = p.y;
    }
    if (p.scroll) {
      const [ex, ey] = this.sys.unroll(p.x - p.lx, p.y - p.ly);
      const k = p.target.closest('#spatial') ? 1 / this.sys.wm.scale : 1;
      const d = (p.scroll.horizontal ? ex : ey) * k;
      if (p.scroll.horizontal) p.scroll.el.scrollLeft -= d; else p.scroll.el.scrollTop -= d;
      p.scrolled += d; p.vy += (d / Math.max(dt, .008) - p.vy) * .3;
      p.lx = p.x; p.ly = p.y;
      return;
    }
    // Pinça parada no vazio abre o menu. Em cima de um botão, ela é sempre um clique.
    if (p.held || p.tap || Math.hypot(dx, dy) > slack * 2) { hand.hold = 0; return; }
    hand.hold = clamp((age - .3) / (HOLD_MENU_S - .3), 0, 1);
    if (age >= HOLD_MENU_S) { p.held = true; hand.hold = 0; this.sys.toggleMenu(); }
  }

  #release(p, cancelled) {
    if (!p.down) return;
    p.down = false;
    if (p.hand) p.hand.hold = 0;
    p.tap?.classList.remove('pressed');
    if (p.drag) { p.drag.end?.(p); return; }
    if (p.world) { this.sys.worldApp?.up?.(p); return; }
    if (p.fired || p.held) return;
    const age = performance.now() - p.t0;
    if (p.scroll) {
      // Pinça curta que mal rolou era um clique com a mão tremendo.
      if (p.tap && age < 420 && Math.abs(p.scrolled) < 46) { if (p.scroll.horizontal) p.scroll.el.scrollLeft += p.scrolled; else p.scroll.el.scrollTop += p.scrolled; this.#click(p, p.tap); return; }
      if (Math.abs(p.vy) > 60) this.momentum.push({ ...p.scroll, v: p.vy });
      return;
    }
    if (cancelled && age > 1500) return;             // a câmera perdeu a mão no meio da pinça: o clique ainda vale
    this.#click(p, p.tap || p.target);
  }

  #click(p, t) {
    if (!t?.isConnected) return;
    if (t.tagName === 'IFRAME') { t.dispatchEvent(new CustomEvent('handtap', { bubbles: true, detail: { x: p.sx ?? p.x, y: p.sy ?? p.y } })); return; }
    if (this.sys.box.on && t.closest('a[href]')) { this.sys.toast('Isso abre em outra página', 'Sairia do VR Box. Abra depois, com o celular na mão.', 'external'); return; }
    const real = t.closest('[data-touch-only]'); if (real) { this.sys.toast('Aqui o celular pede o dedo', real.dataset.touchOnly || 'O celular só libera isto com um toque real na tela.', 'phone'); return; }
    if (t.matches(TAPPABLE)) { this.sys.sound.play(t.classList.contains('key') ? 'key' : 'click'); if (!this.sys.box.on) buzz(9); }
    if (p.hand) p.hand.ping = 1;
    t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: p.sx ?? p.x, clientY: p.sy ?? p.y }));
  }

  #inertia(dt) {
    for (const m of this.momentum) {
      if (m.horizontal) m.el.scrollLeft -= m.v * dt; else m.el.scrollTop -= m.v * dt;
      m.v *= Math.exp(-3.6 * dt);
    }
    this.momentum = this.momentum.filter(m => Math.abs(m.v) > 20 && m.el.isConnected);
  }

  /**
   * Toque nos painéis 3D. Eles se movem com o giroscópio, então o ponto em que o dedo desce e o ponto
   * em que sobe podem cair em elementos diferentes, e o clique nativo se perde. Vale o botão em que o dedo desceu.
   */
  #bindPanelTaps() {
    let t = null;
    const fire = tap => {
      if (!tap.isConnected) return;
      this.sys.sound.play(tap.classList.contains('key') ? 'key' : 'click');
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
      ev.fromTouch = true; tap.dispatchEvent(ev);
    };
    document.addEventListener('pointerdown', e => {
      clearTimeout(t?.timer); t = null;
      if (!e.isPrimary || e.button !== 0 || (this.sys.state.game && !this.sys.cards.top) || !e.target.closest?.('#spatial')) return;
      const { tap } = pickAt(this.sys, e.clientX, e.clientY, { reach: FINGER_REACH, touch: true });
      if (tap && !tap.closest('[data-drag]')) t = { tap, id: e.pointerId, x: e.clientX, y: e.clientY, up: 0, timer: 0 };
    }, true);
    document.addEventListener('pointercancel', () => { t = null; }, true);
    document.addEventListener('pointerup', e => {
      if (!t || e.pointerId !== t.id) return;
      if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > 16) { t = null; return; }
      const mine = t; mine.up = performance.now();
      mine.timer = setTimeout(() => { if (t === mine) { t = null; mine.done = performance.now(); this._late = mine; fire(mine.tap); } }, 90);     // o clique nativo não veio
    }, true);
    document.addEventListener('click', e => {
      if (!e.isTrusted || e.detail === 0) return;                       // teclado físico e cliques refeitos passam direto
      if (this._late && performance.now() - this._late.done < 500) { this._late = null; e.stopImmediatePropagation(); e.preventDefault(); return; }   // chegou tarde: já foi atendido
      if (!t?.up) return;
      const { tap, timer } = t; clearTimeout(timer); t = null;
      if (e.target.closest?.(TAPPABLE) === tap) return;                 // o nativo acertou
      e.stopImmediatePropagation(); e.preventDefault(); fire(tap);
    }, true);
  }

  /** Modo híbrido: o DOM já recebe toques nativos; aqui tratamos som e o fundo 3D. */
  #bindTouch() {
    const { sys } = this, canvas = sys.worldCanvas, touches = new Map();
    let pinch0 = null, lastTap = 0;
    this.#bindPanelTaps();
    document.addEventListener('click', e => {
      if (e.isTrusted && !sys.state.gameCapture) {
        const t = e.target.closest?.(TAPPABLE);
        if (t) sys.sound.play(t.classList.contains('key') ? 'key' : 'click');
      }
    }, true);
    for (const ev of ['gesturestart', 'dblclick', 'contextmenu']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });

    canvas.addEventListener('pointerdown', e => {
      const p = { id: 't' + e.pointerId, source: 'touch', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, t0: performance.now(), button: e.button, ray: new THREE.Ray() };
      touches.set(e.pointerId, p);
      try { canvas.setPointerCapture(e.pointerId); } catch { /* sem captura */ }
      sys.rayFrom(p.x, p.y, p.ray);
      p.world = e.button === 0 && !sys.cards.top && !!sys.worldApp?.down(p);
      if (touches.size === 2 && !p.world) {
        const [a, b] = [...touches.values()], w = sys.wm.focused;
        if (w && !a.world) pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: w.panel.goal.dist, w };
      }
    });
    canvas.addEventListener('pointermove', e => {
      const p = touches.get(e.pointerId);
      if (!p) { if (e.pointerType === 'mouse') sys.worldApp?.mouse?.(e.clientX, e.clientY); return; }
      p.x = e.clientX; p.y = e.clientY;
      if (p.world) { sys.rayFrom(p.x, p.y, p.ray); sys.worldApp?.move?.(p, .016); return; }
      if (pinch0 && touches.size === 2) {
        const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        pinch0.w.moved = true;
        pinch0.w.panel.place({ dist: clamp(pinch0.dist * pinch0.d / Math.max(20, d), sys.wm.R * .45, sys.wm.R * 2.4) });
        return;
      }
      sys.look((p.x - p.lx) / sys.view.f, (p.y - p.ly) / sys.view.f);
      p.lx = p.x; p.ly = p.y;
    });
    const up = e => {
      const p = touches.get(e.pointerId);
      if (!p) return;
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch0 = null;
      if (p.world) { sys.worldApp?.up?.(p); return; }
      const now = performance.now();
      if (now - p.t0 < 260 && Math.hypot(p.x - p.sx, p.y - p.sy) < 10 && !sys.state.game) {
        if (!sys.worldApp && sys.env?.touch?.(p)) { lastTap = 0; return; }              // um objeto do mundo
        if (now - lastTap < 380) { lastTap = 0; sys.toggleMode(); } else lastTap = now;
      }
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  }
}

export function findScroller(el, horizontal) {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (horizontal && e.scrollWidth > e.clientWidth + 2 && /auto|scroll/.test(cs.overflowX)) return { el: e, horizontal: true };
    if (!horizontal && e.scrollHeight > e.clientHeight + 2 && /auto|scroll/.test(cs.overflowY)) return { el: e, horizontal: false };
  }
  return null;
}
