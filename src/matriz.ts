import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { palm } from './praca';
import { Frame, Kit, paint, arch, floor, waves, centroid, cross, gableGeo, type H, type Styles, type XZ } from './marcos';

/**
 * Igreja Matriz Santuário São Francisco de Assis, como na foto (exemplos/igreja matriz - Francisco de Assis.png):
 * fachada branca de 22 m com a torre central alta (mosaico do santo, venezianas, relógio e agulha com cruz),
 * duas torres laterais com vitral em arco e agulhas, balaustrada, rosáceas, porta em arco no meio; nave com
 * telhado de telha atrás. Na frente, o adro de pedra portuguesa com escadaria, o canteiro com a estátua de
 * São Francisco de braços abertos e as palmeiras-imperiais.
 *
 * Referencial: s ao longo da fachada (à esquerda de quem olha a igreja é +s), t para fora (rumo à Av. Luiz Osório).
 * O bloco da fachada vem do prédio "igreja" mais alto ao lado da placa da Matriz; o resto é medido dele.
 */

const WHITE = '#f3eee2', TRIM = '#e4dccb', GOLD = '#c9a55a';
const FACADE = { w: 22.6, d: 8.6, h: 14 };
const BAY = { c: 0.35, w: 7.1, d: 1.2, h: 14.6 };
const NAVE = { s: 1.0, w: 13.4, t0: -8.6, t1: -48.8, h: 12.5 };

export class Matriz {
  private constructor(private readonly f: Frame, private readonly skip: number[], private readonly wings: number[]) {}

  static find(map: MapData) {
    const pl = map.places?.find((p) => p.b >= 0 && p.n.includes('Matriz') && p.n.includes('Francisco'));
    if (!pl) return null;
    const c0 = centroid(map, pl.b);
    // bloco da fachada: o prédio de igreja mais alto ali perto
    let tower = -1;
    map.buildings.forEach((b, i) => {
      if (i === pl.b || b.k !== 'church') return;
      const c = centroid(map, i);
      if (Math.hypot(c[0] - c0[0], c[1] - c0[1]) < 50 && (tower < 0 || b.h > map.buildings[tower].h)) tower = i;
    });
    if (tower < 0 || map.buildings[tower].h < 10) return null;
    const p = map.buildings[tower].p, n = p.length / 2;
    let best = 0, bl = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, L = Math.hypot(p[j * 2] - p[i * 2], p[j * 2 + 1] - p[i * 2 + 1]);
      if (L > bl) { bl = L; best = i; }
    }
    const j = (best + 1) % n;
    const ax = (p[j * 2] - p[best * 2]) / bl, az = (p[j * 2 + 1] - p[best * 2 + 1]) / bl;
    const mx = (p[j * 2] + p[best * 2]) / 2, mz = (p[j * 2 + 1] + p[best * 2 + 1]) / 2;
    // normal para longe da nave (a nave é o prédio da placa)
    let nx = -az, nz = ax;
    if ((c0[0] - mx) * nx + (c0[1] - mz) * nz > 0) { nx = -nx; nz = -nz; }
    // a frente: o menor recuo entre os vértices do lado de fora (o maior é o avanço do corpo central)
    let front = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (p[i * 2] - mx) * nx + (p[i * 2 + 1] - mz) * nz;
      if (d > 4) front = Math.min(front, d);
    }
    if (!isFinite(front)) return null;
    const o: XZ = [mx + nx * front, mz + nz * front];
    // s: à esquerda de quem olha a igreja (olhando para -n, a direita é (n.z, -n.x)) → +s = (-n.z, n.x)
    const f = new Frame(o, [-nz, nx], [nx, nz]);
    // a fachada fica centrada no meio do bloco (o referencial começa no meio da aresta)
    const sc = ((mx - o[0]) * f.a[0] + (mz - o[1]) * f.a[1]);
    const f2 = new Frame(f.w(sc, 0), f.a, f.n);
    // alas de telha dos lados: prédios baixos encostados no bloco da fachada
    const wings: number[] = [];
    map.buildings.forEach((b, i) => {
      if (i === tower || i === pl.b) return;
      const [s, t] = f2.l(...centroid(map, i));
      if (Math.abs(s) < 50 && t < 30 && t > -45 && b.h < 6 && (b.k === 'church' || area(b.p) > 350)) wings.push(i);
    });
    return new Matriz(f2, [tower, pl.b], wings);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
    for (const i of this.wings) if (!out.has(i)) out.set(i, { wall: '#f3ead8', roof: '#b4593a' });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    if (Math.abs(s) < 13 && t > -50 && t < 6) return true; // igreja e escadaria
    return Math.hypot(s - BAY.c, t - 13) < 6 || Math.hypot(s + 14, t - 5) < 2.5 || Math.hypot(s + 9.5, t - 9.5) < 2.5;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    let gmin = Infinity, gfront = -Infinity;
    for (let s = -12; s <= 12; s += 3) {
      for (let t = -48; t <= 0; t += 6) gmin = Math.min(gmin, g(s, t));
      gfront = Math.max(gfront, g(s, 5));
    }
    const y0 = gfront + 0.75; // piso da igreja: 5 degraus acima do adro
    const yb = gmin - 1;
    const block = (s: number, t: number, w: number, d: number, top: number, color: string, solid = true) =>
      k.box(s, (yb + top) / 2, t, w, top - yb, d, color, solid);

    // ---------- corpo da fachada ----------
    block(0, -FACADE.d / 2, FACADE.w, FACADE.d, y0 + FACADE.h, WHITE);
    block(BAY.c, BAY.d / 2 - 0.01, BAY.w, BAY.d, y0 + BAY.h, WHITE);
    // cornijas
    k.box(0, y0 + 6.5, 0.12, FACADE.w + 0.3, 0.35, 0.3, TRIM);
    k.box(BAY.c, y0 + 6.5, BAY.d + 0.12, BAY.w + 0.3, 0.35, 0.3, TRIM);
    k.box(0, y0 + FACADE.h - 0.2, -FACADE.d / 2, FACADE.w + 0.5, 0.4, FACADE.d + 0.5, TRIM);
    k.box(BAY.c, y0 + BAY.h - 0.2, BAY.d / 2, BAY.w + 0.4, 0.4, BAY.d + 0.4, TRIM);
    // pilastras nas quinas e nos lados do corpo central
    for (const s of [-FACADE.w / 2 + 0.3, FACADE.w / 2 - 0.3]) k.box(s, (yb + y0 + FACADE.h) / 2, 0.1, 0.7, y0 + FACADE.h - yb, 0.25, TRIM);
    for (const s of [BAY.c - BAY.w / 2 + 0.25, BAY.c + BAY.w / 2 - 0.25]) k.box(s, (yb + y0 + BAY.h) / 2, BAY.d + 0.1, 0.55, y0 + BAY.h - yb, 0.22, TRIM);
    k.panel(facadeTex(), 0, y0 + FACADE.h / 2, 0.02, FACADE.w, FACADE.h, 0, 1);
    k.panel(bayTex(), BAY.c, y0 + BAY.h / 2, BAY.d + 0.02, BAY.w, BAY.h, 0, 1);
    // balaustrada no alto da fachada (sobre o corpo central fica a torre)
    this.balustrade(k, -FACADE.w / 2 + 0.3, BAY.c - BAY.w / 2, 0.1, y0 + FACADE.h);
    this.balustrade(k, BAY.c + BAY.w / 2, FACADE.w / 2 - 0.3, 0.1, y0 + FACADE.h);

    // ---------- torres laterais ----------
    const sideTex = sideTowerTex();
    for (const s of [-7.0, 7.4]) {
      const top = y0 + 23.2;
      k.box(s, (y0 + FACADE.h + top) / 2, -3.9, 5.0, top - y0 - FACADE.h, 5.0, WHITE, true);
      k.panel(sideTex, s, (y0 + FACADE.h + top) / 2, -1.38, 5.0, top - y0 - FACADE.h, 0, 1);
      k.box(s, top + 0.12, -3.9, 5.5, 0.25, 5.5, TRIM);
      this.balustrade(k, s - 2.6, s + 2.6, -1.25, top + 0.25);
      k.box(s, top + 1.45, -3.9, 3.4, 2.4, 3.4, WHITE);
      k.box(s, top + 2.7, -3.9, 3.7, 0.2, 3.7, TRIM);
      k.geo(new THREE.ConeGeometry(2.1, 5, 4).rotateY(Math.PI / 4), s, top + 2.8 + 2.5, -3.9, WHITE);
      cross(k, s, top + 5.7, -3.9, 1.6);
    }

    // ---------- torre central ----------
    const T = { s: BAY.c, w: 6.4, t: -2.1, d: 6.2, top: y0 + 40 };
    k.box(T.s, (y0 + FACADE.h + T.top) / 2, T.t, T.w, T.top - y0 - FACADE.h, T.d, WHITE, true);
    k.panel(centralTowerTex(), T.s, (y0 + FACADE.h + T.top) / 2, T.t + T.d / 2 + 0.02, T.w, T.top - y0 - FACADE.h, 0, 1);
    for (const ds of [-1, 1]) k.box(T.s + ds * (T.w / 2 - 0.25), (y0 + FACADE.h + T.top) / 2, T.t + T.d / 2 + 0.08, 0.5, T.top - y0 - FACADE.h, 0.2, TRIM);
    k.box(T.s, T.top + 0.25, T.t, T.w + 0.6, 0.5, T.d + 0.6, TRIM);
    k.box(T.s, T.top + 1.2, T.t, 4.8, 1.4, 4.8, WHITE);
    for (const [ds, dt] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      k.geo(new THREE.ConeGeometry(0.35, 1.6, 6), T.s + ds * (T.w / 2 - 0.3), T.top + 1.3, T.t + dt * (T.d / 2 - 0.3), WHITE);
    }
    k.geo(new THREE.ConeGeometry(2.9, 8.5, 4).rotateY(Math.PI / 4), T.s, T.top + 1.9 + 4.25, T.t, WHITE);
    k.box(T.s, T.top + 2.0, T.t, 4.3, 0.2, 4.3, TRIM);
    cross(k, T.s, T.top + 10.3, T.t, 2.6);

    // ---------- nave e ala dos fundos ----------
    block(NAVE.s, (NAVE.t0 + NAVE.t1) / 2, NAVE.w, NAVE.t0 - NAVE.t1, y0 + NAVE.h, WHITE);
    k.geo(gableGeo(NAVE.w + 1, NAVE.t0 - NAVE.t1 + 0.6, 4.2), NAVE.s, y0 + NAVE.h, (NAVE.t0 + NAVE.t1) / 2, '#b4593a');
    k.box(NAVE.s, y0 + NAVE.h - 0.1, (NAVE.t0 + NAVE.t1) / 2, NAVE.w + 0.5, 0.25, NAVE.t0 - NAVE.t1 + 0.4, TRIM);
    for (let t = NAVE.t0 - 4; t > NAVE.t1 + 2; t -= 5)
      for (const side of [-1, 1]) k.box(NAVE.s + side * (NAVE.w / 2 + 0.03), y0 + 6.8, t, 0.08, 4.2, 1.3, '#3a4f73');
    const arm = { s0: 7.7, s1: 48.9, t0: -46.4, t1: -36.5, h: 9 };
    block((arm.s0 + arm.s1) / 2, (arm.t0 + arm.t1) / 2, arm.s1 - arm.s0, arm.t1 - arm.t0, y0 + arm.h, WHITE);
    block(14, -34.5, 12.6, 8.2, y0 + arm.h, WHITE);
    const armRoof = gableGeo(arm.t1 - arm.t0 + 0.8, arm.s1 - arm.s0 + 0.6, 2.8);
    armRoof.rotateY(Math.PI / 2);
    k.geo(armRoof, (arm.s0 + arm.s1) / 2, y0 + arm.h, (arm.t0 + arm.t1) / 2, '#b4593a');
    k.geo(gableGeo(13.2, 8.6, 2.6), 14, y0 + arm.h, -34.3, '#b4593a');

    // ---------- escadaria e adro ----------
    const STONE = '#cfc6b5';
    k.box(0, (yb + y0) / 2, 1.0, 24, y0 - yb, 2.0, STONE, true); // patamar
    for (let j = 1; j <= 4; j++) {
      const top = y0 - 0.15 * j, d = 2.0 + 0.7 * j;
      k.box(0, (yb + top) / 2, d / 2, 24 + j * 0.01, top - yb, d, j % 2 ? '#c6bdac' : STONE, j === 4);
    }
    // corrimãos
    for (const s of [-4.5, 5.2]) {
      k.seg(s, 1.8, s, 4.8, y0 + 0.5, 0.06, 0.06, '#6f6f6f');
      for (const t of [1.9, 4.7]) k.box(s, y0 + 0.2 - (t > 3 ? 0.6 : 0), t, 0.06, 0.9, 0.06, '#6f6f6f');
    }
    const adro = (s: number, t: number) => s > -30 && s < 42 && t > 0 && t < 27.5;
    k.group.add(floor(f, H, -30, 42, 0, 27.5, adro, waves('#e2d8c6', '#a99d91'), [3.4, 4.6]));

    // canteiro com a estátua de São Francisco de braços abertos
    const cs = BAY.c, ct = 13, gy = g(cs, ct);
    k.geo(new THREE.CylinderGeometry(1, 1, 0.5, 28).scale(4.2, 1, 2.4), cs, gy + 0.25, ct, '#eeeeea');
    k.collider(cs, gy + 0.3, ct, 7, 0.6, 4);
    k.geo(new THREE.CylinderGeometry(1, 1, 0.1, 28).scale(3.95, 1, 2.15), cs, gy + 0.5, ct, '#6f9443');
    k.box(cs - 0.9, gy + 0.85, ct, 1.5, 0.7, 1.0, '#7a6655');
    const BRONZE = '#3b3a36';
    const sy = gy + 1.2, ss = cs - 0.9;
    k.geo(new THREE.CylinderGeometry(0.2, 0.36, 1.55, 10), ss, sy + 0.78, ct, BRONZE);
    k.geo(new THREE.SphereGeometry(0.16, 10, 8), ss, sy + 1.75, ct, BRONZE);
    k.geo(new THREE.CylinderGeometry(0.17, 0.17, 0.3, 10), ss, sy + 1.45, ct, BRONZE);
    for (const side of [-1, 1]) k.seg(ss + side * 0.18, ct, ss + side * 0.75, ct + 0.15, sy + 1.55, 0.11, 0.11, BRONZE); // braços abertos
    k.box(cs + 1.6, gy + 0.85, ct + 0.4, 1.1, 0.7, 1.1, '#5d7a3c'); // arbusto
    const pp = k.parts;
    k.geo(new THREE.IcosahedronGeometry(0.75, 0), cs + 0.9, gy + 0.95, ct - 0.5, '#4f7a35'); // cica
    // palmeiras-imperiais à direita de quem olha
    for (const [s, t, h, seed] of [[-14, 5, 12, 0.3], [-9.5, 9.5, 9, 2.1]]) {
      const [x, z] = f.w(s, t);
      palm(pp, physics, x, H(x, z), z, h, seed);
    }

    k.finish(scene);
  }

  /** Balaustrada branca: base, balaústres e corrimão, de s0 a s1 na linha t. */
  private balustrade(k: Kit, s0: number, s1: number, t: number, y: number) {
    const L = s1 - s0, c = (s0 + s1) / 2;
    k.box(c, y + 0.08, t, L, 0.16, 0.45, TRIM);
    k.box(c, y + 0.86, t, L, 0.14, 0.5, TRIM);
    for (let s = s0 + 0.2; s < s1 - 0.1; s += 0.38) k.box(s, y + 0.47, t, 0.14, 0.62, 0.14, '#f7f4ec');
  }
}

function area(p: number[]) {
  let a = 0;
  for (let i = 0, n = p.length / 2; i < n; i++) { const j = (i + 1) % n; a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
  return Math.abs(a / 2);
}

// ---------- texturas das fachadas (desenhadas em metros: y medido do pé da parede) ----------

const GLASS = '#2f4466';

function rose(g: CanvasRenderingContext2D, x: number, y: number, r: number, p: number) {
  g.fillStyle = '#f7f3ea';
  g.beginPath(); g.arc(x, y, r + 0.32 * p, 0, Math.PI * 2); g.fill();
  g.strokeStyle = TRIM; g.lineWidth = 0.1 * p; g.stroke();
  g.fillStyle = GLASS;
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#8fa1bd'; g.lineWidth = 0.05 * p;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); g.stroke();
  }
  g.beginPath(); g.arc(x, y, r * 0.45, 0, Math.PI * 2); g.stroke();
}

function window2(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, p: number, color = GLASS) {
  g.fillStyle = '#fbf8f1';
  arch(g, x - 0.12 * p, y - 0.12 * p, w + 0.24 * p, h + 0.12 * p); g.fill();
  g.fillStyle = color;
  arch(g, x, y, w, h); g.fill();
  g.strokeStyle = '#7e8ea8'; g.lineWidth = 0.04 * p;
  g.beginPath(); g.moveTo(x + w / 2, y + w / 2); g.lineTo(x + w / 2, y + h); g.stroke();
  for (let yy = y + w / 2 + 0.5 * p; yy < y + h; yy += 0.5 * p) { g.beginPath(); g.moveTo(x, yy); g.lineTo(x + w, yy); g.stroke(); }
}

function facadeTex() {
  const W = FACADE.w, Hh = FACADE.h;
  return paint(W, Hh, 24, (g, p) => {
    const X = (s: number) => (s + W / 2) * p, Y = (y: number) => (Hh - y) * p;
    g.fillStyle = WHITE; g.fillRect(0, 0, W * p, Hh * p);
    g.fillStyle = '#e6dfd0'; g.fillRect(0, Y(0.6), W * p, 0.6 * p); // embasamento
    for (const side of [-1, 1]) {
      // porta lateral em arco (vermelha) e janelas geminadas
      const ds = side * 9.4;
      g.fillStyle = '#efe8da'; arch(g, X(ds - 1.15), Y(4.3), 2.3 * p, 4.3 * p); g.fill();
      g.fillStyle = '#9b3b2c'; arch(g, X(ds - 0.85), Y(3.8), 1.7 * p, 3.8 * p); g.fill();
      g.strokeStyle = '#6e281e'; g.lineWidth = 0.05 * p; g.beginPath(); g.moveTo(X(ds), Y(3.0)); g.lineTo(X(ds), Y(0)); g.stroke();
      for (const dx of [-0.55, 0.55]) window2(g, X(side * 6.0 + dx - 0.4), Y(4.0), 0.8 * p, 2.2 * p, p);
      g.fillStyle = GOLD; g.fillRect(X(side * 6.0 - 0.08), Y(4.0), 0.16 * p, 2.2 * p);
      // rosácea e janelinha em arco no andar de cima
      rose(g, X(side * 6.3), Y(9.8), 1.3 * p, p);
      window2(g, X(side * 10.0 - 0.45), Y(11.0), 0.9 * p, 2.1 * p, p);
    }
    g.fillStyle = '#d9d0bd'; g.fillRect(0, Y(6.75), W * p, 0.08 * p);
  });
}

function bayTex() {
  const W = BAY.w, Hh = BAY.h;
  return paint(W, Hh, 24, (g, p) => {
    const X = (s: number) => (s + W / 2) * p, Y = (y: number) => (Hh - y) * p;
    g.fillStyle = WHITE; g.fillRect(0, 0, W * p, Hh * p);
    g.fillStyle = '#e6dfd0'; g.fillRect(0, Y(0.6), W * p, 0.6 * p);
    // portal: arcos concêntricos e a porta aberta
    g.fillStyle = '#e8e0cf'; arch(g, X(-1.9), Y(5.8), 3.8 * p, 5.8 * p); g.fill();
    g.fillStyle = '#f8f5ee'; arch(g, X(-1.6), Y(5.5), 3.2 * p, 5.5 * p); g.fill();
    g.fillStyle = '#2a211c'; arch(g, X(-1.3), Y(5.1), 2.6 * p, 5.1 * p); g.fill();
    g.fillStyle = '#4a3a30'; g.fillRect(X(-1.3), Y(3.2), 2.6 * p, 3.2 * p);
    g.fillStyle = '#1d1a18'; g.fillRect(X(-0.9), Y(3.0), 1.8 * p, 3.0 * p);
    g.fillStyle = '#3b3b3b'; g.fillRect(X(-2.95), Y(2.9), 0.55 * p, 0.75 * p); // placa
    for (const side of [-1, 1]) window2(g, X(side * 2.75 - 0.35), Y(4.4), 0.7 * p, 2.0 * p, p);
    // frontão sobre a porta
    g.strokeStyle = '#d9d0bd'; g.lineWidth = 0.14 * p;
    g.beginPath(); g.moveTo(X(-2.3), Y(6.9)); g.lineTo(X(0), Y(7.6)); g.lineTo(X(2.3), Y(6.9)); g.stroke();
    // trio de janelas em arco com colunetas douradas
    for (const dx of [-1.05, 0, 1.05]) window2(g, X(dx - 0.4), Y(11.3), 0.8 * p, 2.6 * p, p);
    g.fillStyle = GOLD;
    for (const dx of [-1.55, -0.52, 0.52, 1.55]) g.fillRect(X(dx - 0.07), Y(10.9), 0.14 * p, 2.2 * p);
    g.fillStyle = '#d9d0bd'; g.fillRect(0, Y(12.9), W * p, 0.12 * p);
  });
}

function sideTowerTex() {
  return paint(5, 9.2, 24, (g, p) => {
    g.fillStyle = WHITE; g.fillRect(0, 0, 5 * p, 9.2 * p);
    g.fillStyle = '#fbf8f1'; arch(g, 1.55 * p, 1.6 * p, 1.9 * p, 6.6 * p); g.fill();
    g.strokeStyle = TRIM; g.lineWidth = 0.1 * p; arch(g, 1.55 * p, 1.6 * p, 1.9 * p, 6.6 * p); g.stroke();
    g.fillStyle = '#2f4f86'; arch(g, 1.75 * p, 1.8 * p, 1.5 * p, 6.2 * p); g.fill();
    g.strokeStyle = '#a33b2f'; g.lineWidth = 0.06 * p;
    g.beginPath(); g.moveTo(2.5 * p, 2.6 * p); g.lineTo(2.5 * p, 8 * p); g.moveTo(1.75 * p, 4.2 * p); g.lineTo(3.25 * p, 4.2 * p); g.stroke();
    g.strokeStyle = '#90a6c8'; g.lineWidth = 0.035 * p;
    for (let y = 2.9; y < 8; y += 0.45) { g.beginPath(); g.moveTo(1.75 * p, y * p); g.lineTo(3.25 * p, y * p); g.stroke(); }
  });
}

function centralTowerTex() {
  const W = 6.4, Hh = 26;
  return paint(W, Hh, 24, (g, p) => {
    const X = (s: number) => (s + W / 2) * p, Y = (y: number) => (Hh - y) * p;
    g.fillStyle = WHITE; g.fillRect(0, 0, W * p, Hh * p);
    // mosaico do santo num painel em arco
    const mx = X(-1.35), my = Y(13.8), mw = 2.7 * p, mh = 11.4 * p;
    g.fillStyle = '#b8613a'; arch(g, mx, my, mw, mh); g.fill();
    g.fillStyle = '#e8d8b8'; arch(g, mx + 0.18 * p, my + 0.18 * p, mw - 0.36 * p, mh - 0.36 * p); g.fill();
    const gr = g.createLinearGradient(0, my, 0, my + mh);
    gr.addColorStop(0, 'rgba(214,176,120,0.5)'); gr.addColorStop(1, 'rgba(190,150,110,0.3)');
    g.fillStyle = gr; arch(g, mx + 0.18 * p, my + 0.18 * p, mw - 0.36 * p, mh - 0.36 * p); g.fill();
    // figura: hábito comprido, cabeça com auréola, braços erguidos segurando o livro
    g.fillStyle = '#a3523c';
    g.beginPath(); g.moveTo(X(-0.45), Y(10.4)); g.lineTo(X(0.45), Y(10.4)); g.lineTo(X(0.75), Y(3.2)); g.lineTo(X(-0.75), Y(3.2)); g.closePath(); g.fill();
    g.strokeStyle = '#a3523c'; g.lineWidth = 0.22 * p; g.lineCap = 'round';
    g.beginPath(); g.moveTo(X(-0.4), Y(10.2)); g.lineTo(X(-0.6), Y(11.9)); g.moveTo(X(0.4), Y(10.2)); g.lineTo(X(0.6), Y(11.9)); g.stroke();
    g.fillStyle = '#efe4c9'; g.fillRect(X(-0.65), Y(12.5), 1.3 * p, 0.55 * p);
    g.strokeStyle = '#d3a84f'; g.lineWidth = 0.08 * p; g.beginPath(); g.arc(X(0), Y(10.95), 0.42 * p, 0, Math.PI * 2); g.stroke();
    g.fillStyle = '#e2c4a0'; g.beginPath(); g.arc(X(0), Y(10.95), 0.28 * p, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#7d3b2b'; g.lineWidth = 0.04 * p;
    for (let y = 4; y < 10; y += 0.9) { g.beginPath(); g.moveTo(X(-0.5), Y(y)); g.lineTo(X(0.5), Y(y + 0.3)); g.stroke(); }
    // venezianas do campanário
    for (const dx of [-1.0, 0.45]) {
      g.fillStyle = '#d7d1c4'; g.fillRect(X(dx - 0.1), Y(19.9), 0.75 * p, 5.2 * p);
      g.fillStyle = '#4e5a5e'; g.fillRect(X(dx), Y(19.7), 0.55 * p, 4.8 * p);
      g.strokeStyle = '#a9b3b6'; g.lineWidth = 0.05 * p;
      for (let y = 15.1; y < 19.7; y += 0.28) { g.beginPath(); g.moveTo(X(dx), Y(y)); g.lineTo(X(dx + 0.55), Y(y)); g.stroke(); }
    }
    // relógio
    const cx = X(0), cy = Y(22.4), r = 0.95 * p;
    g.fillStyle = '#d9d0bd'; g.beginPath(); g.arc(cx, cy, r * 1.25, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fbfbf8'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#2a3550'; g.lineWidth = 0.06 * p; g.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * r * 0.72, cy + Math.sin(a) * r * 0.72); g.lineTo(cx + Math.cos(a) * r * 0.9, cy + Math.sin(a) * r * 0.9); g.stroke();
    }
    g.lineWidth = 0.08 * p;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + r * 0.45, cy - r * 0.2); g.moveTo(cx, cy); g.lineTo(cx - r * 0.1, cy - r * 0.7); g.stroke();
  });
}
