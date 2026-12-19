import * as THREE from 'three';
import type { MapData } from './mapTypes';

/** Trecho aberto de canal (entre ruas). wallA/wallB = ponta com cabeceira (muro com a boca do bueiro). */
export interface Piece {
  p: number[];
  d: number;
  b: number;
  tw: number;
  wallA: boolean;
  wallB: boolean;
}
type Seg = { ax: number; az: number; bx: number; bz: number; d: number; b: number; tw: number; endA: boolean; endB: boolean };
type RSeg = { ax: number; az: number; bx: number; bz: number; hw: number };

const CELL = 20;
const key = (ix: number, iz: number) => ix * 100003 + iz;
const STEP = 2; // m entre seções do canal

/**
 * Seção transversal do canal (metade esquerda, de fora para o eixo): [afastamento do eixo, profundidade].
 * Canal revestido (d >= 2, como o Maria Chica): talude de grama até a mureta de concreto, que sobe um pouco
 * acima da grama, e daí parede reta até o fundo. Canal de terra: trapézio simples.
 */
export const WALL = { w: 0.25, top: 0.5, foot: 0.75 }; // espessura da mureta, profundidade do topo e do pé
export function canalSection(c: { d: number; b: number; tw: number }): [number, number][] {
  if (c.d < 2) return [[c.tw, 0], [c.b, c.d]];
  return [[c.tw, 0], [c.b + WALL.w, WALL.foot], [c.b + WALL.w, WALL.top], [c.b, WALL.top], [c.b, c.d]];
}
/** Profundidade a `dist` m do eixo (para a física), seguindo canalSection. */
export function canalDepth(c: { d: number; b: number; tw: number }, dist: number) {
  if (dist <= c.b) return c.d;
  if (c.d < 2) return (c.d * (c.tw - dist)) / (c.tw - c.b);
  if (dist <= c.b + WALL.w) return WALL.top;
  return (WALL.foot * (c.tw - dist)) / (c.tw - c.b - WALL.w);
}

function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const vx = bx - ax, vz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
  return Math.hypot(ax + vx * t - x, az + vz * t - z);
}

/**
 * Córregos como canais escavados no terreno (o Maria Chica tem ~2 m de fundura).
 * O canal é interrompido onde uma rua passa por cima (bueiro); ali fica um muro de cabeceira.
 * carve() dá a profundidade da escavação em (x, z), usada pela física; a malha é feita em world.ts.
 */
export class Channels {
  readonly pieces: Piece[] = [];
  private segs = new Map<number, Seg[]>();
  private roads = new Map<number, RSeg[]>();

  constructor(map: MapData) {
    // grade de ruas (meia-largura + folga)
    for (const r of map.roads)
      for (let i = 0; i < r.p.length - 2; i += 2) {
        const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], hw: r.w / 2 + 0.3 };
        this.insert(this.roads, s, s.hw + 4);
      }

    for (const w of map.waterways ?? []) {
      if (!w.d) continue;
      // densifica e marca cada trecho de 2 m como aberto (fundo fora de qualquer rua)
      const pts: [number, number][] = [[w.p[0], w.p[1]]];
      for (let i = 0; i < w.p.length - 2; i += 2) {
        const ax = w.p[i], az = w.p[i + 1], bx = w.p[i + 2], bz = w.p[i + 3];
        const k = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / STEP));
        for (let s = 1; s <= k; s++) pts.push([ax + ((bx - ax) * s) / k, az + ((bz - az) * s) / k]);
      }
      let run: [number, number][] = [];
      const flush = () => {
        if (run.length >= 3) this.pieces.push({ p: run.flat(), d: w.d, b: w.b, tw: w.tw, wallA: true, wallB: true });
        run = [];
      };
      for (let i = 0; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2, mz = (pts[i][1] + pts[i + 1][1]) / 2;
        if (this.nearRoad(mx, mz, w.b + 0.3)) { flush(); continue; }
        if (!run.length) run.push(pts[i]);
        run.push(pts[i + 1]);
      }
      flush();
    }

    // pontas que encontram outro trecho (confluência) não levam muro
    const ends = new Map<number, { x: number; z: number; id: number }[]>();
    this.pieces.forEach((pc, id) => {
      for (let i = 0; i < pc.p.length; i += 2) {
        const k = key(Math.floor(pc.p[i] / 4), Math.floor(pc.p[i + 1] / 4));
        if (!ends.has(k)) ends.set(k, []);
        ends.get(k)!.push({ x: pc.p[i], z: pc.p[i + 1], id });
      }
    });
    const joined = (x: number, z: number, id: number) => {
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (const e of ends.get(key(Math.floor(x / 4) + a, Math.floor(z / 4) + b)) ?? [])
            if (e.id !== id && Math.hypot(e.x - x, e.z - z) < 1.5) return true;
      return false;
    };
    this.pieces.forEach((pc, id) => {
      const n = pc.p.length;
      pc.wallA = !joined(pc.p[0], pc.p[1], id);
      pc.wallB = !joined(pc.p[n - 2], pc.p[n - 1], id);
      for (let i = 0; i < n - 2; i += 2) {
        const s: Seg = { ax: pc.p[i], az: pc.p[i + 1], bx: pc.p[i + 2], bz: pc.p[i + 3], d: pc.d, b: pc.b, tw: pc.tw, endA: i === 0 && pc.wallA, endB: i === n - 4 && pc.wallB };
        this.insert(this.segs, s, pc.tw);
      }
    });
  }

  private insert<T extends { ax: number; az: number; bx: number; bz: number }>(grid: Map<number, T[]>, s: T, r: number) {
    for (let ix = Math.floor((Math.min(s.ax, s.bx) - r) / CELL); ix <= Math.floor((Math.max(s.ax, s.bx) + r) / CELL); ix++)
      for (let iz = Math.floor((Math.min(s.az, s.bz) - r) / CELL); iz <= Math.floor((Math.max(s.az, s.bz) + r) / CELL); iz++) {
        const k = key(ix, iz);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(s);
      }
  }

  nearRoad(x: number, z: number, extra = 0) {
    for (const s of this.roads.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? [])
      if (segDist(x, z, s.ax, s.az, s.bx, s.bz) < s.hw + extra) return true;
    return false;
  }

  /** Algum canal passa a menos de `margin` m (além da sua meia-largura) deste retângulo? */
  touches(minX: number, minZ: number, maxX: number, maxZ: number, margin = 0.5) {
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2, half = Math.hypot(maxX - minX, maxZ - minZ) / 2;
    for (let ix = Math.floor(minX / CELL); ix <= Math.floor(maxX / CELL); ix++)
      for (let iz = Math.floor(minZ / CELL); iz <= Math.floor(maxZ / CELL); iz++)
        for (const s of this.segs.get(key(ix, iz)) ?? []) {
          if (segDist(cx, cz, s.ax, s.az, s.bx, s.bz) > half + s.tw + margin) continue;
          // teste exato: distância do segmento ao retângulo (amostrado no segmento)
          const L = Math.hypot(s.bx - s.ax, s.bz - s.az), k = Math.max(1, Math.ceil(L / 0.5));
          for (let i = 0; i <= k; i++) {
            const x = s.ax + ((s.bx - s.ax) * i) / k, z = s.az + ((s.bz - s.az) * i) / k;
            const dx = Math.max(minX - x, 0, x - maxX), dz = Math.max(minZ - z, 0, z - maxZ);
            if (Math.hypot(dx, dz) < s.tw + margin) return true;
          }
        }
    return false;
  }

  /** Profundidade da escavação em (x, z): fundo plano de largura 2b, taludes até a largura 2tw no topo. */
  carve(x: number, z: number) {
    const list = this.segs.get(key(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return 0;
    let best = 0;
    for (const s of list) {
      const vx = s.bx - s.ax, vz = s.bz - s.az;
      const t = ((x - s.ax) * vx + (z - s.az) * vz) / (vx * vx + vz * vz || 1);
      if ((t < 0 && s.endA) || (t > 1 && s.endB)) continue; // atrás do muro de cabeceira
      const tc = Math.max(0, Math.min(1, t));
      const d = Math.hypot(s.ax + vx * tc - x, s.az + vz * tc - z);
      if (d >= s.tw) continue;
      const c = canalDepth(s, d);
      if (c > best) best = c;
    }
    if (best > 0 && this.nearRoad(x, z)) return 0; // rua passa por cima
    return best;
  }

  /** Máscara (1 = dentro do canal) para recortar o chão, gramados e calçadas no shader. */
  mask(extent: number) {
    if (!this.pieces.length) return null;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const pc of this.pieces)
      for (let i = 0; i < pc.p.length; i += 2) {
        minX = Math.min(minX, pc.p[i] - pc.tw - 2); maxX = Math.max(maxX, pc.p[i] + pc.tw + 2);
        minZ = Math.min(minZ, pc.p[i + 1] - pc.tw - 2); maxZ = Math.max(maxZ, pc.p[i + 1] + pc.tw + 2);
      }
    minX = Math.max(minX, -extent); minZ = Math.max(minZ, -extent);
    maxX = Math.min(maxX, extent); maxZ = Math.min(maxZ, extent);
    const ppm = Math.min(1, 4096 / Math.max(maxX - minX, maxZ - minZ)); // pixels por metro
    const W = Math.ceil((maxX - minX) * ppm), Hh = Math.ceil((maxZ - minZ) * ppm);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = Hh;
    const g = canvas.getContext('2d')!;
    g.strokeStyle = g.fillStyle = '#fff';
    g.lineJoin = 'round';
    g.lineCap = 'butt';
    for (const pc of this.pieces) {
      const r = (pc.tw + 0.2) * ppm;
      g.lineWidth = 2 * r;
      g.beginPath();
      for (let i = 0; i < pc.p.length; i += 2) g.lineTo((pc.p[i] - minX) * ppm, (pc.p[i + 1] - minZ) * ppm);
      g.stroke();
      const n = pc.p.length;
      for (const [on, x, z] of [[!pc.wallA, pc.p[0], pc.p[1]], [!pc.wallB, pc.p[n - 2], pc.p[n - 1]]] as const)
        if (on) { g.beginPath(); g.arc((x - minX) * ppm, (z - minZ) * ppm, r, 0, Math.PI * 2); g.fill(); }
    }
    const img = g.getImageData(0, 0, W, Hh).data;
    const data = new Uint8Array(W * Hh);
    for (let i = 0; i < data.length; i++) data[i] = img[i * 4 + 3];
    const tex = new THREE.DataTexture(data, W, Hh, THREE.RedFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return { tex, min: new THREE.Vector2(minX, minZ), size: new THREE.Vector2(W / ppm, Hh / ppm) };
  }
}

export type HoleMask = NonNullable<ReturnType<Channels['mask']>>;

/**
 * Recorta (discard) o material onde a máscara vale 1. Preserva um onBeforeCompile anterior.
 * `id` diferencia os nomes no shader para empilhar mais de uma máscara no mesmo material.
 */
export function useHoleMask(m: THREE.Material, mask: HoleMask | null, id = '') {
  if (!mask) return;
  const prev = m.onBeforeCompile;
  const V = `vHoleXZ${id}`, T = `uHole${id}`, MN = `uHoleMin${id}`, SZ = `uHoleSize${id}`, UV = `holeUv${id}`;
  m.onBeforeCompile = (s, r) => {
    prev.call(m, s, r);
    s.uniforms[T] = { value: mask.tex };
    s.uniforms[MN] = { value: mask.min };
    s.uniforms[SZ] = { value: mask.size };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
varying vec2 ${V};`)
      .replace('#include <project_vertex>', `#include <project_vertex>
${V} = (modelMatrix * vec4(transformed, 1.0)).xz;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec2 ${V};
uniform sampler2D ${T};
uniform vec2 ${MN};
uniform vec2 ${SZ};`)
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        vec2 ${UV} = (${V} - ${MN}) / ${SZ};
        if (${UV}.x > 0.0 && ${UV}.y > 0.0 && ${UV}.x < 1.0 && ${UV}.y < 1.0 && texture2D(${T}, ${UV}).r > 0.5) discard;`,
      );
  };
  const prevKey = m.customProgramCacheKey.call(m);
  m.customProgramCacheKey = () => `hole${id}:` + prevKey;
}
