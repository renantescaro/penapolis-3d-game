import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Frame, Kit, paint, floor, buildingsIn, armsAt, type H, type Styles, type XZ } from './marcos';

/**
 * Casa antiga na esquina da Av. Maria Chica com a R. Dr. Ramalho Franco (lado norte, em frente à Drogaria Poupe Já,
 * foto em exemplo/, tirada da esquina rumo 21°): casa térrea creme com telhado de quatro águas de telha, varanda
 * de laje na frente com piso vermelho e pilares, antena parabólica; em volta do lote, mureta escura com grade
 * branca (com portão na Ramalho Franco e a quina chanfrada); calçada de lajota vermelha e guia amarela na esquina.
 *
 * Referencial: origem no cruzamento, s ao longo da Ramalho Franco (rumo noroeste), t para dentro da quadra
 * (ao longo da avenida, rumo nordeste). A frente da casa olha para a Ramalho Franco (-t).
 */

const WALL = '#e9d8ad', ROOF = '#b5573a';
/** alinhamento do lote: grade a T0 do eixo da Ramalho e a S0 do eixo da avenida; fundo e lado do vizinho */
const S0 = 7.4, T0 = 6.4, S1 = 21, T1 = 30;
/** corpo da casa (recuado) e varanda */
const BODY = { s0: 9.4, s1: 17.6, t0: 11.4, t1: 28.5, h: 3.2 }, PORCH = { t0: 8.0, h: 2.75 };

/** Cruzamento da Ramalho Franco com a pista da Maria Chica que passa na Prefeitura (a esquina das fotos). */
export function ramalhoXMariaChica(map: MapData): XZ | null {
  const ramPts = new Set<string>();
  for (const r of map.roads) if (r.n === 'Rua Doutor Ramalho Franco') for (let i = 0; i < r.p.length; i += 2) ramPts.add(`${r.p[i]},${r.p[i + 1]}`);
  let X: XZ | null = null, best = Infinity;
  for (const r of map.roads) {
    if (r.n !== 'Avenida Maria Chica') continue;
    for (let i = 0; i < r.p.length; i += 2) {
      if (!ramPts.has(`${r.p[i]},${r.p[i + 1]}`)) continue;
      const d = Math.hypot(r.p[i] + 107.4, r.p[i + 1] + 415.9);
      if (d < best) { best = d; X = [r.p[i], r.p[i + 1]]; }
    }
  }
  return X && best < 30 ? X : null;
}

export class CasaGrade {
  private constructor(private readonly f: Frame, private readonly skip: number[]) {}

  static find(map: MapData) {
    const X = ramalhoXMariaChica(map);
    if (!X) return null;
    // braço da Ramalho Franco rumo noroeste e da avenida rumo nordeste (z diminui nos dois)
    const ram = armsAt(map, 'Rua Doutor Ramalho Franco', X).sort((p, q) => p[1] - q[1])[0];
    const av = armsAt(map, 'Avenida Maria Chica', X).filter((d) => d[0] > 0).sort((p, q) => p[1] - q[1])[0];
    if (!ram || !av) return null;
    let n: XZ = [-ram[1], ram[0]];
    if (n[0] * av[0] + n[1] * av[1] < 0) n = [-n[0], -n[1]];
    const f = new Frame(X, ram, n);
    return new CasaGrade(f, buildingsIn(map, f, (s, t) => s > S0 && s < S1 - 1 && t > T0 && t < T1));
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return s > S0 - 0.5 && s < S1 && t > T0 - 0.5 && t < T1;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    let lo = Infinity, hi = -Infinity;
    for (const s of [BODY.s0, BODY.s1]) for (const t of [PORCH.t0, BODY.t1]) { lo = Math.min(lo, g(s, t)); hi = Math.max(hi, g(s, t)); }
    const F = hi + 0.35, yb = lo - 0.5; // piso da casa um pouco acima da rua
    const sc = (BODY.s0 + BODY.s1) / 2, tc = (BODY.t0 + BODY.t1) / 2, W = BODY.s1 - BODY.s0, D = BODY.t1 - BODY.t0;

    // corpo e telhado de quatro águas (com beiral), cumeeira ao longo da avenida
    k.box(sc, (yb + F + BODY.h) / 2, tc, W, F + BODY.h - yb, D, WALL, true);
    k.geo(hipGeo(W + 1.2, D + 1.2, 2.3), sc, F + BODY.h, tc, ROOF);
    // telhado da frente, mais baixo, sobre a sala (a casa tem dois telhados)
    k.geo(hipGeo(W + 1.0, 7, 1.9), sc, F + BODY.h - 0.15, BODY.t0 + 3.2, ROOF);
    k.panel(frontTex(W), sc, F + BODY.h / 2, BODY.t0 - 0.03, W, BODY.h, 0, -1);
    k.panel(sideTex(D), BODY.s0 - 0.03, F + BODY.h / 2, tc, D, BODY.h, -1, 0);

    // varanda: piso de lajota vermelha, laje fina na frente, pilares e mureta
    k.box(sc, (yb + F) / 2, (PORCH.t0 + BODY.t0) / 2, W, F - yb, BODY.t0 - PORCH.t0, '#9c4a36', true);
    k.box(sc - 0.3, F + PORCH.h + 0.08, (PORCH.t0 + BODY.t0) / 2 - 0.2, W + 1.4, 0.16, BODY.t0 - PORCH.t0 + 0.6, '#dcd2bb');
    k.box(sc - 0.3, F + PORCH.h + 0.22, PORCH.t0 - 0.45, W + 1.4, 0.14, 0.12, '#cfc5ad'); // borda da laje
    for (const s of [BODY.s0 + 0.2, sc - 0.6, BODY.s1 - 0.2]) k.box(s, F + PORCH.h / 2, PORCH.t0 + 0.2, 0.35, PORCH.h, 0.35, WALL, true);
    k.box(BODY.s1 - 2.2, F + 0.45, PORCH.t0 + 0.2, 4.0, 0.9, 0.2, WALL);

    // antena parabólica no telhado
    const ds = sc + 1.2, dt = BODY.t0 + 2.5, dy = F + BODY.h + 1.3;
    k.box(ds, dy + 0.6, dt, 0.06, 1.4, 0.06, '#9a9a9a');
    k.geo(new THREE.CylinderGeometry(1.1, 0.12, 0.45, 18, 1, true).rotateX(-Math.PI / 2 + 0.5), ds, dy + 1.5, dt - 0.2, '#e5e5e2');

    // ---------- mureta com grade branca em volta do lote ----------
    const bars = barsTex();
    const C = 1.6; // chanfro da quina
    const runs: [number, number, number, number][] = [
      [S1, T0, S0 + C, T0], // ao longo da Ramalho Franco
      [S0 + C, T0, S0, T0 + C], // quina chanfrada
      [S0, T0 + C, S0, T1], // ao longo da avenida
    ];
    const gate = [13.2, 14.4]; // portão na Ramalho Franco (s)
    for (const [s0, t0, s1, t1] of runs) {
      const len = Math.hypot(s1 - s0, t1 - t0), us = (s1 - s0) / len, ut = (t1 - t0) / len;
      const n = Math.max(1, Math.round(len / 2.4));
      for (let i = 0; i < n; i++) {
        const a = (len * i) / n, b = (len * (i + 1)) / n;
        const as = s0 + us * a, at = t0 + ut * a, bs = s0 + us * b, bt = t0 + ut * b;
        const ms = (as + bs) / 2, mt = (at + bt) / 2, gy = Math.min(g(as, at), g(bs, bt));
        k.seg(as, at, bs, bt, gy + 0.25, 1.0, 0.25, '#5f5b55', true); // mureta escura (enterrada um pouco)
        const isGate = t0 === T0 && t1 === T0 && ms > gate[0] - 1 && ms < gate[1] + 1;
        const bh = isGate ? 1.75 : 1.3, by = gy + (isGate ? 0.05 : 0.75) + bh / 2;
        // grade dos dois lados (painel com transparência)
        for (const sg of [1, -1]) k.panel(bars, ms + ut * 0.02 * sg, by, mt - us * 0.02 * sg, b - a, bh, ut * sg, -us * sg, true);
        k.collider(ms, by, mt, 0.1, bh, 0.1); // (colisor fino só no meio; a mureta já segura o carro)
        k.box(as, gy + 1.05, at, 0.14, 1.6, 0.14, '#f2f2ef'); // pilarete
      }
      k.box(s1, g(s1, t1) + 1.05, t1, 0.14, 1.6, 0.14, '#f2f2ef');
    }
    // grade baixa entre a varanda e o quintal do lado
    k.seg(BODY.s0, PORCH.t0 + 1, S0 + 0.2, PORCH.t0 + 1, F + 0.5, 1.0, 0.08, '#f2f2ef');

    // quintal da frente: piso de cimento queimado; calçada de lajota vermelha com guia amarela na quina
    k.group.add(floor(f, H, S0, S1, T0, BODY.t0, (s, t) => s > S0 + 0.1 && t > T0 + 0.1 && s + t > S0 + T0 + C && !(s > BODY.s0 && t > PORCH.t0), concreteTex(), [2, 2], 0.06));
    const walk = (s: number, t: number) => (t > 4.25 && t < T0 && s > 5.25 && s < S1) || (s > 5.25 && s < S0 && t > 4.25 && t < T1);
    k.group.add(floor(f, H, 5.25, S1, 4.25, T1, walk, tileTex(), [1.2, 1.2], 0.09));
    for (const [s0, t0, s1, t1] of [[6.2, 4.05, 10.5, 4.05], [5.05, 6.2, 5.05, 9.5]]) {
      const gy = Math.max(g(s0, t0), g(s1, t1));
      k.seg(s0, t0, s1, t1, gy + 0.05, 0.22, 0.22, '#e6bf2a');
    }
    // arbustos floridos na calçada da avenida
    for (const t of [17, 25]) {
      const [x, z] = f.w(5.8, t);
      k.geo(new THREE.IcosahedronGeometry(0.9, 1), 5.8, H(x, z) + 1.3, t, '#4f7a3a');
      k.box(5.8, H(x, z) + 0.4, t, 0.12, 0.8, 0.12, '#5a4632');
    }
    k.finish(scene);
  }
}

/** Telhado de quatro águas: base lx (X local) × lz (Z local), base em y = 0, cumeeira ao longo do lado maior. */
export function hipGeo(lx: number, lz: number, rise: number) {
  const x = lx / 2, z = lz / 2;
  const alongZ = lz >= lx, r = alongZ ? z - x : x - z; // meia cumeeira
  const A: number[] = alongZ ? [0, rise, -r] : [-r, rise, 0], B: number[] = alongZ ? [0, rise, r] : [r, rise, 0];
  const c = [[-x, 0, -z], [x, 0, -z], [x, 0, z], [-x, 0, z]];
  const p: number[] = [];
  const tri = (a: number[], b: number[], d: number[]) => p.push(...a, ...b, ...d);
  if (alongZ) {
    tri(c[0], c[1], A); // oitão de trás (triângulo)
    tri(c[2], c[3], B); // da frente
    tri(c[1], c[2], B); tri(c[1], B, A); // água +x
    tri(c[3], c[0], A); tri(c[3], A, B); // água -x
  } else {
    tri(c[1], c[2], B);
    tri(c[3], c[0], A);
    tri(c[0], c[1], B); tri(c[0], B, A);
    tri(c[2], c[3], A); tri(c[2], A, B);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geo.computeVertexNormals();
  return geo;
}

function win(g: CanvasRenderingContext2D, p: number, x: number, y: number, w: number, h: number) {
  g.fillStyle = '#f1ece0'; g.fillRect((x - 0.1) * p, (y - 0.1) * p, (w + 0.2) * p, (h + 0.25) * p);
  g.fillStyle = '#3d4750'; g.fillRect(x * p, y * p, w * p, h * p);
  g.strokeStyle = '#b9b2a2'; g.lineWidth = 0.05 * p;
  for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo((x + (w * i) / 4) * p, y * p); g.lineTo((x + (w * i) / 4) * p, (y + h) * p); g.stroke(); }
  g.beginPath(); g.moveTo(x * p, (y + h / 2) * p); g.lineTo((x + w) * p, (y + h / 2) * p); g.stroke();
}

/** Frente da casa (embaixo da varanda): janelas de grade, porta de madeira e vitrô alto. */
function frontTex(W: number) {
  return paint(W, BODY.h, 48, (g, p) => {
    g.fillStyle = WALL; g.fillRect(0, 0, W * p, BODY.h * p);
    win(g, p, 0.8, 0.9, 1.4, 1.3);
    win(g, p, 3.0, 0.9, 1.0, 1.3);
    g.fillStyle = '#6b4b33'; g.fillRect(4.8 * p, 0.8 * p, 1.0 * p, 2.4 * p); // porta
    win(g, p, W - 1.9, 0.9, 1.2, 1.3);
    g.fillStyle = '#d6c69e'; g.fillRect(0, (BODY.h - 0.3) * p, W * p, 0.3 * p); // rodapé
  });
}

/** Lado da avenida: janelas altas de veneziana e um vitrô. */
function sideTex(D: number) {
  return paint(D, BODY.h, 48, (g, p) => {
    g.fillStyle = WALL; g.fillRect(0, 0, D * p, BODY.h * p);
    for (const x of [1.6, 4.2, 6.6, 9.4, 12.6]) if (x + 1.2 < D) win(g, p, x, 0.8, 0.9, 1.5);
    g.fillStyle = '#d6c69e'; g.fillRect(0, (BODY.h - 0.3) * p, D * p, 0.3 * p);
  });
}

/** Grade branca de barras verticais (fundo transparente). */
function barsTex() {
  return paint(2.4, 1.3, 64, (g, p) => {
    g.clearRect(0, 0, 2.4 * p, 1.3 * p);
    g.fillStyle = '#f2f2ef';
    for (let x = 0.05; x < 2.4; x += 0.12) g.fillRect(x * p, 0, 0.03 * p, 1.3 * p);
    g.fillRect(0, 0, 2.4 * p, 0.05 * p);
    g.fillRect(0, 1.15 * p, 2.4 * p, 0.05 * p);
  });
}

function tileTex() {
  return paint(1.2, 1.2, 64, (g, p) => {
    g.fillStyle = '#6e3a2c'; g.fillRect(0, 0, 1.2 * p, 1.2 * p);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const v = 0.9 + 0.2 * (((i * 7 + j * 13) % 5) / 5);
      g.fillStyle = `rgb(${Math.round(176 * v)},${Math.round(92 * v)},${Math.round(70 * v)})`;
      g.fillRect((i * 0.3 + 0.012) * p, (j * 0.3 + 0.012) * p, 0.276 * p, 0.276 * p);
    }
  });
}

function concreteTex() {
  return paint(2, 2, 32, (g, p) => {
    g.fillStyle = '#9d978c'; g.fillRect(0, 0, 2 * p, 2 * p);
    g.fillStyle = 'rgba(70,60,50,0.15)';
    for (let i = 0; i < 9; i++) g.fillRect(((i * 0.73) % 2) * p, ((i * 1.31) % 2) * p, 0.5 * p, 0.3 * p);
  });
}
