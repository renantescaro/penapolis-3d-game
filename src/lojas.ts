import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { palm } from './praca';
import { Kit, paint, floor, waves, grain, buildingsIn, centroid, edges, edgeFrame, type Frame, type H, type Styles, type XZ } from './marcos';

/**
 * Fachadas das fotos de exemplos/ que ficam por cima dos prédios do mapa (o volume continua o do mapa):
 * - Clube Penapolense: pórtico de pilares pretos, sacadas vermelhas, painel laranja com o nome, bloco verde-oliva
 *   com o brasão redondo "CP 1921-2022", floreira preta com iúcas e o calçadão de pedra portuguesa na frente.
 * - General Car: placa branca enorme com o nome, marquise vermelha, salão aberto com os carros e vitrine com grade.
 * - Penasoft: muro laranja com portão branco de ripas diagonais, a placa "PENASOFT", pilares brancos e os coqueiros
 *   no cascalho da esquina com a Av. João Antônio de Castilho.
 */

type Edge = ReturnType<typeof edges>[number];
const dist = (a: XZ, b: XZ) => Math.hypot(a[0] - b[0], a[1] - b[1]);

abstract class Fachada {
  constructor(protected readonly f: Frame, protected readonly b: number, protected readonly half: number, protected readonly skip: number[] = []) {}
  abstract styles(map: MapData, out: Styles): void;
  abstract build(scene: THREE.Scene, physics: RAPIER.World, H: H): void;
  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return Math.abs(s) < this.half + 2 && t > -0.5 && t < 5;
  }
  /** chão mais alto e mais baixo na frente da fachada */
  protected ground(H: H) {
    let G = -Infinity, g0 = Infinity;
    for (let s = -this.half; s <= this.half; s += 2) for (const t of [0.5, 4]) { const g = H(...this.f.w(s, t)); G = Math.max(G, g); g0 = Math.min(g0, g); }
    return { G, yb: g0 - 0.6 };
  }
}

function placeOf(map: MapData, test: (n: string) => boolean, withBuilding: boolean) {
  return map.places?.find((p) => test(p.n) && (withBuilding ? p.b >= 0 : p.b < 0));
}

// ======================================================================================================
export class Clube extends Fachada {
  static find(map: MapData) {
    const pl = placeOf(map, (n) => n === 'Clube Penapolense', true);
    if (!pl) return null;
    // fachada: a aresta (com mais de 15 m) mais perto da Av. Luiz Osório
    const road = map.roads.filter((r) => r.n === 'Avenida Luiz Osório');
    const near = (q: XZ) => {
      let d = Infinity;
      for (const r of road) for (let i = 0; i + 3 < r.p.length; i += 2) d = Math.min(d, segDist(q, [r.p[i], r.p[i + 1]], [r.p[i + 2], r.p[i + 3]]));
      return d;
    };
    const best = edges(map, pl.b).filter((e) => e.len > 15).sort((a, b) => near(a.mid) - near(b.mid))[0];
    if (!best) return null;
    const { f, len } = edgeFrame(map, pl.b, best.i);
    // o que o mapa põe em cima do calçadão da frente sai
    const skip = buildingsIn(map, f, (s, t) => s > -len / 2 - 12 && s < len / 2 + 3 && t > 0.5 && t < 12).filter((i) => i !== pl.b);
    return new Clube(f, pl.b, len / 2, skip);
  }
  styles(_m: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
    out.set(this.b, { wall: '#f2f2ef', roof: '#bdbdb8', flat: true, kind: 4 });
  }
  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return s > -this.half - 1 && s < this.half + 1 && t > -0.5 && t < 5;
  }
  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const k = new Kit(this.f, physics), W = this.half, { G, yb } = this.ground(H);
    const BLACK = '#1e1e1e', OLIVE = '#6c6a40', RED = '#d42a2a';
    // da esquina da pracinha (esquerda de quem olha) para a direita: pórtico preto, bloco oliva, muro branco
    const L = -W, fr1 = L + 2 * W * 0.58, oliv0 = fr1 + 0.4, oliv1 = oliv0 + 6.2;
    const n = 4, pillars = Array.from({ length: n }, (_, i) => L + 0.5 + ((fr1 - L - 1) * i) / (n - 1));
    for (const s of pillars) {
      k.box(s, (yb + G + 9.9) / 2, 1.8, 0.8, G + 9.9 - yb, 1.0, BLACK, true);
      k.box(s, G + 9.6, 0.9, 0.5, 0.6, 1.8, BLACK);
    }
    k.box((L + fr1) / 2, G + 9.75, 1.8, fr1 - L + 0.3, 0.6, 1.0, BLACK);
    for (let s = L + 2.5; s < fr1 - 1; s += 2.8) k.box(s, G + 9.1, 1.0, 0.25, 0.25, 1.8, BLACK); // vigas da pérgola
    // primeiro vão: painel laranja com o nome; os outros: sacadas vermelhas
    const p0 = pillars[0], p1 = pillars[1];
    k.box((p0 + p1) / 2, G + 6.5, 1.3, p1 - p0 - 0.9, 5.4, 0.2, '#d9772e');
    k.panel(clubNameTex(), (p0 + p1) / 2, G + 6.5, 1.41, Math.min(3.8, p1 - p0 - 1.0), 5.2, 0, 1);
    for (let i = 1; i < n - 1; i++) {
      const s0 = pillars[i] + 0.4, s1 = pillars[i + 1] - 0.4;
      k.box((s0 + s1) / 2, G + 5.55, 1.1, s1 - s0, 1.5, 0.25, RED);
      k.box((s0 + s1) / 2, G + 4.7, 1.0, s1 - s0, 0.2, 2.0, BLACK);
    }
    k.box((pillars[n - 1] + oliv0) / 2, G + 5.55, 1.1, oliv0 - pillars[n - 1], 1.5, 0.25, RED);
    k.panel(groundTex(fr1 - L), (L + fr1) / 2, G + 2.3, 0.03, fr1 - L, 4.6, 0, 1);
    // bloco verde-oliva com o brasão redondo
    k.box((oliv0 + oliv1) / 2, (yb + G + 10.6) / 2, 0.2, oliv1 - oliv0, G + 10.6 - yb, 0.8, OLIVE, true);
    const bc = oliv0 + 2.6;
    k.geo(new THREE.CylinderGeometry(1.9, 1.9, 0.12, 40).rotateX(Math.PI / 2), bc, G + 6.4, 0.66, '#6a3a22');
    k.panel(crestTex(), bc, G + 6.4, 0.74, 3.6, 3.6, 0, 1, true);
    k.box(oliv1 - 1.0, G + 6.6, 0.62, 0.7, 0.45, 0.05, '#3c3b28'); // grelha
    // à direita: muro branco com a entrada de pedestres e o volume oliva recuado em cima
    const R = W + 6;
    k.box((oliv1 + R) / 2, (yb + G + 3.4) / 2, 0.5, R - oliv1, G + 3.4 - yb, 0.3, '#f5f5f2', true);
    k.box(oliv1 + 1.6, G + 1.2, 0.67, 1.4, 2.4, 0.05, '#2b2b2b');
    k.box((oliv1 + R) / 2, G + 3.5, 0.5, R - oliv1, 0.12, 0.35, '#777777'); // concertina
    k.box((oliv1 + W) / 2, G + 6.2, -0.6, W - oliv1, 5.4, 1.6, OLIVE);
    // floreira preta comprida com iúcas, escada e rampa com corrimão inox
    k.box((L - 1 + fr1) / 2, G + 0.3, 3.6, fr1 - L + 1, 0.6 + (G - yb), 0.3, BLACK, true);
    for (let s = L + 1.5; s < fr1; s += 3.2) yucca(k, s, G, 2.6);
    yucca(k, oliv0 + 3.5, G, 3.0);
    k.box(L + 4.2, G + 0.15, 4.4, 2.4, 0.3, 1.2, '#5e5e5e');
    for (const t of [4.4, 6.0]) k.tube(fr1 - 0.5, G + 0.9, t, oliv1 + 0.5, G + 1.0, t, 0.03, '#c9cdd0');
    // calçadão de pedra portuguesa (dobra a esquina da pracinha à esquerda)
    const fl = floor(this.f, H, -W - 12, W + 3, 0, 13.5, (s, t) => t > 0 && t < 13.5, waves('#d3bd9a', '#7d6d61', 3.4, 4.6), [3.4, 4.6]);
    k.group.add(fl);
    k.finish(scene);
  }
}

function segDist(p: XZ, a: XZ, b: XZ) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t);
}

function yucca(k: Kit, s: number, G: number, t: number) {
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2, r = 0.55;
    k.tube(s, G + 0.6, t, s + Math.cos(a) * r, G + 1.6 + (i % 3) * 0.25, t + Math.sin(a) * r, 0.06, i % 2 ? '#4f7a32' : '#6a9443');
  }
}

function clubNameTex() {
  return paint(3.8, 5.2, 64, (g, p) => {
    g.fillStyle = '#d9772e'; g.fillRect(0, 0, 3.8 * p, 5.2 * p);
    g.strokeStyle = 'rgba(150,80,30,0.25)'; g.lineWidth = 0.03 * p;
    for (let x = 0.1; x < 3.8; x += 0.18) { g.beginPath(); g.moveTo(x * p, 0); g.lineTo(x * p, 5.2 * p); g.stroke(); }
    g.fillStyle = '#4a3a32'; g.textAlign = 'center';
    g.font = `bold ${0.6 * p}px serif`; g.fillText('CP', 1.9 * p, 1.4 * p);
    g.font = `italic ${0.42 * p}px serif`; g.fillText('Clube', 1.9 * p, 3.2 * p); g.fillText('Penapolense', 1.9 * p, 3.8 * p);
  });
}

function crestTex() {
  return paint(3.9, 3.9, 96, (g, p) => {
    const c = 1.95 * p;
    g.clearRect(0, 0, 3.9 * p, 3.9 * p);
    g.fillStyle = '#7a4027'; g.beginPath(); g.arc(c, c, 1.92 * p, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#f4efe6'; g.beginPath(); g.arc(c, c, 1.35 * p, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#5a3020'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `bold ${1.1 * p}px serif`; g.fillText('CP', c, c);
    g.fillStyle = '#f4efe6'; g.font = `bold ${0.26 * p}px sans-serif`;
    const txt = 'CLUBE PENAPOLENSE';
    for (let i = 0; i < txt.length; i++) {
      const a = -Math.PI * 0.95 + (i / (txt.length - 1)) * Math.PI * 0.9;
      g.save(); g.translate(c + Math.cos(a) * 1.63 * p, c + Math.sin(a) * 1.63 * p); g.rotate(a + Math.PI / 2); g.fillText(txt[i], 0, 0); g.restore();
    }
    g.fillText('1921 - 2022', c, c + 1.63 * p);
  });
}

function groundTex(W: number) {
  return paint(W, 4.6, 24, (g, p) => {
    g.fillStyle = '#f2f2ef'; g.fillRect(0, 0, W * p, 4.6 * p);
    g.fillStyle = '#c8c8c4'; g.fillRect(0, 4.1 * p, W * p, 0.5 * p);
    for (let x = 2; x < W - 1; x += 3.4) {
      g.fillStyle = '#2f3438'; g.fillRect(x * p, 1.6 * p, 1.8 * p, 1.6 * p);
      g.strokeStyle = '#d9d9d6'; g.lineWidth = 0.05 * p;
      for (let i = 1; i < 3; i++) { g.beginPath(); g.moveTo((x + 0.6 * i) * p, 1.6 * p); g.lineTo((x + 0.6 * i) * p, 3.2 * p); g.stroke(); }
    }
    g.fillStyle = '#3b3b3b'; g.fillRect(8 * p, 1.3 * p, 1.4 * p, 3.3 * p); // porta
  });
}

// ======================================================================================================
export class GeneralCar extends Fachada {
  static find(map: MapData) {
    // a placa solta perto da rotatória; o galpão é o prédio com a fachada larga (> 15 m) mais perto dela
    const pl = placeOf(map, (n) => n === 'General Car', false);
    if (!pl) return null;
    let b = -1, ei = -1, bd = 45;
    map.buildings.forEach((_, i) => {
      if (dist(centroid(map, i), [pl.x, pl.z]) > 80) return;
      for (const ed of edges(map, i)) if (ed.len > 15 && dist(ed.mid, [pl.x, pl.z]) < bd) { bd = dist(ed.mid, [pl.x, pl.z]); b = i; ei = ed.i; }
    });
    if (b < 0) return null;
    const { f, len } = edgeFrame(map, b, ei);
    return new GeneralCar(f, b, len / 2);
  }
  styles(_m: MapData, out: Styles) {
    out.set(this.b, { wall: '#f1f1ee', roof: '#c4c4bf', flat: true, kind: 4, h: 8.2 });
  }
  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const k = new Kit(this.f, physics), W = this.half, { G } = this.ground(H);
    // placa enorme no alto
    k.box(0, G + 6.3, 0.2, 2 * W + 0.4, 3.8, 0.35, '#f5f5f3');
    k.panel(bigSignTex(2 * W), 0, G + 6.3, 0.39, 2 * W, 3.7, 0, 1);
    // marquise vermelha
    k.box(0, G + 4.0, 1.6, 2 * W + 0.4, 0.9, 3.2, '#c8262c');
    k.box(0, G + 3.52, 1.6, 2 * W + 0.2, 0.06, 3.0, '#f1f1ee');
    k.panel(awningTex(2 * W), 0, G + 4.0, 3.22, 2 * W, 0.86, 0, 1);
    // térreo: vitrine com grade à esquerda, salão aberto no meio, portas de enrolar à direita
    k.panel(showroomTex(2 * W), 0, G + 1.75, 0.03, 2 * W, 3.5, 0, 1);
    for (const s of [-W + 0.3, -W + 6.2, W - 6.8, W - 0.3]) k.box(s, G + 1.75, 0.15, 0.6, 3.5, 0.3, '#f1f1ee', true);
    // um carro no salão
    k.box(1.5, G + 0.55, 1.2, 4.2, 0.7, 1.8, '#b9bcc0');
    k.box(1.3, G + 1.15, 1.2, 2.3, 0.55, 1.6, '#2f3a44');
    k.finish(scene);
  }
}

function bigSignTex(W: number) {
  return paint(W, 3.7, 40, (g, p) => {
    g.fillStyle = '#f5f5f3'; g.fillRect(0, 0, W * p, 3.7 * p);
    g.strokeStyle = '#c8262c'; g.lineWidth = 0.18 * p; // traço vermelho em curva
    g.beginPath(); g.moveTo(0.5 * p, 1.6 * p); g.quadraticCurveTo(W * 0.5 * p, 3.4 * p, (W - 1) * p, 1.2 * p); g.stroke();
    g.fillStyle = '#1b1b1b'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `italic 900 ${2.0 * p}px sans-serif`;
    g.save(); g.translate(W * 0.48 * p, 1.35 * p); g.transform(1, 0, -0.18, 1, 0, 0);
    const txt = 'GENERAL CAR', tw = g.measureText(txt).width, sc = Math.min(1, (W - 1.5) * p / tw);
    g.scale(sc, 1); g.fillText(txt, 0, 0); g.restore();
    g.font = `bold ${0.5 * p}px sans-serif`; g.fillText('PENÁPOLIS', (W * 0.78) * p, 3.0 * p);
  });
}

function awningTex(W: number) {
  return paint(W, 0.86, 48, (g, p) => {
    g.fillStyle = '#c8262c'; g.fillRect(0, 0, W * p, 0.86 * p);
    g.fillStyle = '#f6f0f0'; g.font = `bold ${0.36 * p}px sans-serif`; g.textBaseline = 'middle';
    g.fillText('GENERAL CAR  ·  Veículos', 1.0 * p, 0.45 * p);
  });
}

function showroomTex(W: number) {
  return paint(W, 3.5, 32, (g, p) => {
    g.fillStyle = '#f1f1ee'; g.fillRect(0, 0, W * p, 3.5 * p);
    // vitrine com grade de enrolar
    g.fillStyle = '#8d969b'; g.fillRect(0.8 * p, 0.6 * p, 4.6 * p, 2.9 * p);
    g.strokeStyle = '#c3c8cb'; g.lineWidth = 0.04 * p;
    for (let y = 0.7; y < 3.5; y += 0.14) { g.beginPath(); g.moveTo(0.8 * p, y * p); g.lineTo(5.4 * p, y * p); g.stroke(); }
    // salão aberto, escuro lá dentro
    g.fillStyle = '#2b2c2e'; g.fillRect(6.5 * p, 0.2 * p, (W - 13.6) * p, 3.3 * p);
    g.fillStyle = '#4a4c50'; g.fillRect(7.5 * p, 2.0 * p, 3 * p, 0.9 * p);
    // portas de enrolar
    g.fillStyle = '#d5d8da'; g.fillRect((W - 6.4) * p, 0.8 * p, 5.6 * p, 2.7 * p);
    g.strokeStyle = '#9fa5a9';
    for (let y = 0.9; y < 3.5; y += 0.13) { g.beginPath(); g.moveTo((W - 6.4) * p, y * p); g.lineTo((W - 0.8) * p, y * p); g.stroke(); }
  });
}

// ======================================================================================================
export class Penasoft extends Fachada {
  static find(map: MapData) {
    const pl = placeOf(map, (n) => n.startsWith('Penasoft'), true);
    if (!pl) return null;
    // a fachada é a aresta curta voltada para a rua de lado (onde está a placa)
    const e = edges(map, pl.b).sort((a, c) => dist(a.mid, [pl.x, pl.z]) - dist(c.mid, [pl.x, pl.z]))[0];
    if (!e) return null;
    const { f, len } = edgeFrame(map, pl.b, e.i);
    return new Penasoft(f, pl.b, len / 2, []);
  }
  styles(_m: MapData, out: Styles) {
    out.set(this.b, { wall: '#d99a3c', roof: '#b4593a' });
  }
  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return s > -this.half - 11 && s < this.half + 1 && t > -0.5 && t < 7;
  }
  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const k = new Kit(this.f, physics), W = this.half, { G, yb } = this.ground(H);
    const ORANGE = '#d9952f', WALL_H = 2.6, t = 0.4;
    // ao longo de s (à direita de quem olha): da esquina da avenida até o vizinho
    const A = -W - 4, gate0 = -W + 8.0, gate1 = gate0 + 3.8, B = W + 0.2;
    k.box((A + gate0) / 2, (yb + G + WALL_H) / 2, t, gate0 - A, G + WALL_H - yb, 0.25, ORANGE, true);
    k.box((A + gate0) / 2, G + WALL_H + 0.05, t, gate0 - A + 0.1, 0.1, 0.32, '#f2efe8');
    k.box(A + 0.15, (yb + G + WALL_H) / 2, t - 4, 0.25, G + WALL_H - yb, 8, ORANGE, true); // muro que dobra a esquina
    // portão branco de ripas diagonais, com moldura e a placa em cima
    k.box((gate0 + gate1) / 2, G + 1.25, t, gate1 - gate0, 2.5, 0.08, '#f4f4f2', true);
    k.panel(gateTex(), (gate0 + gate1) / 2, G + 1.25, t + 0.05, gate1 - gate0, 2.5, 0, 1);
    for (const s of [gate0 - 0.2, gate1 + 0.2]) k.box(s, (yb + G + 2.9) / 2, t, 0.4, G + 2.9 - yb, 0.4, '#f4f4f2', true);
    k.box((gate0 + gate1) / 2, G + 2.85, t, gate1 - gate0 + 0.8, 0.2, 0.4, '#f4f4f2');
    k.box((gate0 + gate1) / 2 + 0.3, G + 3.8, t - 0.2, 3.6, 1.6, 0.25, '#f4f4f2');
    k.panel(nameTex(), (gate0 + gate1) / 2 + 0.3, G + 3.8, t - 0.07, 3.5, 1.5, 0, 1);
    // depois do portão: pilares brancos com painéis laranja e base de pedra
    let s = gate1 + 0.4;
    for (let i = 0; s < B; i++) {
      const w = Math.min(1.8, B - s);
      k.box(s + w / 2, (yb + G + 2.2) / 2, t, w, G + 2.2 - yb, 0.22, i % 2 ? '#e8e3d8' : ORANGE, true);
      k.box(s + w / 2, G + 0.25, t + 0.12, w, 0.5, 0.1, '#b6ad9b');
      k.box(s + w + 0.15, (yb + G + 2.45) / 2, t, 0.3, G + 2.45 - yb, 0.32, '#f4f4f2');
      s += w + 0.3;
    }
    // cascalho e coqueiros na esquina, frade de concreto, placa de PARE
    k.group.add(floor(this.f, H, A - 1.5, gate0 - 0.5, t, 2.6, (ss, tt) => ss > A - 1.5 && tt > t + 0.2 && tt < 2.6, grain('#cbbfa6', 2, 0.35), [2, 2]));
    for (const [ps, pt, h, seed] of [[A + 1.3, 1.7, 8.5, 0.4], [A + 4.2, 1.5, 7, 2.2]]) {
      const [x, z] = this.f.w(ps, pt);
      palm(k.parts, physics, x, H(x, z), z, h, seed);
      k.box(ps, H(x, z) + 0.5, pt, 0.6, 1.0, 0.6, '#f4f4f2'); // tronco caiado
    }
    for (const ps of [gate0 + 1, gate1 + 2]) k.box(ps, G + 0.4, 2.3, 0.2, 0.8, 0.2, '#e8e2dc');
    k.tube(gate0 - 0.9, G, 2.3, gate0 - 0.9, G + 2.2, 2.3, 0.04, '#d6b43a');
    k.geo(new THREE.CylinderGeometry(0.35, 0.35, 0.04, 8).rotateX(Math.PI / 2), gate0 - 0.9, G + 2.2, 2.3, '#1c1c1c');
    k.finish(scene);
  }
}

function gateTex() {
  return paint(3.8, 2.5, 64, (g, p) => {
    g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, 3.8 * p, 2.5 * p);
    g.fillStyle = '#5b5f62'; g.fillRect(0.3 * p, 0.2 * p, 3.2 * p, 1.4 * p);
    g.fillStyle = '#f4f4f2';
    for (let x = 0.35; x < 3.5; x += 0.17) g.fillRect(x * p, 0.2 * p, 0.09 * p, 1.4 * p);
    g.strokeStyle = '#f4f4f2'; g.lineWidth = 0.12 * p;
    for (const d of [0.4, 1.0, 1.6]) { g.beginPath(); g.moveTo(d * p, 1.6 * p); g.lineTo((d + 1.4) * p, 0.2 * p); g.stroke(); }
    g.strokeStyle = '#d8d8d4'; g.lineWidth = 0.03 * p;
    g.strokeRect(0.15 * p, 0.1 * p, 3.5 * p, 2.3 * p);
  });
}

function nameTex() {
  return paint(3.5, 1.5, 80, (g, p) => {
    g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, 3.5 * p, 1.5 * p);
    g.fillStyle = '#c99a6b'; g.font = `${0.42 * p}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('PENASOFT', 1.75 * p, 0.72 * p);
  });
}

// ======================================================================================================
/**
 * Academia Saikoo (Av. Antônio Veronese), no lugar da YOROI Fight Company do mapa: térreo verde com grades,
 * portas azul-claras abertas e a escada no meio; marquise cinza, faixa preta "ACADEMIA SAIKOO / TEL 3652 0013"
 * com o logo redondo, beiral de telha metálica e o volume verde em cima; na frente, calçada de pedra portuguesa
 * com o logo e os paraciclos amarelos.
 */
export class Saikoo extends Fachada {
  static find(map: MapData) {
    const pl = placeOf(map, (n) => n === 'YOROI Fight Company', true);
    if (!pl) return null;
    // fachada: a aresta mais perto da Av. Antônio Veronese
    const road = map.roads.filter((r) => r.n === 'Avenida Antônio Veronese');
    const near = (q: XZ) => {
      let d = Infinity;
      for (const r of road) for (let i = 0; i + 3 < r.p.length; i += 2) d = Math.min(d, segDist(q, [r.p[i], r.p[i + 1]], [r.p[i + 2], r.p[i + 3]]));
      return d;
    };
    const best = edges(map, pl.b).filter((e) => e.len > 6).sort((a, b) => near(a.mid) - near(b.mid))[0];
    if (!best) return null;
    const { f, len } = edgeFrame(map, pl.b, best.i);
    // espaço até a calçada da avenida (para o piso da frente não entrar nela)
    return new Saikoo(f, pl.b, len / 2, [], Math.max(1, Math.min(6, near(best.mid) - 4.5 - 2.2)), pl.n);
  }
  constructor(f: Frame, b: number, half: number, skip: number[], private readonly front: number, private readonly oldName: string) {
    super(f, b, half, skip);
  }
  /** a placa da YOROI sai: o nome está na faixa preta */
  hides(p: { n: string; b: number }) {
    return p.b === this.b && p.n === this.oldName;
  }
  styles(_m: MapData, out: Styles) {
    out.set(this.b, { wall: '#86c96f', roof: '#9a9c9a', flat: true, kind: 4, h: 4.7 });
  }
  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return Math.abs(s) < this.half + 1 && t > -0.5 && t < this.front + 0.5;
  }
  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const k = new Kit(this.f, physics), W = this.half, { G, yb } = this.ground(H);
    const GREEN = '#86c96f', GRAY = '#8c8f8f';
    // térreo pintado na parede
    k.panel(saikooGroundTex(2 * W), 0, G + 1.6, 0.04, 2 * W, 3.2, 0, 1);
    for (const s of [-W + 0.15, W - 0.15]) k.box(s, (yb + G + 3.2) / 2, 0.12, 0.3, G + 3.2 - yb, 0.24, GREEN, true); // pilares das pontas
    // portas azul-claras abertas para fora, dos dois lados da entrada
    for (const sg of [-1, 1]) k.box(sg * 1.35, G + 1.35, 0.55, 1.1, 2.5, 0.05, '#b9cad3', true, sg * 0.25);
    // degrau verde à esquerda
    k.box(-W + 0.9, G + 0.2, 0.5, 1.2, 0.4, 0.9, GREEN, true);
    // marquise cinza e faixa preta com o nome
    k.box(0, G + 3.35, 0.6, 2 * W + 0.3, 0.35, 1.2, GRAY);
    k.box(0, G + 4.15, 0.35, 2 * W + 0.3, 1.3, 0.3, '#151515');
    k.panel(saikooSignTex(2 * W), 0, G + 4.15, 0.51, 2 * W + 0.2, 1.24, 0, 1);
    // beiral de telha metálica e o volume verde mais alto, recuado e mais estreito
    k.box(0, G + 4.9, 0.1, 2 * W * 0.78, 0.12, 1.0, '#4a4d50');
    k.box(-W * 0.12, G + 5.15, -3, 2 * W * 0.5, 0.9, 5.6, '#9bd884', true);
    // calçada de pedra portuguesa cinza com o logo
    k.group.add(floor(this.f, H, -W - 0.5, W + 0.5, 0, this.front, (_s, t) => t > 0 && t < this.front, grain('#9a948c', 2, 0.35), [2, 2], 0.04));
    const logoT = Math.min(2.6, this.front / 2);
    const [lx, lz] = this.f.w(0, logoT);
    const logo = new THREE.Mesh(new THREE.CircleGeometry(1.2, 40), new THREE.MeshLambertMaterial({ map: saikooLogoTex('#ddd6cc', '#6a5446'), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    logo.rotation.set(-Math.PI / 2, 0, this.f.yaw(0, -1));
    logo.position.set(lx, H(lx, lz) + 0.06, lz);
    logo.receiveShadow = true;
    k.group.add(logo);
    // paraciclos amarelos e algumas bicicletas
    if (this.front > 2.5) {
      const tr = this.front - 1.0;
      for (const [a, b2] of [[-W + 0.3, -2.2], [2.2, W - 0.3]]) {
        k.tube(a, G + 0.05, tr, b2, G + 0.05, tr, 0.03, '#e2c23a');
        for (let s = a; s <= b2; s += 0.7) k.tube(s, G + 0.05, tr - 0.35, s, G + 0.05, tr + 0.35, 0.025, '#e2c23a');
      }
      for (const [s, c] of [[-W + 1.6, '#2a2a2a'], [2.9, '#1f3f8a'], [3.8, '#2a2a2a'], [W - 1.2, '#3a3a3a']] as const) bike(k, s, G, tr, c);
    }
    k.finish(scene);
  }
}

/** Bicicleta de frente para a fachada (rodas ao longo de t). */
function bike(k: Kit, s: number, G: number, t: number, color: string) {
  const r = 0.34;
  for (const dt of [-0.52, 0.52]) k.geo(new THREE.TorusGeometry(r, 0.025, 4, 16).rotateY(Math.PI / 2), s, G + r, t + dt, '#1a1a1a');
  k.tube(s, G + r, t - 0.52, s, G + 0.62, t - 0.05, 0.025, color);
  k.tube(s, G + 0.62, t - 0.05, s, G + r, t + 0.52, 0.025, color);
  k.tube(s, G + r, t - 0.52, s, G + 0.82, t - 0.45, 0.02, '#444444');
  k.box(s, G + 0.86, t - 0.45, 0.55, 0.03, 0.03, '#222222'); // guidão
  k.box(s, G + 0.8, t + 0.1, 0.12, 0.05, 0.25, '#111111'); // selim
}

/** Logo redondo da academia: S grande envolvendo um "ST" de traços. */
function drawSaikooLogo(g: CanvasRenderingContext2D, cx: number, cy: number, R: number, bg: string, fg: string) {
  g.fillStyle = bg; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
  g.strokeStyle = fg; g.lineWidth = R * 0.09;
  g.beginPath(); g.arc(cx, cy, R * 0.86, 0, Math.PI * 2); g.stroke();
  g.lineWidth = R * 0.16; g.lineCap = 'round';
  g.beginPath(); g.arc(cx + R * 0.12, cy - R * 0.28, R * 0.36, -0.2 * Math.PI, 1.15 * Math.PI, true); g.stroke();
  g.beginPath(); g.arc(cx - R * 0.12, cy + R * 0.28, R * 0.36, 0.8 * Math.PI, 2.15 * Math.PI, true); g.stroke();
  g.lineWidth = R * 0.08;
  g.beginPath(); g.moveTo(cx - R * 0.25, cy - R * 0.25); g.lineTo(cx + R * 0.25, cy - R * 0.25); g.moveTo(cx, cy - R * 0.25); g.lineTo(cx, cy + R * 0.35); g.stroke();
  g.lineCap = 'butt';
}

function saikooLogoTex(bg: string, fg: string) {
  return paint(2.4, 2.4, 96, (g, p) => drawSaikooLogo(g, 1.2 * p, 1.2 * p, 1.18 * p, bg, fg));
}

function saikooSignTex(W: number) {
  return paint(W + 0.2, 1.24, 96, (g, p) => {
    const w = (W + 0.2) * p, h = 1.24 * p;
    g.fillStyle = '#121212'; g.fillRect(0, 0, w, h);
    drawSaikooLogo(g, 0.75 * p, h / 2, 0.52 * p, '#121212', '#f2f2f2');
    g.fillStyle = '#f4f4f4'; g.textBaseline = 'middle';
    g.font = `italic bold ${0.62 * p}px "Comic Sans MS", "Segoe Print", sans-serif`;
    const x0 = 1.5 * p, avail = w - x0 - 0.2 * p;
    const tw = g.measureText('ACADEMIA  SAIKOO').width;
    g.save(); g.translate(x0, 0.52 * p); g.scale(Math.min(1, avail / tw), 1); g.fillText('ACADEMIA  SAIKOO', 0, 0); g.restore();
    g.font = `bold ${0.24 * p}px sans-serif`; g.textAlign = 'right';
    g.fillText('TEL 3652 0013', w - 0.35 * p, 1.03 * p);
  });
}

function saikooGroundTex(W: number) {
  return paint(W, 3.2, 64, (g, p) => {
    const GREEN = '#86c96f';
    g.fillStyle = GREEN; g.fillRect(0, 0, W * p, 3.2 * p);
    const y = (m: number) => (3.2 - m) * p; // altura (m) -> pixel
    const doorL = W / 2 - 0.85, doorR = W / 2 + 0.85;
    // grades: duas janelas grandes, faixa alta sobre a entrada
    const grille = (x0: number, x1: number, top: number, bot: number) => {
      g.fillStyle = '#2c3330'; g.fillRect(x0 * p, y(top), (x1 - x0) * p, (top - bot) * p);
      g.fillStyle = '#d8dcdc';
      for (let x = x0 + 0.05; x < x1; x += 0.12) g.fillRect(x * p, y(top), 0.03 * p, (top - bot) * p);
      g.fillRect(x0 * p, y(top), (x1 - x0) * p, 0.04 * p); g.fillRect(x0 * p, y(bot) - 0.04 * p, (x1 - x0) * p, 0.04 * p);
    };
    grille(0.35, doorL - 1.3, 3.05, 1.35);
    grille(doorR + 1.3, W - 0.35, 3.05, 1.35);
    grille(doorL - 1.1, doorR + 1.1, 3.05, 2.6);
    // grafite "SAIKOO" na grade da esquerda e logos brancos na da direita
    g.save(); g.fillStyle = '#e9ecee'; g.strokeStyle = '#4b5156'; g.lineWidth = 0.03 * p;
    g.font = `italic 900 ${0.5 * p}px sans-serif`; g.textBaseline = 'middle';
    g.translate(0.7 * p, y(2.35)); g.rotate(-0.05); g.fillText('SAIKOO', 0, 0); g.strokeText('SAIKOO', 0, 0); g.restore();
    for (const x of [doorR + 2.0, W - 1.6]) { g.fillStyle = '#e9ecee'; g.fillRect(x * p, y(2.75), 0.12 * p, 0.9 * p); }
    // entrada escura com a escada subindo
    g.fillStyle = '#1b1c1c'; g.fillRect(doorL * p, y(2.6), (doorR - doorL) * p, 2.6 * p);
    for (let i = 0; i < 7; i++) {
      g.fillStyle = i % 2 ? '#3a2e24' : '#5a4632';
      g.fillRect((doorL + 0.15) * p, y(0.18 * (i + 1)), (doorR - doorL - 0.3) * p, 0.07 * p);
    }
    g.fillStyle = '#c7c9ca'; g.fillRect((W / 2 - 0.03) * p, y(1.4), 0.06 * p, 1.4 * p); // corrimão
    // rodapé verde mais escuro
    g.fillStyle = '#74b45e'; g.fillRect(0, y(0.25), W * p, 0.25 * p);
  });
}
