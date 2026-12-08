import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Parts } from './praca';

/** Peças comuns aos prédios feitos à mão a partir das fotos (Matriz, NAC, esquina da Rui Barbosa). */

export type H = (x: number, z: number) => number;
export type XZ = [number, number];
export type Styles = Map<number, { wall?: string; roof?: string; skip?: boolean; flat?: boolean; kind?: number; h?: number }>;

/** Referencial local: s ao longo de `a`, t ao longo de `n` (os dois unitários e perpendiculares). */
export class Frame {
  constructor(readonly o: XZ, readonly a: XZ, readonly n: XZ) {}
  w(s: number, t: number): XZ {
    return [this.o[0] + s * this.a[0] + t * this.n[0], this.o[1] + s * this.a[1] + t * this.n[1]];
  }
  l(x: number, z: number): XZ {
    const dx = x - this.o[0], dz = z - this.o[1];
    return [dx * this.a[0] + dz * this.a[1], dx * this.n[0] + dz * this.n[1]];
  }
  /** yaw que faz o +Z local de um objeto apontar para a direção (ds, dt) do referencial */
  yaw(ds: number, dt: number) {
    const x = ds * this.a[0] + dt * this.n[0], z = ds * this.a[1] + dt * this.n[1];
    return Math.atan2(x, z);
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/** Malha + colisores de um prédio feito de caixas. */
export class Kit {
  readonly parts = new Parts();
  readonly group = new THREE.Group();
  constructor(readonly f: Frame, private readonly physics: RAPIER.World) {}

  /** Caixa centrada em (s, y, t): `w` ao longo de s, `d` ao longo de t (antes de girar `turn` rad). */
  box(s: number, y: number, t: number, w: number, h: number, d: number, color: string, solid = false, turn = 0) {
    const [x, z] = this.f.w(s, t);
    const yaw = this.f.yaw(0, 1) + turn;
    // +Z local = t; +X local = (cos, -sin)(yaw) = -s ou +s conforme o referencial, a caixa é simétrica
    this.parts.add(new THREE.BoxGeometry(w, h, d), color, new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(yaw)));
    if (solid) this.physics.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y, z).setRotation(new THREE.Quaternion().setFromAxisAngle(UP, yaw)));
  }
  geo(g: THREE.BufferGeometry, s: number, y: number, t: number, color: string, turn = 0) {
    const [x, z] = this.f.w(s, t);
    this.parts.add(g, color, new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(this.f.yaw(0, 1) + turn)));
  }
  collider(s: number, y: number, t: number, w: number, h: number, d: number) {
    const [x, z] = this.f.w(s, t);
    this.physics.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y, z).setRotation(new THREE.Quaternion().setFromAxisAngle(UP, this.f.yaw(0, 1))));
  }
  /** Painel com textura, voltado para (ds, dt); `u` = deslocamento ao longo da face, à direita de quem olha. */
  panel(tex: THREE.Texture, s: number, y: number, t: number, w: number, h: number, ds: number, dt: number, transparent = false) {
    const [x, z] = this.f.w(s, t);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: tex, transparent, alphaTest: transparent ? 0.5 : 0 }));
    m.position.set(x, y, z);
    m.rotation.y = this.f.yaw(ds, dt);
    m.receiveShadow = true;
    this.group.add(m);
  }
  /** Caixa entre dois pontos (s0, t0) → (s1, t1), em qualquer direção (para arcos e muretas curvas). */
  seg(s0: number, t0: number, s1: number, t1: number, y: number, h: number, d: number, color: string, solid = false) {
    const [x0, z0] = this.f.w(s0, t0), [x1, z1] = this.f.w(s1, t1);
    const len = Math.hypot(x1 - x0, z1 - z0), yaw = Math.atan2(-(z1 - z0), x1 - x0);
    const x = (x0 + x1) / 2, z = (z0 + z1) / 2;
    this.parts.add(new THREE.BoxGeometry(len + d * 0.5, h, d), color, new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(yaw)));
    if (solid) this.physics.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, h / 2, d / 2).setTranslation(x, y, z).setRotation(new THREE.Quaternion().setFromAxisAngle(UP, yaw)));
  }
  /** Tubo fino entre dois pontos 3D (s, y, t) — treliças, corrimãos inclinados. */
  tube(s0: number, y0: number, t0: number, s1: number, y1: number, t1: number, r: number, color: string) {
    const [x0, z0] = this.f.w(s0, t0), [x1, z1] = this.f.w(s1, t1);
    const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1);
    const d = b.clone().sub(a), L = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
    const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1));
    this.parts.add(new THREE.CylinderGeometry(r, r, L, 4, 1, true), color, m);
  }
  finish(scene: THREE.Scene) {
    const m = this.parts.mesh(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    if (m) { m.castShadow = m.receiveShadow = true; this.group.add(m); }
    scene.add(this.group);
  }
}

/** Canvas em metros: desenha com `ppm` pixels por metro e devolve a textura. */
export function paint(wm: number, hm: number, ppm: number, draw: (g: CanvasRenderingContext2D, p: number) => void) {
  const c = document.createElement('canvas');
  c.width = Math.round(wm * ppm);
  c.height = Math.round(hm * ppm);
  const g = c.getContext('2d')!;
  draw(g, ppm);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Arco romano (janela/porta) com o topo em semicírculo, em pixels. */
export function arch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.beginPath();
  g.moveTo(x, y + h);
  g.lineTo(x, y + w / 2);
  g.arc(x + w / 2, y + w / 2, w / 2, Math.PI, 0);
  g.lineTo(x + w, y + h);
  g.closePath();
}

/** Piso (grade de 1 m) sobre o terreno, nas células onde `inside(s, t)`; textura repetida a cada `rep` m. */
export function floor(f: Frame, H: H, s0: number, s1: number, t0: number, t1: number, inside: (s: number, t: number) => boolean, tex: THREE.Texture, rep: XZ, lift = 0.05) {
  const pos: number[] = [], uv: number[] = [];
  const v = (s: number, t: number) => {
    const [x, z] = f.w(s, t);
    pos.push(x, H(x, z) + lift, z);
    uv.push(s / rep[0], t / rep[1]);
  };
  for (let s = Math.floor(s0); s < s1; s++)
    for (let t = Math.floor(t0); t < t1; t++) {
      if (!inside(s + 0.5, t + 0.5)) continue;
      v(s, t); v(s + 1, t); v(s, t + 1);
      v(s + 1, t); v(s + 1, t + 1); v(s, t + 1);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  // os triângulos podem ter saído de costas, dependendo do sentido do referencial
  const nrm = geo.getAttribute('normal');
  if (nrm.count && nrm.getY(0) < 0) {
    const p = geo.getAttribute('position').array as Float32Array, q = geo.getAttribute('uv').array as Float32Array;
    for (let i = 0; i < p.length; i += 9) for (let k = 0; k < 3; k++) [p[i + 3 + k], p[i + 6 + k]] = [p[i + 6 + k], p[i + 3 + k]];
    for (let i = 0; i < q.length; i += 6) for (let k = 0; k < 2; k++) [q[i + 2 + k], q[i + 4 + k]] = [q[i + 4 + k], q[i + 2 + k]];
    geo.computeVertexNormals();
  }
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.receiveShadow = true;
  return m;
}

/** Ondas de pedra portuguesa (duas cores), um ladrilho de `w` × `h` m que se repete. */
export function waves(a: string, b: string, w = 3.4, h = 4.6) {
  return paint(w, h, 48, (g, p) => {
    const img = g.createImageData(g.canvas.width, g.canvas.height);
    const A = new THREE.Color(a), B = new THREE.Color(b);
    for (let j = 0; j < img.height; j++)
      for (let i = 0; i < img.width; i++) {
        const u = i / p, v = j / p;
        const wv = (v + 0.8 * Math.sin((u / w) * Math.PI * 2)) / (h / 2);
        const c = wv - Math.floor(wv) < 0.5 ? A : B;
        const n = 0.9 + 0.2 * (((i * 7919 + j * 104729) % 97) / 97); // pedrinhas
        const k = (j * img.width + i) * 4;
        img.data[k] = c.r * 255 * n; img.data[k + 1] = c.g * 255 * n; img.data[k + 2] = c.b * 255 * n; img.data[k + 3] = 255;
      }
    g.putImageData(img, 0, 0);
  });
}

export function centroid(map: MapData, i: number): XZ {
  const p = map.buildings[i].p;
  let x = 0, z = 0;
  for (let k = 0; k < p.length; k += 2) { x += p[k]; z += p[k + 1]; }
  return [x / (p.length / 2), z / (p.length / 2)];
}

/** Prédios do mapa com algum vértice (ou o centro) dentro da região (s, t). */
export function buildingsIn(map: MapData, f: Frame, test: (s: number, t: number) => boolean) {
  const out: number[] = [];
  map.buildings.forEach((b, i) => {
    const c = centroid(map, i);
    if (Math.hypot(c[0] - f.o[0], c[1] - f.o[1]) > 200) return;
    let hit = test(...f.l(...c));
    for (let k = 0; k < b.p.length && !hit; k += 2) hit = test(...f.l(b.p[k], b.p[k + 1]));
    if (hit) out.push(i);
  });
  return out;
}

/** Uma via com esse nome: o vértice vizinho de `p` (para saber a direção de cada braço do cruzamento). */
export function armsAt(map: MapData, name: string, p: XZ): XZ[] {
  const out: XZ[] = [];
  for (const r of map.roads) {
    if (r.n !== name) continue;
    for (let i = 0; i < r.p.length; i += 2) {
      if (r.p[i] !== p[0] || r.p[i + 1] !== p[1]) continue;
      for (const j of [i - 2, i + 2]) if (j >= 0 && j < r.p.length) {
        const dx = r.p[j] - p[0], dz = r.p[j + 1] - p[1], L = Math.hypot(dx, dz);
        out.push([dx / L, dz / L]);
      }
    }
  }
  return out;
}

/** Telhado de duas águas: base `lx` (de lado a lado, eixo X local) × `lz` (cumeeira ao longo de Z), base em y = 0. */
export function gableGeo(lx: number, lz: number, rise: number) {
  const x = lx / 2, z = lz / 2;
  const p = [
    -x, 0, -z, 0, rise, -z, 0, rise, z, -x, 0, -z, 0, rise, z, -x, 0, z, // água esquerda
    x, 0, -z, x, 0, z, 0, rise, z, x, 0, -z, 0, rise, z, 0, rise, -z, // água direita
    -x, 0, -z, x, 0, -z, 0, rise, -z, // oitão de trás
    -x, 0, z, 0, rise, z, x, 0, z, // oitão da frente
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}

/** Cruz fina (ferro escuro) com a base em y = 0. */
export function cross(kit: Kit, s: number, y: number, t: number, H = 1.8, color = '#2b2b2b') {
  kit.box(s, y + H / 2, t, 0.14, H, 0.14, color);
  kit.box(s, y + H * 0.68, t, H * 0.5, 0.14, 0.14, color);
  kit.box(s, y + H * 0.68, t, 0.14, 0.14, H * 0.5, color);
}

/** Referencial a partir de uma aresta do prédio: origem no meio dela, t para fora, +s à direita de quem olha a fachada. */
export function edgeFrame(map: MapData, b: number, i: number) {
  const p = map.buildings[b].p, n = p.length / 2, j = (i + 1) % n;
  const L = Math.hypot(p[j * 2] - p[i * 2], p[j * 2 + 1] - p[i * 2 + 1]);
  const mx = (p[j * 2] + p[i * 2]) / 2, mz = (p[j * 2 + 1] + p[i * 2 + 1]) / 2;
  const c = centroid(map, b);
  let nx = -(p[j * 2 + 1] - p[i * 2 + 1]) / L, nz = (p[j * 2] - p[i * 2]) / L;
  if ((c[0] - mx) * nx + (c[1] - mz) * nz > 0) { nx = -nx; nz = -nz; }
  return { f: new Frame([mx, mz], [nz, -nx], [nx, nz]), len: L };
}

/** Arestas do prédio: comprimento e meio. */
export function edges(map: MapData, b: number) {
  const p = map.buildings[b].p, n = p.length / 2;
  return Array.from({ length: n }, (_, i) => {
    const j = (i + 1) % n;
    return { i, len: Math.hypot(p[j * 2] - p[i * 2], p[j * 2 + 1] - p[i * 2 + 1]), mid: [(p[j * 2] + p[i * 2]) / 2, (p[j * 2 + 1] + p[i * 2 + 1]) / 2] as XZ };
  });
}

/** Ruído claro/escuro sobre uma cor (piso de concreto, cascalho). */
export function grain(color: string, size: number, amount = 0.25) {
  return paint(size, size, 48, (g) => {
    const c = new THREE.Color(color), img = g.createImageData(g.canvas.width, g.canvas.height);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 1 - amount / 2 + amount * ((((i / 4) * 7919 + (i / 4) * (i / 4) * 31) % 101) / 101);
      img.data[i] = c.r * 255 * n; img.data[i + 1] = c.g * 255 * n; img.data[i + 2] = c.b * 255 * n; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
}
