import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Kit, paint, floor, buildingsIn, edges, edgeFrame, grain, type Frame, type H, type Styles } from './marcos';

/**
 * Terminal Rodoviário de Penápolis, como na foto (exemplos/terminal rodoviario.png): uma cobertura comprida de
 * estrutura espacial (treliça de tubos em pirâmides) com a platibanda branca e o letreiro "Terminal Rodoviário",
 * apoiada em pilares amarelos; embaixo, a fileira de guichês e lojinhas, bancos e as baias com meio-fio amarelo;
 * na ponta, a torre de cobogó.
 *
 * Referencial: s ao longo da frente (à direita de quem olha), t para fora (rumo às baias e à Av. Maria Chica).
 */

const ROOF_Y = 8.6, CHORD = 1.5, DEPTH = 24;

export class Terminal {
  private constructor(private readonly f: Frame, private readonly half: number, private readonly skip: number[]) {}

  static find(map: MapData) {
    const pl = map.places?.find((p) => p.b >= 0 && p.n.startsWith('Terminal Rodovi'));
    if (!pl) return null;
    const e = edges(map, pl.b).sort((a, b) => b.len - a.len)[0];
    if (!e || e.len < 40) return null;
    const { f, len } = edgeFrame(map, pl.b, e.i);
    const half = len / 2 - 1;
    const skip = buildingsIn(map, f, (s, t) => Math.abs(s) < half + 1 && t < 1 && t > -DEPTH - 1);
    return new Terminal(f, half, skip);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return Math.abs(s) < this.half + 8 && t < 6 && t > -DEPTH - 2;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics), W = this.half;
    let G = -Infinity, gmin = Infinity;
    for (let s = -W; s <= W; s += 6) for (const t of [0, -12, -DEPTH]) { const g = H(...f.w(s, t)); G = Math.max(G, g); gmin = Math.min(gmin, g); }
    const floorY = G + 0.15, top = G + ROOF_Y;

    // piso de concreto sob a cobertura e meio-fio amarelo das baias
    const conc = grain('#b9b6ae', 3);
    const pis = floor(f, (x, z) => Math.max(H(x, z), floorY - 0.1), -W, W, -DEPTH, 1.5, () => true, conc, [3, 3], 0.08);
    k.group.add(pis);
    k.box(0, (gmin - 0.5 + floorY) / 2, 1.6, 2 * W, floorY - gmin + 0.5, 0.35, '#d7b43c');
    for (let s = -W + 4; s < W - 3; s += 13) k.box(s, floorY + 0.05, 1.6, 0.6, 0.12, 0.4, '#2d2d2d');

    // pilares amarelos
    for (let s = -W + 4; s <= W - 3; s += 10.5)
      for (const t of [-4.5, -19.5]) {
        k.geo(new THREE.CylinderGeometry(0.32, 0.32, top - CHORD - gmin, 12), s, (gmin + top - CHORD) / 2, t, '#e0a823');
        k.collider(s, (gmin + top - CHORD) / 2, t, 0.64, top - CHORD - gmin, 0.64);
      }

    // cobertura: telha metálica, platibanda branca com o letreiro
    k.box(0, top + 0.1, -DEPTH / 2, 2 * W + 1, 0.2, DEPTH + 1, '#c8c9c6');
    k.box(0, top - 0.1, 0.5, 2 * W + 1.4, 1.5, 0.15, '#f3f3f1');
    k.box(0, top - 0.1, -DEPTH - 0.5, 2 * W + 1.4, 1.5, 0.15, '#f3f3f1');
    for (const side of [-1, 1]) k.box(side * (W + 0.7), top - 0.1, -DEPTH / 2, 0.15, 1.5, DEPTH + 1, '#f3f3f1');
    k.panel(signTex(), 4, top - 0.1, 0.6, 15, 1.1, 0, 1);

    // treliça espacial: banzos de cima (grade de 3 m) e de baixo, diagonais em pirâmide
    const TUBE = '#9a8f72', r = 0.045, yt = top - 0.6, yb = top - 0.6 - CHORD;
    for (let t = 0; t >= -DEPTH; t -= 3) k.tube(-W, yt, t, W, yt, t, r, TUBE);
    for (let t = -1.5; t > -DEPTH; t -= 3) k.tube(-W + 1.5, yb, t, W - 1.5, yb, t, r, TUBE);
    for (let s = -W + 1.5; s < W; s += 3) {
      k.tube(s, yb, -1.5, s, yb, -DEPTH + 1.5, r, TUBE);
      for (let t = -1.5; t > -DEPTH; t -= 3)
        for (const [ds, dt] of [[-1.5, 1.5], [1.5, 1.5], [-1.5, -1.5], [1.5, -1.5]]) k.tube(s, yb, t, s + ds, yt, t + dt, r * 0.8, TUBE);
    }
    // luminárias penduradas
    for (let s = -W + 6; s < W - 3; s += 9) for (const t of [-1.5, -10.5]) {
      k.tube(s, yb, t, s, yb - 0.8, t, 0.02, '#555555');
      k.geo(new THREE.ConeGeometry(0.35, 0.3, 10, 1, true), s, yb - 0.9, t, '#e6e6e0');
    }

    // fileira de guichês e lojinhas no fundo, bancos na frente deles
    const bt = -15.5, bd = 5;
    k.box(0, (gmin + floorY + 3.1) / 2, bt, 2 * W - 10, floorY + 3.1 - gmin, bd, '#e8ddb0', true);
    k.box(0, floorY + 3.2, bt, 2 * W - 9.6, 0.2, bd + 0.4, '#cfc6a2');
    k.panel(shopsTex(2 * W - 10), 0, floorY + 1.55, bt + bd / 2 + 0.02, 2 * W - 10, 3.1, 0, 1);
    for (let s = -W + 8; s < W - 6; s += 7) {
      k.box(s, floorY + 0.45, bt + bd / 2 + 1.2, 2.6, 0.08, 0.5, '#a9a9a4');
      for (const ds of [-1, 1]) k.box(s + ds, floorY + 0.22, bt + bd / 2 + 1.2, 0.12, 0.44, 0.4, '#808080');
    }

    // torre de cobogó na ponta
    const ts = W + 4, tt = -12, tw = 5, th = 17;
    k.box(ts, (gmin + G + th) / 2, tt, tw, G + th - gmin, 4.2, '#efeeea', true);
    const cob = cobogoTex();
    for (const [ds, dt, w] of [[0, 1, tw], [1, 0, 4.2], [0, -1, tw]] as const) {
      const c = cob.clone();
      c.wrapS = c.wrapT = THREE.RepeatWrapping;
      c.repeat.set(w / 2, (th - 2) / 2);
      c.needsUpdate = true;
      k.panel(c, ts + ds * (tw / 2 + 0.02), G + th / 2, tt + dt * 2.12, w, th - 2, ds, dt);
    }
    k.box(ts, G + th + 0.6, tt, tw + 0.5, 1.2, 4.7, '#f6f6f4');
    k.tube(ts + 1, G + th + 1.2, tt, ts + 1, G + th + 4.2, tt, 0.05, '#8b8b8b');

    k.finish(scene);
  }
}

function signTex() {
  return paint(15, 1.1, 64, (g, p) => {
    g.fillStyle = '#f3f3f1'; g.fillRect(0, 0, 15 * p, 1.1 * p);
    g.fillStyle = '#3a3a36';
    g.font = `${0.72 * p}px serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('Terminal  Rodoviário', 8 * p, 0.58 * p);
    // logotipo: um "T" estilizado à esquerda
    g.fillRect(1.6 * p, 0.25 * p, 0.7 * p, 0.12 * p);
    g.fillRect(1.9 * p, 0.25 * p, 0.12 * p, 0.6 * p);
    g.beginPath(); g.moveTo(1.6 * p, 0.85 * p); g.lineTo(2.3 * p, 0.55 * p); g.lineTo(2.3 * p, 0.7 * p); g.closePath(); g.fill();
  });
}

function shopsTex(W: number) {
  return paint(W, 3.1, 24, (g, p) => {
    g.fillStyle = '#e8ddb0'; g.fillRect(0, 0, W * p, 3.1 * p);
    const colors = ['#2f5d8a', '#b8483a', '#3f7d4a', '#c9922f', '#6d4c8c'];
    let i = 0;
    for (let x = 0.8; x < W - 3; x += 4.6, i++) {
      const kind = i % 4;
      if (kind === 0) { // guichê: balcão e vidro
        g.fillStyle = '#5c6f78'; g.fillRect(x * p, 0.9 * p, 3 * p, 1.4 * p);
        g.fillStyle = '#d9d2b8'; g.fillRect(x * p, 2.3 * p, 3 * p, 0.8 * p);
      } else if (kind === 1) { // loja com porta de enrolar
        g.fillStyle = '#9ba0a3'; g.fillRect(x * p, 0.6 * p, 3.2 * p, 2.5 * p);
        g.strokeStyle = '#7c8184'; g.lineWidth = 0.03 * p;
        for (let y = 0.7; y < 3.1; y += 0.12) { g.beginPath(); g.moveTo(x * p, y * p); g.lineTo((x + 3.2) * p, y * p); g.stroke(); }
      } else if (kind === 2) { // porta de vidro
        g.fillStyle = '#3e4b52'; g.fillRect(x * p, 0.7 * p, 2 * p, 2.4 * p);
        g.fillStyle = '#7d8c93'; g.fillRect((x + 0.95) * p, 0.7 * p, 0.1 * p, 2.4 * p);
      } else { // painel pintado
        g.fillStyle = '#c7b98d'; g.fillRect(x * p, 0.5 * p, 3.4 * p, 2.4 * p);
        for (let j = 0; j < 14; j++) {
          g.fillStyle = colors[(i + j) % colors.length];
          g.beginPath(); g.arc((x + 0.3 + ((j * 0.73) % 3)) * p, (0.8 + ((j * 0.41) % 1.8)) * p, 0.22 * p, 0, Math.PI * 2); g.fill();
        }
      }
      g.fillStyle = colors[i % colors.length]; // plaquinha
      g.fillRect(x * p, 0.15 * p, 2.6 * p, 0.35 * p);
    }
  });
}

function cobogoTex() {
  return paint(2, 2, 64, (g, p) => {
    g.fillStyle = '#e9e8e3'; g.fillRect(0, 0, 2 * p, 2 * p);
    g.fillStyle = '#8f9493';
    for (let y = 0; y < 2; y += 0.25) for (let x = 0; x < 2; x += 0.25) g.fillRect((x + 0.05) * p, (y + 0.05) * p, 0.15 * p, 0.15 * p);
  });
}
