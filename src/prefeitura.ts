import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { palm } from './praca';
import { Frame, Kit, paint, floor, grain, buildingsIn, armsAt, centroid, type H, type Styles, type XZ } from './marcos';

/**
 * Paço Municipal (Prefeitura de Penápolis), na Av. Marginal Maria Chica com a R. Dr. Ramalho Franco, como nas fotos
 * (exemplos/prefeitura de penapolis*.png): prédio comprido de dois andares, de concreto bege, com pilares
 * verticais que passam da platibanda; entre os andares, a faixa de painéis brancos inclinados e, em cima, os
 * brises de vidro azul também inclinados; janelas escuras em fita. No meio, o pórtico alto de quatro pilares com a
 * viga "PAÇO MUNICIPAL", escadaria e o piso com "PMP"; mastros das bandeiras ao lado. Na frente das duas alas, o
 * estacionamento, o gramado com as palmeiras imperiais, os frades com corrente, o canteiro de flores vermelhas e a
 * escultura de concreto.
 *
 * O lugar é o do prédio comprido de dois andares do mapa (≈ 86 m, com o pórtico avançando no meio da fachada), de
 * frente para a Maria Chica, entre a Ramalho Franco e a Câmara Municipal. A placa "Prefeitura" do mapa caiu do
 * outro lado da Ramalho Franco e não serve de referência.
 *
 * Referencial: origem no cruzamento Maria Chica × Ramalho Franco, s ao longo da Maria Chica (rumo ao prédio e à
 * Câmara), t para dentro da quadra.
 */

const CREAM = '#e4d9bf', PIL = '#d6c59b', WHITE = '#efede6', BEAM = '#ebe4d2';
/** prédio: de s0 a s1, fachada em ft e fundo em bt; pórtico de s = p0 a p1, para fora até t = pt */
const B = { s0: 26, s1: 112, ft: 21, bt: 41, p0: 62, p1: 77, pt: 14 };
/** estacionamento (asfalto) na frente das duas alas, e a faixa de t dele; o gramado vai dele até o prédio */
const PARK = { runs: [[B.s0 + 1, B.p0 - 3], [B.p1 + 3, B.s1 - 1]], t0: 7.6, t1: 13.4 };

export class Prefeitura {
  private constructor(private readonly f: Frame, private readonly skip: number[]) {}

  static find(map: MapData) {
    // cruzamentos da Maria Chica com a Ramalho Franco (a marginal tem duas pistas)
    const mc = new Set<string>();
    for (const r of map.roads) if (r.n === 'Avenida Maria Chica') for (let i = 0; i < r.p.length; i += 2) mc.add(`${r.p[i]},${r.p[i + 1]}`);
    const xs: XZ[] = [];
    for (const r of map.roads) if (r.n === 'Rua Doutor Ramalho Franco')
      for (let i = 0; i < r.p.length; i += 2) if (mc.has(`${r.p[i]},${r.p[i + 1]}`)) xs.push([r.p[i], r.p[i + 1]]);
    // o prédio do Paço: o maior do mapa perto desses cruzamentos
    let pb = -1, area = 0, C: XZ | null = null;
    map.buildings.forEach((b, i) => {
      const c = centroid(map, i), x = xs.find((p) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 120);
      if (!x) return;
      let A = 0;
      for (let k = 0; k < b.p.length; k += 2) { const j = (k + 2) % b.p.length; A += b.p[k] * b.p[j + 1] - b.p[j] * b.p[k + 1]; }
      if (Math.abs(A) / 2 > area) { area = Math.abs(A) / 2; pb = i; }
    });
    if (pb < 0 || area < 1000) return null;
    const c = centroid(map, pb);
    // da pista mais perto do prédio
    C = xs.sort((p, q) => Math.hypot(p[0] - c[0], p[1] - c[1]) - Math.hypot(q[0] - c[0], q[1] - c[1]))[0];
    const to: XZ = [c[0] - C[0], c[1] - C[1]];
    const a = armsAt(map, 'Avenida Maria Chica', C).sort((p, q) => q[0] * to[0] + q[1] * to[1] - (p[0] * to[0] + p[1] * to[1]))[0];
    if (!a) return null;
    let n: XZ = [-a[1], a[0]];
    if (n[0] * to[0] + n[1] * to[1] < 0) n = [-n[0], -n[1]];
    const f = new Frame(C, a, n);
    const skip = buildingsIn(map, f, (s, t) => s > B.s0 - 4 && s < B.s1 + 2 && t > 5 && t < B.bt + 2);
    if (!skip.includes(pb)) skip.push(pb);
    return new Prefeitura(f, skip);
  }

  styles(_map: MapData, out: Styles) {
    for (const i of this.skip) out.set(i, { skip: true });
  }

  /** Ponto de partida: na Maria Chica (mão única, saindo da Ramalho Franco rumo ao prédio), antes da esquina. */
  spawn(H: H) {
    const [x, z] = this.f.w(-18, 0), ux = this.f.a[0], uz = this.f.a[1];
    return { pos: new THREE.Vector3(x, H(x, z) + 1.2, z), yaw: Math.atan2(-uz, ux) };
  }

  blocksTree(x: number, z: number) {
    const [s, t] = this.f.l(x, z);
    return s > B.s0 - 3 && s < B.s1 + 2 && t > 5 && t < B.bt + 2;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const f = this.f, k = new Kit(f, physics);
    const g = (s: number, t: number) => H(...f.w(s, t));
    let G = -Infinity, gmin = Infinity;
    for (let s = B.s0 - 4; s <= B.s1; s += 4) for (const t of [PARK.t0, B.ft, B.bt]) { G = Math.max(G, g(s, t)); gmin = Math.min(gmin, g(s, t)); }
    const F = G + 0.25, yb = gmin - 0.8, top = F + 8.4;

    // ---------- corpo do prédio ----------
    k.box((B.s0 + B.s1) / 2, (yb + top) / 2, (B.ft + B.bt) / 2, B.s1 - B.s0, top - yb, B.bt - B.ft, CREAM, true);
    k.box((B.s0 + B.s1) / 2, top + 0.05, (B.ft + B.bt) / 2, B.s1 - B.s0 + 0.2, 0.1, B.bt - B.ft + 0.2, '#bdb6a6');
    // fachada (dos dois lados do pórtico): rodapé branco, fita de janelas, painéis brancos inclinados, janelas de
    // cima e brises azuis, entre pilares verticais que saem da fachada e passam da platibanda
    for (const [fs0, fs1] of [[B.s0, B.p0], [B.p1, B.s1]]) {
      const fw = fs1 - fs0, fc = (fs0 + fs1) / 2;
      k.box(fc, (yb + F + 1.3) / 2, B.ft - 0.06, fw, F + 1.3 - yb, 0.12, WHITE);
      k.panel(windows(fw, 1.7), fc, F + 2.15, B.ft - 0.04, fw, 1.7, 0, -1);
      k.panel(windows(fw, 2.1), fc, F + 5.95, B.ft - 0.04, fw, 2.1, 0, -1);
      k.box(fc, F + 7.95, B.ft - 0.5, fw, 0.9, 1.0, BEAM);
      const np = Math.max(1, Math.round(fw / 3.5)), step = fw / np;
      for (let i = 0; i <= np; i++) k.box(fs0 + i * step, (yb + top + 0.5) / 2, B.ft - 0.65, 0.4, top + 0.5 - yb, 1.3, PIL, i % 3 === 0);
      for (let i = 0; i < np; i++) {
        const sc = fs0 + (i + 0.5) * step, w = step - 0.45;
        // painel branco inclinado entre os andares (o alto mais para fora)
        k.geo(new THREE.BoxGeometry(w, 1.9, 0.07).rotateX(-0.32), sc, F + 3.95, B.ft - 0.55, i % 2 ? '#e9e8e2' : '#dedcd4');
        // brise de vidro azul inclinado em cima das janelas de cima
        k.geo(new THREE.BoxGeometry(w, 1.25, 0.05).rotateX(-0.55), sc, F + 6.75, B.ft - 0.75, i % 2 ? '#86acd6' : '#7aa0cc');
        k.box(sc, F + 4.95, B.ft - 0.25, w, 0.14, 0.5, BEAM); // laje do segundo andar
      }
    }

    // ---------- pórtico do Paço Municipal ----------
    const P = G + 0.95; // piso do pórtico (escadaria)
    const ps0 = B.p0, ps1 = B.p1, pc = (ps0 + ps1) / 2, pw = ps1 - ps0;
    k.box(pc, (yb + P) / 2, (B.pt + 1 + B.ft) / 2, pw, P - yb, B.ft - B.pt - 1, '#cfc7b4', true);
    for (let j = 1; j <= 5; j++) {
      const y = P - ((P - G) * j) / 6, t1 = B.pt + 1 - 0.34 * j;
      k.box(pc, (yb + y) / 2, (t1 + B.pt + 1) / 2, pw, y - yb, B.pt + 1 - t1 + 0.02, j % 2 ? '#c9c2b0' : '#d6cfbd');
    }
    k.collider(pc, (yb + P) / 2 - 0.3, B.pt - 0.6, pw, P - yb - 0.6, 3.2);
    // vidro dos dois andares atrás do pórtico
    k.panel(portalGlass(pw), pc, P + 3.6, B.ft - 0.04, pw, 7.2, 0, -1);
    k.box(pc, P + 3.75, B.ft - 0.4, pw, 0.4, 0.8, BEAM); // laje do andar de cima, vista por trás do vidro
    // quatro pilares altos na frente e dois junto ao vidro, laje e a viga com o letreiro
    const colTop = P + 8.6;
    for (const s of [ps0 + 0.6, ps0 + 0.6 + (pw - 1.2) / 3, ps0 + 0.6 + (2 * (pw - 1.2)) / 3, ps1 - 0.6])
      for (const t of [B.pt + 1.6, B.ft - 1.2]) k.box(s, (P + colTop) / 2, t, 0.75, colTop - P, 0.75, '#ece5d0', true);
    k.box(pc, colTop - 0.2, (B.pt + 1.2 + B.ft) / 2, pw + 0.3, 0.4, B.ft - B.pt - 1.2, '#f2efe6');
    k.box(pc, colTop + 0.45, B.pt + 1.4, pw + 0.4, 1.7, 0.5, '#f4f2ec');
    k.panel(pacoTex(pw + 0.4), pc, colTop + 0.45, B.pt + 1.13, pw + 0.4, 1.7, 0, -1);
    for (const s of [ps0 - 0.05, ps1 + 0.05]) k.box(s, colTop + 0.45, (B.pt + 1.4 + B.ft) / 2, 0.3, 1.7, B.ft - B.pt - 1.4, '#f4f2ec');
    // vigas inclinadas por baixo da laje, como na foto
    for (const s of [ps0 + 0.6 + (pw - 1.2) / 3, ps0 + 0.6 + (2 * (pw - 1.2)) / 3])
      k.tube(s, colTop - 2.0, B.pt + 1.6, s, colTop - 0.4, B.ft - 1.2, 0.2, '#e3dcc6');

    // piso de pedra com "PMP" na frente do pórtico
    const pl0 = B.p0 - 3, pl1 = B.p1 + 3;
    const at = ((B.p0 + B.p1) / 2 - pl0) / (pl1 - pl0);
    k.group.add(sheet(f, H, pl0, pl1, PARK.t0, B.pt - 0.6, (right) => pmpTex(pl1 - pl0, B.pt - 0.6 - PARK.t0, right ? at : 1 - at)));
    // mastros com as bandeiras (Brasil, São Paulo, Penápolis)
    const flags: [string, string][] = [['#1d8a3a', '#f2c81e'], ['#f4f4f4', '#c4161c'], ['#f4f4f4', '#2b5aa6']];
    flags.forEach(([c1, c2], i) => {
      const s = B.p1 + 0.9 + i * 1.3, t = B.pt + 0.6, y0 = g(s, t);
      k.geo(new THREE.CylinderGeometry(0.05, 0.06, 10, 6), s, y0 + 5, t, '#c9cdd1');
      k.box(s + 0.95, y0 + 9.2, t, 1.8, 1.2, 0.03, c1);
      k.box(s + 0.95, y0 + 9.2, t, 0.9, 0.6, 0.05, c2);
    });

    // ---------- estacionamento, gramado, palmeiras ----------
    const grass = grain('#6f9a46', 3, 0.35), asphalt = parkingTex();
    for (const [w0, w1] of [[B.s0 - 2, B.p0], [B.p1, B.s1 + 1]]) k.group.add(floor(f, H, w0, w1, PARK.t1, B.ft - 1.3, () => true, grass, [3, 3], 0.06));
    for (const [r0, r1] of PARK.runs) {
      k.group.add(floor(f, H, r0, r1, PARK.t0, PARK.t1, () => true, asphalt, [2.6, PARK.t1 - PARK.t0], 0.07));
      // meio-fio branco e frades pretos com corrente
      for (let s = r0; s < r1; s += 2) k.seg(s, PARK.t1 + 0.1, Math.min(r1, s + 2), PARK.t1 + 0.1, g(s + 1, PARK.t1) + 0.06, 0.25, 0.2, '#e6e6e0');
      for (let s = r0 + 1; s < r1; s += 2.6) {
        const y = g(s, PARK.t1 + 0.7);
        k.box(s, y + 0.45, PARK.t1 + 0.7, 0.12, 0.9, 0.12, '#1d1f22', true);
        if (s + 2.6 < r1) k.seg(s, PARK.t1 + 0.7, s + 2.6, PARK.t1 + 0.7, y + 0.62, 0.03, 0.03, '#2a2c2f');
      }
      for (let s = r0 + 3; s < r1 - 1; s += 9.5) {
        const [x, z] = f.w(s, PARK.t1 + 3);
        palm(k.parts, physics, x, H(x, z), z, 11 + ((s * 7) % 3), s);
      }
    }
    // canteiro de flores vermelhas
    const fl = B.p1 + 12, ft = B.ft - 3;
    k.box(fl, g(fl, ft) + 0.25, ft, 6, 0.5, 1.8, '#3f6b2c');
    for (let i = 0; i < 14; i++) k.box(fl - 2.6 + (i % 7) * 0.85, g(fl, ft) + 0.55, ft - 0.45 + Math.floor(i / 7) * 0.9, 0.5, 0.18, 0.5, i % 3 ? '#e0452f' : '#f07a3a');

    // ---------- escultura de concreto (duas lâminas altas em zigue-zague) ----------
    const es = B.p0 - 2.4, et = PARK.t1 + 2, ey = g(es, et);
    const C = '#dccb9c';
    for (const d of [-0.55, 0.55]) k.box(es + d, ey + 2.5, et, 0.45, 5, 0.6, C, true);
    k.tube(es - 0.55, ey + 5, et, es + 0.7, ey + 8, et, 0.3, C);
    k.tube(es + 0.55, ey + 5, et, es - 0.5, ey + 8.6, et, 0.3, C);
    k.tube(es + 0.7, ey + 8, et, es + 0.1, ey + 12.5, et, 0.26, C);
    k.tube(es - 0.5, ey + 8.6, et, es + 0.1, ey + 12.5, et, 0.26, C);
    k.box(es, ey + 0.1, et, 2.2, 0.2, 1.4, '#cfc7b4');

    k.finish(scene);
  }
}

/**
 * Piso desenhado de uma vez (sem repetir): a textura cobre o retângulo (s0..s1, t0..t1), legível para quem está na
 * rua (t menor) olhando para dentro da quadra.
 */
function sheet(f: Frame, H: H, s0: number, s1: number, t0: number, t1: number, texFor: (right: boolean) => THREE.Texture) {
  // quem olha para +t tem a direita em +s ou em -s, conforme o sentido do referencial
  const fx = f.n[0], fz = f.n[1];
  const right = -fz * f.a[0] + fx * f.a[1] > 0;
  const tex = texFor(right);
  const pos: number[] = [], uv: number[] = [];
  const v = (s: number, t: number) => {
    const [x, z] = f.w(s, t);
    pos.push(x, H(x, z) + 0.09, z);
    uv.push(right ? (s - s0) / (s1 - s0) : (s1 - s) / (s1 - s0), (t - t0) / (t1 - t0));
  };
  const ns = Math.ceil(s1 - s0), nt = Math.ceil(t1 - t0);
  for (let i = 0; i < ns; i++)
    for (let j = 0; j < nt; j++) {
      const a0 = s0 + ((s1 - s0) * i) / ns, a1 = s0 + ((s1 - s0) * (i + 1)) / ns, b0 = t0 + ((t1 - t0) * j) / nt, b1 = t0 + ((t1 - t0) * (j + 1)) / nt;
      v(a0, b0); v(a1, b0); v(a0, b1);
      v(a1, b0); v(a1, b1); v(a0, b1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }));
  m.receiveShadow = true;
  return m;
}

function windows(W: number, h: number) {
  return paint(W, h, 20, (g, p) => {
    const gr = g.createLinearGradient(0, 0, 0, h * p);
    gr.addColorStop(0, '#3a454d'); gr.addColorStop(1, '#1d252b');
    g.fillStyle = gr; g.fillRect(0, 0, W * p, h * p);
    g.fillStyle = '#cfc8b4';
    for (let x = 0; x <= W; x += 1.17) g.fillRect(x * p, 0, 0.07 * p, h * p);
    g.fillRect(0, 0, W * p, 0.08 * p);
    // cortinas e persianas aqui e ali
    g.fillStyle = 'rgba(220,215,200,0.35)';
    for (let x = 0.6; x < W; x += 4.1) g.fillRect(x * p, 0.1 * p, 0.9 * p, (h * 0.6) * p);
  });
}

function portalGlass(W: number) {
  return paint(W, 7.2, 20, (g, p) => {
    g.fillStyle = '#202a30'; g.fillRect(0, 0, W * p, 7.2 * p);
    g.fillStyle = 'rgba(120,150,160,0.25)';
    g.fillRect(0, 0, W * p, 3.4 * p);
    g.fillStyle = '#4a4f52';
    for (let x = 0; x <= W; x += 1.3) g.fillRect(x * p, 0, 0.08 * p, 7.2 * p);
    for (const y of [1.6, 3.4, 5.6]) g.fillRect(0, y * p, W * p, 0.1 * p);
    g.fillStyle = '#d6cdb6'; g.fillRect(0, 3.3 * p, W * p, 0.4 * p); // faixa bege entre os andares
  });
}

function pacoTex(W: number) {
  return paint(W, 1.7, 60, (g, p) => {
    g.fillStyle = '#f4f2ec'; g.fillRect(0, 0, W * p, 1.7 * p);
    g.fillStyle = '#2a2a2a'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `bold ${0.75 * p}px Georgia, serif`;
    const text = 'P A Ç O    M U N I C I P A L';
    g.fillText(text, (W / 2) * p, 0.9 * p, (W - 1.2) * p);
  });
}

/** `at`: onde (de 0 a 1 ao longo do piso) fica o meio das letras */
function pmpTex(W: number, D: number, at: number) {
  return paint(W, D, 32, (g, p) => {
    const img = g.createImageData(g.canvas.width, g.canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.9 + 0.2 * ((((i / 4) * 7919) % 97) / 97);
      img.data[i] = 205 * n; img.data[i + 1] = 160 * n; img.data[i + 2] = 122 * n; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = '#5b5550'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = `bold ${D * 0.75 * p}px Arial, sans-serif`;
    ['P', 'M', 'P'].forEach((c, i) => g.fillText(c, (W * at + (i - 1) * D * 0.95) * p, D * 0.5 * p));
  });
}

function parkingTex() {
  const D = 5.8;
  return paint(2.6, D, 40, (g, p) => {
    const img = g.createImageData(g.canvas.width, g.canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 0.85 + 0.3 * ((((i / 4) * 7919) % 89) / 89);
      img.data[i] = 112 * n; img.data[i + 1] = 112 * n; img.data[i + 2] = 108 * n; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    g.fillStyle = '#eeeeea';
    g.fillRect(0, 0.4 * p, 0.12 * p, (D - 0.4) * p); // faixa entre as vagas
  });
}
