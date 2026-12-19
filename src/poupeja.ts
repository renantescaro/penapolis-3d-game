import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Frame, Kit, paint, floor, buildingsIn, armsAt, type H, type Styles, type XZ } from './marcos';

/**
 * Drogaria Poupe Já, na esquina da Av. Maria Chica com a R. Dr. Ramalho Franco (lado oeste, foto em exemplo/,
 * tirada do cruzamento olhando para oeste): sobrado creme com barrado vermelho; no térreo, a farmácia aberta
 * nas duas faces da quina, com a faixa vermelha "DROGARIA POUPE JÁ" dobrando a esquina; em cima, janelas e
 * vidraças sob uma laje de beiral largo. Ao lado, pela Ramalho Franco, o resto do sobrado com portas de garagem.
 * Na frente, calçada de pedra portuguesa e guia pintada de amarelo.
 *
 * Referencial: origem no cruzamento, s ao longo da Ramalho Franco (rumo noroeste), t para dentro da quadra
 * (rumo à Av. Maria Chica sentido sudoeste). Face da Ramalho Franco em t = T0; face da avenida em s = S0.
 */

const CREAM = '#ece2cc', RED = '#c9282d', SIGN = '#d22a2c';
/** afastamentos: eixo da Ramalho Franco até a fachada (meia pista + calçada) e eixo da avenida até a outra face */
const S0 = 7.6, T0 = 6.4;
/** farmácia (bloco da quina) e o resto do sobrado pela Ramalho Franco */
const SHOP = { len: 9, depth: 11 }, REST = { len: 9.5, depth: 9 };
const FLOOR = 3.3, TOP = 6.6;

export class PoupeJa {
  private constructor(private readonly f: Frame, private readonly skip: number[]) {}

  static find(map: MapData) {
    // o cruzamento da Ramalho Franco com a pista da Maria Chica que vai para sudoeste (são duas pistas)
    const ramPts = new Set<string>();
    for (const r of map.roads) if (r.n === 'Rua Doutor Ramalho Franco') for (let i = 0; i < r.p.length; i += 2) ramPts.add(`${r.p[i]},${r.p[i + 1]}`);
    let X: XZ | null = null, best = Infinity;
    for (const r of map.roads) {
      if (r.n !== 'Avenida Maria Chica') continue;
      for (let i = 0; i < r.p.length; i += 2) {
        if (!ramPts.has(`${r.p[i]},${r.p[i + 1]}`)) continue;
        const d = Math.hypot(r.p[i] + 107.4, r.p[i + 1] + 415.9); // a esquina da foto
        if (d < best) { best = d; X = [r.p[i], r.p[i + 1]]; }
      }
    }
    if (!X || best > 30) return null;
    // braço da Ramalho Franco rumo noroeste (z diminui) e da avenida rumo sudoeste (z aumenta)
    const ram = armsAt(map, 'Rua Doutor Ramalho Franco', X).sort((p, q) => p[1] - q[1])[0];
    const av = armsAt(map, 'Avenida Maria Chica', X).sort((p, q) => q[1] - p[1])[0];
    if (!ram || !av) return null;
    let n: XZ = [-ram[1], ram[0]];
    if (n[0] * av[0] + n[1] * av[1] < 0) n = [-n[0], -n[1]];
    const f = new Frame(X, ram, n);
    const skip = buildingsIn(map, f, (s, t) => s > S0 - 1 && s < S0 + SHOP.len + REST.len + 1 && t > T0 - 1.5 && t < T0 + SHOP.depth + 1);
    return new PoupeJa(f, skip);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return s > S0 - 3 && s < S0 + SHOP.len + REST.len + 1 && t > T0 - 2.5 && t < T0 + SHOP.depth + 1;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    const level = (s0: number, s1: number, t0: number, t1: number) => {
      let lo = Infinity, hi = -Infinity;
      for (const s of [s0, (s0 + s1) / 2, s1]) for (const t of [t0, (t0 + t1) / 2, t1]) { lo = Math.min(lo, g(s, t)); hi = Math.max(hi, g(s, t)); }
      return { yb: lo - 0.5, F: hi + 0.1 };
    };

    // ---------- bloco da farmácia (quina) ----------
    const a0 = S0, a1 = S0 + SHOP.len, b0 = T0, b1 = T0 + SHOP.depth;
    const { yb, F } = level(a0, a1, b0, b1);
    const sc = (a0 + a1) / 2, tc = (b0 + b1) / 2;
    k.box(sc, (yb + F + TOP) / 2, tc, SHOP.len, F + TOP - yb, SHOP.depth, CREAM, true);
    // térreo pintado nas duas faces (vãos abertos da loja, barrado vermelho)
    k.panel(shopTex(SHOP.len, 'ramalho'), sc, F + FLOOR / 2, b0 - 0.03, SHOP.len, FLOOR, 0, -1);
    k.panel(shopTex(SHOP.depth, 'avenida'), a0 - 0.03, F + FLOOR / 2, tc, SHOP.depth, FLOOR, -1, 0);
    // pilar da quina com o barrado vermelho
    k.box(a0 + 0.3, F + 0.55, b0 + 0.3, 0.7, 1.1, 0.7, RED);
    // faixa vermelha do letreiro dobrando a esquina
    const signY = F + FLOOR + 0.45, signH = 1.25;
    k.box(sc - 0.1, signY, b0 - 0.2, SHOP.len + 0.2, signH, 0.3, SIGN);
    k.box(a0 - 0.2, signY, tc - 0.1, 0.3, signH, SHOP.depth + 0.2, SIGN);
    k.panel(signTex(SHOP.len + 0.2), sc - 0.1, signY, b0 - 0.36, SHOP.len + 0.15, signH - 0.05, 0, -1);
    k.panel(signTex(SHOP.depth + 0.2, true), a0 - 0.36, signY, tc - 0.1, SHOP.depth + 0.15, signH - 0.05, -1, 0);
    // pavimento de cima: janelas e vidraças, laje com beiral largo
    const upY = F + FLOOR + 1.1 + (TOP - FLOOR - 1.1) / 2, upH = TOP - FLOOR - 1.1;
    k.panel(upperTex(SHOP.len, 'ramalho'), sc, upY, b0 - 0.03, SHOP.len, upH, 0, -1);
    k.panel(upperTex(SHOP.depth, 'avenida'), a0 - 0.03, upY, tc, SHOP.depth, upH, -1, 0);
    k.box(sc - 0.5, F + TOP + 0.12, tc - 0.5, SHOP.len + 1.8, 0.24, SHOP.depth + 1.8, '#f1ece0');
    k.box(sc - 0.5, F + TOP - 0.05, tc - 0.5, SHOP.len + 1.7, 0.1, SHOP.depth + 1.7, '#d9d1bf');
    // caixa-d'água/platibanda recuada em cima
    k.box(sc + 1.5, F + TOP + 0.9, tc + 2, 4, 1.4, 4, CREAM);

    // ---------- resto do sobrado pela Ramalho Franco ----------
    const r0 = a1, r1 = a1 + REST.len, rt1 = T0 + REST.depth;
    const L2 = level(r0, r1, b0, rt1), rc = (r0 + r1) / 2, rtc = (b0 + rt1) / 2;
    k.box(rc, (L2.yb + L2.F + TOP - 0.4) / 2, rtc, REST.len, L2.F + TOP - 0.4 - L2.yb, REST.depth, CREAM, true);
    k.panel(restTex(REST.len), rc, L2.F + (TOP - 0.4) / 2, b0 - 0.03, REST.len, TOP - 0.4, 0, -1);
    k.box(rc, L2.F + FLOOR, b0 - 0.25, REST.len, 0.15, 0.5, '#f1ece0'); // friso entre os andares
    k.box(rc, L2.F + TOP - 0.4 + 0.1, rtc - 0.2, REST.len + 0.1, 0.2, REST.depth + 0.6, '#f1ece0');

    // ---------- calçada de pedra portuguesa e guia amarela ----------
    const inWalk = (s: number, t: number) => (t > 4.25 && t < T0 && s > 5.25 && s < r1) || (s > 5.25 && s < S0 && t > 4.25 && t < b1);
    k.group.add(floor(f, H, 5.25, r1, 4.25, b1, inWalk, pavingTex(), [2.4, 2.4], 0.09));
    for (let s = 6; s < r1 - 0.01; s += 2) {
      const s1 = Math.min(r1, s + 2), gy = Math.max(g(s, 4.05), g(s1, 4.05));
      k.seg(s, 4.05, s1, 4.05, gy + 0.05, 0.22, 0.22, '#e6bf2a');
    }
    for (let t = 6; t < b1 - 0.01; t += 2) {
      const t1 = Math.min(b1, t + 2), gy = Math.max(g(5.05, t), g(5.05, t1));
      k.seg(5.05, t, 5.05, t1, gy + 0.05, 0.22, 0.22, '#e6bf2a');
    }
    // poste de concreto na calçada da Ramalho Franco
    const ps = r0 + 0.5, pt = 4.7, gp = g(ps, pt);
    k.geo(new THREE.CylinderGeometry(0.12, 0.2, 9, 6).translate(0, 4.5, 0), ps, gp, pt, '#b9b6ae');
    k.finish(scene);
  }
}

/** Térreo da farmácia: vãos abertos com prateleiras, coluna "FARMÁCIA" e barrado vermelho. */
function shopTex(W: number, face: 'ramalho' | 'avenida') {
  return paint(W, FLOOR, 64, (g, p) => {
    const y = (m: number) => (FLOOR - m) * p;
    g.fillStyle = CREAM; g.fillRect(0, 0, W * p, FLOOR * p);
    g.fillStyle = RED; g.fillRect(0, y(1.1), W * p, 1.1 * p);
    // vãos junto da quina (que fica em x = W na face da avenida e em x = 0 na da Ramalho Franco): o da avenida
    // mais estreito, com a coluna "FARMÁCIA" entre ele e a quina; o da Ramalho largo, e adiante uma janela gradeada
    const opens: [number, number][] = face === 'avenida' ? [[W - 4.0, W - 1.25]] : [[0.7, 4.2]];
    for (const [x0, x1] of opens) {
      g.fillStyle = '#2b2622'; g.fillRect(x0 * p, y(2.75), (x1 - x0) * p, 2.75 * p);
      // prateleiras com produtos coloridos
      for (let sy = 0.5; sy < 2.4; sy += 0.38) {
        g.fillStyle = '#d8d4cc'; g.fillRect((x0 + 0.15) * p, y(sy), (x1 - x0 - 0.3) * p, 0.04 * p);
        for (let x = x0 + 0.2; x < x1 - 0.25; x += 0.13) {
          g.fillStyle = ['#e8e4dc', '#5b8fc9', '#e3a33b', '#c94a4a', '#7cb36b'][Math.floor(x * 37 + sy * 11) % 5];
          g.fillRect(x * p, y(sy + 0.25), 0.09 * p, 0.24 * p);
        }
      }
      // piso claro e balcão
      g.fillStyle = '#8c8379'; g.fillRect(x0 * p, y(0.12), (x1 - x0) * p, 0.12 * p);
      g.fillStyle = '#efeae2'; g.fillRect((x0 + 0.4) * p, y(1.0), (x1 - x0) * 0.4 * p, 0.85 * p);
    }
    if (face === 'avenida') {
      // coluna vermelha com "FARMÁCIA" na vertical, junto do vão
      g.fillStyle = RED; g.fillRect((W - 1.2) * p, y(2.75), 0.35 * p, 2.75 * p);
      g.save(); g.fillStyle = '#ffffff'; g.font = `bold ${0.2 * p}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.translate((W - 1.025) * p, y(1.4)); g.rotate(-Math.PI / 2); g.fillText('FARMÁCIA', 0, 0); g.restore();
    } else {
      // janelinha gradeada e porta branca de correr
      g.fillStyle = '#e9e7e2'; g.fillRect((W - 2.1) * p, y(2.3), 1.1 * p, 0.6 * p);
      g.strokeStyle = '#9a9894'; g.lineWidth = 0.03 * p;
      for (let x = W - 2.0; x < W - 1.0; x += 0.12) { g.beginPath(); g.moveTo(x * p, y(2.3)); g.lineTo(x * p, y(1.7)); g.stroke(); }
    }
  });
}

/** Logo: triângulos amarelo, verde e azul com a cruz branca. */
function drawLogo(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  const tri = (c: string, x0: number, x1: number, x2: number, h: number) => {
    g.fillStyle = c; g.beginPath(); g.moveTo(x + x0 * s, y + s); g.lineTo(x + x1 * s, y + (1 - h) * s); g.lineTo(x + x2 * s, y + s); g.closePath(); g.fill();
  };
  tri('#f2c419', 0, 0.55, 1.1, 1);
  tri('#3a9a3e', 0.45, 1.0, 1.55, 0.85);
  tri('#2c5fb0', 0.9, 1.35, 1.8, 0.6);
  g.fillStyle = '#ffffff';
  g.fillRect(x + 0.42 * s, y + 0.55 * s, 0.36 * s, 0.1 * s);
  g.fillRect(x + 0.55 * s, y + 0.42 * s, 0.1 * s, 0.36 * s);
}

/** Letreiro vermelho: logo, "DROGARIA POUPE JÁ" e, numa das faces, os telefones. */
function signTex(W: number, phones = false) {
  const Hh = 1.2;
  return paint(W, Hh, 96, (g, p) => {
    g.fillStyle = SIGN; g.fillRect(0, 0, W * p, Hh * p);
    const cx = W / 2 - (phones ? 1.0 : 0);
    drawLogo(g, (cx - 1.9) * p, 0.25 * p, 0.6 * p);
    g.fillStyle = '#ffffff'; g.textBaseline = 'alphabetic';
    g.font = `bold ${0.17 * p}px sans-serif`; g.fillText('DROGARIA', (cx - 0.7) * p, 0.48 * p);
    g.font = `bold ${0.42 * p}px sans-serif`; g.fillText('POUPE JÁ', (cx - 0.7) * p, 0.88 * p);
    if (phones) {
      g.font = `bold ${0.22 * p}px sans-serif`; g.textAlign = 'right';
      g.fillText('3652 2042', (W - 0.4) * p, 0.5 * p);
      g.fillText('9 9758-9010', (W - 0.4) * p, 0.86 * p);
    }
  });
}

/** Pavimento de cima: janela basculante na face da avenida, vidraças largas na da Ramalho Franco. */
function upperTex(W: number, face: 'ramalho' | 'avenida') {
  const Hh = TOP - FLOOR - 1.1;
  return paint(W, Hh, 48, (g, p) => {
    g.fillStyle = CREAM; g.fillRect(0, 0, W * p, Hh * p);
    const win = (x: number, y0: number, w: number, h: number, panes: number) => {
      g.fillStyle = '#e6e2da'; g.fillRect((x - 0.08) * p, (y0 - 0.08) * p, (w + 0.16) * p, (h + 0.2) * p);
      g.fillStyle = '#3c4a55'; g.fillRect(x * p, y0 * p, w * p, h * p);
      g.strokeStyle = '#c9ccce'; g.lineWidth = 0.05 * p;
      for (let i = 1; i < panes; i++) { g.beginPath(); g.moveTo((x + (w * i) / panes) * p, y0 * p); g.lineTo((x + (w * i) / panes) * p, (y0 + h) * p); g.stroke(); }
    };
    // a quina fica em x = W na face da avenida e em x = 0 na da Ramalho Franco
    if (face === 'avenida') win(2.6, 0.45, 1.0, 0.6, 4);
    else { win(1.2, 0.35, 0.9, 0.55, 3); win(W - 4.6, 0.3, 1.9, 1.3, 3); win(W - 2.4, 0.3, 1.9, 1.3, 3); }
  });
}

/** Resto do sobrado: barrado vermelho, portão de garagem, porta branca e janelas em cima. */
function restTex(W: number) {
  const Hh = TOP - 0.4;
  return paint(W, Hh, 48, (g, p) => {
    const y = (m: number) => (Hh - m) * p;
    g.fillStyle = CREAM; g.fillRect(0, 0, W * p, Hh * p);
    g.fillStyle = RED; g.fillRect(0, y(1.1), W * p, 1.1 * p);
    // janelinha gradeada, porta branca e portão de garagem branco de lâminas
    g.fillStyle = '#e9e7e2'; g.fillRect(0.6 * p, y(2.3), 0.9 * p, 0.6 * p);
    g.fillStyle = '#f1f1ee'; g.fillRect(2.2 * p, y(2.3), 0.9 * p, 2.3 * p);
    g.fillStyle = '#f1f1ee'; g.fillRect(3.6 * p, y(2.4), 2.8 * p, 2.4 * p);
    g.strokeStyle = '#c2c2bd'; g.lineWidth = 0.03 * p;
    for (let x = 3.7; x < 6.4; x += 0.1) { g.beginPath(); g.moveTo(x * p, y(2.4)); g.lineTo(x * p, y(0)); g.stroke(); }
    g.fillStyle = '#f1f1ee'; g.fillRect(7.0 * p, y(2.4), 2.2 * p, 2.4 * p);
    for (let yy = 0.1; yy < 2.4; yy += 0.12) { g.beginPath(); g.moveTo(7.0 * p, y(yy)); g.lineTo(9.2 * p, y(yy)); g.stroke(); }
    // janelas do andar de cima
    for (const x of [1.0, 4.4, 7.2]) {
      g.fillStyle = '#e6e2da'; g.fillRect((x - 0.08) * p, y(5.3), 1.56 * p, 1.2 * p);
      g.fillStyle = '#3c4a55'; g.fillRect(x * p, y(5.2), 1.4 * p, 1.0 * p);
    }
  });
}

/** Pedra portuguesa bege com faixas onduladas escuras. */
function pavingTex() {
  return paint(2.4, 2.4, 64, (g, p) => {
    const img = g.createImageData(g.canvas.width, g.canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.88 + 0.24 * ((((i / 4) * 7919) % 101) / 101);
      img.data[i] = 214 * n; img.data[i + 1] = 190 * n; img.data[i + 2] = 150 * n; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = '#8a837b';
    for (let row = 0; row < 2; row++)
      for (let col = 0; col < 2; col++) {
        const cx = (0.6 + col * 1.2) * p, cy = (0.6 + row * 1.2) * p, r = 0.28 * p;
        g.beginPath(); g.moveTo(cx, cy - r); g.lineTo(cx + r, cy); g.lineTo(cx, cy + r); g.lineTo(cx - r, cy); g.closePath(); g.fill();
      }
  });
}
