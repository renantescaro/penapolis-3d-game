import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { crossing, palm } from './praca';
import { Frame, Kit, paint, floor, buildingsIn, armsAt, gableGeo, type H, type Styles } from './marcos';

/**
 * Esquina da Av. Rui Barbosa com a R. Dr. Ramalho Franco, como na foto (exemplos/Untitled.png, tirada da Rui
 * Barbosa olhando a Ramalho Franco rumo à Av. Adolfo Hecht): à direita, o prédio de térreo comprido, branco com barrado
 * azul e janelas gradeadas, de frente para a Rui Barbosa (≈ nº 580); na ponta virada para a Ramalho Franco,
 * lâminas verticais azuis, vermelhas e brancas mais altas que o prédio; na quina, a pracinha de pedra portuguesa
 * com muretas curvas de pedra, banco e o marco. À esquerda, do outro lado da Ramalho Franco, o muro branco com
 * pilares azuis e vermelhos; virando a esquina, na Rui Barbosa, o ponto de táxi: calçada alargada com bancos de
 * concreto, placa, guia amarela e os táxis estacionados.
 *
 * Referencial: origem no cruzamento, s ao longo da Rui Barbosa (rumo à Anchieta), t para dentro da quadra
 * (rumo à Adolfo Hecht, pela Ramalho Franco).
 */

const WHITE = '#efefeb', BAND = '#2d4f9c', RED = '#a2434f';
const B = { s0: 18, s1: 72, t0: 8.5, t1: 22, seg: 9, h: 4.6 };
const FINS = ['#2d4f9c', '#9c3a4a', '#f1f1ee', '#f1f1ee', '#a2434f', '#f1f1ee', '#3c5aa8', '#f1f1ee', '#9c3a4a', '#2d4f9c', '#f1f1ee', '#a2434f'];
/** muro do outro lado da Ramalho Franco: afastamento do eixo e trecho ao longo da rua */
const WALL = { d: -6.8, u0: 7, u1: 48, h: 2.3, pitch: 4.5 };
/** ponto de táxi na Rui Barbosa, do lado do muro: trecho de s (rumo à Santa Clara) e largura da calçada alargada */
const TAXI = { s0: -40, s1: -9, t0: 4, t1: 10.5, cars: 5 };
const inTaxi = (s: number, t: number, tol = 0) => s > TAXI.s0 - tol && s < TAXI.s1 + tol && t > TAXI.t0 - tol && t < TAXI.t1 + tol;

export class Esquina {
  private constructor(private readonly f: Frame, private readonly skip: number[], private readonly ram: [number, number]) {}

  static find(map: MapData) {
    const X = crossing(map, 'Avenida Rui Barbosa', 'Rua Doutor Ramalho Franco');
    if (!X) return null;
    // braço da Rui Barbosa rumo ao nordeste e braço da Ramalho Franco rumo à Av. Adolfo Hecht: o prédio fica entre os dois
    const rui = armsAt(map, 'Avenida Rui Barbosa', X).sort((p, q) => p[1] - q[1])[0];
    const ram = armsAt(map, 'Rua Doutor Ramalho Franco', X).sort((p, q) => p[1] - q[1])[0];
    if (!ram || !rui) return null;
    let n: [number, number] = [-rui[1], rui[0]];
    if (n[0] * ram[0] + n[1] * ram[1] < 0) n = [-n[0], -n[1]];
    const f = new Frame(X, rui, n);
    // a Ramalho Franco no referencial (s, t)
    const r: [number, number] = [ram[0] * rui[0] + ram[1] * rui[1], ram[0] * n[0] + ram[1] * n[1]];
    // o prédio vai até a calçada da próxima rua transversal (no máximo 54 m)
    B.s1 = 72;
    for (const rd of map.roads) {
      if (rd.n === 'Rua Doutor Ramalho Franco' || rd.n === 'Avenida Rui Barbosa') continue;
      for (let i = 0; i + 3 < rd.p.length; i += 2) {
        const [s0, t0] = f.l(rd.p[i], rd.p[i + 1]), [s1, t1] = f.l(rd.p[i + 2], rd.p[i + 3]);
        for (let k = 0; k <= 40; k++) {
          const s = s0 + ((s1 - s0) * k) / 40, t = t0 + ((t1 - t0) * k) / 40;
          if (t > B.t0 - 6 && t < B.t1 + 6 && s > B.s0 + 10) B.s1 = Math.min(B.s1, s - rd.w / 2 - 3);
        }
      }
    }
    const e = new Esquina(f, [], r);
    e.skip.push(...buildingsIn(map, f, (s, t) => (s > B.s0 - 4 && s < B.s1 + 1 && t > 6 && t < B.t1 + 1) || (e.inPlaza(s, t) && t < 26) || e.onWall(s, t, 0.8) || inTaxi(s, t, 0.5)));
    return e;
  }

  /** distância (com sinal) até o eixo da Ramalho Franco, positiva do lado do prédio */
  private ramDist(s: number, t: number) {
    return s * this.ram[1] - t * this.ram[0];
  }
  /** ponto a `u` m ao longo da Ramalho Franco, afastado `d` m do eixo */
  private alongRam(u: number, d: number): [number, number] {
    return [u * this.ram[0] + d * this.ram[1], u * this.ram[1] - d * this.ram[0]];
  }
  private onWall(s: number, t: number, tol: number) {
    const u = s * this.ram[0] + t * this.ram[1];
    const d = this.ramDist(s, t);
    return u > WALL.u0 - tol && u < WALL.u1 + tol && d > WALL.d - tol && d < 0;
  }
  private inPlaza(s: number, t: number) {
    return t > 6.6 && t < 25 && s < B.s0 && this.ramDist(s, t) > 6.6;
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    if (s > B.s0 - 1.5 && s < B.s1 + 1 && t > B.t0 - 1 && t < B.t1 + 1) return true;
    if (this.onWall(s, t, 1.2) || inTaxi(s, t, 1)) return true;
    return Math.hypot(s - 10, t - 16) < 3.5;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    const facade = facadeTex();
    let firstFloor = 0, firstBase = 0;
    // em trechos de 9 m, cada um no nível do seu terreno (a rua desce)
    for (let s0 = B.s0; s0 < B.s1 - 0.1; s0 += B.seg) {
      const s1 = Math.min(B.s1, s0 + B.seg), sc = (s0 + s1) / 2, w = s1 - s0, tc = (B.t0 + B.t1) / 2, d = B.t1 - B.t0;
      let lo = Infinity, hi = -Infinity;
      for (const s of [s0, sc, s1]) for (const t of [B.t0, tc, B.t1]) { lo = Math.min(lo, g(s, t)); hi = Math.max(hi, g(s, t)); }
      const yb = lo - 0.5, F = hi + 0.1, top = F + B.h;
      if (s0 === B.s0) { firstFloor = F; firstBase = yb; }
      k.box(sc, (yb + top) / 2, tc, w + 0.02, top - yb, d, WHITE, true);
      k.box(sc, (yb + F + 1.3) / 2, tc, w + 0.06, F + 1.3 - yb, d + 0.06, BAND);
      k.box(sc, top + 0.12, tc, w + 0.08, 0.24, d + 0.12, '#dcdcd6');
      k.geo(gableGeo(d - 0.6, w + 0.05, 1.0).rotateY(Math.PI / 2), sc, top + 0.2, tc, '#a8664a');
      k.panel(facade, sc, F + 1.3 + (B.h - 1.3) / 2, B.t0 - 0.03, w, B.h - 1.3, 0, -1);
    }
    // lâminas coloridas na ponta da esquina (de frente para a pracinha) e dobrando para a fachada
    const finTop = firstFloor + B.h + 1.9;
    const nf = 12, step = (B.t1 - B.t0) / nf;
    for (let i = 0; i < nf; i++) k.box(B.s0 - 0.3, (firstBase + finTop) / 2, B.t0 + step * (i + 0.5), 0.6, finTop - firstBase, step * 0.72, FINS[i % FINS.length], true);
    for (let i = 0; i < 7; i++) k.box(B.s0 + 0.5 + i * 1.1, (firstBase + finTop) / 2, B.t0 - 0.3, 0.8, finTop - firstBase, 0.6, FINS[(i + 5) % FINS.length]);

    // ---------- pracinha da esquina ----------
    k.group.add(floor(f, H, -4, B.s0, 6, 26, (s, t) => this.inPlaza(s, t), pavingTex(), [2.4, 2.4]));
    const STONE = '#8b5a45';
    const arcWall = (cs: number, ct: number, r: number, a0: number, a1: number, h: number) => {
      const n = Math.max(4, Math.round(((a1 - a0) * r) / 0.8));
      for (let i = 0; i < n; i++) {
        const b0 = a0 + ((a1 - a0) * i) / n, b1 = a0 + ((a1 - a0) * (i + 1)) / n;
        const y = g(cs + r * Math.cos((b0 + b1) / 2), ct + r * Math.sin((b0 + b1) / 2));
        k.seg(cs + r * Math.cos(b0), ct + r * Math.sin(b0), cs + r * Math.cos(b1), ct + r * Math.sin(b1), y + h / 2 - 0.2, h + 0.4, 0.4, STONE, true);
      }
    };
    // canteiro redondo com o marco de pedra no meio
    const ms = 10, mt = 16, gm = g(ms, mt);
    arcWall(ms, mt, 2.6, -0.6, Math.PI * 1.35, 0.55);
    k.geo(new THREE.CylinderGeometry(2.4, 2.4, 0.45, 20), ms, gm + 0.2, mt, '#8aa055');
    k.box(ms + 0.4, gm + 1.3, mt + 0.3, 0.6, 2.6, 0.35, '#b98f80', true);
    // mureta-banco curva ao longo da calçada e banco de pedra
    arcWall(13, 22, 9.5, -Math.PI * 0.62, -Math.PI * 0.42, 0.45);
    const bs = 13.6, bt = 9.8, gb = g(bs, bt);
    k.box(bs, gb + 0.45, bt, 2.6, 0.12, 0.6, '#9a6d58', true);
    for (const ds of [-0.9, 0.9]) k.box(bs + ds, gb + 0.2, bt, 0.25, 0.4, 0.45, '#7d5646');
    const [px, pz] = f.w(15.5, 19.5);
    palm(k.parts, physics, px, H(px, pz), pz, 6.5, 0.7);

    // ---------- muro do outro lado da Ramalho Franco ----------
    const nw = Math.round((WALL.u1 - WALL.u0) / WALL.pitch), ws = (WALL.u1 - WALL.u0) / nw;
    for (let i = 0; i <= nw; i++) {
      const u = WALL.u0 + i * ws, [ps, pt] = this.alongRam(u, WALL.d), gp = g(ps, pt);
      // pilar fininho, azul ou vermelho, um pouco mais alto que o muro
      k.box(ps, gp - 0.25 + (WALL.h + 0.45) / 2, pt, 0.32, WALL.h + 0.45, 0.32, i % 3 === 2 ? RED : BAND, true);
      if (i === nw) break;
      const [as, at] = this.alongRam(u + 0.16, WALL.d), [bs, bt] = this.alongRam(u + ws - 0.16, WALL.d);
      const ga = g(as, at), gb = g(bs, bt), lo = Math.min(ga, gb) - 0.5, top = Math.max(ga, gb) + WALL.h;
      k.seg(as, at, bs, bt, (lo + top) / 2, top - lo, 0.22, WHITE, true);
      k.seg(as, at, bs, bt, top + 0.04, 0.08, 0.3, '#d6d6d0');
    }

    // ---------- ponto de táxi na Rui Barbosa ----------
    k.group.add(floor(f, H, TAXI.s0, TAXI.s1, TAXI.t0, TAXI.t1, (s, t) => inTaxi(s, t), pavingTex(), [2.4, 2.4], 0.16));
    // bancos de concreto de costas para o lote, de frente para os carros
    for (let s = TAXI.s1 - 3; s > TAXI.s0 + 1.5; s -= 4.5) {
      const gc = g(s, TAXI.t1 - 1.6);
      k.box(s, gc + 0.45, TAXI.t1 - 1.6, 2.2, 0.1, 0.5, '#4a4f55', true);
      for (const ds of [-0.75, 0.75]) k.box(s + ds, gc + 0.2, TAXI.t1 - 1.6, 0.3, 0.4, 0.3, '#b9b8b2');
    }
    // placa na beira da calçada, no começo do ponto
    const ss = TAXI.s1 - 0.8, st = TAXI.t0 + 0.6, gs = g(ss, st);
    k.box(ss, gs + 1.4, st, 0.07, 2.8, 0.07, '#6f7880', true);
    const plate = taxiTex();
    for (const dir of [1, -1]) k.panel(plate, ss + 0.03 * dir, gs + 2.45, st, 0.8, 0.55, dir, 0);
    // guia pintada de amarelo
    for (let s = TAXI.s0; s < TAXI.s1 - 0.01; s += 2) {
      const s1 = Math.min(TAXI.s1, s + 2), gy = Math.max(g(s, TAXI.t0), g(s1, TAXI.t0));
      k.seg(s, TAXI.t0 + 0.08, s1, TAXI.t0 + 0.08, gy + 0.02, 0.3, 0.18, '#e8c12c');
    }
    // táxis brancos estacionados junto à guia, de frente para a esquina
    const gap = (TAXI.s1 - TAXI.s0) / TAXI.cars;
    for (let i = 0; i < TAXI.cars; i++) taxi(k, TAXI.s1 - gap * (i + 0.5), TAXI.t0 - 1.05, g);

    k.finish(scene);
  }
}

/** Táxi branco (como o carro do trânsito), alinhado com s, com o luminoso no teto. */
function taxi(k: Kit, s: number, t: number, g: (s: number, t: number) => number) {
  const y = Math.min(g(s - 1.5, t), g(s + 1.5, t)), W = '#f4f4f2';
  k.box(s, y + 0.62, t, 4.2, 0.62, 1.75, W, true);
  k.box(s - 0.25, y + 1.19, t, 2.2, 0.52, 1.58, '#1c2630');
  k.box(s - 0.3, y + 1.48, t, 2.0, 0.08, 1.54, W);
  k.box(s - 0.3, y + 1.62, t, 0.3, 0.2, 0.7, '#f2c21b');
  k.box(s, y + 0.5, t, 4.22, 0.08, 1.77, '#2d4f9c'); // faixa
  for (const [ds, dt] of [[1.32, 0.8], [1.32, -0.8], [-1.3, 0.8], [-1.3, -0.8]])
    k.geo(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 12).rotateX(Math.PI / 2), s + ds, y + 0.33, t + dt, '#1b1b1b');
  for (const dt of [0.58, -0.58]) {
    k.box(s + 2.1, y + 0.72, t + dt, 0.04, 0.14, 0.4, '#fff6d8');
    k.box(s - 2.1, y + 0.75, t + dt, 0.04, 0.14, 0.4, '#c0181b');
  }
}

function taxiTex() {
  return paint(0.8, 0.55, 160, (g, p) => {
    g.fillStyle = '#1f4fa0'; g.fillRect(0, 0, 0.8 * p, 0.55 * p);
    g.strokeStyle = '#fff'; g.lineWidth = 0.025 * p; g.strokeRect(0.03 * p, 0.03 * p, 0.74 * p, 0.49 * p);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `bold ${0.1 * p}px sans-serif`; g.fillText('PONTO DE', 0.4 * p, 0.15 * p);
    g.font = `bold ${0.22 * p}px sans-serif`; g.fillText('TÁXI', 0.4 * p, 0.37 * p);
  });
}

function facadeTex() {
  const W = B.seg, Hh = B.h - 1.3;
  return paint(W, Hh, 32, (g, p) => {
    g.fillStyle = WHITE; g.fillRect(0, 0, W * p, Hh * p);
    // manchas de umidade
    g.fillStyle = 'rgba(150,150,140,0.12)';
    for (let i = 0; i < 6; i++) g.fillRect(((i * 1.7) % W) * p, (Hh - 0.6) * p, 0.9 * p, 0.6 * p);
    for (const cx of [1.5, 4.5, 7.5]) {
      const x = (cx - 0.7) * p, y = 0.8 * p, w = 1.4 * p, h = 1.9 * p;
      g.fillStyle = '#d7d7d2'; g.fillRect(x - 0.1 * p, y - 0.1 * p, w + 0.2 * p, h + 0.25 * p);
      g.fillStyle = '#39434c'; g.fillRect(x, y, w, h);
      g.strokeStyle = '#c8ccce'; g.lineWidth = 0.05 * p;
      for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(x + (w * i) / 4, y); g.lineTo(x + (w * i) / 4, y + h); g.stroke(); }
      for (let i = 1; i < 5; i++) { g.beginPath(); g.moveTo(x, y + (h * i) / 5); g.lineTo(x + w, y + (h * i) / 5); g.stroke(); }
    }
  });
}

function pavingTex() {
  return paint(2.4, 2.4, 64, (g, p) => {
    const img = g.createImageData(g.canvas.width, g.canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.88 + 0.24 * ((((i / 4) * 7919) % 101) / 101);
      img.data[i] = 205 * n; img.data[i + 1] = 184 * n; img.data[i + 2] = 146 * n; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    // florzinha de pedra escura de quatro pétalas
    g.fillStyle = '#5d5049';
    for (let a = 0; a < 4; a++) {
      g.beginPath();
      g.ellipse(1.2 * p + Math.cos((a * Math.PI) / 2) * 0.17 * p, 1.2 * p + Math.sin((a * Math.PI) / 2) * 0.17 * p, 0.16 * p, 0.07 * p, (a * Math.PI) / 2, 0, Math.PI * 2);
      g.fill();
    }
  });
}
