import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { useDetailMap, type Textures } from './textures';
import { Parts, crossing, palm } from './praca';
import type { BuildingStyle } from './landmarks';

/**
 * Cemitério Santa Cruz ("Necrópole Santa Cruz", foto em exemplos/cemiterio.png): a quadra inteira entre
 * a Av. Eduardo de Castilho, a R. Elesbão, a Av. Santa Casa e a R. Tiradentes.
 *
 * - muro branco em volta (interrompido onde há casas de frente para a rua);
 * - portão na R. Tiradentes: prédio branco com laje de beiral azul, letreiro, portões azuis com cruz,
 *   cruz branca no alto e a caixa d'água cilíndrica ao lado; bancos na calçada;
 * - dentro: alameda central com palmeiras, ruas entre as quadras e milhares de túmulos (instanciados);
 *   os prediozinhos que já estão no mapa (Overture) viram capelas brancas com cruz.
 *
 * Referencial local (s, t): s ao longo da R. Tiradentes (da Eduardo de Castilho para a Santa Casa),
 * t para dentro do cemitério.
 */

type H = (x: number, z: number) => number;
type P2 = [number, number];
const NAME = 'Cemitério Santa Cruz';
const GATE = { half: 11, depth: 7, h: 3.9 };

function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number): [number, number, number] {
  const vx = bx - ax, vz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
  const px = ax + vx * t, pz = az + vz * t;
  return [Math.hypot(px - x, pz - z), px, pz];
}

export class Cemiterio {
  private readonly poly: P2[] = [];
  private readonly ox: number;
  private readonly oz: number;
  private readonly dx: number;
  private readonly dz: number;
  private readonly nx: number;
  private readonly nz: number;
  /** portão: s do centro, t da fachada (alinhamento do muro) */
  private readonly gs: number;
  private readonly gt: number;
  private readonly gateBuildings = new Set<number>();
  private readonly chapels: number[] = [];
  // grades rasterizadas (0,5 m) para testar "dentro" e "ocupado" rapidamente
  private gx0 = 0; private gz0 = 0; private gw = 0; private gh = 0;
  private inside!: Uint8Array;
  private blocked!: Uint8Array;

  static find(map: MapData) {
    const pl = map.places?.find((p) => p.n === NAME);
    if (!pl) return null;
    const W = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Tiradentes');
    const N = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Elesbão');
    const E1 = crossing(map, 'Rua Elesbão', 'Avenida Santa Maria Goreth');
    const E2 = crossing(map, 'Avenida Santa Casa', 'Rua José Rosa');
    const S = crossing(map, 'Avenida Santa Casa', 'Rua Tiradentes');
    if (!W || !N || !E1 || !E2 || !S) return null;
    return new Cemiterio(map, [W, N, E1, E2, S], ['Avenida Eduardo de Castilho', 'Rua Elesbão', '', 'Avenida Santa Casa', 'Rua Tiradentes']);
  }

  private constructor(private readonly map: MapData, corners: P2[], roads: string[]) {
    // segmentos das ruas que cercam a quadra
    const segs: { ax: number; az: number; bx: number; bz: number; hw: number; name: string }[] = [];
    for (const r of map.roads) {
      if (!roads.includes(r.n)) continue;
      for (let i = 0; i < r.p.length - 2; i += 2) segs.push({ ax: r.p[i], az: r.p[i + 1], bx: r.p[i + 2], bz: r.p[i + 3], hw: r.w / 2, name: r.n });
    }
    let cx = 0, cz = 0;
    for (const [x, z] of corners) { cx += x / corners.length; cz += z / corners.length; }
    // contorno: cada lado amostrado a cada 2 m, levado até o alinhamento (rua + calçada + folga)
    for (let k = 0; k < corners.length; k++) {
      const [ax, az] = corners[k], [bx, bz] = corners[(k + 1) % corners.length];
      const L = Math.hypot(bx - ax, bz - az), n = Math.ceil(L / 2);
      for (let i = 0; i < n; i++) {
        let x = ax + ((bx - ax) * i) / n, z = az + ((bz - az) * i) / n;
        if (roads[k]) {
          let best: [number, number, number] = [Infinity, x, z], hw = 4;
          for (const s of segs) if (s.name === roads[k]) { const d = segDist(x, z, s.ax, s.az, s.bx, s.bz); if (d[0] < best[0]) { best = d; hw = s.hw; } }
          let nx = cx - best[1], nz = cz - best[2];
          const nl = Math.hypot(nx, nz);
          // normal da rua apontando para dentro da quadra
          const s = segs.find((q) => q.name === roads[k] && segDist(best[1], best[2], q.ax, q.az, q.bx, q.bz)[0] < 0.01);
          let px = s ? -(s.bz - s.az) : nx, pz = s ? s.bx - s.ax : nz;
          const pl = Math.hypot(px, pz) || nl;
          px /= pl; pz /= pl;
          if (px * nx + pz * nz < 0) { px = -px; pz = -pz; }
          x = best[1] + px * (hw + 2.6);
          z = best[2] + pz * (hw + 2.6);
        }
        // pontos perto das esquinas que caem na calçada de outra rua são descartados (esquina chanfrada)
        if (segs.some((s) => segDist(x, z, s.ax, s.az, s.bx, s.bz)[0] < s.hw + 2.5)) continue;
        this.poly.push([x, z]);
      }
    }
    // referencial: ao longo da Tiradentes (S - W), t para dentro
    const [W, , , , S] = corners;
    const L = Math.hypot(S[0] - W[0], S[1] - W[1]);
    this.dx = (S[0] - W[0]) / L;
    this.dz = (S[1] - W[1]) / L;
    this.nx = -this.dz;
    this.nz = this.dx;
    if (this.nx * (cx - W[0]) + this.nz * (cz - W[1]) < 0) { this.nx = -this.nx; this.nz = -this.nz; }
    [this.ox, this.oz] = W;

    // portão: no s da placa, com a fachada no alinhamento do muro da Tiradentes
    const pl = map.places!.find((p) => p.n === NAME)!;
    this.gs = this.l(pl.x, pl.z)[0];
    let gt = -Infinity;
    for (const [x, z] of this.poly) { const [s, t] = this.l(x, z); if (Math.abs(s - this.gs) < 3 && t < 20) gt = Math.max(gt, t); }
    this.gt = gt > -Infinity ? gt : this.l(pl.x, pl.z)[1];

    // prédios: os do vão do portão somem; os pequenos dentro do cemitério viram capelas
    this.rasterInside();
    map.buildings.forEach((b, i) => {
      let x = 0, z = 0, a = 0;
      for (let k = 0; k < b.p.length; k += 2) {
        x += b.p[k]; z += b.p[k + 1];
        const j = (k + 2) % b.p.length;
        a += b.p[k] * b.p[j + 1] - b.p[j] * b.p[k + 1];
      }
      x /= b.p.length / 2; z /= b.p.length / 2;
      const [s, t] = this.l(x, z);
      if (Math.abs(s - this.gs) < GATE.half + 4 && t > this.gt - 4 && t < this.gt + GATE.depth + 3) { this.gateBuildings.add(i); return; }
      // pequeno ou longe das ruas (todos os cantos com 6 m de folga dentro do muro): é jazigo/capela
      const deep = Math.abs(a / 2) < 250 && b.p.every((v, k) => k % 2 === 1 ||
        [[6, 0], [-6, 0], [0, 6], [0, -6]].every(([ox, oz]) => this.isInside(v + ox, b.p[k + 1] + oz)));
      if ((Math.abs(a / 2) < 45 && this.isInside(x, z)) || deep) {
        // capela no meio da alameda central sai (a alameda fica livre do portão até o fundo)
        let onAvenue = false;
        for (let k = 0; k < b.p.length; k += 2) if (Math.abs(this.l(b.p[k], b.p[k + 1])[0] - this.gs) < 3.6) onAvenue = true;
        if (onAvenue) this.gateBuildings.add(i);
        else this.chapels.push(i);
      }
    });
    this.rasterBlocked();
  }

  private w(s: number, t: number): P2 {
    return [this.ox + s * this.dx + t * this.nx, this.oz + s * this.dz + t * this.nz];
  }
  private l(x: number, z: number): P2 {
    const ex = x - this.ox, ez = z - this.oz;
    return [ex * this.dx + ez * this.dz, ex * this.nx + ez * this.nz];
  }

  private rasterInside() {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of this.poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    this.gx0 = minX - 4; this.gz0 = minZ - 4;
    this.gw = Math.ceil((maxX - minX + 8) * 2); this.gh = Math.ceil((maxZ - minZ + 8) * 2);
    const c = document.createElement('canvas');
    c.width = this.gw; c.height = this.gh;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.beginPath();
    for (const [x, z] of this.poly) g.lineTo((x - this.gx0) * 2, (z - this.gz0) * 2);
    g.closePath();
    g.fill();
    const d = g.getImageData(0, 0, this.gw, this.gh).data;
    this.inside = new Uint8Array(this.gw * this.gh);
    for (let i = 0; i < this.inside.length; i++) this.inside[i] = d[i * 4 + 3] > 127 ? 1 : 0;
  }

  /** prédios (com 1 m de folga), árvores e o portão */
  private rasterBlocked() {
    const c = document.createElement('canvas');
    c.width = this.gw; c.height = this.gh;
    const g = c.getContext('2d')!;
    g.fillStyle = g.strokeStyle = '#fff';
    g.lineWidth = 2 * 2;
    g.lineJoin = 'round';
    const X = (x: number) => (x - this.gx0) * 2, Z = (z: number) => (z - this.gz0) * 2;
    this.map.buildings.forEach((b, i) => {
      if (this.gateBuildings.has(i)) return;
      const x0 = b.p[0], z0 = b.p[1];
      if (x0 < this.gx0 - 50 || z0 < this.gz0 - 50 || x0 > this.gx0 + this.gw / 2 + 50 || z0 > this.gz0 + this.gh / 2 + 50) return;
      g.beginPath();
      for (let k = 0; k < b.p.length; k += 2) g.lineTo(X(b.p[k]), Z(b.p[k + 1]));
      g.closePath();
      g.fill();
      g.stroke();
    });
    for (let i = 0; i < this.map.trees.length; i += 2) {
      const x = this.map.trees[i], z = this.map.trees[i + 1];
      g.beginPath();
      g.arc(X(x), Z(z), 1.6 * 2, 0, Math.PI * 2);
      g.fill();
    }
    // portão e a área logo atrás dele
    g.beginPath();
    for (const [s, t] of [[this.gs - GATE.half - 1, this.gt - 1], [this.gs + GATE.half + 1, this.gt - 1], [this.gs + GATE.half + 1, this.gt + GATE.depth + 2], [this.gs - GATE.half - 1, this.gt + GATE.depth + 2]] as P2[]) {
      const [x, z] = this.w(s, t);
      g.lineTo(X(x), Z(z));
    }
    g.closePath();
    g.fill();
    const d = g.getImageData(0, 0, this.gw, this.gh).data;
    this.blocked = new Uint8Array(this.gw * this.gh);
    for (let i = 0; i < this.blocked.length; i++) this.blocked[i] = d[i * 4 + 3] > 60 ? 1 : 0;
  }

  private cell(grid: Uint8Array, x: number, z: number) {
    const i = Math.floor((x - this.gx0) * 2), j = Math.floor((z - this.gz0) * 2);
    return i >= 0 && j >= 0 && i < this.gw && j < this.gh ? grid[j * this.gw + i] : 0;
  }
  private isInside(x: number, z: number) { return this.cell(this.inside, x, z) === 1; }
  private isBlocked(x: number, z: number) { return this.cell(this.blocked, x, z) === 1; }

  /** ruas internas: alameda central, transversais a cada 36 m e longitudinais a cada 28 m */
  private aisle(s: number, t: number) {
    const ds = s - this.gs;
    if (Math.abs(ds) < 3.2) return true;
    if (((t - this.gt - GATE.depth) % 36 + 36) % 36 < 4) return true;
    const m = ((ds % 28) + 28) % 28;
    return m < 1.6 || m > 26.4;
  }

  /** placas presas aos prédios que deram lugar ao portão (o letreiro do portão substitui) */
  hidesPlace(b: number) {
    return this.gateBuildings.has(b);
  }

  styles(out: Map<number, BuildingStyle>) {
    for (const i of this.gateBuildings) out.set(i, { skip: true });
    const whites = ['#f2f1ec', '#e6e4de', '#dcdad3', '#eef0f2', '#e8e1d3'];
    this.chapels.forEach((i, k) => out.set(i, { wall: whites[k % whites.length], roof: '#c9c6bf', flat: true, kind: 4 }));
  }

  build(scene: THREE.Scene, physics: RAPIER.World, tex: Textures, H: H) {
    const parts = new Parts();
    this.walls(parts, physics, H);
    this.gate(parts, scene, physics, H);
    this.graves(scene, physics, H);
    this.paths(scene, tex, H);
    // palmeiras na alameda central e cruzeiro
    let tMax = 0;
    for (const [x, z] of this.poly) tMax = Math.max(tMax, this.l(x, z)[1]);
    for (let t = this.gt + GATE.depth + 6, k = 0; t < tMax - 6; t += 18, k++)
      for (const side of [-1, 1]) {
        const [x, z] = this.w(this.gs + side * 4.2, t);
        if (this.isInside(x, z) && !this.isBlocked(x, z)) palm(parts, physics, x, H(x, z), z, 9 + ((k + side) & 1) * 1.5, k);
      }
    {
      const tc = this.gt + GATE.depth + 4 + 36 * 2 + 2;
      const [x, z] = this.w(this.gs, tc);
      if (this.isInside(x, z)) {
        const y = H(x, z), yaw = Math.atan2(-this.dz, this.dx);
        const m = (dy: number) => new THREE.Matrix4().makeTranslation(x, y + dy, z).multiply(new THREE.Matrix4().makeRotationY(yaw));
        parts.add(new THREE.BoxGeometry(2.6, 0.5, 2.6), '#d9d6ce', m(0.25));
        parts.add(new THREE.BoxGeometry(1.6, 0.6, 1.6), '#e4e1da', m(0.8));
        parts.add(new THREE.BoxGeometry(0.4, 6, 0.4), '#f4f3ef', m(4.1));
        parts.add(new THREE.BoxGeometry(2.6, 0.4, 0.4), '#f4f3ef', m(5.6));
        physics.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 0.6, 1.3).setTranslation(x, y + 0.6, z)
          .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)));
      }
    }
    // cruz no alto das capelas
    for (const i of this.chapels) {
      const b = this.map.buildings[i];
      let x = 0, z = 0, gmax = -Infinity;
      for (let k = 0; k < b.p.length; k += 2) { x += b.p[k]; z += b.p[k + 1]; gmax = Math.max(gmax, H(b.p[k], b.p[k + 1])); }
      x /= b.p.length / 2; z /= b.p.length / 2;
      const top = gmax + b.h, yaw = Math.atan2(-this.dz, this.dx);
      const m = (dy: number) => new THREE.Matrix4().makeTranslation(x, top + dy, z).multiply(new THREE.Matrix4().makeRotationY(yaw));
      parts.add(new THREE.BoxGeometry(0.12, 1.1, 0.12), '#d8d4c8', m(0.55));
      parts.add(new THREE.BoxGeometry(0.6, 0.12, 0.12), '#d8d4c8', m(0.75));
    }
    const mesh = parts.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (mesh) { mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); }
  }

  // ---------- muro ----------
  private walls(parts: Parts, physics: RAPIER.World, H: H) {
    const WALL_H = 2.6, wall = '#eaeef0', cap = '#d6dde2';
    const up = new THREE.Vector3(0, 1, 0);
    const n = this.poly.length;
    for (let i = 0; i < n; i++) {
      const [ax, az] = this.poly[i], [bx, bz] = this.poly[(i + 1) % n];
      const L = Math.hypot(bx - ax, bz - az);
      if (L < 0.2) continue;
      const k = Math.ceil(L / 1);
      // pedaços de ~1 m; some onde há prédio encostado ou no vão do portão
      let run0 = -1;
      const flush = (j: number) => {
        if (run0 < 0) return;
        const f0 = run0 / k, f1 = j / k;
        const x0 = ax + (bx - ax) * f0, z0 = az + (bz - az) * f0, x1 = ax + (bx - ax) * f1, z1 = az + (bz - az) * f1;
        const len = Math.hypot(x1 - x0, z1 - z0), mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        const g = Math.min(H(x0, z0), H(x1, z1), H(mx, mz)) - 0.4, top = Math.max(H(x0, z0), H(x1, z1)) + WALL_H;
        const yaw = Math.atan2(-(z1 - z0), x1 - x0);
        const m = new THREE.Matrix4().makeTranslation(mx, (g + top) / 2, mz).multiply(new THREE.Matrix4().makeRotationY(yaw));
        parts.add(new THREE.BoxGeometry(len + 0.25, top - g, 0.25), wall, m);
        const mc = new THREE.Matrix4().makeTranslation(mx, top + 0.05, mz).multiply(new THREE.Matrix4().makeRotationY(yaw));
        parts.add(new THREE.BoxGeometry(len + 0.3, 0.1, 0.36), cap, mc);
        physics.createCollider(RAPIER.ColliderDesc.cuboid(len / 2 + 0.1, (top - g) / 2, 0.15).setTranslation(mx, (g + top) / 2, mz)
          .setRotation(new THREE.Quaternion().setFromAxisAngle(up, yaw)));
        run0 = -1;
      };
      for (let j = 0; j < k; j++) {
        const f = (j + 0.5) / k, x = ax + (bx - ax) * f, z = az + (bz - az) * f;
        const [s, t] = this.l(x, z);
        const gateGap = Math.abs(s - this.gs) < GATE.half + 0.5 && t < this.gt + GATE.depth;
        const clear = !gateGap && !this.isBlockedNear(x, z);
        if (clear && run0 < 0) run0 = j;
        if (!clear) flush(j);
      }
      flush(k);
    }
  }

  /** algum prédio encosta neste ponto do muro? (olha um pouco para dentro e para fora) */
  private isBlockedNear(x: number, z: number) {
    for (const [ox, oz] of [[0, 0], [0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8]]) {
      const px = x + ox, pz = z + oz;
      const i = Math.floor((px - this.gx0) * 2), j = Math.floor((pz - this.gz0) * 2);
      if (i < 0 || j < 0 || i >= this.gw || j >= this.gh) continue;
      // árvores não interrompem o muro: só prédios (a grade "blocked" mistura os dois, então refaz o teste)
      if (this.blocked[j * this.gw + i] && this.buildingNear(px, pz)) return true;
    }
    return false;
  }
  private bGrid: Map<number, number[]> | null = null;
  private buildingNear(x: number, z: number) {
    if (!this.bGrid) {
      this.bGrid = new Map();
      this.map.buildings.forEach((b, i) => {
        if (this.gateBuildings.has(i)) return;
        const k = Math.floor(b.p[0] / 20) * 100003 + Math.floor(b.p[1] / 20);
        if (!this.bGrid!.has(k)) this.bGrid!.set(k, []);
        this.bGrid!.get(k)!.push(i);
      });
    }
    const ix = Math.floor(x / 20), iz = Math.floor(z / 20);
    for (let a = -2; a <= 2; a++)
      for (let c = -2; c <= 2; c++)
        for (const i of this.bGrid.get((ix + a) * 100003 + iz + c) ?? []) {
          const p = this.map.buildings[i].p;
          for (let k = 0; k < p.length; k += 2) {
            const j = (k + 2) % p.length;
            if (segDist(x, z, p[k], p[k + 1], p[j], p[j + 1])[0] < 1.3) return true;
          }
        }
    return false;
  }

  // ---------- portão "Necrópole Santa Cruz" ----------
  private gate(parts: Parts, scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const [cx, cz] = this.w(this.gs, this.gt);
    const y0 = H(cx, cz);
    // local: +Z para fora (rua), +X à direita de quem olha da rua; o prédio ocupa z ∈ [-depth, 0]
    const yaw = Math.atan2(-this.nx, -this.nz);
    const base = new THREE.Matrix4().makeTranslation(cx, y0, cz).multiply(new THREE.Matrix4().makeRotationY(yaw));
    const put = (g: THREE.BufferGeometry, color: string, x: number, y: number, z: number) =>
      parts.add(g, color, base.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)));
    const col = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => {
      const p = new THREE.Vector3(x, y, z).applyMatrix4(base);
      physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, p.y, p.z)
        .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)));
    };
    const white = '#eef2f5', blue = '#2f63b8', lblue = '#5b8fd0';
    const { half, depth, h } = GATE;
    const sink = 0.6; // fundação abaixo do chão (terreno inclinado)
    // blocos laterais
    for (const sx of [-1, 1]) {
      const xa = sx * 4.6, xb = sx * half, xc = (xa + xb) / 2, w = Math.abs(xb - xa);
      put(new THREE.BoxGeometry(w, h + sink, depth), white, xc, (h - sink) / 2, -depth / 2);
      put(new THREE.BoxGeometry(w + 0.02, 0.3, depth + 0.02), '#c9cfd4', xc, 0.15 - sink / 2, -depth / 2); // rodapé
      col(xc, h / 2, -depth / 2, w / 2, h / 2, depth / 2);
      // baias com grade azul e cruz branca (entre o vão central e os blocos)
      const gx = sx * 3.4;
      put(new THREE.BoxGeometry(2.4, 3.0, 0.08), '#1d2a3a', gx, 1.5, -0.9);
      for (let k = -4; k <= 4; k++) put(new THREE.BoxGeometry(0.05, 3.0, 0.06), blue, gx + k * 0.27, 1.5, -0.84);
      for (const y of [0.15, 1.5, 2.95]) put(new THREE.BoxGeometry(2.4, 0.07, 0.07), blue, gx, y, -0.84);
      put(new THREE.BoxGeometry(0.1, 0.9, 0.05), '#ffffff', gx, 1.75, -0.8);
      put(new THREE.BoxGeometry(0.5, 0.1, 0.05), '#ffffff', gx, 1.95, -0.8);
      put(new THREE.BoxGeometry(2.4, 3.1, depth - 1), white, gx, 1.55, -0.9 - (depth - 1) / 2 - 0.05); // fundo das baias
      col(gx, 1.5, -depth / 2, 1.2, 1.5, depth / 2 - 0.4);
      // pilares azuis
      for (const px of [sx * 2.2, sx * 4.6]) put(new THREE.BoxGeometry(0.38, 3.1, 0.38), lblue, px, 1.55, -0.2);
      // portão aberto (folha encostada na baia)
      put(new THREE.BoxGeometry(0.06, 2.6, 2.0), blue, sx * 2.05, 1.35, -1.4);
    }
    // vão central: piso e viga
    put(new THREE.BoxGeometry(4.4, 0.12, depth + 1), '#b9b2a6', 0, 0.04, -depth / 2 + 0.3);
    put(new THREE.BoxGeometry(9.2, h - 3.1, depth), white, 0, 3.1 + (h - 3.1) / 2, -depth / 2);
    // marquise azul sobre a entrada
    put(new THREE.BoxGeometry(11.2, 0.14, 1.0), blue, 0, 3.12, 0.45);
    // laje com beiral e faixa azul
    put(new THREE.BoxGeometry(half * 2 + 1.6, 0.22, depth + 1.2), '#f6f7f8', 0, h + 0.11, -depth / 2 + 0.2);
    put(new THREE.BoxGeometry(half * 2 + 1.7, 0.16, 0.12), blue, 0, h + 0.14, 0.82);
    for (const sx of [-1, 1]) put(new THREE.BoxGeometry(0.12, 0.16, depth + 1.3), blue, sx * (half + 0.85), h + 0.14, -depth / 2 + 0.2);
    // cruz branca
    put(new THREE.BoxGeometry(0.5, 3.6, 0.4), '#fbfbf9', 0, h + 0.22 + 1.8, -3.2);
    put(new THREE.BoxGeometry(2.3, 0.5, 0.4), '#fbfbf9', 0, h + 0.22 + 2.6, -3.2);
    // caixa d'água cilíndrica sobre uma coluna, à esquerda
    const tx = -(half + 3.2);
    put(new THREE.CylinderGeometry(0.9, 0.9, h + 0.8, 16), white, tx, (h - 0.8) / 2 + 0.4 - sink / 2, -3);
    put(new THREE.CylinderGeometry(1.7, 1.7, 3.6, 20), '#f2f4f5', tx, h + 0.4 + 1.8, -3);
    put(new THREE.CylinderGeometry(1.75, 1.75, 0.15, 20), '#d8dde1', tx, h + 0.4 + 3.65, -3);
    col(tx, h / 2, -3, 0.9, h / 2, 0.9);
    // bancos na calçada
    for (const bx of [-6.5, 7, 9.6]) {
      put(new THREE.BoxGeometry(1.8, 0.1, 0.5), '#f1f3f4', bx, 0.47, 1.5);
      for (const d of [-0.6, 0.6]) put(new THREE.BoxGeometry(0.16, 0.42, 0.42), lblue, bx + d, 0.21, 1.5);
    }
    // letreiro
    const c = document.createElement('canvas');
    c.width = 1024; c.height = 96;
    const g = c.getContext('2d')!;
    g.fillStyle = '#1c1c1c';
    g.font = '700 58px "Arial Narrow", Arial, sans-serif';
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    [['NECRÓPOLE', 230], ['SANTA', 530], ['CRUZ', 790]].forEach(([w, x]) => {
      g.fillText(w as string, x as number, 44);
      const tw = g.measureText(w as string).width;
      g.fillRect((x as number) - tw / 2, 80, tw, 5);
    });
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 0.85), new THREE.MeshLambertMaterial({ map: t, transparent: true, alphaTest: 0.3 }));
    const sp = new THREE.Vector3(0, 3.55, 0.02).applyMatrix4(base);
    sign.position.copy(sp);
    sign.rotation.y = yaw;
    scene.add(sign);
  }

  // ---------- túmulos ----------
  private graves(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    let sMin = Infinity, sMax = -Infinity, tMax = -Infinity;
    for (const [x, z] of this.poly) { const [s, t] = this.l(x, z); sMin = Math.min(sMin, s); sMax = Math.max(sMax, s); tMax = Math.max(tMax, t); }
    const GW = 1.0, GL = 2.2, STEP_S = 1.3, PERIOD = 5.6;
    type G = { s: number; t: number; head: number; h: number; c: number; stone: number; cross: boolean };
    const list: G[] = [];
    const rows = new Map<string, G[]>();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const ok = (s: number, t0: number, t1: number) => {
      for (const [ds, tt] of [[-GW / 2, t0], [GW / 2, t0], [-GW / 2, t1], [GW / 2, t1], [0, (t0 + t1) / 2]] as P2[]) {
        const [x, z] = this.w(s + ds, tt);
        if (!this.isInside(x, z) || this.isBlocked(x, z) || this.aisle(s + ds, tt)) return false;
      }
      // margem de 1,5 m do muro
      for (const [ds, dt] of [[-1.5, 0], [1.5, 0], [0, -1.5], [0, 1.5]]) {
        const [x, z] = this.w(s + ds, (t0 + t1) / 2 + dt * ((t1 - t0) / 2 + 1.5) / 1.5);
        if (!this.isInside(x, z)) return false;
      }
      return true;
    };
    const t0 = this.gt + 3;
    for (let t = t0; t < tMax; t += PERIOD)
      for (const [a, b, head] of [[0, GL, -1], [GL + 0.2, 2 * GL + 0.2, 1]] as const)
        for (let s = sMin + 1; s < sMax; s += STEP_S) {
          if (!ok(s, t + a, t + b)) continue;
          const g: G = { s, t: t + (a + b) / 2, head, h: 0.35 + rnd() * 0.35, c: Math.floor(rnd() * 7), stone: 0.6 + rnd() * 0.7, cross: rnd() < 0.4 };
          list.push(g);
          const key = `${t}:${a}`;
          if (!rows.has(key)) rows.set(key, []);
          rows.get(key)!.push(g);
        }
    if (!list.length) return;

    const palette = ['#ecebe6', '#dedcd6', '#c7c5bf', '#3a3a3d', '#8d8984', '#d4dde3', '#efe5d3'].map((c) => new THREE.Color(c));
    const yaw = Math.atan2(-this.dz, this.dx);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
    const crosses = list.filter((g) => g.cross).length;
    const slab = new THREE.InstancedMesh(unit, mat, list.length);
    const stone = new THREE.InstancedMesh(unit, mat, list.length);
    const crossV = new THREE.InstancedMesh(unit, mat, crosses);
    const crossH = new THREE.InstancedMesh(unit, mat, crosses);
    const m4 = new THREE.Matrix4(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
    let ci = 0;
    list.forEach((g, i) => {
      const [x, z] = this.w(g.s, g.t);
      const y = H(x, z);
      const c = palette[g.c];
      // laje (afunda um pouco para não flutuar em terreno inclinado)
      m4.compose(pos.set(x, y + g.h / 2 - 0.15, z), q, scl.set(GW, g.h + 0.3, GL));
      slab.setMatrixAt(i, m4);
      slab.setColorAt(i, c);
      // lápide na cabeceira (+t * head)
      const [hx, hz] = this.w(g.s, g.t + g.head * (GL / 2 - 0.1));
      const sh = g.stone;
      m4.compose(pos.set(hx, y + g.h + sh / 2 - 0.05, hz), q, scl.set(GW * 0.92, sh, 0.16));
      stone.setMatrixAt(i, m4);
      stone.setColorAt(i, g.c === 3 ? palette[3] : palette[(g.c + 1) % 3]);
      if (g.cross) {
        const top = y + g.h + sh - 0.05;
        m4.compose(pos.set(hx, top + 0.3, hz), q, scl.set(0.09, 0.6, 0.09));
        crossV.setMatrixAt(ci, m4);
        m4.compose(pos.set(hx, top + 0.42, hz), q, scl.set(0.42, 0.09, 0.09));
        crossH.setMatrixAt(ci, m4);
        const cc = g.c === 3 ? new THREE.Color('#c9a44a') : new THREE.Color('#f4f3ef');
        crossV.setColorAt(ci, cc);
        crossH.setColorAt(ci, cc);
        ci++;
      }
    });
    for (const m of [slab, stone, crossV, crossH]) {
      m.castShadow = m.receiveShadow = true;
      m.computeBoundingSphere();
      scene.add(m);
    }
    // colisores: um por trecho contínuo de túmulos na fileira
    for (const row of rows.values()) {
      row.sort((a, b) => a.s - b.s);
      let i = 0;
      while (i < row.length) {
        let j = i;
        while (j + 1 < row.length && row[j + 1].s - row[j].s < STEP_S + 0.05) j++;
        const s0 = row[i].s - GW / 2, s1 = row[j].s + GW / 2, sm = (s0 + s1) / 2;
        const [x, z] = this.w(sm, row[i].t);
        physics.createCollider(RAPIER.ColliderDesc.cuboid((s1 - s0) / 2, 0.6, GL / 2).setTranslation(x, H(x, z) + 0.4, z).setRotation(q));
        i = j + 1;
      }
    }
  }

  // ---------- piso das ruas internas ----------
  private paths(scene: THREE.Scene, tex: Textures, H: H) {
    let sMin = Infinity, sMax = -Infinity, tMax = -Infinity;
    for (const [x, z] of this.poly) { const [s, t] = this.l(x, z); sMin = Math.min(sMin, s); sMax = Math.max(sMax, s); tMax = Math.max(tMax, t); }
    const pos: number[] = [];
    const P = (s: number, t: number) => { const [x, z] = this.w(s, t); return [x, H(x, z) + 0.06, z]; };
    for (let s = Math.floor(sMin); s < sMax; s++)
      for (let t = Math.floor(this.gt); t < tMax; t++) {
        const [x, z] = this.w(s + 0.5, t + 0.5);
        if (!this.isInside(x, z) || !this.aisle(s + 0.5, t + 0.5)) continue;
        const a = P(s, t), b = P(s + 1, t), c = P(s, t + 1), d = P(s + 1, t + 1);
        pos.push(...a, ...c, ...b, ...b, ...c, ...d);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const uv: number[] = [];
    for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] / tex.slab.meters, pos[i + 2] / tex.slab.meters);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    const map = tex.slab.map.clone();
    map.repeat.set(1, 1);
    const mat = new THREE.MeshLambertMaterial({ color: '#b8b4ab', map, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, side: THREE.DoubleSide });
    useDetailMap(mat, tex.slab.avg);
    const mesh = new THREE.Mesh(g, mat);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
}
