import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import type { Channels } from './channels';

/** Trecho de chão rebaixado (ex.: praça abaixo do nível da rua). */
export interface Pit {
  /** quanto rebaixar em (x, z), dado o relevo original ali */
  carve(x: number, z: number, raw: number): number;
  /** o retângulo encosta no trecho rebaixado? (a física do chão é refinada ali) */
  touches(minX: number, minZ: number, maxX: number, maxZ: number): boolean;
}

/**
 * Relevo real (grade de alturas gerada pelo pipeline a partir do Copernicus DEM).
 * heightAt() interpola exatamente como a malha do chão é triangulada, para que ruas,
 * calçadas e prédios "assentados" no terreno não flutuem nem afundem.
 */
export class Terrain {
  private readonly step: number;
  private readonly n: number;
  private readonly origin: number;
  private readonly h: Float32Array; // h[j * n + i] em metros, i = x, j = z
  readonly flat: boolean;
  /** altitude real (m acima do nível do mar) correspondente a y = 0 */
  readonly base: number;
  private pit: Pit | null = null;

  constructor(map: MapData, private readonly channels?: Channels) {
    const t = map.terrain;
    this.flat = !t;
    this.step = t?.step ?? 1e6;
    this.n = t?.size ?? 2;
    this.origin = t?.origin ?? -1e6;
    this.base = t?.base ?? 0;
    this.h = t ? Float32Array.from(t.h, (v) => v / 10) : new Float32Array(4);
  }

  private at(i: number, j: number) {
    return this.h[j * this.n + i];
  }

  /** Altura do chão em (x, z), incluindo a escavação dos canais. */
  heightAt(x: number, z: number) {
    return this.baseAt(x, z) - (this.channels?.carve(x, z) ?? 0);
  }

  /** Rebaixa o chão num trecho (a malha visual do relevo continua a original; quem rebaixa desenha o piso). */
  setPit(p: Pit) {
    this.pit = p;
  }

  /** Altura do relevo sem os canais (com os trechos rebaixados). */
  baseAt(x: number, z: number) {
    const r = this.rawAt(x, z);
    return this.pit ? r - this.pit.carve(x, z, r) : r;
  }

  /** Relevo original. Cada célula é dividida pela diagonal (i+1, j)–(i, j+1). */
  rawAt(x: number, z: number) {
    if (this.flat) return 0;
    const fx = (x - this.origin) / this.step, fz = (z - this.origin) / this.step;
    const i = Math.max(0, Math.min(this.n - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(this.n - 2, Math.floor(fz)));
    const u = Math.max(0, Math.min(1, fx - i)), v = Math.max(0, Math.min(1, fz - j));
    const a = this.at(i, j), b = this.at(i + 1, j), c = this.at(i, j + 1), d = this.at(i + 1, j + 1);
    return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  }

  /** Malha do chão (uv em metros, para as texturas de detalhe). */
  geometry() {
    const n = this.flat ? 2 : this.n;
    const step = this.flat ? 6000 : this.step;
    const origin = this.flat ? -3000 : this.origin;
    const pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = origin + i * step, z = origin + j * step;
        pos.set([x, this.flat ? 0 : this.at(i, j), z], k * 3);
        uv.set([x, z], k * 2);
      }
    const idx: number[] = [];
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
        idx.push(a, c, b, b, c, d); // mesma diagonal b–c de heightAt(), normais para cima
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  /** Colisor do chão para a física. */
  collider(): RAPIER.ColliderDesc {
    if (this.flat) return RAPIER.ColliderDesc.cuboid(3000, 1, 3000).setTranslation(0, -1, 0);
    if (this.channels?.pieces.length || this.pit) return this.trimesh(); // (só com relevo; plano usa o cuboide acima)
    // o heightfield do Rapier é centrado na origem e indexado como heights[j + i * n] (z varia mais rápido)
    const n = this.n;
    const heights = new Float32Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) heights[j + i * n] = this.at(i, j);
    const size = (n - 1) * this.step;
    const center = this.origin + size / 2;
    return RAPIER.ColliderDesc.heightfield(n - 1, n - 1, heights, { x: size, y: 1, z: size }).setTranslation(center, 0, center);
  }

  /**
   * Com canais o heightfield não serve (não tem buracos finos): vira trimesh com a mesma grade de 20 m
   * e, nas células por onde passa um canal, uma grade de 1 m já escavada.
   */
  private trimesh(): RAPIER.ColliderDesc {
    const n = this.n, step = this.step, o = this.origin;
    const v: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v.push(o + i * step, this.at(i, j), o + j * step);
    // célula de 20 m tocada pelo canal -> blocos de 5 m; bloco tocado -> grade de 1 m escavada.
    // Todas as subdivisões usam a mesma diagonal da célula, então as bordas casam sem frestas.
    const grid = (x0: number, z0: number, size: number, sub: number, carve: boolean) => {
      const base = v.length / 3;
      for (let q = 0; q <= sub; q++)
        for (let p = 0; p <= sub; p++) {
          const x = x0 + (p * size) / sub, z = z0 + (q * size) / sub;
          v.push(x, carve ? this.heightAt(x, z) : this.baseAt(x, z), z);
        }
      for (let q = 0; q < sub; q++)
        for (let p = 0; p < sub; p++) {
          const a = base + q * (sub + 1) + p, b = a + 1, c = a + sub + 1, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
    };
    let fineBlocks = 0;
    const touches = (a: number, b: number, c: number, d: number) => !!this.channels?.touches(a, b, c, d) || !!this.pit?.touches(a, b, c, d);
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const x0 = o + i * step, z0 = o + j * step;
        if (!touches(x0, z0, x0 + step, z0 + step)) {
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          idx.push(a, c, b, b, c, d);
          continue;
        }
        const B = step / 4;
        for (let q = 0; q < 4; q++)
          for (let p = 0; p < 4; p++) {
            const bx = x0 + p * B, bz = z0 + q * B;
            const fine = touches(bx, bz, bx + B, bz + B);
            if (fine) fineBlocks++;
            grid(bx, bz, B, fine ? Math.round(B) : 1, fine);
          }
      }
    console.info(`Física do chão: trimesh com ${idx.length / 3} triângulos (${fineBlocks} blocos de 5 m refinados nos canais).`);
    return RAPIER.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(idx));
  }
}
