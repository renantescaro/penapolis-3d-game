import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { crossing, Parts } from './praca';

/**
 * Muro da E. E. Dr. Carlos Sampaio Filho, como na foto (exemplos/frente escola carlos sampaio.png):
 * muro verde-claro da cor do prédio, barrado verde-escuro, portões de chapa cinza-escuro e alambrado
 * por cima do trecho da frente (a quadra fica atrás dele).
 *
 * Referencial (u, v) igual ao da praça: origem no cruzamento Eduardo de Castilho × Ramalho Franco,
 * u ao longo da Eduardo de Castilho, v para dentro da quadra (até a Antônio Define).
 * O lote vai da fachada (que dá para o pátio da praça) até a divisa com os vizinhos na R. Mário Sabino.
 */

type H = (x: number, z: number) => number;
type UV = [number, number];

/**
 * Contorno do muro (u, v), aberto: a escola ocupa o quarteirão inteiro menos a praça. Começa na mureta da
 * praça na Eduardo de Castilho, segue rente à calçada pela Mário Sabino e pela Antônio Define e volta à
 * praça, fechando entre ela e o fundo do prédio.
 */
const LINE: UV[] = [[159.3, 7.2], [222.5, 8.5], [220.6, 97.25], [138.7, 97.25], [138.7, 76]];
/** Portões: lado (índice do vértice inicial), faixa de u ou v, se é de carro (alto) */
const GATES = [
  { edge: 0, a: 166, b: 171 },
  { edge: 0, a: 173, b: 176 },
  { edge: 2, a: 166, b: 171 },
];
/** Trecho com alambrado por cima: frente, perto da praça (a quadra fica atrás). */
const fenceAt = (edge: number, along: number) => edge === 0 && along < 192;
const WALL_H = 2.4;
const GREEN = '#bcd8b2', DARK = '#3f6e3c', GATE = '#4b545c', CAP = '#d9e6d2';

export class Escola {
  private readonly ox: number;
  private readonly oz: number;
  private readonly ux: number;
  private readonly uz: number;
  private readonly nx: number;
  private readonly nz: number;
  private readonly near: [number, number][][];

  static find(map: MapData) {
    if (!map.places?.some((p) => p.t === 6 && p.n.includes('Carlos Sampaio Filho'))) return null;
    const e = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Doutor Ramalho Franco');
    const s = crossing(map, 'Avenida Eduardo de Castilho', 'Rua Santa Clara');
    if (!e || !s) return null;
    return new Escola(map, e, s);
  }

  private constructor(map: MapData, e: [number, number], s: [number, number]) {
    [this.ox, this.oz] = e;
    const L = Math.hypot(s[0] - e[0], s[1] - e[1]);
    this.ux = (s[0] - e[0]) / L;
    this.uz = (s[1] - e[1]) / L;
    this.nx = -this.uz;
    this.nz = this.ux;
    // prédios perto do lote: o muro some onde encosta num deles
    this.near = [];
    for (const b of map.buildings) {
      const ring: [number, number][] = [];
      let close = false;
      for (let i = 0; i < b.p.length; i += 2) {
        ring.push([b.p[i], b.p[i + 1]]);
        const [u, v] = this.l(b.p[i], b.p[i + 1]);
        if (u > 120 && u < 240 && v > 0 && v < 110) close = true;
      }
      if (close) this.near.push(ring);
    }
  }

  w(u: number, v: number): [number, number] {
    return [this.ox + u * this.ux + v * this.nx, this.oz + u * this.uz + v * this.nz];
  }
  l(x: number, z: number): [number, number] {
    const dx = x - this.ox, dz = z - this.oz;
    return [dx * this.ux + dz * this.uz, dx * this.nx + dz * this.nz];
  }

  /** Os outros prédios do quarteirão são da escola: mesma cor e telhado. */
  styles(map: MapData, out: Map<number, { wall?: string; roof?: string; skip?: boolean }>) {
    const lot = [...LINE, [138.7, 24.3], [159.3, 24.3]].map(([u, v]) => this.w(u, v));
    map.buildings.forEach((b, i) => {
      if (out.has(i)) return;
      let cx = 0, cz = 0;
      for (let k = 0; k < b.p.length; k += 2) { cx += b.p[k]; cz += b.p[k + 1]; }
      cx /= b.p.length / 2;
      cz /= b.p.length / 2;
      // casinha atravessada no muro (rente à calçada) não existe
      const ring: [number, number][] = [];
      for (let k = 0; k < b.p.length; k += 2) ring.push([b.p[k], b.p[k + 1]]);
      if (Math.hypot(cx - this.ox, cz - this.oz) < 400 && this.crossesWall(ring)) { out.set(i, { skip: true }); return; }
      if (!inside(cx, cz, lot)) return;
      // o prédio grande na Mário Sabino, perto da Antônio Define, não existe
      const [u, v] = this.l(cx, cz);
      if (u > 186 && v > 50) out.set(i, { skip: true });
      else out.set(i, { wall: GREEN, roof: '#b4593a' });
    });
  }

  private crossesWall(ring: [number, number][]) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [this.w(...LINE[e]), this.w(...LINE[e + 1])];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let d = 0; d <= L; d += 0.5) {
        const x = a[0] + ((b[0] - a[0]) * d) / L, z = a[1] + ((b[1] - a[1]) * d) / L;
        if (inside(x, z, ring) || ringDist(x, z, ring) < 0.6) return true;
      }
    }
    return false;
  }

  /** Árvores do mapa que nasceriam dentro do muro. */
  blocksTree(x: number, z: number) {
    for (let i = 0; i + 1 < LINE.length; i++) {
      const [a, b] = [this.w(...LINE[i]), this.w(...LINE[i + 1])];
      if (segDist(x, z, a, b) < 1.1) return true;
    }
    return false;
  }

  private buildingNear(x: number, z: number) {
    for (const r of this.near) if (inside(x, z, r) || ringDist(x, z, r) < 0.6) return true;
    return false;
  }

  build(scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const parts = new Parts();
    const mesh = new THREE.Group();
    const fence: number[] = [];
    const up = new THREE.Vector3(0, 1, 0);
    const box = (cx: number, cy: number, cz: number, len: number, h: number, d: number, yaw: number, color: string) =>
      parts.add(new THREE.BoxGeometry(len, h, d), color, new THREE.Matrix4().makeTranslation(cx, cy, cz).multiply(new THREE.Matrix4().makeRotationY(yaw)));
    const collide = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number) =>
      physics.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(cx, cy, cz).setRotation(new THREE.Quaternion().setFromAxisAngle(up, yaw)));

    for (let e = 0; e + 1 < LINE.length; e++) {
      const [ax, az] = this.w(...LINE[e]), [bx, bz] = this.w(...LINE[e + 1]);
      const L = Math.hypot(bx - ax, bz - az);
      const k = Math.ceil(L);
      const along = (f: number) => LINE[e][0] === LINE[e + 1][0]
        ? LINE[e][1] + (LINE[e + 1][1] - LINE[e][1]) * f
        : LINE[e][0] + (LINE[e + 1][0] - LINE[e][0]) * f;
      const gateAt = (f: number) => GATES.find((g) => g.edge === e && along(f) > g.a && along(f) < g.b);
      // pedaços de ~1 m: parede, portão ou nada (prédio encostado)
      type Kind = 'wall' | 'gate' | 'none';
      const kinds: Kind[] = [];
      for (let j = 0; j < k; j++) {
        const f = (j + 0.5) / k;
        const x = ax + (bx - ax) * f, z = az + (bz - az) * f;
        kinds.push(gateAt(f) ? 'gate' : this.buildingNear(x, z) ? 'none' : 'wall');
      }
      const yaw = Math.atan2(-(bz - az), bx - ax);
      for (let j0 = 0; j0 < k;) {
        let j1 = j0;
        while (j1 < k && kinds[j1] === kinds[j0]) j1++;
        const kind = kinds[j0];
        const f0 = j0 / k, f1 = j1 / k;
        const x0 = ax + (bx - ax) * f0, z0 = az + (bz - az) * f0, x1 = ax + (bx - ax) * f1, z1 = az + (bz - az) * f1;
        const len = Math.hypot(x1 - x0, z1 - z0), mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        const g = Math.min(H(x0, z0), H(x1, z1), H(mx, mz)) - 0.5;
        const base = Math.max(H(x0, z0), H(x1, z1), H(mx, mz));
        const top = base + WALL_H;
        if (kind === 'wall') {
          box(mx, (g + top) / 2, mz, len + 0.25, top - g, 0.25, yaw, GREEN);
          box(mx, (g + base + 0.45) / 2, mz, len + 0.27, base + 0.45 - g, 0.29, yaw, DARK); // barrado
          box(mx, top + 0.05, mz, len + 0.3, 0.1, 0.36, yaw, CAP);
          collide(mx, (g + top) / 2, mz, len / 2 + 0.1, (top - g) / 2, 0.15, yaw);
          if (fenceAt(e, along((f0 + f1) / 2))) fence.push(x0, z0, x1, z1, top);
        } else if (kind === 'gate') {
          // portão de chapa entre dois pilares, um pouco recuado
          const gh = WALL_H - 0.2;
          box(mx, (g + base + gh) / 2, mz, len, base + gh - g, 0.08, yaw, GATE);
          for (let i = 1; i < 4; i++) box(mx, base + (gh * i) / 4, mz, len, 0.05, 0.12, yaw, '#3a4249'); // frisos
          for (const [px, pz] of [[x0, z0], [x1, z1]]) box(px, (g + top + 0.15) / 2, pz, 0.45, top + 0.15 - g, 0.45, yaw, GREEN);
          collide(mx, (g + top) / 2, mz, len / 2, (top - g) / 2, 0.15, yaw);
        }
        j0 = j1;
      }
    }

    // alambrado por cima do muro da frente: postes, travessa e a tela (transparente)
    const FH = 2.2, POST = '#6f7880';
    const tela: number[] = [];
    for (let i = 0; i < fence.length; i += 5) {
      const [x0, z0, x1, z1, top] = fence.slice(i, i + 5);
      const len = Math.hypot(x1 - x0, z1 - z0), yaw = Math.atan2(-(z1 - z0), x1 - x0);
      const np = Math.max(1, Math.round(len / 2.5));
      for (let p = 0; p <= np; p++) {
        const x = x0 + ((x1 - x0) * p) / np, z = z0 + ((z1 - z0) * p) / np;
        parts.add(new THREE.CylinderGeometry(0.04, 0.04, FH, 5), POST, new THREE.Matrix4().makeTranslation(x, top + FH / 2, z));
      }
      box((x0 + x1) / 2, top + FH, (z0 + z1) / 2, len, 0.06, 0.06, yaw, POST);
      tela.push(x0, top, z0, x1, top, z1, x1, top + FH, z1, x0, top, z0, x1, top + FH, z1, x0, top + FH, z0);
    }
    if (tela.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(tela, 3));
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#8d969c', transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }));
      mesh.add(m);
    }

    const s = parts.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (s) { s.castShadow = s.receiveShadow = true; mesh.add(s); }
    scene.add(mesh);
  }
}

function inside(x: number, z: number, r: [number, number][]) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i], [xj, zj] = r[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function segDist(x: number, z: number, a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
}
function ringDist(x: number, z: number, r: [number, number][]) {
  let d = Infinity;
  for (let i = 0; i < r.length; i++) d = Math.min(d, segDist(x, z, r[i], r[(i + 1) % r.length]));
  return d;
}
