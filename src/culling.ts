import * as THREE from 'three';

/**
 * Esconde o que está longe da câmera (casas, árvores, marcos...).
 * Os objetos são agrupados em células de CELL metros; cada célula vira um THREE.Group cuja visibilidade
 * é ligada/desligada pela distância. Assim o `visible` dos próprios objetos continua livre para o código deles.
 * Os grupos têm renderOrder alto: o chão e o asfalto (grupo 0) são desenhados antes das casas.
 */
const CELL = 200;
/** Objetos maiores que isso (malhas que cobrem a cidade toda) ficam fora do culling. */
const MAX_RADIUS = CELL * 1.5;

export class DistanceCuller {
  private cells = new Map<string, { group: THREE.Group; center: THREE.Vector3; radius: number }>();
  private lastX = Infinity;
  private lastZ = Infinity;
  private lastRange = -1;
  /** Distância (m) a partir da qual as células somem. */
  range = 350;

  constructor(private scene: THREE.Scene, private order = 10) {}

  /** Coloca o objeto (já no scene, com a transformação final) na célula do seu centro. Devolve false se não couber. */
  add(obj: THREE.Object3D) {
    // posicionados à mão a cada quadro (ex.: pool de placas com texto): ficam de fora
    if (!obj.matrixAutoUpdate || !obj.frustumCulled) return false;
    const im = obj as THREE.InstancedMesh;
    // instâncias espalhadas por uma área grande (postes, túmulos, placas): uma InstancedMesh por célula
    if (im.isInstancedMesh && im.parent === this.scene && (boundsOf(im)?.radius ?? 0) > CELL) return this.split(im);
    const sphere = boundsOf(obj);
    if (!sphere || sphere.radius > MAX_RADIUS) return false;
    const k = `${Math.floor(sphere.center.x / CELL)},${Math.floor(sphere.center.z / CELL)}`;
    let c = this.cells.get(k);
    if (!c) {
      const group = new THREE.Group();
      group.renderOrder = this.order;
      this.scene.add(group);
      c = { group, center: sphere.center.clone(), radius: 0 };
      this.cells.set(k, c);
    }
    // o objeto está no scene sem pai intermediário e o grupo fica na origem: a transformação não muda
    c.group.add(obj);
    // esfera da célula: centro fixo no primeiro objeto, raio cresce para cobrir os demais
    c.radius = Math.max(c.radius, c.center.distanceTo(sphere.center) + sphere.radius);
    return true;
  }

  private split(im: THREE.InstancedMesh) {
    const byCell = new Map<string, number[]>();
    const m4 = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (let i = 0; i < im.count; i++) {
      im.getMatrixAt(i, m4);
      p.setFromMatrixPosition(m4).applyMatrix4(im.matrixWorld);
      const k = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
      if (!byCell.has(k)) byCell.set(k, []);
      byCell.get(k)!.push(i);
    }
    const col = new THREE.Color();
    for (const ids of byCell.values()) {
      const part = new THREE.InstancedMesh(im.geometry, im.material, ids.length);
      part.castShadow = im.castShadow;
      part.receiveShadow = im.receiveShadow;
      part.renderOrder = im.renderOrder;
      part.customDepthMaterial = im.customDepthMaterial;
      part.customDistanceMaterial = im.customDistanceMaterial;
      part.matrix.copy(im.matrix);
      part.matrix.decompose(part.position, part.quaternion, part.scale);
      ids.forEach((i, n) => {
        im.getMatrixAt(i, m4);
        part.setMatrixAt(n, m4);
        if (im.instanceColor) { im.getColorAt(i, col); part.setColorAt(n, col); }
      });
      part.computeBoundingSphere();
      this.scene.add(part);
      this.add(part);
    }
    im.removeFromParent();
    return true;
  }

  /** Move para o culling todos os filhos do scene a partir do índice `from` (os que não couberem ficam onde estão). */
  adopt(from: number, skip: Set<THREE.Object3D> = new Set()) {
    const added = this.scene.children.slice(from).filter((o) => !skip.has(o) && !(o as THREE.Group).isGroup);
    for (const o of added) this.add(o);
    this.freeze();
  }

  /**
   * Tudo nas células é estático: calcula as matrizes uma vez e corta o grupo da atualização por quadro
   * (o three.js recalcularia a matriz de cada um dos milhares de objetos a cada quadro, mesmo escondidos).
   */
  private freeze() {
    for (const { group } of this.cells.values()) {
      group.updateMatrixWorld(true);
      group.traverse((o) => (o.matrixAutoUpdate = false));
      group.updateMatrixWorld = () => {};
    }
  }

  update(x: number, z: number) {
    // só recalcula quando a câmera anda alguns metros (ou o alcance muda)
    if (Math.abs(x - this.lastX) < 4 && Math.abs(z - this.lastZ) < 4 && this.range === this.lastRange) return;
    this.lastX = x;
    this.lastZ = z;
    this.lastRange = this.range;
    for (const c of this.cells.values()) {
      const d = Math.hypot(c.center.x - x, c.center.z - z) - c.radius;
      c.group.visible = d < this.range;
    }
  }
}

function boundsOf(obj: THREE.Object3D) {
  const mesh = obj as THREE.Mesh;
  if (!mesh.geometry) return null;
  if ((mesh as unknown as THREE.InstancedMesh).isInstancedMesh) {
    const im = mesh as unknown as THREE.InstancedMesh;
    if (!im.boundingSphere) im.computeBoundingSphere();
    return im.boundingSphere ? im.boundingSphere.clone().applyMatrix4(im.matrixWorld) : null;
  }
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  const s = mesh.geometry.boundingSphere;
  if (!s || !isFinite(s.radius)) return null;
  obj.updateMatrixWorld();
  return s.clone().applyMatrix4(obj.matrixWorld);
}
