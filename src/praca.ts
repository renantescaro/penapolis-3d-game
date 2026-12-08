import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { MapData } from './mapTypes';
import type { Textures } from './textures';
import type { HoleMask } from './channels';

/**
 * Praça Carlos Sampaio Filho (centro), entre a Av. Eduardo de Castilho, a Av. Prefeito Antônio Define,
 * a R. Dr. Ramalho Franco e a E. E. Dr. Carlos Sampaio Filho.
 *
 * O piso da praça fica abaixo da Eduardo de Castilho: um muro de arrimo acompanha a avenida e uma
 * escadaria (com balaustrada branca) desce da calçada até o calçadão de pedra portuguesa ondulada,
 * como nas fotos. No meio dos canteiros fica a fonte azul com os jatos d'água, bancos de concreto,
 * postes de globo e palmeiras.
 *
 * Tudo é medido num referencial local (u, v) alinhado à quadra: origem no cruzamento Eduardo de
 * Castilho × Ramalho Franco, u ao longo da Eduardo de Castilho (rumo à Santa Clara), v para dentro da praça.
 */

type Raw = (x: number, z: number) => number;
type V3 = [number, number, number];

/** Piso da praça (u, v): quadra inteira + o pátio em frente à escola. Lados múltiplos de 1 m. */
const PIT: [number, number][] = [[7, 7], [159, 7], [159, 24], [138, 24], [138, 97], [7, 97]];
/** Lados com mureta (os que dão para a rua). Índice do lado = vértice inicial em PIT. */
const PARAPET = new Set([0, 1]);
/** Lado colado na fachada da escola: o muro vira o barrado verde-escuro dela. */
const SCHOOL_EDGE = 2;
/** Escadaria: faixa de u na beira da Eduardo de Castilho, quanto desce (m). */
const STAIRS = { u0: 108, u1: 120, drop: 1.4, riser: 0.175, tread: 0.34 };
/** Fonte: centro (u, v) no maior espaço livre entre os canteiros, raio do tanque. */
const FOUNTAIN = { u: 62, v: 50.5, r: 6.5 };

const insideRect = (u: number, v: number, m: number) =>
  (u >= 7 - m && u <= 159 + m && v >= 7 - m && v <= 24 + m) || (u >= 7 - m && u <= 138 + m && v >= 7 - m && v <= 97 + m);

/** Vértice compartilhado por duas ruas (o cruzamento). */
export function crossing(map: MapData, a: string, b: string) {
  const pts = new Map<string, [number, number]>();
  for (const r of map.roads) if (r.n === a) for (let i = 0; i < r.p.length; i += 2) pts.set(`${r.p[i]},${r.p[i + 1]}`, [r.p[i], r.p[i + 1]]);
  for (const r of map.roads) if (r.n === b) for (let i = 0; i < r.p.length; i += 2) { const k = pts.get(`${r.p[i]},${r.p[i + 1]}`); if (k) return k; }
  return null;
}

/** Peças coloridas que viram uma única malha (como em places.ts). */
export class Parts {
  private geos: THREE.BufferGeometry[] = [];
  private pos: number[] = [];
  private col: number[] = [];
  add(g: THREE.BufferGeometry, color: THREE.ColorRepresentation, m: THREE.Matrix4) {
    const geo = (g.index ? g.toNonIndexed() : g.clone()).applyMatrix4(m);
    geo.deleteAttribute('uv');
    const c = new THREE.Color(color), n = geo.getAttribute('position').count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.geos.push(geo);
    g.dispose();
  }
  quad(a: V3, b: V3, c: V3, d: V3, color: THREE.Color) {
    this.pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let i = 0; i < 6; i++) this.col.push(color.r, color.g, color.b);
  }
  mesh(mat: THREE.Material) {
    if (this.pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
      g.computeVertexNormals();
      this.geos.push(g);
    }
    if (!this.geos.length) return null;
    const m = new THREE.Mesh(mergeGeometries(this.geos), mat);
    m.geometry.computeBoundingSphere();
    return m;
  }
}

export class Praca {
  /** nível do piso rebaixado (m, no referencial do jogo) */
  readonly floor: number;
  private readonly ox: number;
  private readonly oz: number;
  private readonly ux: number;
  private readonly uz: number;
  private readonly nx: number;
  private readonly nz: number;
  private readonly stairTop: number;

  /** Monta a praça se o mapa tiver as ruas e a placa dela; senão devolve null. */
  static find(map: MapData, raw: Raw) {
    if (!map.places?.some((p) => p.n === 'Praça Carlos Sampaio Filho')) return null;
    const e = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Doutor Ramalho Franco');
    const s = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Santa Clara');
    if (!e || !s) return null;
    return new Praca(e, s, raw);
  }

  private constructor(e: [number, number], s: [number, number], private readonly raw: Raw) {
    [this.ox, this.oz] = e;
    const L = Math.hypot(s[0] - e[0], s[1] - e[1]);
    this.ux = (s[0] - e[0]) / L;
    this.uz = (s[1] - e[1]) / L;
    this.nx = -this.uz;
    this.nz = this.ux;
    // o piso fica `drop` abaixo da calçada no alto da escadaria
    let top = -Infinity;
    for (let u = STAIRS.u0; u <= STAIRS.u1; u += 1) top = Math.max(top, raw(...this.w(u, PIT[0][1])));
    this.stairTop = top;
    this.floor = top - STAIRS.drop;
  }

  /** (u, v) -> (x, z) */
  w(u: number, v: number): [number, number] {
    return [this.ox + u * this.ux + v * this.nx, this.oz + u * this.uz + v * this.nz];
  }
  /** (x, z) -> (u, v) */
  l(x: number, z: number): [number, number] {
    const dx = x - this.ox, dz = z - this.oz;
    return [dx * this.ux + dz * this.uz, dx * this.nx + dz * this.nz];
  }

  /** Quanto o chão é rebaixado em (x, z), dado o relevo original ali. */
  carve(x: number, z: number, rawH: number) {
    const [u, v] = this.l(x, z);
    return insideRect(u, v, 0) ? Math.max(0, rawH - this.floor) : 0;
  }

  floorAt(x: number, z: number) {
    return Math.min(this.raw(x, z), this.floor);
  }

  /** O retângulo (x, z) chega perto do piso rebaixado? (para refinar a física do chão) */
  touches(minX: number, minZ: number, maxX: number, maxZ: number) {
    for (let x = minX; x <= maxX + 1e-6; x += (maxX - minX) / 5)
      for (let z = minZ; z <= maxZ + 1e-6; z += (maxZ - minZ) / 5) {
        const [u, v] = this.l(x, z);
        if (insideRect(u, v, 1.5)) return true;
      }
    return false;
  }

  /** O anel do prédio encosta no piso rebaixado? (as paredes precisam descer até ele) */
  touchesRing(ring: [number, number][]) {
    return ring.some(([x, z]) => { const [u, v] = this.l(x, z); return insideRect(u, v, 2.5); });
  }

  /** As casinhas que o mapa põe dentro da praça (ex.: a da "Praça da Bíblia") não existem: saem. */
  styles(map: MapData, out: Map<number, { skip?: boolean }>) {
    map.buildings.forEach((b, i) => {
      let cx = 0, cz = 0;
      for (let k = 0; k < b.p.length; k += 2) { cx += b.p[k]; cz += b.p[k + 1]; }
      const [u, v] = this.l(cx / (b.p.length / 2), cz / (b.p.length / 2));
      if (insideRect(u, v, 0)) out.set(i, { skip: true });
    });
  }

  /** Árvores do mapa que cairiam dentro da fonte ou da escadaria. */
  blocksTree(x: number, z: number) {
    const [u, v] = this.l(x, z);
    if (Math.hypot(u - FOUNTAIN.u, v - FOUNTAIN.v) < FOUNTAIN.r + 2) return true;
    return u > STAIRS.u0 - 1.5 && u < STAIRS.u1 + 1.5 && v < PIT[0][1] + 5 && v > PIT[0][1] - 1;
  }

  /** Máscara para recortar o chão original (que fica acima do piso rebaixado). */
  mask(): HoleMask {
    const corners = PIT.map(([u, v]) => this.w(u, v));
    const minX = Math.min(...corners.map((c) => c[0])) - 2, maxX = Math.max(...corners.map((c) => c[0])) + 2;
    const minZ = Math.min(...corners.map((c) => c[1])) - 2, maxZ = Math.max(...corners.map((c) => c[1])) + 2;
    const ppm = 4;
    const W = Math.ceil((maxX - minX) * ppm), Hh = Math.ceil((maxZ - minZ) * ppm);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = Hh;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#fff';
    g.beginPath();
    for (const [x, z] of corners) g.lineTo((x - minX) * ppm, (z - minZ) * ppm);
    g.closePath();
    g.fill();
    const img = g.getImageData(0, 0, W, Hh).data;
    const data = new Uint8Array(W * Hh);
    for (let i = 0; i < data.length; i++) data[i] = img[i * 4 + 3];
    const tex = new THREE.DataTexture(data, W, Hh, THREE.RedFormat);
    tex.magFilter = tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return { tex, min: new THREE.Vector2(minX, minZ), size: new THREE.Vector2(W / ppm, Hh / ppm) };
  }

  build(map: MapData, scene: THREE.Scene, physics: RAPIER.World, tex: Textures) {
    this.buildFloor(map, scene, tex);
    const solid = new Parts(), glow = new Parts();
    this.buildWalls(solid, physics);
    this.buildStairs(solid, physics);
    const water = this.buildFountain(solid, scene, physics);
    this.buildProps(solid, glow, physics);
    const s = solid.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    if (s) { s.castShadow = s.receiveShadow = true; scene.add(s); }
    const gl = glow.mesh(new THREE.MeshBasicMaterial({ vertexColors: true }));
    if (gl) scene.add(gl);
    scene.add(water);
  }

  // ---------- piso: pedra portuguesa ondulada, ladrilhado em xadrez, canteiros ----------
  private buildFloor(map: MapData, scene: THREE.Scene, tex: Textures) {
    // máscara (u, v): R = grama, G = calçada ondulada, B = meio-fio dos canteiros
    const PPM = 8, UMAX = 166, VMAX = 104;
    const canvas = document.createElement('canvas');
    canvas.width = UMAX * PPM;
    canvas.height = VMAX * PPM;
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = '#00ff00';
    g.fillRect(0, 0, UMAX * PPM, 30 * PPM); // faixa ao longo da Eduardo de Castilho
    g.fillRect(100 * PPM, 0, (UMAX - 100) * PPM, VMAX * PPM); // lado da escola
    const beds: [number, number][][] = [];
    for (const a of map.areas) {
      const pts: [number, number][] = [];
      let near = false;
      for (let i = 0; i < a.p.length; i += 2) {
        const [u, v] = this.l(a.p[i], a.p[i + 1]);
        pts.push([u, v]);
        if (insideRect(u, v, 3)) near = true;
      }
      if (near && a.k !== 'water') beds.push(pts);
    }
    g.fillStyle = '#ff0000';
    for (const b of beds) {
      g.beginPath();
      for (const [u, v] of b) g.lineTo(u * PPM, v * PPM);
      g.closePath();
      g.fill();
    }
    g.strokeStyle = '#0000ff';
    g.lineWidth = 0.22 * PPM;
    for (const b of beds) {
      g.beginPath();
      for (const [u, v] of b) g.lineTo(u * PPM, v * PPM);
      g.closePath();
      g.stroke();
    }
    const pm = new THREE.CanvasTexture(canvas);
    pm.flipY = false;
    pm.colorSpace = THREE.NoColorSpace;
    pm.anisotropy = 4;

    // malha: grade de 1 m em (u, v) cobrindo o piso + 1 m de borda (por baixo do chão vizinho)
    const pos: number[] = [], puv: number[] = [];
    const vert = (u: number, v: number) => {
      const [x, z] = this.w(u, v);
      pos.push(x, this.floorAt(x, z), z);
      puv.push(u, v);
    };
    for (let u = 5; u < 161; u++)
      for (let v = 5; v < 99; v++) {
        if (!insideRect(u + 0.5, v + 0.5, 1)) continue;
        vert(u, v); vert(u, v + 1); vert(u + 1, v);
        vert(u + 1, v); vert(u, v + 1); vert(u + 1, v + 1);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('puv', new THREE.Float32BufferAttribute(puv, 2));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const mat = new THREE.MeshLambertMaterial({ color: '#ffffff', polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const C = (h: string) => new THREE.Color(h);
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, {
        uPMap: { value: pm }, uPSize: { value: new THREE.Vector2(UMAX, VMAX) },
        uStone: { value: tex.sidewalk.map }, uStoneAvg: { value: tex.sidewalk.avg },
        uGrassT: { value: tex.grass.map }, uGrassAvg: { value: tex.grass.avg },
        uBlack: { value: C('#2c2b2a') }, uWhite: { value: C('#d9d3c6') }, uCobA: { value: C('#b09a8c') }, uCobB: { value: C('#8f8783') },
        uGrass: { value: C('#7aa04c') }, uCurb: { value: C('#e4e1da') },
      });
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 puv;\nvarying vec2 vP;\nvarying vec2 vW;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = puv;\nvW = position.xz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vP;
          varying vec2 vW;
          uniform sampler2D uPMap, uStone, uGrassT;
          uniform vec2 uPSize;
          uniform vec3 uStoneAvg, uGrassAvg, uBlack, uWhite, uCobA, uCobB, uGrass, uCurb;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec4 pm = texture2D(uPMap, vP / uPSize);
          vec3 dStone = clamp(texture2D(uStone, vW / 1.3).rgb / uStoneAvg, 0.0, 2.5);
          vec3 dGrass = clamp(texture2D(uGrassT, vW / 4.0).rgb / uGrassAvg, 0.0, 2.5);
          // ondas de pedra portuguesa (preto e branco) correndo ao longo da avenida
          float wv = (vP.y + 0.8 * sin(vP.x * 1.85)) / 2.3;
          float fw = fwidth(wv) + 1e-4;
          float black = smoothstep(-fw, fw, abs(fract(wv) - 0.5) - 0.25);
          vec3 wave = mix(uWhite, uBlack, black);
          // ladrilhado em xadrez na diagonal (como em volta da fonte)
          vec2 q = vec2(vP.x + vP.y, vP.x - vP.y) / 3.6;
          float ck = mod(floor(q.x) + floor(q.y), 2.0);
          vec3 cob = mix(uCobA, uCobB, ck);
          vec3 col = mix(cob, wave, pm.g) * mix(vec3(1.0), dStone, 0.7);
          col = mix(col, uGrass * dGrass, pm.r);
          col = mix(col, uCurb * mix(vec3(1.0), dStone, 0.4), pm.b);
          diffuseColor.rgb = col;`,
        );
    };
    mat.customProgramCacheKey = () => 'praca-floor';
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // ---------- muros de arrimo e muretas ----------
  private buildWalls(parts: Parts, physics: RAPIER.World) {
    const wallC = new THREE.Color('#d6d2c7'), capC = new THREE.Color('#f1efe9');
    const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
    for (let e = 0; e < PIT.length; e++) {
      const [ua, va] = PIT[e], [ub, vb] = PIT[(e + 1) % PIT.length];
      const len = Math.hypot(ub - ua, vb - va);
      const du = (ub - ua) / len, dv = (vb - va) / len;
      // normal para fora do piso: o anel PIT é anti-horário em (u, v), então fora = (dv, -du)
      const ou = dv, ov = -du;
      const parapet = PARAPET.has(e);
      const face = e === SCHOOL_EDGE ? new THREE.Color('#3f6e3c') : wallC;
      for (let s = 0; s < len; s += 1) {
        const u0 = ua + du * s, v0 = va + dv * s, u1 = ua + du * (s + 1), v1 = va + dv * (s + 1);
        const um = (u0 + u1) / 2;
        const inStairs = e === 0 && um > STAIRS.u0 && um < STAIRS.u1;
        const [x0, z0] = this.w(u0, v0), [x1, z1] = this.w(u1, v1);
        const g0 = this.raw(x0, z0), g1 = this.raw(x1, z1);
        const depth = Math.max(g0, g1) - this.floor;
        if (depth < 0.04) continue;
        const rail = parapet && !inStairs && depth > 0.3 ? 0.85 : 0.08;
        const t0 = g0 + rail, t1 = g1 + rail;
        const f = this.floor - 0.05;
        // face interna (de frente para a praça)
        parts.quad([x0, f, z0], [x1, f, z1], [x1, t1, z1], [x0, t0, z0], face);
        // topo e face externa (a mureta fica 25 cm para fora)
        const [x0o, z0o] = this.w(u0 + ou * 0.25, v0 + ov * 0.25), [x1o, z1o] = this.w(u1 + ou * 0.25, v1 + ov * 0.25);
        parts.quad([x0, t0, z0], [x1, t1, z1], [x1o, t1, z1o], [x0o, t0, z0o], capC);
        parts.quad([x0o, g0 - 0.1, z0o], [x1o, g1 - 0.1, z1o], [x1o, t1, z1o], [x0o, t0, z0o], wallC);
        // colisor: caixa de 30 cm no alinhamento do muro
        const [cx, cz] = this.w((u0 + u1) / 2 + ou * 0.1, (v0 + v1) / 2 + ov * 0.1);
        const top = Math.max(t0, t1), hy = (top - f) / 2;
        const [ex, ez] = [this.w(u1, v1)[0] - this.w(u0, v0)[0], this.w(u1, v1)[1] - this.w(u0, v0)[1]];
        q.setFromAxisAngle(up, Math.atan2(-ez, ex));
        physics.createCollider(RAPIER.ColliderDesc.cuboid(0.5, hy, 0.17).setTranslation(cx, f + hy, cz).setRotation(q));
      }
    }
  }

  // ---------- escadaria com balaustrada ----------
  private buildStairs(parts: Parts, physics: RAPIER.World) {
    const { u0, u1, riser, tread } = STAIRS;
    const v0 = PIT[0][1];
    const top = this.stairTop, bottom = this.floor;
    const n = Math.max(2, Math.round((top - bottom) / riser));
    const rz = (top - bottom) / n;
    const run = (n - 1) * tread;
    const yaw = Math.atan2(-this.uz, this.ux); // +X local = u
    const step = new THREE.Color('#c9c5bb'), nose = new THREE.Color('#e9e6df'), white = new THREE.Color('#f4f3ef');
    const m4 = new THREE.Matrix4(), rot = new THREE.Matrix4().makeRotationY(yaw);
    const put = (g: THREE.BufferGeometry, c: THREE.ColorRepresentation, u: number, y: number, v: number, extra?: THREE.Matrix4) => {
      const [x, z] = this.w(u, v);
      m4.makeTranslation(x, y, z).multiply(rot);
      if (extra) m4.multiply(extra);
      parts.add(g, c, m4);
    };
    const W = u1 - u0, um = (u0 + u1) / 2;
    for (let k = 0; k < n - 1; k++) {
      const yt = top - (k + 1) * rz;
      const vc = v0 + (k + 0.5) * tread;
      put(new THREE.BoxGeometry(W, yt - bottom + 0.05, tread), step, um, (yt + bottom - 0.05) / 2, vc);
      put(new THREE.BoxGeometry(W, 0.03, 0.06), nose, um, yt + 0.01, vc - tread / 2 + 0.03); // focinho do degrau
    }
    // balaustradas laterais (muretas inclinadas com o fim arredondado) e corrimão central
    const slope = new THREE.Matrix4().makeRotationX(Math.atan2(top - bottom, run));
    const L = Math.hypot(run, top - bottom);
    for (const us of [u0 - 0.18, u1 + 0.18]) {
      put(new THREE.BoxGeometry(0.36, 0.95, L + 0.2), white, us, (top + bottom) / 2 + 0.47, v0 + run / 2, slope);
      put(new THREE.BoxGeometry(0.36, top - bottom + 0.9, 0.4), white, us, (top + bottom + 0.9) / 2 - 0.05, v0 + 0.2); // pilar no alto
      put(new THREE.CylinderGeometry(0.3, 0.36, 0.95, 12), white, us, bottom + 0.47, v0 + run + 0.2); // pilar arredondado embaixo
      // baixo da balaustrada (preenche até o piso)
      put(new THREE.BoxGeometry(0.34, 1, run).applyMatrix4(new THREE.Matrix4().makeTranslation(0, -0.5, 0)), white, us, (top + bottom) / 2, v0 + run / 2, slope);
      const [cx, cz] = this.w(us, v0 + run / 2);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().multiplyMatrices(rot, slope));
      physics.createCollider(RAPIER.ColliderDesc.cuboid(0.18, 0.75, L / 2 + 0.1).setTranslation(cx, (top + bottom) / 2 + 0.3, cz).setRotation(q));
    }
    for (let k = 0; k <= 3; k++) {
      const v = v0 + 0.15 + (run - 0.3) * (k / 3), y = top - (top - bottom) * ((v - v0) / run);
      put(new THREE.CylinderGeometry(0.035, 0.035, 0.9, 6), '#8f9496', um, y + 0.45, v);
    }
    put(new THREE.CylinderGeometry(0.04, 0.04, L, 6).rotateX(Math.PI / 2), '#a7acae', um, (top + bottom) / 2 + 0.9, v0 + run / 2, slope);

    // rampa invisível para o carro descer a escadaria
    const xAxis = new THREE.Vector3(this.ux, 0, this.uz);
    const zAxis = new THREE.Vector3(this.nx * run, -(top - bottom), this.nz * run).normalize();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
    const [cx, cz] = this.w(um, v0 + run / 2);
    const c = new THREE.Vector3(cx, (top + bottom) / 2, cz).addScaledVector(yAxis, -0.12);
    physics.createCollider(RAPIER.ColliderDesc.cuboid(W / 2, 0.12, L / 2 + 0.15).setTranslation(c.x, c.y, c.z).setRotation(q));
  }

  // ---------- fonte ----------
  private buildFountain(parts: Parts, scene: THREE.Scene, physics: RAPIER.World) {
    const [cx, cz] = this.w(FOUNTAIN.u, FOUNTAIN.v);
    const R = FOUNTAIN.r;
    let gmin = Infinity, gmax = -Infinity;
    for (let a = 0; a < 16; a++) {
      const g = this.floorAt(cx + Math.cos((a / 16) * Math.PI * 2) * R, cz + Math.sin((a / 16) * Math.PI * 2) * R);
      gmin = Math.min(gmin, g); gmax = Math.max(gmax, g);
    }
    const rimTop = gmax + 0.45, waterY = rimTop - 0.14, base = gmin - 0.2;
    const m4 = new THREE.Matrix4();
    const at = (y: number) => m4.makeTranslation(cx, y, cz);
    const rim = '#dcd8cf', tile = '#2f86c2', tileLight = '#5fb2de', tileDark = '#1f5f96';
    // borda do tanque: parede externa, interna e topo
    parts.add(new THREE.CylinderGeometry(R, R, rimTop - base, 40, 1, true), rim, at((rimTop + base) / 2));
    parts.add(new THREE.CylinderGeometry(R - 0.35, R - 0.35, rimTop - waterY + 0.2, 40, 1, true), '#bfbab0', at((rimTop + waterY - 0.2) / 2));
    parts.add(new THREE.RingGeometry(R - 0.35, R, 40).rotateX(-Math.PI / 2), rim, at(rimTop));
    // escultura azul no meio: tambor, prato largo e coroa
    parts.add(new THREE.CylinderGeometry(1.25, 1.45, 1.1, 24), tile, at(waterY + 0.55));
    parts.add(new THREE.CylinderGeometry(2.7, 1.6, 0.5, 32), tileLight, at(waterY + 1.35));
    parts.add(new THREE.CylinderGeometry(2.75, 2.75, 0.18, 32), tileDark, at(waterY + 1.66));
    parts.add(new THREE.CylinderGeometry(1.0, 1.3, 0.55, 24), tile, at(waterY + 2.0));
    parts.add(new THREE.CylinderGeometry(0.35, 0.5, 0.35, 12), tileLight, at(waterY + 2.45));
    // bocais dos jatos em volta
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      parts.add(new THREE.CylinderGeometry(0.08, 0.12, 0.2, 8), '#6f7477', m4.makeTranslation(cx + Math.cos(a) * 4.2, waterY + 0.05, cz + Math.sin(a) * 4.2));
    }
    physics.createCollider(RAPIER.ColliderDesc.cylinder((rimTop - base) / 2, R).setTranslation(cx, (rimTop + base) / 2, cz));

    // espelho d'água
    const water = new THREE.Mesh(
      new THREE.CircleGeometry(R - 0.35, 40).rotateX(-Math.PI / 2).translate(cx, waterY, cz),
      new THREE.MeshStandardMaterial({ color: '#3d8fae', roughness: 0.12, metalness: 0.1, envMapIntensity: 3 }),
    );
    water.receiveShadow = true;

    // jatos: partículas em parábola calculadas no shader (nenhum custo de CPU por quadro)
    const P: number[] = [], V: number[] = [], PH: number[] = [], LF: number[] = [];
    const rnd = (() => { let s = 12345; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
    const g = 9.81;
    const jet = (x: number, y: number, z: number, vx: number, vy: number, vz: number, spread: number, count: number) => {
      for (let i = 0; i < count; i++) {
        const sy = vy * (0.92 + rnd() * 0.12);
        const life = (sy + Math.sqrt(sy * sy + 2 * g * Math.max(0.05, y - waterY + 0.05))) / g;
        P.push(x, y, z);
        V.push(vx + (rnd() - 0.5) * spread, sy, vz + (rnd() - 0.5) * spread);
        PH.push(rnd());
        LF.push(life);
      }
    };
    jet(cx, waterY + 2.6, cz, 0, 7.2, 0, 0.5, 320); // jato central
    for (let k = 0; k < 24; k++) { // cortina caindo do prato
      const a = (k / 24) * Math.PI * 2;
      jet(cx + Math.cos(a) * 2.75, waterY + 1.6, cz + Math.sin(a) * 2.75, Math.cos(a) * 0.9, 0.2, Math.sin(a) * 0.9, 0.15, 14);
    }
    for (let k = 0; k < 8; k++) { // jatos em volta
      const a = (k / 8) * Math.PI * 2;
      jet(cx + Math.cos(a) * 4.2, waterY + 0.1, cz + Math.sin(a) * 4.2, -Math.cos(a) * 0.35, 5.4, -Math.sin(a) * 0.35, 0.25, 80);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    pg.setAttribute('vel', new THREE.Float32BufferAttribute(V, 3));
    pg.setAttribute('phase', new THREE.Float32BufferAttribute(PH, 1));
    pg.setAttribute('life', new THREE.Float32BufferAttribute(LF, 1));
    pg.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, waterY + 2, cz), 8);
    const pmat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uWater: { value: waterY } },
      vertexShader: `
        uniform float uTime, uWater;
        attribute vec3 vel;
        attribute float phase, life;
        varying float vA;
        void main() {
          float t = fract(uTime / life + phase) * life;
          vec3 p = position + vel * t + vec3(0.0, -4.905 * t * t, 0.0);
          vA = (1.0 - 0.6 * t / life) * step(uWater - 0.05, p.y);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(110.0 / -mv.z, 1.5, 22.0);
        }`,
      fragmentShader: `
        varying float vA;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = dot(c, c);
          if (d > 0.25 || vA <= 0.0) discard;
          gl_FragColor = vec4(0.86, 0.94, 1.0, 0.5 * vA * (1.0 - d * 3.0));
        }`,
      transparent: true,
      depthWrite: false,
    });
    const pts = new THREE.Points(pg, pmat);
    pts.onBeforeRender = () => { pmat.uniforms.uTime.value = performance.now() / 1000; };
    scene.add(pts);
    return water;
  }

  // ---------- bancos, postes de globo e palmeiras em volta da fonte ----------
  private buildProps(parts: Parts, glow: Parts, physics: RAPIER.World) {
    const up = new THREE.Vector3(0, 1, 0);
    const m4 = new THREE.Matrix4(), rot = new THREE.Matrix4();
    const place = (ang: number, r: number) => {
      const u = FOUNTAIN.u + Math.cos(ang) * r, v = FOUNTAIN.v + Math.sin(ang) * r;
      const [x, z] = this.w(u, v);
      return { x, z, y: this.floorAt(x, z) };
    };
    // yaw que leva o +X local para a direção (du, dv) do referencial da praça
    const yawFor = (du: number, dv: number) => Math.atan2(-(this.uz * du + this.nz * dv), this.ux * du + this.nx * dv);
    // bancos de concreto tangentes ao círculo
    for (let k = 0; k < 8; k++) {
      const ang = ((k + 0.5) / 8) * Math.PI * 2;
      const p = place(ang, 10.5);
      const yaw = yawFor(-Math.sin(ang), Math.cos(ang)); // tangente ao círculo
      rot.makeRotationY(yaw);
      m4.makeTranslation(p.x, p.y + 0.45, p.z).multiply(rot);
      parts.add(new THREE.BoxGeometry(3.2, 0.1, 0.5), '#d3cfc6', m4);
      for (const lx of [-1.2, 1.2]) {
        m4.makeTranslation(p.x, p.y + 0.2, p.z).multiply(rot).multiply(new THREE.Matrix4().makeTranslation(lx, 0, 0));
        parts.add(new THREE.BoxGeometry(0.18, 0.42, 0.4), '#bdb8ae', m4);
      }
      physics.createCollider(RAPIER.ColliderDesc.cuboid(1.6, 0.25, 0.25).setTranslation(p.x, p.y + 0.25, p.z).setRotation(new THREE.Quaternion().setFromAxisAngle(up, yaw)));
    }
    // postes de globo
    for (let k = 0; k < 6; k++) {
      const p = place((k / 6) * Math.PI * 2 + 0.3, 13.5);
      parts.add(new THREE.BoxGeometry(0.4, 0.3, 0.4), '#e6e3dc', m4.makeTranslation(p.x, p.y + 0.15, p.z));
      parts.add(new THREE.CylinderGeometry(0.05, 0.08, 3.7, 8), '#1c1c1c', m4.makeTranslation(p.x, p.y + 2.1, p.z));
      glow.add(new THREE.SphereGeometry(0.34, 14, 10).scale(1, 0.82, 1), '#fff1d2', m4.makeTranslation(p.x, p.y + 4.15, p.z));
      physics.createCollider(RAPIER.ColliderDesc.cylinder(1.9, 0.12).setTranslation(p.x, p.y + 1.9, p.z));
    }
    // palmeiras imperiais
    for (let k = 0; k < 4; k++) {
      const p = place((k / 4) * Math.PI * 2 + Math.PI / 4, 8.2);
      palm(parts, physics, p.x, p.y, p.z, 8.5 + (k % 2) * 1.5, k);
    }
  }
}

/** Palmeira imperial: tronco liso, palmito verde e folhas em dois trechos (sobe e cai). */
export function palm(parts: Parts, physics: RAPIER.World, x: number, y: number, z: number, H: number, seed: number) {
  const m4 = new THREE.Matrix4();
  parts.add(new THREE.CylinderGeometry(0.17, 0.27, H, 8), '#8c8577', m4.makeTranslation(x, y + H / 2, z));
  parts.add(new THREE.CylinderGeometry(0.2, 0.19, 1.2, 8), '#5f7d3a', m4.makeTranslation(x, y + H + 0.4, z)); // palmito
  for (let f = 0; f < 12; f++) {
    const r1 = new THREE.Matrix4().makeRotationY((f / 12) * Math.PI * 2 + seed);
    const seg = (len: number, pitch: number, ox: number, oy: number, wid: number) => {
      const g = new THREE.BoxGeometry(len, 0.05, wid).translate(len / 2, 0, 0);
      const m = new THREE.Matrix4().makeTranslation(x, y + H + 0.9, z).multiply(r1)
        .multiply(new THREE.Matrix4().makeTranslation(ox, oy, 0))
        .multiply(new THREE.Matrix4().makeRotationZ(pitch));
      parts.add(g, f % 2 ? '#4e7a2e' : '#5d8a36', m);
    };
    seg(2.1, 0.5, 0, 0, 0.6);
    seg(2.5, -0.45, 2.1 * Math.cos(0.5), 2.1 * Math.sin(0.5), 0.5);
  }
  physics.createCollider(RAPIER.ColliderDesc.cylinder(H / 2, 0.25).setTranslation(x, y + H / 2, z));
}
