import * as THREE from 'three';

/**
 * Caminhão e ônibus low-poly: cada peça do modelo é um InstancedMesh,
 * então N veículos custam só algumas chamadas de desenho por tipo.
 * (pessoas, cachorros, carros, motos e bicicletas ficam em crowd.ts)
 * +X = frente, y = 0 no chão.
 */
export type ColorKey = 'fixed' | 'body';
export type Anim = 'wheel';
interface Part { geo: THREE.BufferGeometry; key: ColorKey; color?: string; glow?: boolean; m: THREE.Matrix4; anim?: Anim }
export interface Colors { body?: THREE.Color }

const T = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const wheel = (r: number, w: number) => new THREE.CylinderGeometry(r, r, w, 12).rotateX(Math.PI / 2);

function part(geo: THREE.BufferGeometry, key: ColorKey, x: number, y: number, z: number, o: Partial<Part> = {}): Part {
  return { geo, key, m: T(x, y, z), ...o };
}

export const MODELS = {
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

  /** world = matriz do veículo; spin = giro das rodas. */
  set(i: number, world: THREE.Matrix4, spin = 0) {
    this.used.add(i);
    this.parts.forEach((p, k) => {
      const local = p.anim ? this.tmp.copy(p.m).multiply(this.tmp2.makeRotationZ(-spin)) : p.m;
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
