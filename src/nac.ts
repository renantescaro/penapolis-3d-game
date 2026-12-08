import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Frame, Kit, paint, centroid, buildingsIn, type H, type Styles } from './marcos';

/**
 * NAC – Núcleo Acadêmico e Cultural (Cine Lumine), do lado do OCEU, como na foto (exemplos/nac do lado do oceu.png):
 * pórtico azul com a viga de cima em arco, faixa de vidro espelhado e painel branco com o logo; marquise de
 * entrada sustentada por dois pilares azuis em trapézio com furos redondos; marquise baixa ao longo da frente,
 * térreo envidraçado, varanda elevada com mureta azul, gradil azul quadriculado, escadas e o totem do NAC.
 *
 * Referencial: s ao longo da fachada (à direita de quem olha, rumo ao OCEU), t para fora (rumo à Eduardo de Castilho).
 */

const BLUE = '#2b5aa6', DBLUE = '#203f7a';

export class Nac {
  private constructor(private readonly f: Frame, private readonly b: number, private readonly half: number, private readonly skip: number[]) {}

  static find(map: MapData) {
    const pl = map.places?.find((p) => p.b >= 0 && p.n.startsWith('NAC'));
    if (!pl) return null;
    const p = map.buildings[pl.b].p, n = p.length / 2;
    // fachada: a aresta mais longa perto da placa
    let best = -1, bl = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, L = Math.hypot(p[j * 2] - p[i * 2], p[j * 2 + 1] - p[i * 2 + 1]);
      const mx = (p[j * 2] + p[i * 2]) / 2, mz = (p[j * 2 + 1] + p[i * 2 + 1]) / 2;
      if (Math.hypot(mx - pl.x, mz - pl.z) < 15 && L > bl) { bl = L; best = i; }
    }
    if (best < 0 || bl < 12) return null;
    const j = (best + 1) % n;
    const mx = (p[j * 2] + p[best * 2]) / 2, mz = (p[j * 2 + 1] + p[best * 2 + 1]) / 2;
    const ax = (p[j * 2] - p[best * 2]) / bl, az = (p[j * 2 + 1] - p[best * 2 + 1]) / bl;
    const c = centroid(map, pl.b);
    let nx = -az, nz = ax;
    if ((c[0] - mx) * nx + (c[1] - mz) * nz > 0) { nx = -nx; nz = -nz; }
    // à direita de quem olha o prédio (olhando para -n): (n.z, -n.x)
    const f = new Frame([mx, mz], [nz, -nx], [nx, nz]);
    // casinha que o mapa põe na varanda da frente
    const skip = buildingsIn(map, f, (s, t) => Math.abs(s) < bl / 2 + 2 && t > 0.5 && t < 8).filter((i) => i !== pl.b);
    return new Nac(f, pl.b, bl / 2, skip);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
    out.set(this.b, { wall: '#eceef0', roof: '#c9c9c4', flat: true, kind: 4, h: 7.2 });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return Math.abs(s) < this.half + 2 && t > -1 && t < 7;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics), W = this.half;
    const g = (s: number, t: number) => H(...f.w(s, t));
    let G = -Infinity, gmin = Infinity;
    for (let s = -W - 1; s <= W + 2; s += 2) for (const t of [0, 3, 6.5]) { G = Math.max(G, g(s, t)); gmin = Math.min(gmin, g(s, t)); }
    const P = G + 0.75; // piso da varanda
    const yb = gmin - 0.8;
    const s0 = -W - 0.8, s1 = W + 1.8; // varanda um pouco além da aresta do mapa
    const stairs: [number, number][] = [[s0, s0 + 3.4], [-W + 4.4, -W + 9.8]];
    const inStairs = (s: number) => stairs.some(([a, b]) => s > a && s < b);

    // ---------- varanda elevada, mureta azul, escadas ----------
    k.box((s0 + s1) / 2, (yb + P) / 2, 2.6, s1 - s0, P - yb, 5.2, '#b9826a', true);
    const pieces: [number, number][] = [];
    let a = s0;
    for (const [x0, x1] of stairs) { if (x0 > a) pieces.push([a, x0]); a = x1; }
    pieces.push([a, s1]);
    for (const [x0, x1] of pieces) {
      k.box((x0 + x1) / 2, (yb + P + 0.12) / 2, 5.2, x1 - x0, P + 0.12 - yb, 0.3, '#4c6fae', true);
      k.box((x0 + x1) / 2, P + 0.16, 5.15, x1 - x0 + 0.05, 0.14, 0.45, '#f1f1ee');
    }
    for (const [x0, x1] of stairs) {
      for (let j = 1; j <= 4; j++) {
        const top = P - (P - G) * (j / 5), t1 = 5.2 + 0.33 * j;
        k.box((x0 + x1) / 2, (yb + top) / 2, (5.2 + t1) / 2 - 0.15, x1 - x0, top - yb, t1 - 5.2 + 0.3, j % 2 ? '#9fa1a3' : '#b1b3b5');
      }
      k.collider((x0 + x1) / 2, (yb + P) / 2 - 0.3, 5.6, x1 - x0, P - yb - 0.6, 1.4);
      // corrimãos azuis
      for (const s of [x0 + 0.25, x1 - 0.25]) {
        k.seg(s, 4.6, s, 6.4, P + 0.6, 0.05, 0.05, BLUE);
        k.box(s, P + 0.3, 4.6, 0.05, 0.6, 0.05, BLUE);
      }
    }
    // canteiros com trapoeraba roxa entre as escadas
    const bed = [stairs[0][1], stairs[1][0]];
    k.box((bed[0] + bed[1]) / 2, P + 0.3, 4.4, bed[1] - bed[0], 0.6, 1.5, '#4c6fae', true);
    k.box((bed[0] + bed[1]) / 2, P + 0.65, 4.4, bed[1] - bed[0] - 0.2, 0.2, 1.3, '#5e2f5e');
    k.box(-W + 10.6, P + 0.3, 4.4, 1.4, 0.6, 1.5, '#4c6fae', true);
    k.box(-W + 10.6, P + 0.65, 4.4, 1.2, 0.2, 1.3, '#5e2f5e');
    // grama na varanda do lado do OCEU
    k.box((2 + s1) / 2, P + 0.03, 3.7, s1 - 2, 0.06, 2.4, '#6f9a45');
    // gradil azul quadriculado
    const fence = fenceTex();
    for (const [x0, x1] of pieces) if (x1 - x0 > 1) {
      const w = x1 - x0, x = fence.clone();
      x.wrapS = THREE.RepeatWrapping;
      x.repeat.set(w / 2, 1);
      x.needsUpdate = true;
      k.panel(x, (x0 + x1) / 2, P + 0.78, 4.95, w, 1.3, 0, 1, true);
      k.panel(x, (x0 + x1) / 2, P + 0.78, 4.94, w, 1.3, 0, -1, true);
    }

    // ---------- térreo envidraçado e marquise baixa ----------
    k.panel(glassTex(2 * W), 0, P + 2.1, 0.04, 2 * W, 4.2, 0, 1);
    const mq = { s0: -W - 1.5, s1: W + 2.5 };
    k.box((mq.s0 + mq.s1) / 2, P + 4.38, 1.2, mq.s1 - mq.s0, 0.36, 2.4, BLUE);
    k.box((mq.s0 + mq.s1) / 2, P + 4.18, 1.2, mq.s1 - mq.s0 - 0.1, 0.05, 2.3, '#f2f2ef');
    for (let s = 3.5; s <= W + 2; s += 4.2) k.box(s, P + 2.1, 2.15, 0.36, 4.2, 0.36, BLUE, true);
    k.box(-W - 1.3, P + 2.1, 2.15, 0.5, 4.2, 0.5, BLUE, true);

    // ---------- pórtico de entrada ----------
    const po = { s0: -W + 1.3, s1: -W + 13.6, d: 4.4 };
    const pc = (po.s0 + po.s1) / 2;
    k.box(pc, P + 5.3, po.d / 2, po.s1 - po.s0, 1.2, po.d, DBLUE);
    k.box(pc, P + 4.66, po.d / 2, po.s1 - po.s0 - 0.3, 0.06, po.d - 0.2, '#f4f4f1');
    for (const s of [po.s0 + 1.3, po.s1 - 1.3]) {
      // pilar em trapézio (largo em cima) com três furos redondos
      const sh = new THREE.Shape([new THREE.Vector2(-0.35, 0), new THREE.Vector2(0.35, 0), new THREE.Vector2(1.0, 4.7), new THREE.Vector2(-1.0, 4.7)]);
      const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.55, bevelEnabled: false }).translate(0, 0, -0.275);
      k.geo(geo, s, P, po.d - 0.5, DBLUE);
      k.collider(s, P + 2.35, po.d - 0.5, 1.2, 4.7, 0.55);
      for (const [hy, r] of [[1.6, 0.17], [2.6, 0.22], [3.6, 0.26]]) {
        const disc = new THREE.CylinderGeometry(r, r, 0.04, 16).rotateX(Math.PI / 2).scale(0.8, 1.35, 1);
        k.geo(disc, s, P + hy, po.d - 0.5 + 0.29, '#14254a');
        k.geo(disc.clone(), s, P + hy, po.d - 0.5 - 0.29, '#14254a');
      }
    }

    // ---------- moldura azul com a viga em arco ----------
    const fw = W - 0.2;
    k.panel(bandTex(2 * fw), 0, P + 7.0, 0.5, 2 * fw, 2.0, 0, 1);
    k.box(0, P + 6.0, 0.45, 2 * fw + 0.6, 0.35, 0.9, BLUE);
    k.box(0, P + 8.25, 0.45, 2 * fw + 0.6, 0.5, 0.9, BLUE);
    k.panel(logoTex(2 * fw), 0, P + 9.35, 0.3, 2 * fw, 1.7, 0, 1);
    k.box(0, P + 9.35, -0.1, 2 * fw, 1.75, 0.8, '#f4f4f2');
    for (const side of [-1, 1]) k.box(side * fw, P + 7.7, 0.45, 0.6, 7.0, 0.9, BLUE, true);
    const arc = new THREE.Shape();
    const R = fw + 0.3, rise = 0.8, th = 0.6, N = 24;
    for (let i = 0; i <= N; i++) { const x = -R + (2 * R * i) / N, y = rise * (1 - (x / R) ** 2) + th; if (i) arc.lineTo(x, y); else arc.moveTo(x, y); }
    for (let i = N; i >= 0; i--) { const x = -R + (2 * R * i) / N; arc.lineTo(x, rise * (1 - (x / R) ** 2)); }
    k.geo(new THREE.ExtrudeGeometry(arc, { depth: 0.9, bevelEnabled: false }).translate(0, 0, -0.45), 0, P + 10.2, 0.45, BLUE);
    k.box(0, P + 10.25, 0.45, 2 * fw, 0.12, 0.6, '#f4f4f2');

    // ---------- totem do NAC ----------
    k.box(W - 1.2, P + 1.5, 4.0, 1.8, 3.0, 0.25, '#1d2f55', true);
    k.panel(totemTex(), W - 1.2, P + 1.5, 4.13, 1.7, 2.9, 0, 1);

    k.finish(scene);
  }
}

function glassTex(W: number) {
  return paint(W, 4.2, 20, (g, p) => {
    const gr = g.createLinearGradient(0, 0, 0, 4.2 * p);
    gr.addColorStop(0, '#5f7f86'); gr.addColorStop(1, '#22383d');
    g.fillStyle = gr; g.fillRect(0, 0, W * p, 4.2 * p);
    g.fillStyle = '#c9cfd1';
    for (let x = 0; x <= W; x += 1.4) g.fillRect(x * p, 0, 0.08 * p, 4.2 * p);
    g.fillRect(0, 1.3 * p, W * p, 0.07 * p);
    g.fillStyle = '#a0623f'; g.fillRect((W - 4.2) * p, 0, 3.4 * p, 4.2 * p); // parede de tijolinho perto do OCEU
    g.fillStyle = '#b9b39d'; g.fillRect((W * 0.42) * p, 1.4 * p, 0.6 * p, 2.8 * p); // porta de madeira
  });
}

function bandTex(W: number) {
  return paint(W, 2, 24, (g, p) => {
    const gr = g.createLinearGradient(0, 0, 0, 2 * p);
    gr.addColorStop(0, '#a9c6dc'); gr.addColorStop(0.55, '#6f90a8'); gr.addColorStop(1, '#3f5a6a');
    g.fillStyle = gr; g.fillRect(0, 0, W * p, 2 * p);
    g.fillStyle = 'rgba(40,70,40,0.55)'; // árvores refletidas
    for (let i = 0; i < 9; i++) { g.beginPath(); g.arc((W * (0.55 + i * 0.05)) * p, 1.4 * p, (0.5 + (i % 3) * 0.2) * p, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = '#dfe5ea';
    for (let x = 0; x <= W; x += 1.5) g.fillRect(x * p, 0, 0.06 * p, 2 * p);
  });
}

function logoTex(W: number) {
  return paint(W, 1.7, 40, (g, p) => {
    g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, W * p, 1.7 * p);
    const x = (W / 2) * p, y = 0.2 * p, s = 0.6 * p;
    g.fillStyle = '#3a73c4'; g.fillRect(x, y, s, s);
    g.fillStyle = '#e8edf6'; g.fillRect(x - s, y, s, s);
    g.fillStyle = '#d8473a';
    g.beginPath(); g.moveTo(x - s, y + s); g.lineTo(x, y + s); g.lineTo(x + s * 0.5, y + s * 1.5); g.lineTo(x, y + 2 * s); g.lineTo(x - s, y + 2 * s); g.closePath(); g.fill();
  });
}

function fenceTex() {
  return paint(2, 1.3, 64, (g, p) => {
    g.clearRect(0, 0, 2 * p, 1.3 * p);
    g.strokeStyle = '#2f5aa0'; g.lineWidth = 0.035 * p;
    g.strokeRect(0, 0.03 * p, 2 * p, 1.24 * p);
    for (const x of [0.5, 1.0, 1.5]) { g.beginPath(); g.moveTo(x * p, 0); g.lineTo(x * p, 1.3 * p); g.stroke(); }
    for (const [x0, x1, y] of [[0, 0.75, 0.45], [0.25, 1.25, 0.85], [1.0, 2, 0.45], [1.25, 2, 0.85]]) {
      g.beginPath(); g.moveTo(x0 * p, y * p); g.lineTo(x1 * p, y * p); g.stroke();
    }
    for (const [x, y0, y1] of [[0.25, 0.45, 1.3], [0.75, 0, 0.85], [1.25, 0.45, 1.3], [1.75, 0, 0.85]]) {
      g.beginPath(); g.moveTo(x * p, y0 * p); g.lineTo(x * p, y1 * p); g.stroke();
    }
  });
}

function totemTex() {
  return paint(1.7, 2.9, 120, (g, p) => {
    g.fillStyle = '#1d2f55'; g.fillRect(0, 0, 1.7 * p, 2.9 * p);
    g.fillStyle = '#ffffff'; g.textAlign = 'center';
    g.font = `bold ${0.16 * p}px sans-serif`;
    g.fillText('NÚCLEO ACADÊMICO', 0.85 * p, 0.45 * p);
    g.fillText('E CULTURAL', 0.85 * p, 0.66 * p);
    g.font = `bold ${0.22 * p}px sans-serif`;
    g.fillText('NAC', 0.85 * p, 0.98 * p);
    g.fillStyle = '#f3f1ec'; g.fillRect(0, 1.25 * p, 1.7 * p, 1.65 * p);
    g.fillStyle = '#e8793a';
    g.beginPath(); g.moveTo(0, 1.25 * p); g.lineTo(1.7 * p, 1.25 * p); g.lineTo(0, 1.9 * p); g.closePath(); g.fill();
    g.fillStyle = '#5a5a5a'; g.font = `${0.09 * p}px sans-serif`;
    g.fillText('AQUI FUNCIONAM:', 0.85 * p, 2.1 * p);
    for (let i = 0; i < 4; i++) g.fillRect(0.3 * p, (2.25 + i * 0.13) * p, 1.1 * p, 0.04 * p);
  });
}
