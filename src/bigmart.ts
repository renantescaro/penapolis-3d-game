import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { crossing } from './praca';
import { Frame, Kit, paint, floor, grain, buildingsIn, centroid, type H, type Styles, type XZ } from './marcos';

/**
 * Quarteirão da R. Giácomo Paro entre a Av. Maria Chica e a Av. Adolfo Hecht (fotos em exemplo/):
 * - Big Mart: estacionamento coberto por abóbadas de lona branca sobre treliças, ao longo da Giácomo Paro;
 *   a loja baixa fica embaixo da cobertura; na ponta da Maria Chica, a placa "Bigmart" no alto, entre pilares
 *   pretos; na esquina da Adolfo Hecht, o muro branco com a seta laranja e a torre redonda "Big mart".
 *   Alambrado na calçada.
 * - Posto Galo Branco, do outro lado da Giácomo Paro: cobertura com testeira verde "POSTO GALO BRANCO" e o galo,
 *   pilares brancos, bombas, a loja de conveniência atrás e o alambrado verde em volta (o posto está fechado).
 *
 * Referencial: origem no cruzamento com a Maria Chica, s ao longo da Giácomo Paro (rumo à Adolfo Hecht),
 * t > 0 do lado do Big Mart, t < 0 do lado do posto.
 */

/** cobertura do Big Mart: de s0 a s1, e as abóbadas lado a lado em t (largura, altura da cumeeira) */
const ROOF = { s0: 9, spring: 6.2, vaults: [[7.6, 19.6, 9.6], [19.6, 36.4, 11.4]] as [number, number, number][] };
/** prédio do fundo do supermercado (atrás da cobertura) */
const BACK = { s0: 12, t0: 37.5, t1: 62 };
/** posto: lote, cobertura e loja */
const POSTO = { s0: 12, s1: 33, t0: -7.9, t1: -30, canopy: [14, 25, -9.5, -23] as const, store: [21, 32, -24.5, -30] as const };

export class BigMart {
  private constructor(private readonly f: Frame, private readonly len: number, private readonly store: number, private readonly skip: number[]) {}

  static find(map: MapData) {
    const A = nearestCrossing(map, 'Rua Giácomo Paro', 'Avenida Maria Chica', [302, -737]);
    const B = crossing(map, 'Rua Giácomo Paro', 'Avenida Adolfo Hecht');
    if (!A || !B) return null;
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    if (len < 50 || len > 110) return null;
    const a: XZ = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
    const pl = map.places?.find((p) => p.n === 'Big Mart');
    let n: XZ = [-a[1], a[0]];
    if (pl && (pl.x - A[0]) * n[0] + (pl.z - A[1]) * n[1] < 0) n = [-n[0], -n[1]];
    const f = new Frame(A, a, n);
    // o galpão do mapa (a loja) sai: no terreno inclinado ele atravessaria a cobertura; a loja é refeita
    // embaixo dela, e o prédio branco do fundo atrás
    const store = pl && pl.b >= 0 ? pl.b : -1;
    const s1 = len - 7;
    const skip = buildingsIn(map, f, (s, t) =>
      (s > ROOF.s0 - 1 && s < s1 + 1 && t > 6 && t < BACK.t1 + 1) || (s > POSTO.s0 && s < POSTO.s1 + 1 && t < -6 && t > POSTO.t1 - 2)).filter((i) => !bigOutside(map, f, i));
    if (store >= 0 && !skip.includes(store)) skip.push(store);
    return new BigMart(f, len, store, skip);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return (s > ROOF.s0 - 2 && s < this.len - 5 && t > 6.5 && t < 38) || (s > POSTO.s0 - 1 && s < POSTO.s1 + 1 && t < -7 && t > POSTO.t1 - 1);
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    this.bigMart(k, g, H);
    this.posto(k, g, H);
    k.finish(scene);
  }

  private bigMart(k: Kit, g: (s: number, t: number) => number, H: H) {
    const f = this.f, L = this.len, s1 = L - 7.5, sc = (ROOF.s0 + s1) / 2, len = s1 - ROOF.s0;
    let base = -Infinity;
    for (let s = ROOF.s0; s <= s1; s += 8) for (const t of [8, 22, 36]) base = Math.max(base, g(s, t));
    const Y = base + ROOF.spring;
    // abóbadas de lona (o Kit desenha dos dois lados) e as treliças em arco embaixo
    for (const [t0, t1, crest] of ROOF.vaults) {
      const w = t1 - t0, tc = (t0 + t1) / 2, rise = crest - ROOF.spring;
      k.geo(vaultGeo(len, w, rise), sc, Y, tc, '#f2f0ea');
      k.geo(vaultGeo(len, w - 0.1, rise - 0.08), sc, Y - 0.02, tc, '#cdb994'); // forro bege visto de baixo
      for (let s = ROOF.s0 + 0.5; s <= s1; s += len / Math.round(len / 9)) {
        const N = 12;
        for (let i = 0; i < N; i++) {
          const z0 = -w / 2 + (w * i) / N, z1 = -w / 2 + (w * (i + 1)) / N;
          const y0 = Y + arcY(z0, w, rise) - 0.5, y1 = Y + arcY(z1, w, rise) - 0.5;
          k.tube(s, y0, tc + z0, s, y1, tc + z1, 0.09, '#a48b66');
          if (i % 2 === 0) k.tube(s, y0, tc + z0, s, Y + arcY(z1, w, rise) - 0.05, tc + z1, 0.05, '#a48b66');
        }
        k.tube(s, Y - 0.4, t0, s, Y - 0.4, t1, 0.06, '#a48b66'); // tirante
      }
      // pilares pretos nas bordas das abóbadas
      for (const t of [t0, t1]) for (let s = ROOF.s0 + 0.5; s <= s1; s += len / Math.round(len / 9)) {
        const gy = g(s, t);
        k.box(s, (gy - 0.4 + Y) / 2, t, 0.45, Y - gy + 0.4, 0.45, '#2f3235', true);
      }
    }
    // placa "Bigmart" no alto da ponta da Maria Chica, entre dois pilares pretos
    const [st0, st1] = [22, 35.4], sy0 = Y + 1.6, sy1 = Y + 6.2;
    k.box(ROOF.s0 - 0.2, (sy0 + sy1) / 2, (st0 + st1) / 2, 0.35, sy1 - sy0, st1 - st0, '#f3f3f0');
    k.panel(bigSignTex(st1 - st0, sy1 - sy0), ROOF.s0 - 0.4, (sy0 + sy1) / 2, (st0 + st1) / 2, st1 - st0, sy1 - sy0, -1, 0);
    for (const t of [st0, st1]) {
      const gy = g(ROOF.s0 - 0.6, t);
      k.box(ROOF.s0 - 0.6, (gy + sy1) / 2, t, 0.6, sy1 - gy, 0.6, '#222426', true);
    }

    // esquina da Adolfo Hecht: muro branco com a seta laranja e a torre redonda
    const ws0 = L - 18, ws1 = L - 6.6, wt0 = 7.8, wt1 = 22;
    const wy = Math.min(g(ws0, wt0), g(ws1, wt1));
    k.box((ws0 + ws1) / 2, wy + 1.15, wt0, ws1 - ws0, 2.8, 0.25, '#f0ebe4', true);
    k.box(ws1, wy + 1.15, (wt0 + wt1) / 2, 0.25, 2.8, wt1 - wt0, '#f0ebe4', true);
    k.panel(wallTex(ws1 - ws0), (ws0 + ws1) / 2, wy + 1.3, wt0 - 0.14, ws1 - ws0, 2.5, 0, -1);
    k.panel(wallTex(wt1 - wt0, false), ws1 + 0.14, wy + 1.3, (wt0 + wt1) / 2, wt1 - wt0, 2.5, 1, 0);
    const [tx, tz] = f.w(L - 12, 11.5), ty = H(tx, tz);
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.7, 9.5, 28), new THREE.MeshLambertMaterial({ map: towerTex() }));
    tower.position.set(tx, ty + 4.75, tz);
    // o letreiro (u = 1/4 da textura, no +X local) fica virado para a esquina da Adolfo Hecht
    const [ex, ez] = f.w(L, 0);
    tower.rotation.y = Math.atan2(-(ez - tz), ex - tx);
    tower.castShadow = tower.receiveShadow = true;
    k.group.add(tower);
    k.collider(L - 12, ty + 4.75, 11.5, 3.2, 9.5, 3.2);
    k.geo(new THREE.CylinderGeometry(1.75, 1.75, 0.12, 28), L - 12, ty + 9.55, 11.5, '#d8d8d4');
    for (let i = 0; i < 10; i++) { // guarda-corpo em cima
      const a = (i / 10) * Math.PI * 2, s = L - 12 + Math.cos(a) * 1.6, t = 11.5 + Math.sin(a) * 1.6;
      k.box(s, ty + 10.1, t, 0.05, 1.0, 0.05, '#cfd2d4');
    }

    // loja baixa embaixo da cobertura (chapa metálica, portas de vidro) e o prédio branco do fundo
    const lt0 = 23, lt1 = 36, ls0 = 34, ls1 = L - 19;
    let gs = -Infinity;
    for (const s of [ls0, ls1]) for (const t of [lt0, lt1]) gs = Math.max(gs, g(s, t));
    k.box((ls0 + ls1) / 2, gs + 1.7, (lt0 + lt1) / 2, ls1 - ls0, 4.4, lt1 - lt0, '#dfe2e2', true);
    k.panel(storeFront(ls1 - ls0), (ls0 + ls1) / 2, gs + 2.0, lt0 - 0.03, ls1 - ls0, 4.0, 0, -1);
    let gb = -Infinity;
    for (const s of [BACK.s0, L - 8]) for (const t of [BACK.t0, BACK.t1]) gb = Math.max(gb, g(s, t));
    k.box((BACK.s0 + L - 8) / 2, gb + 2.9, (BACK.t0 + BACK.t1) / 2, L - 8 - BACK.s0, 7.4, BACK.t1 - BACK.t0, '#efedea', true);
    k.box((BACK.s0 + L - 8) / 2, gb + 0.6, BACK.t0 - 0.05, L - 8 - BACK.s0, 2.6, 0.12, '#d96d2e'); // muro laranja
    k.box((BACK.s0 + L - 8) / 2, gb + 6.8, (BACK.t0 + BACK.t1) / 2, L - 7.4 - BACK.s0, 0.3, BACK.t1 - BACK.t0 + 0.6, '#d8d4cc');

    // piso do estacionamento e alambrado na calçada da Giácomo Paro
    k.group.add(floor(f, H, ROOF.s0 - 1, s1, 7.6, 36.4, (s, t) => s > ROOF.s0 - 1 && t > 7.6, grain('#a19d95', 3, 0.2), [3, 3], 0.04));
    fence(k, g, ROOF.s0 - 1, 7.7, ws0, 7.7, 2.0, '#c9c9c5', meshTex('#d9d9d6'));
  }

  private posto(k: Kit, g: (s: number, t: number) => number, H: H) {
    const f = this.f, [c0, c1, c2, c3] = POSTO.canopy;
    let G = -Infinity;
    for (const s of [c0, c1]) for (const t of [c2, c3]) G = Math.max(G, g(s, t));
    const Hc = 5.0, cs = (c0 + c1) / 2, ct = (c2 + c3) / 2, cw = c1 - c0, cd = c3 - c2;
    // cobertura: testeira verde com faixa branca embaixo, forro de treliça
    k.box(cs, G + Hc + 0.55, ct, cw, 1.1, Math.abs(cd), '#86a05e');
    k.box(cs, G + Hc + 0.06, ct, cw + 0.04, 0.12, Math.abs(cd) + 0.04, '#f3f3ef');
    k.box(cs, G + Hc + 0.15, ct, cw - 0.3, 0.06, Math.abs(cd) - 0.3, '#b48a5a');
    k.panel(galoTex(Math.abs(cd)), c0 - 0.03, G + Hc + 0.6, ct, Math.abs(cd), 1.0, -1, 0);
    k.panel(galoTex(cw), cs, G + Hc + 0.6, c2 + 0.03, cw, 1.0, 0, 1);
    // pilares brancos, ilhas e bombas
    for (const s of [c0 + 3, c1 - 3]) for (const t of [c2 - 3.4, c3 + 3.4]) {
      k.box(s, G + Hc / 2, t, 0.55, Hc, 0.55, '#f2f2ef', true);
      k.box(s, G + 0.12, t, 4.2, 0.25, 1.3, '#bdbdb8', true);
      for (const ds of [-1.3, 1.3]) {
        k.box(s + ds, G + 0.95, t, 0.9, 1.4, 0.6, '#f3f3f0', true);
        k.box(s + ds, G + 1.5, t, 0.92, 0.3, 0.62, '#3f7a3a');
      }
    }
    // loja de conveniência atrás da cobertura
    const [l0, l1, l2, l3] = POSTO.store, ls = (l0 + l1) / 2, lt = (l2 + l3) / 2;
    let gl = -Infinity;
    for (const s of [l0, l1]) for (const t of [l2, l3]) gl = Math.max(gl, g(s, t));
    k.box(ls, gl + 1.6, lt, l1 - l0, 4.0, Math.abs(l3 - l2), '#f1f1ec', true);
    k.box(ls, gl + 3.75, lt + 0.3, l1 - l0 + 0.6, 0.35, Math.abs(l3 - l2) + 1.2, '#d9d9d4');
    k.panel(storeTex(l1 - l0), ls, gl + 1.75, l2 + 0.03, l1 - l0, 3.5, 0, 1);
    // piso de concreto e alambrado verde em volta (posto fechado)
    k.group.add(floor(f, H, POSTO.s0, POSTO.s1, POSTO.t1, POSTO.t0, () => true, grain('#bdb5a6', 3, 0.2), [3, 3], 0.04));
    const mesh = meshTex('#5b8a4a');
    fence(k, g, POSTO.s0, POSTO.t0, POSTO.s0, POSTO.t1, 1.6, '#4f7f3e', mesh);
    fence(k, g, POSTO.s0, POSTO.t0, POSTO.s1, POSTO.t0, 1.6, '#4f7f3e', mesh);
  }
}

/** Prédio (o centro) do lado de fora da Giácomo Paro: só pega o que está mesmo no quarteirão */
function bigOutside(map: MapData, f: Frame, i: number) {
  const [, t] = f.l(...centroid(map, i));
  return Math.abs(t) < 4;
}

function nearestCrossing(map: MapData, a: string, b: string, near: XZ): XZ | null {
  const pts = new Set<string>();
  for (const r of map.roads) if (r.n === a) for (let i = 0; i < r.p.length; i += 2) pts.add(`${r.p[i]},${r.p[i + 1]}`);
  let best: XZ | null = null, d = 25;
  for (const r of map.roads) if (r.n === b) for (let i = 0; i < r.p.length; i += 2) {
    if (!pts.has(`${r.p[i]},${r.p[i + 1]}`)) continue;
    const e = Math.hypot(r.p[i] - near[0], r.p[i + 1] - near[1]);
    if (e < d) { d = e; best = [r.p[i], r.p[i + 1]]; }
  }
  return best;
}

/** Alambrado entre (s0, t0) e (s1, t1): postes a cada 2,5 m e tela (transparente) dos dois lados. */
function fence(k: Kit, g: (s: number, t: number) => number, s0: number, t0: number, s1: number, t1: number, h: number, post: string, tex: THREE.Texture) {
  const len = Math.hypot(s1 - s0, t1 - t0), us = (s1 - s0) / len, ut = (t1 - t0) / len, n = Math.max(1, Math.round(len / 2.5));
  for (let i = 0; i <= n; i++) {
    const s = s0 + (us * len * i) / n, t = t0 + (ut * len * i) / n;
    k.box(s, g(s, t) + h / 2, t, 0.08, h + 0.1, 0.08, post);
    if (i === n) break;
    const ms = s + (us * len) / n / 2, mt = t + (ut * len) / n / 2, gy = g(ms, mt);
    for (const sg of [1, -1]) k.panel(tex, ms + ut * 0.01 * sg, gy + h / 2, mt - us * 0.01 * sg, len / n, h, ut * sg, -us * sg, true);
    k.collider(ms, gy + h / 2, mt, Math.abs(us) * (len / n) + 0.1, h, Math.abs(ut) * (len / n) + 0.1);
  }
}

const arcY = (z: number, w: number, rise: number) => rise * Math.sqrt(Math.max(0, 1 - (2 * z / w) ** 2));

/** Abóbada: arco (meia elipse) de largura w ao longo de Z, comprimento L ao longo de X, base em y = 0. */
function vaultGeo(L: number, w: number, rise: number) {
  const N = 16, p: number[] = [];
  for (let i = 0; i < N; i++) {
    const z0 = -w / 2 + (w * i) / N, z1 = -w / 2 + (w * (i + 1)) / N, y0 = arcY(z0, w, rise), y1 = arcY(z1, w, rise);
    p.push(-L / 2, y0, z0, L / 2, y0, z0, L / 2, y1, z1, -L / 2, y0, z0, L / 2, y1, z1, -L / 2, y1, z1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geo.computeVertexNormals();
  return geo;
}

function bigSignTex(W: number, Hh: number) {
  return paint(W, Hh, 40, (g, p) => {
    g.fillStyle = '#f4f4f1'; g.fillRect(0, 0, W * p, Hh * p);
    g.fillStyle = '#dedeDA';
    for (let x = 0; x < W; x += 0.25) g.fillRect(x * p, 0, 0.06 * p, Hh * p); // chapa ondulada
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#243b8e'; g.font = `bold ${Hh * 0.42 * p}px sans-serif`;
    g.fillText('Bigmart', (W / 2) * p, Hh * 0.4 * p);
    g.fillStyle = '#e0702a'; g.fillRect((W * 0.3) * p, Hh * 0.68 * p, W * 0.4 * p, Hh * 0.14 * p);
  });
}

/** Muro branco manchado com a seta laranja. */
function wallTex(W: number, arrow = true) {
  return paint(W, 2.5, 40, (g, p) => {
    const grad = g.createLinearGradient(0, 0, 0, 2.5 * p);
    grad.addColorStop(0, '#f2ede6'); grad.addColorStop(1, '#e3d2c2');
    g.fillStyle = grad; g.fillRect(0, 0, W * p, 2.5 * p);
    g.fillStyle = 'rgba(196,120,80,0.18)';
    for (let x = 0.5; x < W; x += 2.3) { g.beginPath(); g.moveTo(x * p, 0); g.lineTo((x + 1.6) * p, 2.5 * p); g.lineTo((x + 1.9) * p, 2.5 * p); g.lineTo((x + 0.4) * p, 0); g.fill(); }
    if (!arrow) return;
    g.fillStyle = '#c4622c';
    const ax = W * 0.65, ay = 1.3;
    g.beginPath();
    g.moveTo((ax - 0.9) * p, (ay + 0.15) * p); g.lineTo((ax + 0.3) * p, (ay + 0.15) * p); g.lineTo((ax + 0.3) * p, (ay + 0.45) * p);
    g.lineTo((ax + 0.9) * p, (ay - 0.05) * p); g.lineTo((ax + 0.3) * p, (ay - 0.55) * p); g.lineTo((ax + 0.3) * p, (ay - 0.25) * p);
    g.lineTo((ax - 0.5) * p, (ay - 0.25) * p); g.lineTo((ax - 0.5) * p, (ay - 0.9) * p); g.lineTo((ax - 0.9) * p, (ay - 0.9) * p);
    g.closePath(); g.fill();
  });
}

/** Torre: branca, com a faixa laranja "art" e "Big" em azul, de pé. */
function towerTex() {
  const C = 2 * Math.PI * 1.7, Hh = 9.5;
  return paint(C, Hh, 24, (g, p) => {
    g.fillStyle = '#f1f1ee'; g.fillRect(0, 0, C * p, Hh * p);
    g.fillStyle = '#e3d6cc'; g.fillRect(0, (Hh - 1.2) * p, C * p, 1.2 * p);
    const x = C * 0.25;
    g.fillStyle = '#e0672a'; g.fillRect((x - 0.6) * p, 0.4 * p, 1.2 * p, 2.6 * p);
    g.save(); g.translate(x * p, 1.7 * p); g.rotate(-Math.PI / 2);
    g.fillStyle = '#ffffff'; g.font = `bold ${0.9 * p}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('art', 0, 0); g.restore();
    g.save(); g.translate(x * p, 4.4 * p); g.rotate(-Math.PI / 2);
    g.fillStyle = '#3a40b5'; g.font = `bold ${1.1 * p}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('Big', 0, 0); g.restore();
  });
}

/** Tela de alambrado (losangos) com fundo transparente. */
function meshTex(color: string) {
  return paint(2.5, 2.0, 48, (g, p) => {
    g.clearRect(0, 0, 2.5 * p, 2 * p);
    g.strokeStyle = color; g.lineWidth = 0.025 * p;
    for (let x = -2; x < 2.5; x += 0.15) {
      g.beginPath(); g.moveTo(x * p, 0); g.lineTo((x + 2) * p, 2 * p); g.stroke();
      g.beginPath(); g.moveTo((x + 2) * p, 0); g.lineTo(x * p, 2 * p); g.stroke();
    }
    g.lineWidth = 0.06 * p; g.strokeRect(0, 0, 2.5 * p, 2 * p);
  });
}

/** Testeira verde: "POSTO GALO BRANCO" e o galo branco. */
function galoTex(W: number) {
  return paint(W, 1.0, 64, (g, p) => {
    g.fillStyle = '#86a05e'; g.fillRect(0, 0, W * p, p);
    g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'center';
    g.font = `bold ${0.42 * p}px sans-serif`;
    const tw = Math.min(g.measureText('POSTO GALO BRANCO').width, (W - 2.6) * p);
    g.save(); g.translate((W / 2 - 0.6) * p, 0.52 * p); g.scale(tw / g.measureText('POSTO GALO BRANCO').width, 1);
    g.fillText('POSTO GALO BRANCO', 0, 0); g.restore();
    // galo: corpo, cauda e crista
    const cx = (W - 1.3) * p, cy = 0.55 * p;
    g.fillStyle = '#ffffff';
    g.beginPath(); g.ellipse(cx, cy, 0.5 * p, 0.32 * p, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(cx + 0.45 * p, cy - 0.25 * p, 0.17 * p, 0.17 * p, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.moveTo(cx - 0.4 * p, cy); g.quadraticCurveTo(cx - 0.9 * p, cy - 0.6 * p, cx - 0.55 * p, cy - 0.15 * p); g.fill();
    g.fillStyle = '#d23a2a'; g.fillRect(cx + 0.38 * p, cy - 0.48 * p, 0.16 * p, 0.09 * p);
  });
}

/** Fachada da loja de conveniência: vidro, faixa verde e a placa "Store". */
function storeTex(W: number) {
  return paint(W, 3.5, 48, (g, p) => {
    g.fillStyle = '#f1f1ec'; g.fillRect(0, 0, W * p, 3.5 * p);
    g.fillStyle = '#3f7a3a'; g.fillRect(0, 0.2 * p, W * p, 0.35 * p);
    g.fillStyle = '#34414a'; g.fillRect(1.0 * p, 1.1 * p, (W * 0.5) * p, 2.4 * p);
    g.strokeStyle = '#d0d4d6'; g.lineWidth = 0.05 * p;
    for (let x = 1.0; x < 1.0 + W * 0.5; x += 1.1) { g.beginPath(); g.moveTo(x * p, 1.1 * p); g.lineTo(x * p, 3.5 * p); g.stroke(); }
    // placa redonda
    g.fillStyle = '#e5d64a'; g.beginPath(); g.ellipse((W * 0.3) * p, 0.85 * p, 1.0 * p, 0.28 * p, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#2f5d2b'; g.font = `bold ${0.3 * p}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('Store', (W * 0.3) * p, 0.86 * p);
    // painel de propaganda à direita
    g.fillStyle = '#ffffff'; g.fillRect((W * 0.62) * p, 1.0 * p, (W * 0.34) * p, 1.6 * p);
    g.fillStyle = '#2a6fb3'; g.fillRect((W * 0.64) * p, 1.2 * p, (W * 0.3) * p, 0.35 * p);
  });
}

/** Frente da loja embaixo da cobertura: chapa metálica, portas de vidro e o letreiro pequeno. */
function storeFront(W: number) {
  return paint(W, 4, 32, (g, p) => {
    g.fillStyle = '#dfe2e2'; g.fillRect(0, 0, W * p, 4 * p);
    g.fillStyle = '#c6cbcc';
    for (let x = 0; x < W; x += 0.3) g.fillRect(x * p, 0, 0.08 * p, 1.4 * p);
    for (const x of [3, W / 2 - 2, W - 7]) {
      g.fillStyle = '#2d3a42'; g.fillRect(x * p, 1.6 * p, 4 * p, 2.4 * p);
      g.strokeStyle = '#b8bec0'; g.lineWidth = 0.06 * p;
      for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((x + i) * p, 1.6 * p); g.lineTo((x + i) * p, 4 * p); g.stroke(); }
    }
    g.fillStyle = '#243b8e'; g.font = `bold ${0.7 * p}px sans-serif`; g.textBaseline = 'middle';
    g.fillText('Bigmart', (W / 2 - 1.8) * p, 0.75 * p);
  });
}
