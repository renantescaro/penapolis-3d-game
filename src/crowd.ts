import * as THREE from 'three';

/**
 * Modelos prontos (pessoas, cachorros, carros, motos, bicicletas) desenhados em lote.
 * Cada modelo custa no máximo duas chamadas de desenho (perto e longe), não importa quantos existam:
 * as animações ficam numa textura de matrizes de osso e são aplicadas no vertex shader.
 * O arquivo public/models/models.bin é gerado por scripts/build-models.mjs.
 * +X = frente, y = 0 no chão.
 */
export type CrowdName = 'man' | 'woman' | 'dress' | 'biker' | 'brute' | 'drinker' | 'drinkerW' | 'griller' | 'barber' | 'eater' | 'eaterW' | 'shiba' | 'husky' | 'sedan' | 'hatch' | 'suv' | 'pickup' | 'moto' | 'bike';
export type SlotColors = Partial<Record<'body' | 'shirt' | 'pants' | 'skin' | 'hair' | 'coat' | 'coat2', THREE.Color>>;
export interface Clip { start: number; n: number; dur: number; loop: boolean; stride?: number; gear?: number; side?: number }
type Chunk = [number, number];
interface Lod { verts: number; tris: number; pos: Chunk; nrm: Chunk | null; col: Chunk; bone: Chunk; idx: Chunk }
export interface ModelMeta {
  kind: 'person' | 'dog' | 'car' | 'moto' | 'bike'; len: number; wid: number; hei: number; scale: number; lods: Lod[];
  clips?: Record<string, Clip>; nBones?: number; nFrames?: number; anim?: Chunk;
  wheelR?: number; bones?: { p: number[]; spin: number; steer: number; sx: number; door?: number }[];
  /** porta do motorista: [x de trás, x da dobradiça, y da soleira] */
  door?: [number, number, number];
}

export class ModelKit {
  private constructor(readonly models: Record<CrowdName, ModelMeta>, readonly slots: (keyof SlotColors)[], private buf: ArrayBuffer, private base: number) {}

  static async load(url: string) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`modelos 3D: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const n = new DataView(buf).getUint32(0, true);
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
    return new ModelKit(h.models, h.slots, buf, 4 + n);
  }
  i16 = ([o, n]: Chunk) => new Int16Array(this.buf, this.base + o, n);
  i8 = ([o, n]: Chunk) => new Int8Array(this.buf, this.base + o, n);
  u8 = ([o, n]: Chunk) => new Uint8Array(this.buf, this.base + o, n);
  u16 = ([o, n]: Chunk) => new Uint16Array(this.buf, this.base + o, n);
}

export const CAR_MODELS = ['sedan', 'hatch', 'suv', 'pickup'] as const;
export type CarModel = (typeof CAR_MODELS)[number];

/** Peças soltas de um carro (malha de perto), para o carro do jogador: uma geometria por osso e tipo de material. */
export function carParts(kit: ModelKit, name: CarModel) {
  const meta = kit.models[name], lod = meta.lods[0];
  const P = kit.i16(lod.pos), N = kit.i8(lod.nrm!), C = kit.u8(lod.col), B = kit.u8(lod.bone), I = kit.u16(lod.idx);
  const k = meta.scale / 32767;
  type Look = 'paint' | 'glass' | 'trim';
  const groups = new Map<string, { bone: number; right: boolean; look: Look; pos: number[]; nrm: number[]; col: number[] }>();
  for (let t = 0; t < I.length; t += 3) {
    const i = I[t], bone = B[i * 4], right = P[i * 4 + 2] > 0;
    // vidro: cinza-escuro neutro usado só nas janelas dos modelos
    const c = C[i * 4], look: Look = C[i * 4 + 3] ? 'paint' : bone !== 1 && bone !== 2 && bone !== 3 && C[i * 4 + 1] === c && (c === 47 || c === 68) ? 'glass' : 'trim';
    const key = `${bone}:${bone === 1 && right}:${look}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { bone, right, look, pos: [], nrm: [], col: [] }));
    for (let q = 0; q < 3; q++) {
      const v = I[t + q] * 4;
      g.pos.push(P[v] * k, P[v + 1] * k, P[v + 2] * k);
      g.nrm.push(N[v] / 127, N[v + 1] / 127, N[v + 2] / 127);
      for (let w = 0; w < 3; w++) g.col.push((C[v + w] / 255) ** 2.2);
    }
  }
  return [...groups.values()].map((g) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.nrm, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(g.col, 3));
    geo.computeBoundingBox();
    return { bone: g.bone, right: g.right, look: g.look, geo };
  });
}

const MAX_COLORS = 4;
/** distância em que entra a malha simplificada */
const LOD_DIST: Record<ModelMeta['kind'], number> = { person: 26, dog: 20, car: 42, moto: 30, bike: 26 };

const PARS_ANIM = /* glsl */ `
uniform highp sampler2D uAnim;
uniform float uScale;
attribute vec4 aBone;
attribute vec4 iAnim; // quadro A, quadro B, mistura
vec3 cPos, cNrm;
void crowd( const in vec3 p, const in vec3 n ) {
  ivec2 b = ivec2( aBone.xy + 0.5 ) * 3;
  int fa = int( iAnim.x + 0.5 ), fb = int( iAnim.y + 0.5 );
  float w = aBone.z / 255.0;
  vec4 r[3];
  for ( int k = 0; k < 3; k ++ ) {
    vec4 a = mix( texelFetch( uAnim, ivec2( b.y + k, fa ), 0 ), texelFetch( uAnim, ivec2( b.x + k, fa ), 0 ), w );
    vec4 c = mix( texelFetch( uAnim, ivec2( b.y + k, fb ), 0 ), texelFetch( uAnim, ivec2( b.x + k, fb ), 0 ), w );
    r[k] = mix( a, c, iAnim.z );
  }
  vec4 q = vec4( p * uScale, 1.0 );
  cPos = vec3( dot( r[0], q ), dot( r[1], q ), dot( r[2], q ) );
  cNrm = vec3( dot( r[0].xyz, n ), dot( r[1].xyz, n ), dot( r[2].xyz, n ) );
}`;

const PARS_VEHICLE = /* glsl */ `
uniform vec4 uPivot[6]; // xyz = eixo, w = quanto gira com a roda
uniform vec3 uSteer[6]; // x = eixo do esterço, y = quanto esterça, z = quanto abre com a porta
uniform float uScale;
attribute vec4 aBone;
attribute vec4 iAnim; // giro das rodas, esterço, abertura da porta
vec3 cPos, cNrm;
void crowd( const in vec3 p, const in vec3 n ) {
  int b = int( aBone.x + 0.5 );
  vec4 pv = uPivot[b];
  float a = - iAnim.x * pv.w, s = sin( a ), c = cos( a );
  mat2 m = mat2( c, s, - s, c );
  cPos = p * uScale;
  cPos.xy = m * ( cPos.xy - pv.xy ) + pv.xy;
  cNrm = n;
  cNrm.xy = m * cNrm.xy;
  a = iAnim.y * uSteer[b].y + iAnim.z * uSteer[b].z; s = sin( a ); c = cos( a );
  m = mat2( c, - s, s, c );
  vec2 o = vec2( uSteer[b].x, pv.z );
  cPos.xz = m * ( cPos.xz - o ) + o;
  cNrm.xz = m * cNrm.xz;
}`;

const PARS_COLOR = /* glsl */ `
attribute vec4 aCol;
attribute vec3 iCol0; attribute vec3 iCol1; attribute vec3 iCol2; attribute vec3 iCol3;
vec3 crowdColor() {
  int s = int( aCol.w * 255.0 + 0.5 );
  return s == 1 ? iCol0 : s == 2 ? iCol1 : s == 3 ? iCol2 : s == 4 ? iCol3 : pow( aCol.rgb, vec3( 2.2 ) );
}`;

/** Instâncias de um modelo. `set` guarda o estado; `commit` monta o lote do quadro (só o que a câmera pode ver). */
export class Herd {
  readonly meta: ModelMeta;
  private lods: { mesh: THREE.InstancedMesh; anim: THREE.InstancedBufferAttribute; cols: THREE.InstancedBufferAttribute[] }[] = [];
  private used: Uint8Array;
  private mat: Float32Array;
  private anim: Float32Array;
  private cols: Float32Array;
  private slotIdx: (keyof SlotColors)[] = [];

  constructor(scene: THREE.Scene, kit: ModelKit, name: CrowdName, readonly capacity: number) {
    const meta = (this.meta = kit.models[name]);
    this.used = new Uint8Array(capacity);
    this.mat = new Float32Array(capacity * 16);
    this.anim = new Float32Array(capacity * 4);
    this.cols = new Float32Array(capacity * MAX_COLORS * 3).fill(1);

    const uniforms: Record<string, THREE.IUniform> = { uScale: { value: meta.scale } };
    if (meta.anim) {
      const t = new THREE.DataTexture(kit.u16(meta.anim), meta.nBones! * 3, meta.nFrames!, THREE.RGBAFormat, THREE.HalfFloatType);
      t.needsUpdate = true;
      uniforms.uAnim = { value: t };
    } else {
      const b = Array.from({ length: 6 }, (_, i) => meta.bones![i] ?? { p: [0, 0, 0], spin: 0, steer: 0, sx: 0, door: 0 });
      uniforms.uPivot = { value: b.map((x) => new THREE.Vector4(x.p[0], x.p[1], x.p[2], x.spin)) };
      uniforms.uSteer = { value: b.map((x) => new THREE.Vector3(x.sx, x.steer, x.door ?? 0)) };
    }
    const pars = meta.anim ? PARS_ANIM : PARS_VEHICLE;
    const key = meta.anim ? 'crowd-anim' : 'crowd-vehicle';

    meta.lods.forEach((lod, li) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(kit.i16(lod.pos), 4, true));
      if (lod.nrm) g.setAttribute('normal', new THREE.BufferAttribute(kit.i8(lod.nrm), 4, true));
      g.setAttribute('aBone', new THREE.BufferAttribute(kit.u8(lod.bone), 4));
      // numera só as cores que este modelo usa (1..4)
      const col = kit.u8(lod.col).slice();
      for (let i = 3; i < col.length; i += 4) {
        if (!col[i]) continue;
        const s = kit.slots[col[i] - 1];
        let k = this.slotIdx.indexOf(s);
        if (k < 0) k = this.slotIdx.push(s) - 1;
        col[i] = k + 1;
      }
      g.setAttribute('aCol', new THREE.BufferAttribute(col, 4, true));
      g.setIndex(new THREE.BufferAttribute(kit.u16(lod.idx), 1));
      const dyn = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
      const anim = dyn(4), cols = Array.from({ length: MAX_COLORS }, () => dyn(3));
      g.setAttribute('iAnim', anim);
      cols.forEach((c, i) => g.setAttribute(`iCol${i}`, c));

      const flat = !lod.nrm; // a malha de longe não guarda normais: usa a da própria face
      const mat = new THREE.MeshLambertMaterial({ vertexColors: false, flatShading: flat });
      mat.defines = { USE_COLOR: '' };
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, uniforms);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', `#include <common>\n${pars}\n${PARS_COLOR}`)
          .replace('#include <color_vertex>', 'vColor = vec4( crowdColor(), 1.0 );')
          .replace('#include <beginnormal_vertex>', flat ? 'crowd( position, vec3( 0.0, 1.0, 0.0 ) ); vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );' : 'crowd( position, normal ); vec3 objectNormal = normalize( cNrm );')
          .replace('#include <begin_vertex>', 'vec3 transformed = cPos;');
      };
      mat.customProgramCacheKey = () => `${key}-${flat}`;
      const depth = new THREE.MeshDepthMaterial();
      depth.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, uniforms);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', `#include <common>\n${pars}`)
          .replace('#include <begin_vertex>', 'crowd( position, vec3( 0.0, 1.0, 0.0 ) ); vec3 transformed = cPos;');
      };
      depth.customProgramCacheKey = () => `${key}-depth`;

      const mesh = new THREE.InstancedMesh(g, mat, capacity);
      mesh.name = `${name}-${li ? 'longe' : 'perto'}`;
      mesh.customDepthMaterial = depth;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false; // o corte por visão é feito por instância em commit()
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      this.lods.push({ mesh, anim, cols });
    });
    if (this.slotIdx.length > MAX_COLORS) throw new Error(`${name}: cores demais`);
  }

  setColors(i: number, c: SlotColors) {
    this.slotIdx.forEach((s, k) => c[s]?.toArray(this.cols, (i * MAX_COLORS + k) * 3));
  }

  /** Pessoas/cachorros: a, b = quadros e w = mistura. Veículos: a = giro das rodas, b = esterço e w = abertura da porta (rad). */
  set(i: number, world: THREE.Matrix4, a = 0, b = 0, w = 0) {
    this.used[i] = 1;
    world.toArray(this.mat, i * 16);
    this.anim[i * 4] = a;
    this.anim[i * 4 + 1] = b;
    this.anim[i * 4 + 2] = w;
  }

  hide(i: number) { this.used[i] = 0; }

  commit(view: View) {
    const far2 = LOD_DIST[this.meta.kind] ** 2;
    const n = [0, 0];
    const { mat, anim, cols } = this;
    for (let i = 0; i < this.capacity; i++) {
      if (!this.used[i]) continue;
      const o = i * 16, x = mat[o + 12], y = mat[o + 13], z = mat[o + 14];
      const d2 = (x - view.x) ** 2 + (y - view.y) ** 2 + (z - view.z) ** 2;
      if (!view.sees(x, y + 1, z, this.meta.len / 2 + 2, d2)) continue;
      const l = d2 > far2 ? 1 : 0, L = this.lods[l], k = n[l]++;
      const M = L.mesh.instanceMatrix.array as Float32Array, A = L.anim.array as Float32Array;
      for (let q = 0; q < 16; q++) M[k * 16 + q] = mat[o + q];
      for (let q = 0; q < 4; q++) A[k * 4 + q] = anim[i * 4 + q];
      for (let s = 0; s < this.slotIdx.length; s++) {
        const C = L.cols[s].array as Float32Array, p = (i * MAX_COLORS + s) * 3;
        C[k * 3] = cols[p]; C[k * 3 + 1] = cols[p + 1]; C[k * 3 + 2] = cols[p + 2];
      }
    }
    this.lods.forEach((L, l) => {
      L.mesh.count = n[l];
      L.mesh.visible = n[l] > 0;
      if (!n[l]) return;
      for (const a of [L.mesh.instanceMatrix, L.anim, ...L.cols.slice(0, this.slotIdx.length)]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, n[l] * a.itemSize); // manda para a GPU só o que está em uso
        a.needsUpdate = true;
      }
    });
  }
}

/** O que a câmera enxerga neste quadro. */
export class View {
  x = 0; y = 0; z = 0;
  private far = 0;
  private readonly frustum = new THREE.Frustum();
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Sphere();

  from(camera: THREE.PerspectiveCamera) {
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    ({ x: this.x, y: this.y, z: this.z } = camera.position);
    this.far = camera.far;
    return this;
  }

  sees(x: number, y: number, z: number, r: number, d2: number) {
    if (d2 < 20 * 20) return true; // fora da tela mas perto: a sombra ainda pode aparecer
    if (d2 > this.far * this.far) return false;
    this.s.center.set(x, y, z);
    this.s.radius = r;
    return this.frustum.intersectsSphere(this.s);
  }
}

/** Toca os clipes de um personagem, com transição suave na troca. */
export class Player3D {
  a = 0; b = 0; w = 0;
  private clip = '';
  private t = 0;
  private from = 0;
  private fade = 0;

  constructor(private meta: ModelMeta, start = Math.random()) { this.t = start; }

  /** Troca de clipe sem transição (o novo já começa na pose atual). */
  cut(name: string) { this.clip = name; this.t = 0; this.fade = 0; }

  /** adv = quanto do ciclo avança neste quadro (1 = ciclo inteiro). */
  play(name: string, adv: number, dt: number) {
    const c = this.meta.clips![name];
    if (name !== this.clip) {
      if (this.clip) { this.from = this.w > 0.5 ? this.b : this.a; this.fade = 1; this.t = 0; }
      this.clip = name;
    }
    this.t = c.loop ? (((this.t + adv) % 1) + 1) % 1 : Math.min(1, this.t + adv); // adv < 0 = de trás para a frente
    const f = this.t * (c.loop ? c.n : c.n - 1), i = Math.min(c.n - 1, Math.floor(f));
    if (this.fade > 0) {
      this.fade -= dt / 0.25;
      this.a = this.from;
      this.b = c.start + i;
      this.w = 1 - Math.max(0, this.fade);
    } else {
      this.a = c.start + i;
      this.b = c.start + (c.loop ? (i + 1) % c.n : Math.min(c.n - 1, i + 1));
      this.w = f - i;
    }
  }
}
