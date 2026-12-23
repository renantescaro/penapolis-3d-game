import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapData, Place } from './mapTypes';

/** Tipos de lugar (mesmos códigos do pipeline). */
export const PT = { generic: 0, church: 1, gas: 2, pharmacy: 3, mechanic: 4, hospital: 5, school: 6 } as const;

const BOARD_H = 0.8;
const POOL = 70; // placas com texto legível ao mesmo tempo (as mais próximas)
const TEXT_RANGE = 110; // m (mais longe que isso o texto nem dá para ler)
const CW = 512, CH = 128; // canvas de cada placa

type Style = { bg: string; fg: string };
const TYPE_STYLE: Record<number, Style> = {
  [PT.church]: { bg: '#5d4037', fg: '#fff3e0' },
  [PT.gas]: { bg: '#c62828', fg: '#ffffff' },
  [PT.pharmacy]: { bg: '#1b8f3a', fg: '#ffffff' },
  [PT.mechanic]: { bg: '#263238', fg: '#ffb300' },
  [PT.hospital]: { bg: '#ffffff', fg: '#c62828' },
  [PT.school]: { bg: '#1565c0', fg: '#ffffff' },
};
const GENERIC: Style[] = [
  { bg: '#1d4e89', fg: '#ffffff' }, { bg: '#b8322a', fg: '#ffffff' }, { bg: '#2e7d32', fg: '#ffffff' },
  { bg: '#f2c12e', fg: '#1a1a1a' }, { bg: '#6a1b9a', fg: '#ffffff' }, { bg: '#ef6c00', fg: '#ffffff' },
  { bg: '#00838f', fg: '#ffffff' }, { bg: '#263238', fg: '#ffffff' }, { bg: '#fafafa', fg: '#1d3557' },
  { bg: '#ad1457', fg: '#ffffff' },
];
/** Bar, boteco ou pub (pelo nome: o mapa não separa esse tipo). "Barbearia" não conta. */
export const isBar = (p: Place) => p.t === PT.generic && /(^|[\s.'"&-])(bar|boteco|pub)($|[\s.'"&-])/i.test(p.n);
const fold = (n: string) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export type FoodKind = 'pizza' | 'lanche' | 'sushi' | 'acai' | 'doce' | 'prato';
/** Restaurante, lanchonete, pizzaria, sorveteria... (pelo nome); null se não for. Bares ficam de fora. */
export function foodKind(p: Place): FoodKind | null {
  if (p.t !== PT.generic || isBar(p)) return null;
  const s = fold(p.n);
  if (/planejad|moveis|marcenar|utilidades|embalage|distribuidora|racoes|salao|beleza|moda|infantil|cosmet|roupa/.test(s)) return null;
  if (/pizz/.test(s)) return 'pizza';
  if (/sushi|japones|temaki|oriental|yakisoba/.test(s)) return 'sushi';
  if (/acai|sorvet|gelat|picole|milk ?shake/.test(s)) return 'acai';
  if (/lanche|burger|hamburg|hot ?dog|pastel|esfih|salgad|food|espetinho|crepe|tapioca/.test(s)) return 'lanche';
  if (/doce|confeit|bolo|brigadeir|cafeteria|^cafe |coffee|bomboni|chocolat/.test(s)) return 'doce';
  if (/restaurante|marmit|churrasc|cozinha|\bgrill\b|self.?service|comida|cantina|bistro|steak|refeic|galeto|frango|peixaria/.test(s)) return 'prato';
  return null;
}
/** Barbearia (pelo nome). */
export const isBarber = (p: Place) => p.t === PT.generic && /barbearia|barber|^gui cortes$/i.test(p.n);
const BARBER_STYLE: Style[] = [{ bg: '#111111', fg: '#f5f5f5' }, { bg: '#1d2b4f', fg: '#ffffff' }, { bg: '#7a1f1f', fg: '#ffffff' }];
// placas de boteco: cores de cerveja
const BAR_STYLE: Style[] = [
  { bg: '#ffcc00', fg: '#b71c1c' }, { bg: '#b71c1c', fg: '#ffe082' }, { bg: '#1b5e20', fg: '#fff8e1' }, { bg: '#0d47a1', fg: '#ffcc00' },
];
export function nameHash(n: string) {
  let h = 0;
  for (let i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) >>> 0;
  return h;
}
function styleOf(p: Place): Style {
  if (TYPE_STYLE[p.t]) return TYPE_STYLE[p.t];
  const h = nameHash(p.n);
  if (isBarber(p)) return BARBER_STYLE[h % BARBER_STYLE.length];
  return isBar(p) ? BAR_STYLE[h % BAR_STYLE.length] : GENERIC[h % GENERIC.length];
}

/** Desenha a placa no canvas. O texto é comprimido/esticado na horizontal para não deformar no painel w x 0,8 m. */
function drawSign(ctx: CanvasRenderingContext2D, name: string, w: number, s: Style) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = s.bg;
  ctx.fillRect(0, 0, CW, CH);
  ctx.globalAlpha = 0.35;
  ctx.strokeStyle = s.fg;
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, CW - 16, CH - 16);
  ctx.globalAlpha = 1;
  const kx = (CW / w) / (CH / BOARD_H); // pixels por metro na horizontal / na vertical
  const avail = (CW - 44) / kx;
  const font = (px: number) => `700 ${px}px "Segoe UI", Roboto, Arial, sans-serif`;
  let size = 70;
  ctx.font = font(size);
  let text = name;
  let tw = ctx.measureText(text).width;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = s.fg;
  if (tw > avail) {
    // nome comprido: tenta duas linhas (quebra no espaço que equilibra melhor)
    const words = name.split(' ');
    let best: [string, string] | null = null, bw = Infinity;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const w2 = Math.max(ctx.measureText(a).width, ctx.measureText(b).width);
      if (w2 < bw) { bw = w2; best = [a, b]; }
    }
    const one = Math.max(36, (size * avail) / tw);
    const two = best ? Math.min(48, (size * avail) / bw) : 0;
    if (best && two > one && two >= 30) {
      ctx.font = font(two);
      ctx.setTransform(kx, 0, 0, 1, CW / 2, CH / 2);
      ctx.fillText(best[0], 0, -two * 0.52);
      ctx.fillText(best[1], 0, two * 0.55);
      return;
    }
  }
  if (tw > avail) {
    size = Math.max(36, (size * avail) / tw);
    ctx.font = font(size);
    tw = ctx.measureText(text).width;
    while (tw > avail && text.length > 4) {
      text = text.slice(0, -2).trimEnd() + '…';
      tw = ctx.measureText(text).width;
    }
  }
  ctx.setTransform(kx, 0, 0, 1, CW / 2, CH / 2 + size * 0.06);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = s.fg;
  ctx.fillText(text, 0, 0);
}

/** Acumula peças (geometrias transformadas e coloridas) para virar uma única malha. */
export class Props {
  private geos: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, color: THREE.ColorRepresentation, m: THREE.Matrix4) {
    const geo = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(m);
    geo.deleteAttribute('uv');
    const c = new THREE.Color(color);
    const n = geo.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.geos.push(geo);
    g.dispose();
  }
  mesh(mat: THREE.Material) {
    if (!this.geos.length) return null;
    const m = new THREE.Mesh(mergeGeometries(this.geos), mat);
    m.geometry.computeBoundingSphere();
    return m;
  }
}

export type H = (x: number, z: number) => number;

/** Referencial local de um lugar: origem no chão da fachada, +Z = para fora (rua), +X = ao longo da fachada. */
export function frame(p: Place, H: H, physics: RAPIER.World, solid: Props, glow: Props) {
  const ca = Math.cos(p.a), sa = Math.sin(p.a);
  const toW = (lx: number, lz: number): [number, number] => [p.x + lx * ca + lz * sa, p.z - lx * sa + lz * ca];
  const m4 = new THREE.Matrix4(), rot = new THREE.Matrix4();
  const g0 = H(p.x, p.z);
  /** coloca uma peça centrada em (lx, ly, lz); ly é medido do chão naquele ponto (ou da fachada, se `atOrigin`). */
  const put = (g: THREE.BufferGeometry, color: THREE.ColorRepresentation, lx: number, ly: number, lz: number, o: { rotY?: number; atOrigin?: boolean; glow?: boolean } = {}) => {
    const [wx, wz] = toW(lx, lz);
    const gy = o.atOrigin ? g0 : H(wx, wz);
    m4.makeTranslation(wx, gy + ly, wz).multiply(rot.makeRotationY(p.a + (o.rotY ?? 0)));
    (o.glow ? glow : solid).add(g, color, m4);
  };
  const q = { x: 0, y: Math.sin(p.a / 2), z: 0, w: Math.cos(p.a / 2) };
  const collideBox = (lx: number, ly: number, lz: number, hx: number, hy: number, hz: number) => {
    const [wx, wz] = toW(lx, lz);
    physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(wx, H(wx, wz) + ly, wz).setRotation(q));
  };
  const collideCyl = (lx: number, lz: number, h: number, r: number) => {
    const [wx, wz] = toW(lx, lz);
    physics.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(wx, H(wx, wz) + h / 2, wz));
  };
  return { put, collideBox, collideCyl, g0 };
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (r: number, h: number, seg = 8) => new THREE.CylinderGeometry(r, r, h, seg);

function church(p: Place, map: MapData, f: ReturnType<typeof frame>, H: H) {
  const { put } = f;
  const facade = p.b >= 0 && (p.el ?? 0) >= 4;
  if (!facade) {
    // igreja pequena / totem: cruz em cima da placa
    put(box(0.14, 1.2, 0.14), '#d8c48a', 0, p.m + BOARD_H / 2 + 0.6, 0, { atOrigin: true });
    put(box(0.7, 0.14, 0.14), '#d8c48a', 0, p.m + BOARD_H / 2 + 0.85, 0, { atOrigin: true });
    return;
  }
  // torre com sino e cruz, recuada 1,6 m para dentro do prédio
  const b = map.buildings[p.b];
  let gmax = -Infinity;
  for (let i = 0; i < b.p.length; i += 2) gmax = Math.max(gmax, H(b.p[i], b.p[i + 1]));
  const top = gmax + b.h - f.g0; // topo do prédio, medido a partir do chão da fachada
  const T = Math.max(top + 5, 9);
  const wall = '#efe6d2', trim = '#bfae8e';
  put(box(2.6, T, 2.6), wall, 0, T / 2, -1.6, { atOrigin: true });
  put(box(2.8, 0.25, 2.8), trim, 0, T - 2.6, -1.6, { atOrigin: true });
  put(box(2.8, 0.25, 2.8), trim, 0, T, -1.6, { atOrigin: true });
  for (const [dx, dz, ry] of [[0, 1.31, 0], [0, -1.31, 0], [1.31, 0, Math.PI / 2], [-1.31, 0, Math.PI / 2]] as const)
    put(box(0.9, 1.5, 0.05), '#2b2522', dx, T - 1.3, -1.6 + dz, { atOrigin: true, rotY: ry }); // aberturas do sino
  put(new THREE.ConeGeometry(2.05, 3.2, 4).rotateY(Math.PI / 4), '#8d4a2b', 0, T + 1.6, -1.6, { atOrigin: true });
  put(box(0.16, 1.6, 0.16), '#d8c48a', 0, T + 3.9, -1.6, { atOrigin: true });
  put(box(0.9, 0.16, 0.16), '#d8c48a', 0, T + 4.2, -1.6, { atOrigin: true });
  // cruz sobre a fachada
  put(box(0.12, 1.0, 0.08), '#d8c48a', 0, p.m + BOARD_H / 2 + 0.7, 0.08, { atOrigin: true });
  put(box(0.6, 0.12, 0.08), '#d8c48a', 0, p.m + BOARD_H / 2 + 0.9, 0.08, { atOrigin: true });
}

function priceTotem(f: ReturnType<typeof frame>, lx: number, lz: number) {
  const { put, collideCyl } = f;
  put(box(0.3, 2.4, 0.3), '#9e9e9e', lx, 1.2, lz);
  put(box(1.5, 3.0, 0.3), '#c62828', lx, 3.9, lz);
  put(box(1.3, 0.5, 0.32), '#ffffff', lx, 5.0, lz);
  for (let k = 0; k < 3; k++) put(box(1.2, 0.38, 0.34), '#111111', lx, 4.3 - k * 0.55, lz); // painel de preços
  for (let k = 0; k < 3; k++) put(box(0.7, 0.16, 0.36), '#ffb300', lx + 0.18, 4.3 - k * 0.55, lz, { glow: true });
  collideCyl(lx, lz, 2.4, 0.25);
}

function gasStation(p: Place, f: ReturnType<typeof frame>) {
  const { put, collideBox, collideCyl } = f;
  const el = p.el ?? 0;
  if (p.s || p.f < 6) {
    // sem espaço na frente: só o totem de preços
    if (p.s) priceTotem(f, 0, -1.2);
    else if (p.f >= 1.8) priceTotem(f, Math.max(-el / 2 + 0.8, -4) , Math.min(p.f - 0.9, 3));
    return;
  }
  // cobertura com bombas
  const D = Math.min(p.f - 0.8, 14), W = Math.max(7, Math.min(16, el + 2)), zc = 0.4 + D / 2, Hc = 5.2;
  put(box(W, 0.7, D), '#c62828', 0, Hc + 0.35, zc, { atOrigin: true });
  put(box(W + 0.04, 0.18, D + 0.04), '#ffffff', 0, Hc + 0.55, zc, { atOrigin: true });
  put(box(W - 0.3, 0.05, D - 0.3), '#fffdf0', 0, Hc - 0.03, zc, { atOrigin: true, glow: true }); // luminárias embaixo
  for (const px of [-W / 4, W / 4]) {
    put(box(0.45, Hc, 0.45), '#d0d0d0', px, Hc / 2, zc);
    put(box(1.3, 0.25, Math.min(4, D - 1)), '#bdbdbd', px, 0.125, zc);
    collideBox(px, 0.15, zc, 0.65, 0.15, Math.min(2, D / 2 - 0.5));
    for (const dz of [-1, 1]) {
      const z = zc + dz * Math.min(1.2, D / 4);
      put(box(0.6, 1.6, 0.9), '#f5f5f5', px, 1.05, z);
      put(box(0.62, 0.3, 0.92), '#c62828', px, 1.7, z);
      put(box(0.5, 0.35, 0.05), '#263238', px, 1.35, z + 0.46); // visor
      collideBox(px, 1.05, z, 0.3, 0.8, 0.45);
    }
    collideCyl(px, zc, Hc, 0.25);
  }
  priceTotem(f, -W / 2 - 1.2, Math.min(D, p.f - 1));
}

function pharmacy(p: Place, f: ReturnType<typeof frame>) {
  const { put } = f;
  const g = '#22d65a';
  if (p.s) {
    const y = p.m + BOARD_H / 2 + 0.6;
    put(box(0.9, 0.3, 0.1), g, 0, y, 0, { atOrigin: true, glow: true });
    put(box(0.3, 0.9, 0.1), g, 0, y, 0, { atOrigin: true, glow: true });
    return;
  }
  // cruz verde em bandeira (perpendicular à fachada), ao lado da placa
  const lx = Math.min(p.w / 2 + 0.7, Math.max(0, (p.el ?? 0) / 2 - 0.3));
  put(box(0.05, 0.05, 0.6), '#6d6f72', lx, p.m, 0.3, { atOrigin: true });
  put(box(0.12, 0.95, 0.32), g, lx, p.m, 0.85, { atOrigin: true, glow: true });
  put(box(0.12, 0.32, 0.95), g, lx, p.m, 0.85, { atOrigin: true, glow: true });
}

function mechanic(p: Place, f: ReturnType<typeof frame>) {
  const { put, collideCyl } = f;
  const el = p.el ?? 0;
  if (!p.s && el >= 3) {
    // porta de enrolar
    const dw = Math.max(2.4, Math.min(4.5, el - 1)), dh = Math.min(3, p.m - BOARD_H / 2 - 0.1);
    put(box(dw, dh, 0.06), '#9aa0a6', 0, dh / 2, 0.03, { atOrigin: true });
    for (let y = 0.25; y < dh; y += 0.25) put(box(dw, 0.03, 0.02), '#6f757b', 0, y, 0.07, { atOrigin: true });
    if (p.f >= 1.6) {
      // pilha de pneus e tambor de óleo
      const tx = Math.min(dw / 2 + 0.7, el / 2 - 0.3);
      for (let k = 0; k < 4; k++) put(new THREE.TorusGeometry(0.32, 0.12, 6, 14).rotateX(Math.PI / 2), '#1f1f1f', tx, 0.12 + k * 0.24, 0.7);
      collideCyl(tx, 0.7, 1, 0.45);
      put(cyl(0.3, 0.9, 10), '#b71c1c', -tx, 0.45, 0.55);
      collideCyl(-tx, 0.55, 0.9, 0.3);
    }
  } else if (p.s) {
    for (let k = 0; k < 3; k++) put(new THREE.TorusGeometry(0.32, 0.12, 6, 14).rotateX(Math.PI / 2), '#1f1f1f', 1.4, 0.12 + k * 0.24, 0);
  }
}

function hospital(p: Place, f: ReturnType<typeof frame>) {
  const { put, collideBox } = f;
  const y = p.m + BOARD_H / 2 + 1.2;
  const z = p.s ? 0 : 0.08;
  put(box(1.8, 1.8, 0.12), '#ffffff', 0, y, z, { atOrigin: true });
  put(box(1.3, 0.42, 0.05), '#e53935', 0, y, z + 0.08, { atOrigin: true, glow: true });
  put(box(0.42, 1.3, 0.05), '#e53935', 0, y, z + 0.08, { atOrigin: true, glow: true });
  if (p.s || p.f < 3.4) return;
  // ambulância estacionada em frente
  const az = Math.min(p.f - 1.6, 3.5), ax = Math.min(3, Math.max(0, (p.el ?? 0) / 2 - 2.6));
  put(box(3.2, 2.2, 2), '#f5f5f5', ax - 0.6, 1.45, az);
  put(box(1.4, 1.5, 2), '#f5f5f5', ax + 1.7, 1.1, az);
  put(box(0.05, 0.7, 1.7), '#1c2733', ax + 2.42, 1.45, az);
  put(box(4.62, 0.25, 2.02), '#e53935', ax, 1.25, az);
  put(box(0.9, 0.18, 1.4), '#1e88e5', ax + 0.6, 2.62, az, { glow: true });
  for (const [wx, wz] of [[-1.5, -0.95], [-1.5, 0.95], [1.6, -0.95], [1.6, 0.95]])
    put(cyl(0.38, 0.25, 12).rotateX(Math.PI / 2), '#1a1a1a', ax + wx, 0.38, az + wz);
  collideBox(ax, 1.3, az, 2.3, 1.0, 1.0);
}

function school(p: Place, f: ReturnType<typeof frame>) {
  const { put, collideCyl } = f;
  if (!p.s && p.f < 1.5) return;
  // mastro com a bandeira do Brasil
  const lx = p.s ? 1.6 : Math.max(-(p.el ?? 0) / 2 + 0.6, -4), lz = p.s ? 0 : Math.min(p.f - 0.6, 2);
  put(cyl(0.06, 8, 8), '#d9d9d9', lx, 4, lz);
  put(new THREE.SphereGeometry(0.12, 8, 6), '#d8c48a', lx, 8.05, lz);
  const fx = lx + 1.0, fy = 7.2;
  put(box(1.8, 1.26, 0.03), '#009c3b', fx, fy, lz);
  put(box(0.75, 0.75, 0.04).rotateZ(Math.PI / 4).scale(1.15, 0.8, 1), '#ffdf00', fx, fy, lz);
  put(cyl(0.3, 0.05, 16).rotateX(Math.PI / 2), '#002776', fx, fy, lz);
  collideCyl(lx, lz, 8, 0.1);
}

export class Places {
  readonly list: Place[];
  private readonly grid = new Map<string, number[]>();
  private readonly slots: { mesh: THREE.Mesh; back: THREE.Mesh; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; id: number }[] = [];
  private readonly assigned = new Map<number, number>(); // id do lugar -> slot
  private timer = 0;

  constructor(map: MapData, scene: THREE.Scene, physics: RAPIER.World, H: H) {
    this.list = map.places ?? [];
    const n = this.list.length;
    if (!n) return;

    // painéis (sem texto) de todas as placas, num único InstancedMesh
    const boards = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial(), n);
    const poles: THREE.Matrix4[] = [];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const solid = new Props(), glow = new Props();
    this.list.forEach((p, i) => {
      const nx = Math.sin(p.a), nz = Math.cos(p.a);
      const off = p.s ? 0 : 0.07;
      const g = H(p.x, p.z);
      q.setFromAxisAngle(up, p.a);
      m4.compose(new THREE.Vector3(p.x + nx * off, g + p.m, p.z + nz * off), q, new THREE.Vector3(p.w + 0.08, BOARD_H + 0.08, p.s ? 0.16 : 0.12));
      boards.setMatrixAt(i, m4);
      boards.setColorAt(i, new THREE.Color(styleOf(p).bg).multiplyScalar(0.8));
      if (p.s) {
        // totem: poste até a placa
        const ph = p.m - BOARD_H / 2;
        poles.push(new THREE.Matrix4().makeTranslation(p.x, g + ph / 2, p.z).scale(new THREE.Vector3(1, ph, 1)));
        physics.createCollider(RAPIER.ColliderDesc.cylinder(ph / 2, 0.12).setTranslation(p.x, g + ph / 2, p.z));
      }
      const key = `${Math.floor(p.x / 50)},${Math.floor(p.z / 50)}`;
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key)!.push(i);
    });
    boards.castShadow = true;
    boards.computeBoundingSphere();
    scene.add(boards);
    if (poles.length) {
      const pm = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.12, 1, 8), new THREE.MeshLambertMaterial({ color: '#8a8d90' }), poles.length);
      poles.forEach((m, i) => pm.setMatrixAt(i, m));
      pm.castShadow = true;
      pm.computeBoundingSphere();
      scene.add(pm);
    }

    // modelos 3D dos lugares especiais (um por prédio e tipo)
    const done = new Set<string>();
    for (const p of this.list) {
      if (p.t === PT.generic) continue;
      const k = p.b >= 0 ? `${p.b}:${p.t}` : `${p.x},${p.z}`;
      if (done.has(k)) continue;
      done.add(k);
      const f = frame(p, H, physics, solid, glow);
      if (p.t === PT.church) church(p, map, f, H);
      else if (p.t === PT.gas) gasStation(p, f);
      else if (p.t === PT.pharmacy) pharmacy(p, f);
      else if (p.t === PT.mechanic) mechanic(p, f);
      else if (p.t === PT.hospital) hospital(p, f);
      else if (p.t === PT.school) school(p, f);
    }
    const s = solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (s) { s.castShadow = true; s.receiveShadow = true; scene.add(s); }
    const gl = glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true }));
    if (gl) scene.add(gl);

    // pool de placas com texto (canvas), reaproveitadas conforme o jogador anda
    const plane = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < Math.min(POOL, n); i++) {
      const canvas = document.createElement('canvas');
      canvas.width = CW;
      canvas.height = CH;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      const mat = new THREE.MeshLambertMaterial({ map: tex });
      const mesh = new THREE.Mesh(plane, mat);
      const back = new THREE.Mesh(plane, mat);
      mesh.visible = back.visible = false;
      mesh.matrixAutoUpdate = back.matrixAutoUpdate = false;
      scene.add(mesh, back);
      this.slots.push({ mesh, back, ctx: canvas.getContext('2d')!, tex, id: -1 });
    }
    this.H = H;
  }
  private H: H = () => 0;

  /** Mostra o texto das placas mais próximas de (x, z). Barato: roda poucas vezes por segundo. */
  update(dt: number, x: number, z: number) {
    if (!this.slots.length || (this.timer -= dt) > 0) return;
    this.timer = 0.3;
    const near: { i: number; d: number }[] = [];
    const r = Math.ceil(TEXT_RANGE / 50);
    const cx = Math.floor(x / 50), cz = Math.floor(z / 50);
    for (let a = -r; a <= r; a++)
      for (let b = -r; b <= r; b++)
        for (const i of this.grid.get(`${cx + a},${cz + b}`) ?? []) {
          const d = Math.hypot(this.list[i].x - x, this.list[i].z - z);
          if (d < TEXT_RANGE) near.push({ i, d });
        }
    near.sort((p, q) => p.d - q.d);
    const want = new Set(near.slice(0, this.slots.length).map((e) => e.i));
    const free: number[] = [];
    this.slots.forEach((s, k) => {
      if (s.id >= 0 && !want.has(s.id)) {
        this.assigned.delete(s.id);
        s.id = -1;
        s.mesh.visible = s.back.visible = false;
      }
      if (s.id < 0) free.push(k);
    });
    for (const i of want) {
      if (this.assigned.has(i) || !free.length) continue;
      const k = free.pop()!;
      const s = this.slots[k];
      const p = this.list[i];
      s.id = i;
      this.assigned.set(i, k);
      drawSign(s.ctx, p.n, p.w, styleOf(p));
      s.tex.needsUpdate = true;
      const nx = Math.sin(p.a), nz = Math.cos(p.a), g = this.H(p.x, p.z);
      const front = p.s ? 0.085 : 0.135;
      const scale = new THREE.Vector3(p.w, BOARD_H, 1);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.a);
      s.mesh.matrix.compose(new THREE.Vector3(p.x + nx * front, g + p.m, p.z + nz * front), q, scale);
      s.mesh.visible = true;
      if (p.s) {
        const qb = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.a + Math.PI);
        s.back.matrix.compose(new THREE.Vector3(p.x - nx * front, g + p.m, p.z - nz * front), qb, scale);
        s.back.visible = true;
      }
    }
  }

  /** Lugar com placa mais perto de (x, z), para o HUD. */
  nearest(x: number, z: number, maxD: number) {
    let best: Place | null = null, bd = maxD;
    const cx = Math.floor(x / 50), cz = Math.floor(z / 50);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const i of this.grid.get(`${cx + a},${cz + b}`) ?? []) {
          const d = Math.hypot(this.list[i].x - x, this.list[i].z - z);
          if (d < bd) { bd = d; best = this.list[i]; }
        }
    return best;
  }
}
