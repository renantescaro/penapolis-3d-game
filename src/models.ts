import * as THREE from 'three';

/**
 * Modelos low-poly desenhados com InstancedMesh: cada peça do modelo é um InstancedMesh,
 * então N veículos/pedestres custam só algumas chamadas de desenho por tipo.
 * +X = frente, y = 0 no chão.
 */
export type ColorKey = 'fixed' | 'body' | 'shirt' | 'pants' | 'skin' | 'hair' | 'helmet';
export type Anim = 'legL' | 'legR' | 'armL' | 'armR' | 'wheel';
interface Part { geo: THREE.BufferGeometry; key: ColorKey; color?: string; glow?: boolean; m: THREE.Matrix4; anim?: Anim; pivot?: THREE.Vector3 }
export interface Colors { body?: THREE.Color; shirt?: THREE.Color; pants?: THREE.Color; skin?: THREE.Color; hair?: THREE.Color; helmet?: THREE.Color }

const T = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const wheel = (r: number, w: number) => new THREE.CylinderGeometry(r, r, w, 12).rotateX(Math.PI / 2);
const ring = (r: number) => new THREE.TorusGeometry(r, 0.03, 4, 16);

function part(geo: THREE.BufferGeometry, key: ColorKey, x: number, y: number, z: number, o: Partial<Part> = {}): Part {
  return { geo, key, m: T(x, y, z), ...o };
}

/** Motorista/ciclista sentado (pose fixa). */
function rider(x: number, seatY: number, helmet: boolean, leanFwd = 0.25): Part[] {
  const lean = new THREE.Matrix4().makeRotationZ(-leanFwd);
  return [
    { geo: box(0.3, 0.58, 0.4), key: 'shirt' as ColorKey, m: T(x, seatY + 0.32, 0).multiply(lean) },
    part(new THREE.SphereGeometry(0.14, 10, 8), helmet ? 'helmet' : 'skin', x + 0.12, seatY + 0.72, 0),
    ...(helmet ? [] : [part(new THREE.SphereGeometry(0.145, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), 'hair', x + 0.1, seatY + 0.75, 0)]),
    part(box(0.45, 0.15, 0.15), 'pants', x + 0.2, seatY + 0.03, 0.12),
    part(box(0.45, 0.15, 0.15), 'pants', x + 0.2, seatY + 0.03, -0.12),
    part(box(0.14, 0.45, 0.14), 'pants', x + 0.42, seatY - 0.2, 0.14),
    part(box(0.14, 0.45, 0.14), 'pants', x + 0.42, seatY - 0.2, -0.14),
    part(box(0.45, 0.09, 0.09), 'skin', x + 0.3, seatY + 0.45, 0.22),
    part(box(0.45, 0.09, 0.09), 'skin', x + 0.3, seatY + 0.45, -0.22),
  ];
}

export const MODELS = {
  car: { len: 4.2, wid: 1.75, hei: 1.5, parts: [
    part(box(4.2, 0.62, 1.75), 'body', 0, 0.62, 0),
    part(box(2.2, 0.52, 1.58), 'fixed', -0.25, 1.19, 0, { color: '#1c2630' }),
    part(box(2.0, 0.08, 1.54), 'body', -0.3, 1.48, 0),
    part(box(0.04, 0.14, 0.4), 'fixed', 2.1, 0.72, 0.58, { color: '#fff6d8', glow: true }),
    part(box(0.04, 0.14, 0.4), 'fixed', 2.1, 0.72, -0.58, { color: '#fff6d8', glow: true }),
    part(box(0.04, 0.14, 0.4), 'fixed', -2.1, 0.75, 0.6, { color: '#c0181b', glow: true }),
    part(box(0.04, 0.14, 0.4), 'fixed', -2.1, 0.75, -0.6, { color: '#c0181b', glow: true }),
    ...[[1.32, 0.8], [1.32, -0.8], [-1.3, 0.8], [-1.3, -0.8]].map(([x, z]) => part(wheel(0.33, 0.22), 'fixed', x, 0.33, z, { color: '#1b1b1b', anim: 'wheel' as Anim })),
  ] },
  moto: { len: 2.0, wid: 0.7, hei: 1.6, parts: [
    part(wheel(0.3, 0.1), 'fixed', 0.68, 0.3, 0, { color: '#151515', anim: 'wheel' }),
    part(wheel(0.3, 0.12), 'fixed', -0.68, 0.3, 0, { color: '#151515', anim: 'wheel' }),
    part(box(1.0, 0.3, 0.28), 'body', 0, 0.62, 0),
    part(box(0.45, 0.22, 0.32), 'body', 0.25, 0.82, 0),
    part(box(0.6, 0.1, 0.28), 'fixed', -0.25, 0.82, 0, { color: '#202020' }),
    part(box(0.08, 0.5, 0.06), 'fixed', 0.6, 0.75, 0, { color: '#8a8a8a' }),
    part(box(0.06, 0.06, 0.7), 'fixed', 0.55, 1.05, 0, { color: '#2a2a2a' }),
    part(box(0.04, 0.12, 0.16), 'fixed', 0.72, 0.95, 0, { color: '#fff6d8', glow: true }),
    ...rider(-0.25, 0.87, true),
  ] },
  bike: { len: 1.75, wid: 0.6, hei: 1.7, parts: [
    part(ring(0.33), 'fixed', 0.55, 0.34, 0, { color: '#1a1a1a', anim: 'wheel' }),
    part(ring(0.33), 'fixed', -0.55, 0.34, 0, { color: '#1a1a1a', anim: 'wheel' }),
    { geo: box(0.95, 0.05, 0.05), key: 'body' as ColorKey, m: T(0, 0.6, 0).multiply(new THREE.Matrix4().makeRotationZ(0.15)) },
    { geo: box(0.05, 0.55, 0.05), key: 'body' as ColorKey, m: T(-0.15, 0.55, 0).multiply(new THREE.Matrix4().makeRotationZ(-0.2)) },
    part(box(0.05, 0.5, 0.05), 'body', 0.5, 0.6, 0),
    part(box(0.06, 0.06, 0.55), 'fixed', 0.48, 0.92, 0, { color: '#2a2a2a' }),
    part(box(0.22, 0.06, 0.12), 'fixed', -0.22, 0.86, 0, { color: '#151515' }),
    ...rider(-0.22, 0.9, false, 0.35),
  ] },
  truck: { len: 7.4, wid: 2.4, hei: 3.1, parts: [
    part(box(1.9, 2.0, 2.3), 'body', 2.6, 1.55, 0),
    part(box(0.05, 0.8, 2.0), 'fixed', 3.56, 2.0, 0, { color: '#1c2630' }),
    part(box(5.2, 2.6, 2.42), 'fixed', -0.95, 1.9, 0, { color: '#e8e6e0' }),
    part(box(7.2, 0.35, 2.0), 'fixed', 0, 0.62, 0, { color: '#2b2b2b' }),
    ...[[2.6, 1.05], [2.6, -1.05], [-1.5, 1.05], [-1.5, -1.05], [-2.6, 1.05], [-2.6, -1.05]].map(([x, z]) => part(wheel(0.48, 0.32), 'fixed', x, 0.48, z, { color: '#1b1b1b', anim: 'wheel' as Anim })),
  ] },
  bus: { len: 11, wid: 2.5, hei: 3.1, parts: [
    part(box(11, 2.4, 2.5), 'body', 0, 1.65, 0),
    part(box(10.4, 0.8, 2.54), 'fixed', -0.1, 2.15, 0, { color: '#1c2630' }),
    part(box(0.05, 1.3, 2.2), 'fixed', 5.52, 1.95, 0, { color: '#1c2630' }),
    part(box(11.02, 0.25, 2.52), 'fixed', 0, 0.75, 0, { color: '#f2f2f2' }),
    ...[[3.8, 1.1], [3.8, -1.1], [-3.2, 1.1], [-3.2, -1.1]].map(([x, z]) => part(wheel(0.5, 0.32), 'fixed', x, 0.5, z, { color: '#1b1b1b', anim: 'wheel' as Anim })),
  ] },
  person: { len: 0.5, wid: 0.5, hei: 1.75, parts: [
    part(box(0.24, 0.6, 0.42), 'shirt', 0, 1.2, 0),
    part(box(0.22, 0.24, 0.2), 'skin', 0, 1.64, 0),
    part(box(0.24, 0.08, 0.22), 'hair', -0.01, 1.79, 0),
    part(box(0.06, 0.16, 0.22), 'hair', -0.11, 1.68, 0),
    part(box(0.17, 0.86, 0.16), 'pants', 0, 0.46, 0.1, { anim: 'legL', pivot: new THREE.Vector3(0, 0.9, 0) }),
    part(box(0.17, 0.86, 0.16), 'pants', 0, 0.46, -0.1, { anim: 'legR', pivot: new THREE.Vector3(0, 0.9, 0) }),
    part(box(0.12, 0.62, 0.11), 'skin', 0, 1.15, 0.27, { anim: 'armL', pivot: new THREE.Vector3(0, 1.45, 0) }),
    part(box(0.12, 0.62, 0.11), 'skin', 0, 1.15, -0.27, { anim: 'armR', pivot: new THREE.Vector3(0, 1.45, 0) }),
    part(box(0.25, 0.2, 0.44), 'shirt', 0, 1.4, 0), // ombros/manga
  ] },
};
export type ModelName = keyof typeof MODELS;

/** Um conjunto de instâncias de um modelo. */
export class Fleet {
  private meshes: THREE.InstancedMesh[] = [];
  private readonly parts: Part[];
  private readonly tmp = new THREE.Matrix4();
  private readonly tmp2 = new THREE.Matrix4();
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly used = new Set<number>();

  constructor(scene: THREE.Scene, name: ModelName, readonly capacity: number) {
    this.parts = MODELS[name].parts;
    const solid = new THREE.MeshLambertMaterial({ color: '#ffffff' });
    const glow = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    for (const p of this.parts) {
      const m = new THREE.InstancedMesh(p.geo, p.glow ? glow : solid, capacity);
      m.castShadow = !p.glow;
      m.frustumCulled = false; // instâncias se movem; a caixa envolvente não acompanha
      const c = new THREE.Color(p.color ?? '#ffffff');
      for (let i = 0; i < capacity; i++) { m.setColorAt(i, c); m.setMatrixAt(i, this.hidden); }
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(m);
      this.meshes.push(m);
    }
  }

  setColors(i: number, c: Colors) {
    this.parts.forEach((p, k) => {
      const col = p.key === 'fixed' ? null : c[p.key];
      if (col) this.meshes[k].setColorAt(i, col);
    });
    for (const m of this.meshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  /** world = matriz do veículo/pessoa; phase = ângulo de passada; spin = giro das rodas. */
  set(i: number, world: THREE.Matrix4, phase = 0, spin = 0) {
    this.used.add(i);
    this.parts.forEach((p, k) => {
      let local = p.m;
      if (p.anim) {
        let r: THREE.Matrix4;
        if (p.anim === 'wheel') r = this.tmp2.makeRotationZ(-spin);
        else {
          const a = Math.sin(phase) * (p.anim.startsWith('leg') ? 0.5 : 0.4) * (p.anim === 'legL' || p.anim === 'armR' ? 1 : -1);
          r = this.tmp2.makeRotationZ(a);
        }
        if (p.pivot) {
          local = this.tmp.makeTranslation(p.pivot.x, p.pivot.y, p.pivot.z).multiply(r).multiply(new THREE.Matrix4().makeTranslation(-p.pivot.x, -p.pivot.y, -p.pivot.z)).multiply(p.m);
        } else local = this.tmp.copy(p.m).multiply(r);
      }
      this.meshes[k].setMatrixAt(i, this.tmp2.multiplyMatrices(world, local));
    });
  }

  hide(i: number) {
    this.used.delete(i);
    for (const m of this.meshes) m.setMatrixAt(i, this.hidden);
  }

  commit() {
    // só desenha até a última instância em uso (nenhuma em uso = nenhuma chamada de desenho)
    let n = 0;
    for (const i of this.used) n = Math.max(n, i + 1);
    for (const m of this.meshes) {
      m.count = n;
      m.visible = n > 0;
      m.instanceMatrix.needsUpdate = true;
    }
  }
}
