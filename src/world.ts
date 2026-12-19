import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData, Place, Road } from './mapTypes';
import { useDetailMap, type DetailTex, type Textures } from './textures';
import { Terrain } from './terrain';
import { Places } from './places';
import { Channels, canalSection, useHoleMask, type HoleMask, type Piece } from './channels';
import { Praca } from './praca';
import { landmarkDecor, landmarkStyles, hipRoofTris } from './landmarks';
import { NoveJulho } from './noveJulho';
import { Cemiterio } from './cemiterio';
import { Escola } from './escola';
import { Matriz } from './matriz';
import { Nac } from './nac';
import { Esquina } from './esquina';
import { Terminal } from './terminal';
import { Prefeitura } from './prefeitura';
import { Clube, GeneralCar, Penasoft, Saikoo } from './lojas';
import { PoupeJa } from './poupeja';
import { CasaGrade } from './casaGrade';
import { BigMart } from './bigmart';
import { DistanceCuller } from './culling';

/** Altura do chão em (x, z). Definida em buildWorld a partir do relevo real. */
let H: (x: number, z: number) => number = () => 0;
/** Máscara dos canais (recorta chão, gramados e calçadas). */
let hole: HoleMask | null = null;
/** Ponto apoiado no chão, `off` metros acima dele. */
const G = (x: number, z: number, off: number): V3 => [x, H(x, z) + off, z];

type V3 = [number, number, number];
/** Atributo de fachada: u = metros ao longo da parede, v = altura, tipo do prédio (ver KIND_CODE). */
type FA = [number, number, number];
const NO_FACADE: FA = [-1, -1, 0];
const KIND_CODE: Record<string, number> = { house: 0, commercial: 1, industrial: 2 }; // demais = 3

/**
 * Acumula triângulos não indexados (normais "flat") com cor por vértice.
 * Malhas de prédio levam o atributo `facade`; malhas planas recebem uv em metros (x, z) para as texturas.
 */
class MeshBuilder {
  pos: number[] = [];
  col: number[] = [];
  fac: number[] = [];
  constructor(private facade = false) {}

  tri(a: V3, b: V3, c: V3, color: THREE.Color, fa = NO_FACADE, fb = NO_FACADE, fc = NO_FACADE) {
    this.pos.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) this.col.push(color.r, color.g, color.b);
    if (this.facade) this.fac.push(...fa, ...fb, ...fc);
  }

  /** Triângulo com a face virada para cima (+y). */
  triUp(a: V3, b: V3, c: V3, color: THREE.Color) {
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) this.tri(a, c, b, color);
    else this.tri(a, b, c, color);
  }

  /** Triângulo com a face virada para longe do ponto `ref`. */
  triAway(a: V3, b: V3, c: V3, ref: V3, color: THREE.Color) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const m = [(a[0] + b[0] + c[0]) / 3 - ref[0], (a[1] + b[1] + c[1]) / 3 - ref[1], (a[2] + b[2] + c[2]) / 3 - ref[2]];
    if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0) this.tri(a, c, b, color);
    else this.tri(a, b, c, color);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.facade) g.setAttribute('facade', new THREE.Float32BufferAttribute(this.fac, 3));
    else {
      const uv = new Float32Array((this.pos.length / 3) * 2);
      for (let i = 0, j = 0; i < this.pos.length; i += 3, j += 2) { uv[j] = this.pos[i]; uv[j + 1] = this.pos[i + 2]; }
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

/** Divide a geometria em blocos de CHUNK metros para o frustum culling descartar o que está fora da tela. */
const CHUNK = 250;
/** Prédios e árvores em blocos menores: assim o corte por distância (DistanceCuller) descarta mais. */
const NEAR_CHUNK = 200;
class Chunked {
  chunks = new Map<string, MeshBuilder>();
  constructor(private facade = false, private size = CHUNK) {}
  at(x: number, z: number) {
    const k = `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
    let b = this.chunks.get(k);
    if (!b) this.chunks.set(k, (b = new MeshBuilder(this.facade)));
    return b;
  }
  /*
   * Como MeshBuilder, mas cada triângulo vai para o bloco do seu centro. Uma rua longa fica repartida
   * pelos blocos por onde passa (antes ela inteira ia para o bloco do seu início e o bloco ficava com
   * quilômetros de raio, sem nunca sair da tela).
   */
  private of(a: V3, b: V3, c: V3) { return this.at((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3); }
  tri(a: V3, b: V3, c: V3, color: THREE.Color, fa = NO_FACADE, fb = NO_FACADE, fc = NO_FACADE) { this.of(a, b, c).tri(a, b, c, color, fa, fb, fc); }
  triUp(a: V3, b: V3, c: V3, color: THREE.Color) { this.of(a, b, c).triUp(a, b, c, color); }
  triAway(a: V3, b: V3, c: V3, ref: V3, color: THREE.Color) { this.of(a, b, c).triAway(a, b, c, ref, color); }
}
/** Destino de triângulos: um MeshBuilder ou um Chunked (que reparte por bloco). */
type Tris = Pick<MeshBuilder, 'tri' | 'triUp' | 'triAway'>;

// hash determinístico 0..1 a partir de um inteiro
const hash = (i: number) => {
  let x = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};
const pick = <T,>(arr: T[], i: number) => arr[Math.floor(hash(i) * arr.length) % arr.length];
const C = (hex: string) => new THREE.Color(hex);

const WALLS = {
  house: ['#efe3c8', '#f2dc9a', '#e8b9a0', '#b9d3de', '#c9dcb3', '#f2f0ea', '#e9c4c9', '#d9b779', '#f0cfa0'].map(C),
  commercial: ['#f2f0ea', '#d8d4cc', '#e9d9b8', '#c7d7e0', '#e7c39b', '#f3e7a3'].map(C),
  industrial: ['#b8b8b2', '#c9c5b9', '#a9aeb0'].map(C),
  church: ['#f4efe2'].map(C),
  public: ['#e6dcc3', '#d9e2e6'].map(C),
  apartments: ['#e4dfd4', '#cfd6d9', '#ead8c0'].map(C),
};
const ROOFS = {
  house: ['#a5502f', '#b4613b', '#8f4a2e', '#9c5a3c', '#8d8f8c'].map(C),
  commercial: ['#9a9a96', '#a8a49a'].map(C),
  industrial: ['#8e9aa3', '#9ea5a8'].map(C),
  church: ['#7e3b28'].map(C),
  public: ['#a0a09a'].map(C),
  apartments: ['#9a9a96'].map(C),
};

const ROAD_COLOR: Record<string, string> = {
  primary: '#4a4b4e', secondary: '#4f5053', tertiary: '#55565a', residential: '#5a5b5e',
  track: '#8a6a4a', service: '#626366', footway: '#b9b2a6', cycleway: '#7a4a48', path: '#a08a6a',
};
const AREA_COLOR: Record<string, string> = {
  park: '#6f9a4a', grass: '#7fa457', water: '#3f6f8f', forest: '#4f7a3a', pitch: '#5f9a48', scrub: '#869a55', farm: '#a3a064',
};
/** ordem de pintura do asfalto: maior por cima nos cruzamentos */
const ROAD_RANK: Record<string, number> = {
  footway: 0, path: 0, pedestrian: 0, steps: 0, track: 1, service: 2, residential: 3, living_street: 3, unclassified: 3, tertiary: 4, secondary: 5, primary: 6,
};
const SIDEWALK_TYPES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified']);
const SIDEWALK = 2.2;

/**
 * Material dos prédios. Tudo é desenhado no shader, sem texturas:
 * - paredes: reboco com variação, janelas com moldura/peitoril, porta nas casas, vitrine e letreiro
 *   no térreo das lojas, chapa ondulada nos galpões, rodapé e oclusão na base;
 * - telhados inclinados: fileiras de telha cerâmica alinhadas à cumeeira;
 * - lajes: concreto manchado.
 * O desenho some suavemente com a distância (fwidth) para não serrilhar.
 */
function facadeMaterial(tex: Textures) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    // texturas de detalhe (reboco, telha, laje, chapa) e suas médias/escala
    for (const [name, d] of [['Wall', tex.wall], ['Roof', tex.roof], ['Slab', tex.slab], ['Metal', tex.metal]] as const) {
      s.uniforms[`t${name}`] = { value: d.map };
      s.uniforms[`u${name}Avg`] = { value: d.avg };
      s.uniforms[`u${name}M`] = { value: d.meters };
    }
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 facade;\nvarying vec3 vFacade;\nvarying vec3 vWPos;\nvarying vec3 vWNrm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFacade = facade;\nvWPos = position;\nvWNrm = normal;');
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFacade;
        varying vec3 vWPos;
        varying vec3 vWNrm;
        uniform sampler2D tWall, tRoof, tSlab, tMetal;
        uniform vec3 uWallAvg, uRoofAvg, uSlabAvg, uMetalAvg;
        uniform float uWallM, uRoofM, uSlabM, uMetalM;
        float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        // 1 dentro do retângulo [a,b], com borda de largura e
        float box(vec2 p, vec2 a, vec2 b) { return step(a.x, p.x) * step(p.x, b.x) * step(a.y, p.y) * step(p.y, b.y); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 base = diffuseColor.rgb;
        // amostra as texturas antes dos ifs (derivadas/mipmaps ficam corretas em controle de fluxo uniforme)
        vec3 nrm = normalize(vWNrm);
        float sinSlope = sqrt(max(0.05, 1.0 - nrm.y * nrm.y));
        vec2 ridgeDir = normalize(vec2(-nrm.z, nrm.x) + vec2(1e-4, 0.0));
        vec2 roofUv = vec2(dot(vWPos.xz, ridgeDir), -vWPos.y / sinSlope) / uRoofM; // v desce pela água do telhado
        vec3 dWall = clamp(texture2D(tWall, vFacade.xy / uWallM).rgb / uWallAvg, 0.0, 2.5);
        vec3 dMetal = clamp(texture2D(tMetal, vFacade.xy / uMetalM).rgb / uMetalAvg, 0.0, 2.5);
        vec3 dSlab = clamp(texture2D(tSlab, vWPos.xz / uSlabM).rgb / uSlabAvg, 0.0, 2.5);
        vec3 dRoof = clamp(texture2D(tRoof, roofUv).rgb / uRoofAvg, 0.0, 2.5);
        if (vFacade.x >= 0.0) {
          float u = vFacade.x, v = vFacade.y;
          int kind = int(vFacade.z + 0.5);
          float aa = clamp(1.0 - max(fwidth(u), fwidth(v)) * 2.5, 0.0, 1.0);
          vec3 wall = base * mix(vec3(1.0), dWall, 0.8);
          vec3 col = wall;
          vec3 glass = mix(vec3(0.08, 0.11, 0.16), vec3(0.38, 0.47, 0.56), clamp(fract(v / 3.0) * 1.1 - 0.2, 0.0, 1.0));
          vec3 frame = vec3(0.9, 0.9, 0.88);
          if (kind == 4) {
            // liso (capelas do cemitério): só o reboco
          } else if (kind == 2) {
            // galpão: chapa ondulada + faixa de janelas altas
            col = base * dMetal;
            float fx = mod(u, 4.0);
            if (v > 4.2 && v < 4.9 && fx > 0.4 && fx < 3.6) col = glass * 0.8;
          } else if (kind == 1 && v < 3.2) {
            // loja: vitrine + porta de enrolar + letreiro colorido
            float bay = floor(u / 4.6), fx = mod(u, 4.6);
            vec3 sign = vec3(h21(vec2(bay, 1.0)), h21(vec2(bay, 2.0)), h21(vec2(bay, 3.0))) * 0.7 + 0.15;
            if (v > 2.55 && v < 3.05 && fx > 0.2 && fx < 4.4) col = sign;
            else if (fx > 0.3 && fx < 4.3 && v > 0.3 && v < 2.45) {
              col = h21(vec2(bay, 7.0)) < 0.3 ? vec3(0.55, 0.56, 0.58) * (0.85 + 0.15 * step(0.5, fract(v * 6.0))) : glass;
              if (fx < 0.38 || fx > 4.22 || v > 2.38 || abs(fx - 2.3) < 0.04) col = frame * 0.8;
            }
          } else {
            float fy = mod(v, 3.0), fx = mod(u, 3.4);
            vec2 p = vec2(fx, fy);
            if (box(p, vec2(1.0, 0.95), vec2(2.4, 2.15)) > 0.5) {
              col = glass;
              if (fx < 1.07 || fx > 2.33 || fy < 1.02 || fy > 2.08 || abs(fx - 1.7) < 0.035) col = frame;
            } else if (box(p, vec2(0.92, 0.84), vec2(2.48, 0.95)) > 0.5) {
              col = wall * 0.72; // peitoril
            }
            // porta de madeira no térreo das casas
            float dx = mod(u + 2.0, 11.0);
            if (kind == 0 && v < 2.1 && dx > 0.2 && dx < 1.1) col = vec3(0.36, 0.23, 0.14) * (0.9 + 0.1 * step(0.5, fract(dx * 3.0)));
          }
          col = mix(wall, col, aa);
          if (v < 0.3) col *= 0.68; // rodapé
          col *= 0.82 + 0.18 * smoothstep(0.0, 1.5, v); // oclusão perto do chão
          diffuseColor.rgb = col;
        } else if (vWNrm.y > 0.97) {
          // laje de concreto
          diffuseColor.rgb = base * dSlab;
        } else if (vWNrm.y > 0.2) {
          // telhado de telha colonial, com as fileiras descendo pela água
          diffuseColor.rgb = base * dRoof;
        }`,
      );
  };
  return m;
}

export interface WorldInfo {
  spawn: { pos: THREE.Vector3; yaw: number };
  streetAt(x: number, z: number): string;
  heightAt(x: number, z: number): number;
  terrain: Terrain;
  places: Places;
  /** Esconde casas, árvores e marcos longe da câmera (chamar update a cada quadro). */
  culler: DistanceCuller;
  /** handle do colisor do chão (malha do relevo) */
  ground: number;
}

export function buildWorld(map: MapData, scene: THREE.Scene, physics: RAPIER.World, tex: Textures): WorldInfo {
  // ---------- chão com relevo real ----------
  const channels = new Channels(map);
  const terrain = new Terrain(map, channels);
  // Praça Carlos Sampaio Filho: piso abaixo da Av. Eduardo de Castilho (muda a altura do chão ali)
  const praca = Praca.find(map, (x, z) => terrain.rawAt(x, z));
  if (praca) terrain.setPit(praca);
  const noveJulho = NoveJulho.find(map); // Praça 9 de Julho e a biblioteca
  const cemiterio = Cemiterio.find(map); // Cemitério Santa Cruz
  const escola = Escola.find(map); // muro da E. E. Carlos Sampaio Filho (quarteirão inteiro)
  // prédios feitos à mão a partir das fotos de exemplos/
  const marcos = [Matriz.find(map), Nac.find(map), Esquina.find(map), Terminal.find(map), Prefeitura.find(map), Clube.find(map), GeneralCar.find(map), Penasoft.find(map), Saikoo.find(map), PoupeJa.find(map), CasaGrade.find(map), BigMart.find(map)].filter((m) => m !== null);
  // ruas, calçadas, prédios etc. assentam no relevo sem os canais; a física e o carro usam heightAt (com canais)
  H = (x, z) => terrain.baseAt(x, z);
  hole = channels.mask(map.radius + 600);
  const groundMat = new THREE.MeshLambertMaterial({ color: '#ffffff', map: tex.grass.map });
  tex.grass.map.repeat.setScalar(1 / tex.grass.meters); // uv do chão em metros
  useDetailMap(groundMat, tex.grass.avg);
  useAreaMap(groundMat, map, map.radius + 600);
  useHoleMask(groundMat, hole);
  if (praca) useHoleMask(groundMat, praca.mask(), 'P'); // o piso da praça é desenhado à parte
  const ground = new THREE.Mesh(terrain.geometry(), groundMat);
  ground.matrixAutoUpdate = false;
  ground.receiveShadow = true;
  scene.add(ground);
  const groundCollider = physics.createCollider(terrain.collider().setFriction(1));

  // (áreas — praças, matas, água — são pintadas na textura do chão: ver useAreaMap)

  // ---------- ruas, calçadas, meio-fio, faixas, córregos ----------
  const sidewalkC = new Chunked();
  const curbC = new Chunked();
  const roadC = new Chunked();
  const markC = new Chunked();
  const waterC = new Chunked();
  const swColor = C('#c9c2b4');
  const curbColor = C('#dcdad4');
  const yellow = C('#e3b631');
  const white = C('#e8e8e2');
  // ruas de carro numa grade, para saber se um caminho (calçadão, trilha) passa por cima do asfalto
  const PATHS = new Set(['footway', 'path', 'pedestrian', 'steps']);
  const carGrid = new Map<string, [number, number, number, number, number][]>();
  for (const r of map.roads) {
    if (PATHS.has(r.t) || r.t === 'cycleway') continue;
    for (let i = 0; i + 3 < r.p.length; i += 2) {
      const seg: [number, number, number, number, number] = [r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], r.w / 2];
      const x0 = Math.floor(Math.min(seg[0], seg[2]) / 40), x1 = Math.floor(Math.max(seg[0], seg[2]) / 40);
      const z0 = Math.floor(Math.min(seg[1], seg[3]) / 40), z1 = Math.floor(Math.max(seg[1], seg[3]) / 40);
      for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
        const k = `${gx},${gz}`;
        if (!carGrid.has(k)) carGrid.set(k, []);
        carGrid.get(k)!.push(seg);
      }
    }
  }
  const onAsphalt = (x: number, z: number, m: number) => {
    for (const [ax, az, bx, bz, hw] of carGrid.get(`${Math.floor(x / 40)},${Math.floor(z / 40)}`) ?? []) {
      const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) < hw + m) return true;
    }
    return false;
  };
  /** pedaços do caminho fora do asfalto (amostrados a cada ~1 m) */
  const offAsphalt = (p: number[], m: number) => {
    const runs: number[][] = [];
    let cur: number[] = [];
    for (let i = 0; i + 3 < p.length; i += 2) {
      const L = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]), k = Math.max(1, Math.ceil(L));
      for (let j = i === 0 ? 0 : 1; j <= k; j++) {
        const x = p[i] + ((p[i + 2] - p[i]) * j) / k, z = p[i + 1] + ((p[i + 3] - p[i + 1]) * j) / k;
        if (onAsphalt(x, z, m)) { if (cur.length >= 4) runs.push(cur); cur = []; }
        else cur.push(x, z);
      }
    }
    if (cur.length >= 4) runs.push(cur);
    return runs;
  };
  // as faixas de uma camada são pintadas em ordem (sem disputar profundidade entre si):
  // nas esquinas, a rua mais importante fica por cima e o cruzamento não pisca
  const roadsByRank = [...map.roads].sort((a, b) => (ROAD_RANK[a.t] ?? 3) - (ROAD_RANK[b.t] ?? 3));
  for (const r of roadsByRank) {
    const col = C(ROAD_COLOR[r.t] ?? '#55565a');
    if (r.t === 'cycleway') {
      // ciclovia: faixa vermelha pintada um pouco acima do asfalto (quando corre junto da rua não pisca com ele)
      ribbon(markC, r.p, r.w / 2, 0.1, col, true);
      continue;
    }
    if (PATHS.has(r.t)) {
      // calçadão/trilha: some onde passa por cima do asfalto
      for (const run of offAsphalt(r.p, r.w / 2 - 0.3)) ribbon(roadC, run, r.w / 2, 0.08, col, true);
      continue;
    }
    if (SIDEWALK_TYPES.has(r.t)) {
      // só as faixas laterais (o meio fica embaixo da rua); meio-fio e calçada lado a lado, sem sobrepor
      ribbon(sidewalkC, r.p, r.w / 2 + SIDEWALK, 0.05, swColor, true, r.w / 2 + 0.25);
      ribbon(curbC, r.p, r.w / 2 + 0.25, 0.06, curbColor, true, r.w / 2 - 0.15);
    }
    ribbon(roadC, r.p, r.w / 2, 0.08, col, true);
    if (r.w >= 7 && r.t !== 'track') dashes(markC, r.p, 0.11, r.oneway ? white : yellow);
  }
  // canais (Córrego Maria Chica etc.): taludes, fundo, fio de água e muros de cabeceira nos bueiros
  const canalC = new Chunked();
  const canalGrassC = new Chunked();
  for (const pc of channels.pieces)
    for (const g of canal(canalC, canalGrassC, waterC, pc)) {
      const yaw = Math.atan2(g.ux, g.uz);
      physics.createCollider(RAPIER.ColliderDesc.cuboid(0.12, g.h / 2, g.len / 2).setTranslation(g.x, g.y + g.h / 2, g.z)
        .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }));
    }
  const slab = { ...tex.slab, map: tex.slab.map.clone() };
  addFlat(scene, canalC, 0, slab, undefined, false);
  const bankGrass = { ...tex.grass, map: tex.grass.map.clone() };
  addFlat(scene, canalGrassC, 0, bankGrass, undefined, false);
  addFlat(scene, waterC, 2, undefined, undefined, false);
  // calçada, meio-fio e asfalto não gravam profundidade: cada camada pinta por cima da anterior
  // (só o chão e o que está na frente escondem), então faixas sobrepostas não piscam
  addFlat(scene, sidewalkC, 3, tex.sidewalk, tex.sidewalkNormal, true, false);
  addFlat(scene, curbC, 4, tex.sidewalk, tex.sidewalkNormal, true, false);
  addFlat(scene, roadC, 5, tex.asphalt, tex.asphaltNormal, false, false);
  addFlat(scene, markC, 6);
  // daqui em diante (postes, prédios, placas, marcos, árvores) tudo vai para o corte por distância
  const firstNear = scene.children.length;
  streetLights(map, scene, physics);

  // ---------- prédios ----------
  const styles = landmarkStyles(map);
  cemiterio?.styles(styles);
  escola?.styles(map, styles);
  praca?.styles(map, styles);
  for (const m of marcos) m.styles(map, styles);
  const bC = new Chunked(true, NEAR_CHUNK);
  const colV: number[] = [];
  const colI: number[] = [];
  // casas que invadem a calçada diminuem até ficarem fora dela (ver fitHouse)
  const walkBands = new SidewalkBands(map.roads);
  const houseRings = new Map<number, [number, number][] | null>();
  map.buildings.forEach((b, idx) => {
    if (b.k !== 'house' || styles.has(idx)) return;
    const ring: [number, number][] = [];
    for (let i = 0; i < b.p.length; i += 2) ring.push([b.p[i], b.p[i + 1]]);
    if (walkBands.clear(ring)) return;
    houseRings.set(idx, fitHouse(ring, walkBands));
  });
  map.buildings.forEach((b, idx) => {
    let ring: [number, number][] = [];
    for (let i = 0; i < b.p.length; i += 2) ring.push([b.p[i], b.p[i + 1]]);
    const st = styles.get(idx);
    if (st?.skip) return;
    if (houseRings.has(idx)) {
      const r = houseRings.get(idx);
      if (!r) return; // nem pequena sai da calçada/rua: não desenha
      ring = r;
    }
    const wall = st?.wall ? C(st.wall) : pick(WALLS[b.k], idx * 7 + 1);
    const roof = st?.roof ? C(st.roof) : pick(ROOFS[b.k], idx * 13 + 5);
    const kc = st?.kind ?? KIND_CODE[b.k] ?? 3;
    // em terreno inclinado: base enterrada abaixo do ponto mais baixo, altura contada do ponto mais alto
    let gmin = Infinity, gmax = -Infinity;
    for (const [x, z] of ring) { const g = H(x, z); gmin = Math.min(gmin, g); gmax = Math.max(gmax, g); }
    // encostado no piso rebaixado da praça: as paredes descem até ele
    if (praca?.touchesRing(ring)) gmin = Math.min(gmin, praca.floor);
    const y0 = gmin - 0.5;
    const h = gmax + (st?.h ?? b.h); // topo das paredes
    const bB = bC.at(ring[0][0], ring[0][1]);

    // paredes (anel horário => normais para fora) + colisor
    let u = 0;
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[(i + 1) % ring.length];
      const len = Math.hypot(bx - ax, bz - az);
      const A0: V3 = [ax, y0, az], B0: V3 = [bx, y0, bz], A1: V3 = [ax, h, az], B1: V3 = [bx, h, bz];
      // v da fachada = altura acima do ponto mais baixo do chão (janelas por andar a partir dali)
      const v0 = y0 - gmin, v1 = h - gmin;
      bB.tri(A0, B0, B1, wall, [u, v0, kc], [u + len, v0, kc], [u + len, v1, kc]);
      bB.tri(A0, B1, A1, wall, [u, v0, kc], [u + len, v1, kc], [u, v1, kc]);
      u += len;
      const base = colV.length / 3;
      colV.push(ax, y0, az, bx, y0, bz, bx, h, bz, ax, h, az);
      colI.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }

    // telhado: duas águas para casas retangulares, laje plana para o resto
    if (st?.hip) {
      for (const [a, b2, c] of hipRoofTris(ring, h, st.hip)) bB.triAway(a, b2, c, [ring[0][0], h - 100, ring[0][1]], roof);
    } else if (b.k === 'house' && ring.length === 4 && !st?.flat) {
      gableRoof(bB, ring, h, y0, 1.1 + hash(idx) * 0.9, roof, wall);
    } else {
      const v2 = ring.map(([x, z]) => new THREE.Vector2(x, z));
      for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(v2, []))
        bB.triUp([v2[i].x, h, v2[i].y], [v2[j].x, h, v2[j].y], [v2[k].x, h, v2[k].y], roof);
    }
  });
  const facadeMat = facadeMaterial(tex);
  for (const b of bC.chunks.values()) {
    const mesh = new THREE.Mesh(b.geometry(), facadeMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  physics.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(colV), new Uint32Array(colI)).setFriction(0.4));

  // ---------- comércios, serviços e seus modelos ----------
  // placas de prédios que não são desenhados saem junto
  const places = new Places({ ...map, places: map.places
    ?.filter((p) => !cemiterio?.hidesPlace(p.b) && !marcos.some((m) => m instanceof Saikoo && m.hides(p)) && !(p.b >= 0 && styles.get(p.b)?.skip) && houseRings.get(p.b) !== null)
    .map((p) => (houseRings.get(p.b) ? placeOnRing(p, houseRings.get(p.b)!) : p)) }, scene, physics, H);
  praca?.build(map, scene, physics, tex);
  landmarkDecor(map, scene, H);
  noveJulho?.build(map, scene, physics, tex, H);
  cemiterio?.build(scene, physics, tex, H);
  escola?.build(scene, physics, H);
  for (const m of marcos) m.build(scene, physics, H);

  // ---------- árvores (instancing) ----------
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.24, 2.6, 5, 1, true).translate(0, 1.3, 0);
  const crownGeo = new THREE.IcosahedronGeometry(1.8, 0).translate(0, 3.6, 0);
  const trunkMat = new THREE.MeshLambertMaterial({ color: '#6b4a32' });
  const crownMat = new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true });
  const greens = ['#3f6b2f', '#4a7a34', '#557f3a', '#3a5f2c', '#62873f'].map(C);
  // árvores no canteiro dos canais revestidos (a Maria Chica é arborizada dos dois lados do córrego)
  {
    const extra: number[] = [];
    let seq = 0;
    for (const pc of channels.pieces) {
      if (pc.d < 2) continue;
      let acc = 4;
      for (let i = 0; i < pc.p.length - 2; i += 2) {
        const ax = pc.p[i], az = pc.p[i + 1], bx = pc.p[i + 2], bz = pc.p[i + 3];
        const L = Math.hypot(bx - ax, bz - az) || 1;
        acc += L;
        if (acc < 9) continue;
        acc = 0;
        const side = seq++ % 2 ? 1 : -1, off = (pc.tw - 0.35) * side;
        const j = (hash(seq) - 0.5) * 3; // sorteio só ao longo do canal, para não cair no talude
        const x = bx + (-(bz - az) / L) * off + ((bx - ax) / L) * j, z = bz + ((bx - ax) / L) * off + ((bz - az) / L) * j;
        if (channels.nearRoad(x, z, 1) || hash(seq + 31) < 0.2) continue; // fora da pista e do meio-fio
        extra.push(x, z);
      }
    }
    if (extra.length) map.trees = [...map.trees, ...extra];
  }
  const treeChunks = new Map<string, number[]>();
  for (let i = 0; i < map.trees.length / 2; i++) {
    if (praca?.blocksTree(map.trees[i * 2], map.trees[i * 2 + 1]) || noveJulho?.blocksTree(map.trees[i * 2], map.trees[i * 2 + 1]) || escola?.blocksTree(map.trees[i * 2], map.trees[i * 2 + 1]) || marcos.some((m) => m.blocksTree(map.trees[i * 2], map.trees[i * 2 + 1]))) continue;
    const k = `${Math.floor(map.trees[i * 2] / NEAR_CHUNK)},${Math.floor(map.trees[i * 2 + 1] / NEAR_CHUNK)}`;
    if (!treeChunks.has(k)) treeChunks.set(k, []);
    treeChunks.get(k)!.push(i);
  }
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (const ids of treeChunks.values()) {
    const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, ids.length);
    const crown = new THREE.InstancedMesh(crownGeo, crownMat, ids.length);
    ids.forEach((i, n) => {
      const x = map.trees[i * 2], z = map.trees[i * 2 + 1];
      const s = 0.75 + hash(i) * 0.7;
      q.setFromAxisAngle(up, hash(i + 99) * Math.PI * 2);
      const gy = H(x, z) - 0.1;
      m4.compose(new THREE.Vector3(x, gy, z), q, new THREE.Vector3(s, s, s));
      trunk.setMatrixAt(n, m4);
      crown.setMatrixAt(n, m4);
      crown.setColorAt(n, pick(greens, i));
      physics.createCollider(RAPIER.ColliderDesc.cylinder(1.3, 0.25 * s).setTranslation(x, gy + 1.3, z));
    });
    for (const m of [trunk, crown]) {
      m.castShadow = true;
      m.receiveShadow = true;
      m.computeBoundingSphere();
      scene.add(m);
    }
  }

  // casas, árvores e marcos entram em grupos por célula, desenhados depois do chão e do asfalto
  const culler = new DistanceCuller(scene);
  culler.adopt(firstNear);

  // ---------- consultas: nome da rua e ponto de partida ----------
  const grid = new SegGrid(40);
  for (const r of map.roads) grid.addRoad(r);

  // começa na Maria Chica, chegando na Prefeitura
  const prefeitura = marcos.find((m) => m instanceof Prefeitura);
  const spawn = prefeitura?.spawn(H) ?? spawnAtCrossing(map, SPAWN.road, SPAWN.crossing, SPAWN.before) ?? spawnNearCenter(map);
  return { spawn, streetAt: (x, z) => grid.nearestName(x, z, 14), heightAt: (x, z) => terrain.heightAt(x, z), terrain, places, culler, ground: groundCollider.handle };
}

/** Ponto de partida do jogo: na `road`, `before` metros antes do cruzamento com `crossing`, virado para a esquina. */
const SPAWN = { road: 'Avenida Eduardo de Castilho', crossing: 'Rua Doutor Mário Sabino', before: 15 };

function spawnAtCrossing(map: MapData, road: string, crossing: string, before: number) {
  const cross = map.roads.filter((r) => r.n === crossing);
  // acha o vértice da `road` que coincide com algum vértice da `crossing`
  for (const r of map.roads) {
    if (r.n !== road) continue;
    for (let i = 0; i < r.p.length; i += 2) {
      const x = r.p[i], z = r.p[i + 1];
      const hit = cross.some((c) => {
        for (let j = 0; j < c.p.length; j += 2) if (Math.hypot(c.p[j] - x, c.p[j + 1] - z) < 1) return true;
        return false;
      });
      if (!hit) continue;
      // anda `before` metros para trás pela polilinha (contra o sentido, se for mão única)
      const n = r.p.length / 2, k = i / 2;
      const dirs = r.oneway ? [-1] : [-1, 1];
      for (const step of dirs) {
        let left = before, cur = k;
        while (cur + step >= 0 && cur + step < n) {
          const ax = r.p[cur * 2], az = r.p[cur * 2 + 1];
          const bx = r.p[(cur + step) * 2], bz = r.p[(cur + step) * 2 + 1];
          const len = Math.hypot(bx - ax, bz - az);
          if (len >= left || cur + step === 0 || cur + step === n - 1) {
            const t = Math.min(1, left / (len || 1));
            const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
            // direção de marcha: do ponto em direção ao cruzamento
            const ux = (ax - bx) / (len || 1), uz = (az - bz) / (len || 1);
            const off = r.oneway ? 0 : r.w / 4; // faixa da direita
            return { pos: new THREE.Vector3(px - uz * off, H(px - uz * off, pz + ux * off) + 1.2, pz + ux * off), yaw: Math.atan2(-uz, ux) };
          }
          left -= len;
          cur += step;
        }
      }
    }
  }
  console.warn(`Cruzamento ${road} x ${crossing} não encontrado; usando o centro.`);
  return null;
}

/** Alternativa: avenida principal mais perto do centro do mapa. */
function spawnNearCenter(map: MapData) {
  let best: { d: number; x: number; z: number; yaw: number } | null = null;
  for (const r of map.roads) {
    if (!r.n || !['primary', 'secondary', 'tertiary'].includes(r.t)) continue;
    for (let i = 0; i < r.p.length - 2; i += 2) {
      const ax = r.p[i], az = r.p[i + 1], bx = r.p[i + 2], bz = r.p[i + 3];
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      const d = Math.hypot(mx, mz);
      if (Math.hypot(bx - ax, bz - az) > 20 && (!best || d < best.d)) {
        // offset para a faixa da direita (mão brasileira)
        const len = Math.hypot(bx - ax, bz - az);
        const ux = (bx - ax) / len, uz = (bz - az) / len;
        const off = r.oneway ? 0 : r.w / 4;
        best = { d, x: mx - uz * off, z: mz + ux * off, yaw: Math.atan2(-uz, ux) };
      }
    }
  }
  return best ? { pos: new THREE.Vector3(best.x, H(best.x, best.z) + 1.2, best.z), yaw: best.yaw } : { pos: new THREE.Vector3(0, H(0, 0) + 1.2, 0), yaw: 0 };
}

// ---------- geometria auxiliar ----------
function toV2(p: number[]) {
  const out: THREE.Vector2[] = [];
  for (let i = 0; i < p.length; i += 2) out.push(new THREE.Vector2(p[i], p[i + 1]));
  return out;
}

/** Postes de concreto com luminária. As posições vêm do pipeline, já fora das pistas, prédios e árvores. */
function streetLights(map: MapData, scene: THREE.Scene, physics: RAPIER.World) {
  const spots: { x: number; z: number; yaw: number }[] = [];
  for (let i = 0; i < (map.lights?.length ?? 0); i += 3) spots.push({ x: map.lights[i], z: map.lights[i + 1], yaw: map.lights[i + 2] });
  if (!spots.length) return;

  // poste cônico + braço apontando para a rua + luminária
  const poleGeo = new THREE.CylinderGeometry(0.08, 0.16, 8, 5, 1, true).translate(0, 4, 0);
  const armGeo = new THREE.BoxGeometry(0.08, 0.08, 1.6).translate(0, 7.6, -0.8);
  const lampGeo = new THREE.BoxGeometry(0.3, 0.12, 0.6).translate(0, 7.55, -1.65);
  const poleMat = new THREE.MeshLambertMaterial({ color: '#a9a8a2' });
  const armMat = new THREE.MeshLambertMaterial({ color: '#6d6f72' });
  const lampMat = new THREE.MeshLambertMaterial({ color: '#f2f0e0', emissive: '#4a4636' });
  const meshes = [new THREE.InstancedMesh(poleGeo, poleMat, spots.length), new THREE.InstancedMesh(armGeo, armMat, spots.length), new THREE.InstancedMesh(lampGeo, lampMat, spots.length)];
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const one = new THREE.Vector3(1, 1, 1);
  spots.forEach((s, i) => {
    // com +X local no sentido da via, o -Z local aponta para a esquerda, ou seja, para o centro da rua
    q.setFromAxisAngle(up, s.yaw);
    const gy = H(s.x, s.z) - 0.2;
    m4.compose(new THREE.Vector3(s.x, gy, s.z), q, one);
    for (const m of meshes) m.setMatrixAt(i, m4);
    physics.createCollider(RAPIER.ColliderDesc.cylinder(2, 0.16).setTranslation(s.x, gy + 2, s.z));
  });
  for (const m of meshes) {
    m.castShadow = true;
    m.computeBoundingSphere();
    scene.add(m);
  }
}

/** Camada plana (chão de praça, calçada, rua...). A uv da malha está em metros; a textura entra como detalhe. */
function addFlat(scene: THREE.Scene, c: Chunked, layer: number, detail?: DetailTex, normal?: THREE.Texture, cut = false, depthWrite = true) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, depthWrite, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer });
  if (detail) {
    mat.map = detail.map;
    detail.map.repeat.setScalar(1 / detail.meters);
    useDetailMap(mat, detail.avg);
    if (normal) {
      mat.normalMap = normal;
      normal.repeat.setScalar(1 / detail.meters);
      mat.normalScale.set(0.8, 0.8);
    }
  }
  if (cut) useHoleMask(mat, hole);
  for (const b of c.chunks.values()) {
    if (!b.pos.length) continue;
    const mesh = new THREE.Mesh(b.geometry(), mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = layer;
    mesh.matrixAutoUpdate = false; // estática: sem recalcular a matriz a cada quadro
    scene.add(mesh);
  }
}

const CANAL = {
  lip: C('#cfcac0'), concrete: C('#a29e94'), earth: C('#7b7150'), bottom: C('#5e5646'), water: C('#5b7a70'), pipe: C('#141414'),
  grass: C('#8f9a63'), rail: C('#ecebe6'), railRed: C('#b3322b'),
};
/** Trecho de mureta de proteção (para o colisor): centro, direção, comprimento e altura. */
export interface RailSeg { x: number; y: number; z: number; ux: number; uz: number; len: number; h: number }

/**
 * Canal ao longo do trecho (seção de canalSection), fio de água e muros nas pontas.
 * Canal revestido: taludes de grama (em `grass`), mureta e paredes de concreto, e grade branca e vermelha
 * na beira da rua onde o córrego passa por baixo (como na Maria Chica). Devolve as grades, para os colisores.
 */
function canal(b: Tris, grass: Tris, w: Tris, pc: Piece): RailSeg[] {
  const p = pc.p, n = p.length / 2;
  const concrete = /* canal urbano revestido */ pc.d >= 2;
  const LIP = concrete ? 0.02 : 0.07;
  const half = canalSection(pc).map(([o, d]) => [o, d === 0 ? -LIP : d] as [number, number]);
  // colunas da seção inteira (positivo = esquerda): borda, metade esquerda, metade direita espelhada, borda
  const cols: [number, number][] = [[pc.tw + 0.5, -LIP], ...half, ...half.map(([o, d]) => [-o, d] as [number, number]).reverse(), [-pc.tw - 0.5, -LIP]];
  const iBottom = half.length; // coluna onde começa o fundo (entre iBottom e iBottom+1)
  // material de cada faixa entre colunas: borda e talude (grama ou concreto), paredes, fundo
  const band = (k: number): [Tris, THREE.Color] => {
    if (k === iBottom) return [b, CANAL.bottom];
    const fromEdge = k < iBottom ? k : cols.length - 2 - k; // 0 = borda, 1 = talude, 2.. = mureta e parede
    if (!concrete) return fromEdge === 0 ? [b, CANAL.lip] : [b, CANAL.earth];
    return fromEdge <= 1 ? [grass, CANAL.grass] : [b, CANAL.concrete];
  };
  const rows: V3[][] = [];
  const water: V3[][] = [];
  for (let i = 0; i < n; i++) {
    const x = p[i * 2], z = p[i * 2 + 1];
    const a = Math.max(0, i - 1), c = Math.min(n - 1, i + 1);
    let tx = p[c * 2] - p[a * 2], tz = p[c * 2 + 1] - p[a * 2 + 1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const nx = -tz, nz = tx;
    rows.push(cols.map(([o, d]) => { const px = x + nx * o, pz = z + nz * o; return [px, H(px, pz) - d, pz] as V3; }));
    const ww = pc.b * 0.85, wy = H(x, z) - pc.d + Math.min(0.25, pc.d * 0.15);
    water.push([[x + nx * ww, wy, z + nz * ww], [x - nx * ww, wy, z - nz * ww]]);
  }
  for (let i = 0; i < n - 1; i++) {
    const ref: V3 = [(rows[i][iBottom][0] + rows[i][iBottom + 1][0]) / 2, rows[i][iBottom][1] - 50, (rows[i][iBottom][2] + rows[i][iBottom + 1][2]) / 2]; // faces viradas para cima/dentro
    for (let k = 0; k < cols.length - 1; k++) {
      // parede vertical: a face aponta para longe da referência, que fica na mesma altura: no eixo para a face
      // de fora da mureta (que sobe do talude), espelhada para fora para a parede de dentro (que desce ao fundo)
      const vertical = Math.abs(cols[k][0] - cols[k + 1][0]) < 1e-3;
      const r2: V3 = vertical ? [ref[0], (rows[i][k][1] + rows[i][k + 1][1]) / 2, ref[2]] : ref;
      const towards = vertical && (cols[k][1] < cols[k + 1][1]) === (k < iBottom); // parede de dentro
      const [t, col] = band(k);
      const R: V3 = towards ? [2 * rows[i][k][0] - r2[0], r2[1], 2 * rows[i][k][2] - r2[2]] : r2;
      t.triAway(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], R, col);
      t.triAway(rows[i][k], rows[i + 1][k + 1], rows[i + 1][k], R, col);
    }
    w.triUp(water[i][0], water[i][1], water[i + 1][1], CANAL.water);
    w.triUp(water[i][0], water[i + 1][1], water[i + 1][0], CANAL.water);
  }
  const rails: RailSeg[] = [];
  // muros de cabeceira (onde o córrego entra no bueiro sob a rua)
  for (const [end, next] of [[pc.wallA, 1], [pc.wallB, n - 2]] as const) {
    if (!end) continue;
    const r = rows[next === 1 ? 0 : n - 1], inner = rows[next];
    const L = iBottom, Rr = iBottom + 1;
    // ponto do lado de fora da ponta: as faces do muro ficam viradas para dentro do canal
    const ref: V3 = [r[L][0] + r[Rr][0] - (inner[L][0] + inner[Rr][0]) / 2, r[L][1] + 0.5, r[L][2] + r[Rr][2] - (inner[L][2] + inner[Rr][2]) / 2];
    const top = (k: number): V3 => [r[k][0], H(r[k][0], r[k][2]) + LIP, r[k][2]];
    for (let k = 1; k < cols.length - 2; k++) {
      b.triAway(top(k), top(k + 1), r[k + 1], ref, CANAL.concrete);
      b.triAway(top(k), r[k + 1], r[k], ref, CANAL.concrete);
    }
    // boca do bueiro
    const cx = (r[L][0] + r[Rr][0]) / 2, cz = (r[L][2] + r[Rr][2]) / 2, cy = (r[L][1] + r[Rr][1]) / 2;
    const dx = cx - ref[0], dz = cz - ref[2], dl = Math.hypot(dx, dz) || 1; // para dentro
    const ox = (dx / dl) * 0.03, oz = (dz / dl) * 0.03;
    const halfW = Math.min(0.8, pc.b * 0.8), ph = Math.min(1.1, pc.d - 0.3);
    const ul = Math.hypot(r[L][0] - r[Rr][0], r[L][2] - r[Rr][2]) || 1;
    const ux = (r[L][0] - r[Rr][0]) / ul, uz = (r[L][2] - r[Rr][2]) / ul;
    const q = (s: number, h: number): V3 => [cx + ux * s * halfW + ox, cy + h, cz + uz * s * halfW + oz];
    b.triAway(q(-1, 0.05), q(1, 0.05), q(1, ph), ref, CANAL.pipe);
    b.triAway(q(-1, 0.05), q(1, ph), q(-1, ph), ref, CANAL.pipe);
    if (concrete) {
      // grade de proteção na beira da rua, em cima do muro: palanques brancos, travessa de cima branca, faixa vermelha
      const ex = r[0][0], ez = r[0][2], fx = r[cols.length - 1][0], fz = r[cols.length - 1][2];
      const len = Math.hypot(fx - ex, fz - ez), mx = (ex + fx) / 2, mz = (ez + fz) / 2, my = H(mx, mz);
      const ox2 = (-dx / dl) * 0.12, oz2 = (-dz / dl) * 0.12; // um pouco para o lado da rua
      const along = (s: number): [number, number] => [mx + ox2 + ux * s, mz + oz2 + uz * s];
      const box = (s0: number, s1: number, y0: number, y1: number, th: number, col: THREE.Color) => {
        const [ax, az] = along(s0), [bx, bz] = along(s1);
        const nX = (dx / dl) * th, nZ = (dz / dl) * th; // espessura (perpendicular à grade)
        const c4 = (y: number): V3[] => [[ax - nX, y, az - nZ], [bx - nX, y, bz - nZ], [bx + nX, y, bz + nZ], [ax + nX, y, az + nZ]];
        const lo = c4(my + y0), hi = c4(my + y1);
        const ctr: V3 = [(ax + bx) / 2, my + (y0 + y1) / 2, (az + bz) / 2];
        for (let k = 0; k < 4; k++) {
          const k2 = (k + 1) % 4;
          b.triAway(lo[k], lo[k2], hi[k2], ctr, col);
          b.triAway(lo[k], hi[k2], hi[k], ctr, col);
        }
        b.triAway(hi[0], hi[1], hi[2], ctr, col);
        b.triAway(hi[0], hi[2], hi[3], ctr, col);
      };
      const H0 = len / 2;
      box(-H0, H0, -0.05, 0.25, 0.12, CANAL.rail); // base de concreto
      box(-H0, H0, 0.82, 0.92, 0.07, CANAL.rail); // travessa de cima
      box(-H0, H0, 0.45, 0.6, 0.04, CANAL.railRed); // faixa vermelha
      const posts = Math.max(2, Math.round(len / 1.6) + 1);
      for (let k = 0; k < posts; k++) {
        const s = -H0 + (len * k) / (posts - 1);
        box(s - 0.08, s + 0.08, 0.2, 0.95, 0.09, CANAL.rail);
      }
      const [cxr, czr] = along(0);
      rails.push({ x: cxr, y: my, z: czr, ux, uz, len, h: 0.95 });
    }
  }
  return rails;
}

/** Subdivide uma polilinha para que nenhum trecho passe de maxLen metros (para seguir o relevo). */
function densify(p: number[], maxLen = 6) {
  const out = [p[0], p[1]];
  for (let i = 0; i < p.length - 2; i += 2) {
    const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
    const k = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / maxLen));
    for (let s = 1; s <= k; s++) out.push(ax + ((bx - ax) * s) / k, az + ((bz - az) * s) / k);
  }
  return out;
}

/** Divide um triângulo em 4 recursivamente até as arestas ficarem menores que maxEdge. */
type P2 = [number, number];
function subdivide(a: P2, b: P2, c: P2, maxEdge: number, emit: (a: P2, b: P2, c: P2) => void) {
  const d = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  if (Math.max(d(a, b), d(b, c), d(c, a)) <= maxEdge) return emit(a, b, c);
  const m = (p: P2, q: P2): P2 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const ab = m(a, b), bc = m(b, c), ca = m(c, a);
  subdivide(a, ab, ca, maxEdge, emit);
  subdivide(ab, b, bc, maxEdge, emit);
  subdivide(ca, bc, c, maxEdge, emit);
  subdivide(ab, bc, ca, maxEdge, emit);
}

/** Faixa (ribbon) ao longo de uma polilinha, com junções em "miter" e discos nas pontas, apoiada no relevo (off m acima). */
function ribbon(b: Tris, pIn: number[], hw: number, off: number, color: THREE.Color, caps: boolean, inner = 0) {
  const p = densify(pIn);
  const n = p.length / 2;
  if (n < 2) return;
  // faixas da seção transversal (offsets do eixo, positivo = esquerda): inteira ou só as duas bordas
  const strips: [number, number][] = inner > 0 ? [[hw, inner], [-inner, -hw]] : [[hw, -hw]];
  const fs: number[][] = strips.map(([a, c]) => {
    const k = Math.max(1, Math.ceil(Math.abs(a - c) / 4));
    return Array.from({ length: k + 1 }, (_, j) => a + ((c - a) * j) / k);
  });
  const rows: V3[][][] = fs.map(() => []);
  for (let i = 0; i < n; i++) {
    const x = p[i * 2], z = p[i * 2 + 1];
    const seg = (a: number) => {
      const dx = p[a * 2 + 2] - p[a * 2], dz = p[a * 2 + 3] - p[a * 2 + 1];
      const l = Math.hypot(dx, dz) || 1;
      return [dx / l, dz / l];
    };
    const d0 = seg(Math.max(0, i - 1));
    const d1 = seg(Math.min(n - 2, i));
    let tx = d0[0] + d1[0], tz = d0[1] + d1[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const nx = -tz, nz = tx;
    const miter = Math.min(2.5, 1 / Math.max(0.4, nx * -d1[1] + nz * d1[0]));
    // seção transversal em colunas de até 4 m, para a faixa larga não "cortar" o relevo
    fs.forEach((offs, si) => rows[si].push(offs.map((o) => G(x + nx * o * miter, z + nz * o * miter, off))));
  }
  for (const r of rows)
    for (let i = 0; i < n - 1; i++)
      for (let c = 0; c < r[i].length - 1; c++) {
        b.triUp(r[i][c], r[i][c + 1], r[i + 1][c + 1], color);
        b.triUp(r[i][c], r[i + 1][c + 1], r[i + 1][c], color);
      }
  if (caps)
    for (const i of [0, n - 1]) {
      const cx = p[i * 2], cz = p[i * 2 + 1];
      const segs = 12;
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2, a1 = ((s + 1) / segs) * Math.PI * 2;
        const P = (a: number, r: number): [number, number] => [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
        if (inner > 0) {
          // anel (a parte de dentro fica sob a rua)
          const q = [P(a0, inner), P(a0, hw), P(a1, hw), P(a1, inner)].map(([x, z]) => G(x, z, off));
          b.triUp(q[0], q[1], q[2], color);
          b.triUp(q[0], q[2], q[3], color);
        } else
          subdivide([cx, cz], P(a0, hw), P(a1, hw), 4, (q0, q1, q2) =>
            b.triUp(G(q0[0], q0[1], off), G(q1[0], q1[1], off), G(q2[0], q2[1], off), color));
      }
    }
}

/** Pinta praças, matas, água etc. numa textura sobre o chão (em vez de malhas próprias: zero triângulos). */
function useAreaMap(m: THREE.Material, map: MapData, extent: number) {
  const N = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = N;
  const g = canvas.getContext('2d')!;
  const k = N / (2 * extent);
  g.fillStyle = '#8f9a63'; // chão comum
  g.fillRect(0, 0, N, N);
  const areaOf = (p: number[]) => { let s = 0; for (let i = 0; i < p.length; i += 2) { const j = (i + 2) % p.length; s += p[i] * p[j + 1] - p[j] * p[i + 1]; } return Math.abs(s / 2); };
  for (const a of [...map.areas].sort((x, y) => areaOf(y.p) - areaOf(x.p))) { // grandes primeiro, pequenas por cima
    g.fillStyle = AREA_COLOR[a.k] ?? '#7fa457';
    g.beginPath();
    for (let i = 0; i < a.p.length; i += 2) g.lineTo((a.p[i] + extent) * k, (a.p[i + 1] + extent) * k);
    g.closePath();
    g.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r);
    sh.uniforms.uArea = { value: tex };
    sh.uniforms.uAreaExt = { value: extent };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vAreaXZ;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvAreaXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vAreaXZ;\nuniform sampler2D uArea;\nuniform float uAreaExt;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= texture2D(uArea, (vAreaXZ + uAreaExt) / (2.0 * uAreaExt)).rgb;');
  };
  const prevKey = prev.toString();
  m.customProgramCacheKey = () => 'area:' + prevKey;
}

/** Faixa central tracejada (3 m pintado, 5 m vazio), evitando os cruzamentos nas pontas. y = altura acima do chão. */
function dashes(b: Tris, p: number[], y: number, color: THREE.Color) {
  let total = 0;
  for (let i = 0; i < p.length - 2; i += 2) total += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]);
  let acc = 0;
  const hw = 0.08;
  for (let i = 0; i < p.length - 2; i += 2) {
    const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.01) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    for (let s = (8 - (acc % 8)) % 8; s < len; s += 8) {
      const g = acc + s;
      if (g < 10 || g > total - 10) continue;
      const e = Math.min(len, s + 3);
      const x0 = ax + ux * s, z0 = az + uz * s, x1 = ax + ux * e, z1 = az + uz * e;
      const a = G(x0 - uz * hw, z0 + ux * hw, y), c = G(x0 + uz * hw, z0 - ux * hw, y);
      const d = G(x1 - uz * hw, z1 + ux * hw, y), f = G(x1 + uz * hw, z1 - ux * hw, y);
      b.triUp(a, c, f, color);
      b.triUp(a, f, d, color);
    }
    acc += len;
  }
}

/** Telhado de duas águas para um retângulo; cumeeira paralela ao lado mais comprido. */
function gableRoof(b: MeshBuilder, ring: [number, number][], h: number, base: number, rise: number, roof: THREE.Color, wall: THREE.Color) {
  let [p0, p1, p2, p3] = ring;
  if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < Math.hypot(p2[0] - p1[0], p2[1] - p1[1])) [p0, p1, p2, p3] = [p1, p2, p3, p0];
  const cx = (p0[0] + p1[0] + p2[0] + p3[0]) / 4, cz = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
  const ref: V3 = [cx, base, cz];
  const P = (p: [number, number]): V3 => [p[0], h, p[1]];
  const r0: V3 = [(p3[0] + p0[0]) / 2, h + rise, (p3[1] + p0[1]) / 2];
  const r1: V3 = [(p1[0] + p2[0]) / 2, h + rise, (p1[1] + p2[1]) / 2];
  b.triAway(P(p0), P(p1), r1, ref, roof);
  b.triAway(P(p0), r1, r0, ref, roof);
  b.triAway(P(p2), P(p3), r0, ref, roof);
  b.triAway(P(p2), r0, r1, ref, roof);
  b.triAway(P(p1), P(p2), r1, ref, wall);
  b.triAway(P(p3), P(p0), r0, ref, wall);
}

/** Grade espacial de segmentos de rua, para descobrir em que rua o jogador está. */
/** Faixas ocupadas por rua + calçada (meia-largura w/2 + SIDEWALK) das vias que têm calçada. */
class SidewalkBands {
  private cell = 40;
  private cells = new Map<number, { ax: number; az: number; bx: number; bz: number; hw: number }[]>();
  constructor(roads: Road[]) {
    for (const r of roads) {
      if (!SIDEWALK_TYPES.has(r.t)) continue;
      const hw = r.w / 2 + SIDEWALK;
      for (let i = 0; i < r.p.length - 2; i += 2) {
        const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], hw };
        const c = this.cell;
        for (let ix = Math.floor((Math.min(s.ax, s.bx) - hw) / c); ix <= Math.floor((Math.max(s.ax, s.bx) + hw) / c); ix++)
          for (let iz = Math.floor((Math.min(s.az, s.bz) - hw) / c); iz <= Math.floor((Math.max(s.az, s.bz) + hw) / c); iz++) {
            const k = ix * 100003 + iz;
            if (!this.cells.has(k)) this.cells.set(k, []);
            this.cells.get(k)!.push(s);
          }
      }
    }
  }
  /** O ponto cai na rua ou na calçada? (com 10 cm de tolerância) */
  hits(x: number, z: number) {
    for (const s of this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell)) ?? []) {
      const vx = s.bx - s.ax, vz = s.bz - s.az;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / (vx * vx + vz * vz || 1)));
      if (Math.hypot(s.ax + vx * t - x, s.az + vz * t - z) < s.hw - 0.1) return true;
    }
    return false;
  }
  /** Leva o ponto para fora de toda faixa em que ele cai (perpendicular ao eixo da rua). */
  pushOut(x: number, z: number): [number, number] {
    for (let it = 0; it < 4; it++) {
      let moved = false;
      for (const s of this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell)) ?? []) {
        const vx = s.bx - s.ax, vz = s.bz - s.az;
        const t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / (vx * vx + vz * vz || 1)));
        const px = s.ax + vx * t, pz = s.az + vz * t;
        const d = Math.hypot(x - px, z - pz);
        if (d >= s.hw - 0.1) continue;
        if (d < 1e-3) return [x, z]; // em cima do eixo: sem direção para sair
        x = px + ((x - px) / d) * (s.hw + 0.05);
        z = pz + ((z - pz) / d) * (s.hw + 0.05);
        moved = true;
      }
      if (!moved) break;
    }
    return [x, z];
  }
  /** Contorno inteiro (vértices e pontos a cada ~0,5 m das paredes) fora da rua e da calçada? */
  clear(ring: [number, number][]) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i];
      const [bx, bz] = ring[(i + 1) % ring.length];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.5));
      for (let k = 0; k < n; k++) if (this.hits(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n)) return false;
    }
    return true;
  }
}

/** Área com sinal e centroide do anel. */
function ringArea(ring: [number, number][]) {
  let a = 0, cx = 0, cz = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    const c = x0 * z1 - x1 * z0;
    a += c; cx += (x0 + x1) * c; cz += (z0 + z1) * c;
  }
  return { a: a / 2, cx: cx / (3 * a || 1), cz: cz / (3 * a || 1) };
}

/**
 * Casa que invade a calçada: recua os cantos que caem nela até o alinhamento (a casa fica mais rasa e mantém
 * os fundos); se ainda sobrar parede na calçada, encolhe em volta do centro. null se nem assim couber.
 */
function fitHouse(ring: [number, number][], bands: SidewalkBands): [number, number][] | null {
  const orig = ringArea(ring);
  const ok = (r: [number, number][]) => {
    const { a } = ringArea(r);
    return Math.sign(a) === Math.sign(orig.a) && Math.abs(a) >= Math.max(12, Math.abs(orig.a) * 0.25);
  };
  const pushed = ring.map(([x, z]) => bands.pushOut(x, z));
  if (ok(pushed) && bands.clear(pushed)) return pushed;
  const r = (ok(pushed) && shrinkClear(pushed, bands)) || shrinkClear(ring, bands);
  return r && ok(r) ? r : null;
}

/**
 * Placa de uma casa que diminuiu: vai para a parede nova que olha para o mesmo lado (a mais próxima),
 * no ponto mais perto de onde estava; a largura cabe na parede e o espaço livre à frente cresce com o recuo.
 */
function placeOnRing(p: Place, ring: [number, number][]): Place {
  const { cx, cz } = ringArea(ring);
  const nx0 = Math.sin(p.a), nz0 = Math.cos(p.a);
  let best: { x: number; z: number; a: number; len: number; score: number } | null = null;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const vx = bx - ax, vz = bz - az, len = Math.hypot(vx, vz);
    if (len < 0.5) continue;
    // normal para fora (longe do centroide)
    let nx = vz / len, nz = -vx / len;
    if (((ax + bx) / 2 - cx) * nx + ((az + bz) / 2 - cz) * nz < 0) { nx = -nx; nz = -nz; }
    const align = nx * nx0 + nz * nz0;
    // ponto da parede mais perto da placa antiga, sem a placa passar da quina
    const half = Math.min(p.w / 2 + 0.2, len / 2);
    const t = Math.max(half, Math.min(len - half, ((p.x - ax) * vx + (p.z - az) * vz) / len));
    const x = ax + (vx / len) * t, z = az + (vz / len) * t;
    const score = Math.hypot(x - p.x, z - p.z) + (1 - align) * 20;
    if (!best || score < best.score) best = { x, z, a: Math.atan2(nx, nz), len, score };
  }
  if (!best) return p;
  const moved = Math.hypot(best.x - p.x, best.z - p.z);
  return {
    ...p, x: best.x, z: best.z, a: best.a,
    w: Math.min(p.w, Math.max(1, best.len - 0.4)),
    f: p.f + moved,
    el: p.el !== undefined ? Math.min(p.el, best.len) : undefined,
  };
}

/** Encolhe o anel em volta do centroide (o mínimo possível, até 35%) para sair da calçada; null se não der. */
function shrinkClear(ring: [number, number][], bands: SidewalkBands): [number, number][] | null {
  const { a, cx, cz } = ringArea(ring);
  if (Math.abs(a) < 1e-6) return null;
  const scaled = (s: number) => ring.map(([x, z]): [number, number] => [cx + (x - cx) * s, cz + (z - cz) * s]);
  const MIN = 0.35;
  if (!bands.clear(scaled(MIN))) return null;
  let lo = MIN, hi = 1; // lo sempre livre
  for (let it = 0; it < 12; it++) {
    const m = (lo + hi) / 2;
    if (bands.clear(scaled(m))) lo = m; else hi = m;
  }
  return scaled(lo);
}

class SegGrid {
  private cells = new Map<number, { ax: number; az: number; bx: number; bz: number; name: string }[]>();
  constructor(private cell: number) {}
  private key(ix: number, iz: number) { return ix * 100003 + iz; }
  addRoad(r: Road) {
    if (!r.n) return;
    for (let i = 0; i < r.p.length - 2; i += 2) {
      const s = { ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], name: r.n };
      const c = this.cell;
      for (let ix = Math.floor(Math.min(s.ax, s.bx) / c); ix <= Math.floor(Math.max(s.ax, s.bx) / c); ix++)
        for (let iz = Math.floor(Math.min(s.az, s.bz) / c); iz <= Math.floor(Math.max(s.az, s.bz) / c); iz++) {
          const k = this.key(ix, iz);
          if (!this.cells.has(k)) this.cells.set(k, []);
          this.cells.get(k)!.push(s);
        }
    }
  }
  nearestName(x: number, z: number, maxD: number) {
    const ix = Math.floor(x / this.cell), iz = Math.floor(z / this.cell);
    let best = maxD, name = '';
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        for (const s of this.cells.get(this.key(ix + dx, iz + dz)) ?? []) {
          const vx = s.bx - s.ax, vz = s.bz - s.az;
          const t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / (vx * vx + vz * vz || 1)));
          const d = Math.hypot(s.ax + vx * t - x, s.az + vz * t - z);
          if (d < best) { best = d; name = s.name; }
        }
    return name;
  }
}
