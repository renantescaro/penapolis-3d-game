import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { useDetailMap, type Textures } from './textures';
import { Parts, crossing, palm } from './praca';

/**
 * Praça 9 de Julho e a Biblioteca Pública Municipal Prof. Fausto Ribeiro de Barros (foto em exemplos/).
 *
 * A Av. Expedicionário Diogo Garcia Martins é interrompida pela praça: no lugar dela passa um calçadão
 * de pedrinhas entre a praça e a biblioteca. Do lado da biblioteca fica a mureta azul com um gramado,
 * o totem azul com o nome e o painel de cobogó na quina; a fachada é branca com faixas azuis.
 *
 * Referencial local (s, t): origem no cruzamento Diogo Garcia Martins × Irmãos Chrisóstomo de Oliveira,
 * s ao longo do calçadão (rumo à R. Quinze de Novembro), t para o lado da biblioteca (a praça fica em t < 0).
 */

type H = (x: number, z: number) => number;
const WALK = { t0: 0, t1: 4 }; // faixa do calçadão
const STRIP = { t0: 5, t1: 9, s0: 6.5, s1: 23 }; // mureta azul (em t0) e gramado até a parede

/** Prédios da biblioteca: o da placa e o vizinho colado a ele do lado da praça (o OSM divide o prédio em dois). */
export function libraryBuildings(map: MapData) {
  const p = map.places?.find((p) => p.n === 'Biblioteca Municipal de Penápolis' && p.b >= 0);
  const pr = map.places?.find((p) => p.n === 'Praça 9 de Julho');
  if (!p || !pr) return [];
  const main = map.buildings[p.b].p;
  const toPraca = (q: number[]) => {
    let x = 0, z = 0;
    for (let i = 0; i < q.length; i += 2) { x += q[i]; z += q[i + 1]; }
    return Math.hypot((x * 2) / q.length - pr.x, (z * 2) / q.length - pr.z);
  };
  const out = [p.b];
  map.buildings.forEach((b, i) => {
    if (i === p.b || Math.hypot(b.p[0] - main[0], b.p[1] - main[1]) > 60 || toPraca(b.p) > toPraca(main)) return;
    for (let a = 0; a < b.p.length; a += 2)
      for (let c = 0; c < main.length; c += 2)
        if (Math.hypot(b.p[a] - main[c], b.p[a + 1] - main[c + 1]) < 3.5) { out.push(i); return; }
  });
  return out;
}

export class NoveJulho {
  private readonly ox: number;
  private readonly oz: number;
  private readonly ux: number;
  private readonly uz: number;
  private readonly nx: number;
  private readonly nz: number;
  private readonly L: number;

  static find(map: MapData) {
    if (!map.places?.some((p) => p.n === 'Praça 9 de Julho')) return null;
    const a = crossing(map, 'Avenida Expedicionário Diogo Garcia Martins', 'Rua Irmãos Chrisóstomo de Oliveira');
    const b = crossing(map, 'Avenida Expedicionário Diogo Garcia Martins', 'Rua Quinza de Novembro');
    return a && b ? new NoveJulho(a, b) : null;
  }

  private constructor(a: [number, number], b: [number, number]) {
    [this.ox, this.oz] = a;
    this.L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    this.ux = (b[0] - a[0]) / this.L;
    this.uz = (b[1] - a[1]) / this.L;
    this.nx = -this.uz;
    this.nz = this.ux;
  }

  private w(s: number, t: number): [number, number] {
    return [this.ox + s * this.ux + t * this.nx, this.oz + s * this.uz + t * this.nz];
  }
  private l(x: number, z: number): [number, number] {
    const dx = x - this.ox, dz = z - this.oz;
    return [dx * this.ux + dz * this.uz, dx * this.nx + dz * this.nz];
  }
  /** yaw que leva o +X local para a direção (ds, dt) */
  private yaw(ds: number, dt: number) {
    return Math.atan2(-(this.uz * ds + this.nz * dt), this.ux * ds + this.nx * dt);
  }

  /** Árvores do mapa em cima do calçadão ou da mureta. */
  blocksTree(x: number, z: number) {
    const [s, t] = this.l(x, z);
    return s > 0 && s < this.L && ((t > WALK.t0 - 0.4 && t < WALK.t1 + 0.4) || (s < STRIP.s1 + 1 && Math.abs(t - STRIP.t0) < 0.6));
  }

  build(map: MapData, scene: THREE.Scene, physics: RAPIER.World, tex: Textures, H: H) {
    const parts = new Parts();
    const m4 = new THREE.Matrix4();
    const at = (s: number, t: number, dy: number, yaw = 0) => {
      const [x, z] = this.w(s, t);
      return m4.makeTranslation(x, H(x, z) + dy, z).multiply(new THREE.Matrix4().makeRotationY(yaw));
    };
    const along = this.yaw(1, 0);

    // ---------- calçadão e gramado (faixas sobre o chão) ----------
    const flat = (t0: number, t1: number, s0: number, s1: number, color: string, out: { pos: number[]; col: number[] }) => {
      const c = new THREE.Color(color);
      const P = (s: number, t: number) => { const [x, z] = this.w(s, t); return [x, H(x, z) + 0.07, z]; };
      for (let s = s0; s < s1; s += 1) {
        const s2 = Math.min(s + 1, s1);
        const a = P(s, t0), b = P(s2, t0), d = P(s, t1), e = P(s2, t1);
        out.pos.push(...a, ...d, ...b, ...b, ...d, ...e);
        for (let k = 0; k < 6; k++) out.col.push(c.r, c.g, c.b);
      }
    };
    const pave = { pos: [] as number[], col: [] as number[] };
    flat(WALK.t0, WALK.t1, 5.5, this.L - 5.5, '#cdbfa8', pave);
    flat(WALK.t1, STRIP.t0, 5.5, STRIP.s1, '#cdbfa8', pave); // calçada até a mureta
    const grass = { pos: [] as number[], col: [] as number[] };
    flat(STRIP.t0, STRIP.t1, STRIP.s0, STRIP.s1, '#6f9845', grass);
    for (const [data, detail] of [[pave, tex.sidewalk], [grass, tex.grass]] as const) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(data.col, 3));
      const uv: number[] = [];
      for (let i = 0; i < data.pos.length; i += 3) uv.push(data.pos[i] / detail.meters, data.pos[i + 2] / detail.meters);
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.computeVertexNormals();
      const map2 = detail.map.clone();
      map2.repeat.set(1, 1);
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: map2, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      useDetailMap(mat, detail.avg);
      const mesh = new THREE.Mesh(g, mat);
      mesh.receiveShadow = true;
      scene.add(mesh);
    }

    // ---------- mureta azul (com a volta no começo) ----------
    const blue = '#2350b5';
    const len = STRIP.s1 - STRIP.s0;
    parts.add(new THREE.BoxGeometry(len, 0.65, 0.22), blue, at(STRIP.s0 + len / 2, STRIP.t0, 0.3, along));
    parts.add(new THREE.BoxGeometry(STRIP.t1 - STRIP.t0, 0.65, 0.22), blue, at(STRIP.s0, (STRIP.t0 + STRIP.t1) / 2, 0.3, along + Math.PI / 2));
    {
      const [x, z] = this.w(STRIP.s0 + len / 2, STRIP.t0);
      physics.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, 0.4, 0.11).setTranslation(x, H(x, z) + 0.4, z)
        .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), along)));
    }

    // ---------- praça: banquinhos, canteiros de concreto, palmeiras, pedra com o nome ----------
    for (const s of [20, 44, 68]) {
      parts.add(new THREE.BoxGeometry(2.6, 0.1, 0.5), '#d3cfc6', at(s, -1.3, 0.45, along));
      for (const d of [-1, 1]) parts.add(new THREE.BoxGeometry(0.18, 0.42, 0.4), '#bdb8ae', at(s + d, -1.3, 0.2, along));
    }
    for (const [s0, s1] of [[9, 17], [26, 38], [52, 62]]) {
      parts.add(new THREE.BoxGeometry(s1 - s0, 0.45, 0.25), '#e4e1da', at((s0 + s1) / 2, -0.4, 0.2, along));
    }
    for (const [s, t, h, k] of [[38, -3, 10, 1], [66, -4, 11.5, 2], [86, -6, 9, 3]] as const) {
      const [x, z] = this.w(s, t);
      palm(parts, physics, x, H(x, z), z, h, k);
    }
    // pedra com a placa entre dois postes de madeira, na entrada pela Irmãos Chrisóstomo
    {
      const s = 9, t = -2.8, yaw = Math.atan2(-this.ux, -this.uz); // de frente para a Irmãos Chrisóstomo
      parts.add(new THREE.BoxGeometry(1.5, 1.7, 0.45).rotateZ(0.06), '#8d8a84', at(s, t, 0.85, yaw));
      for (const d of [-1.0, 1.0]) {
        const [x, z] = this.w(s, t), q = new THREE.Vector3(d, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
        parts.add(new THREE.BoxGeometry(0.14, 1.9, 0.14), '#6b4a32', m4.makeTranslation(x + q.x, H(x, z) + 0.95, z + q.z));
      }
      const [x, z] = this.w(s, t);
      const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.55), new THREE.MeshLambertMaterial({ map: textSign(['PRAÇA', '9 DE JULHO'], '#c9a86a', '#3b2a12', 256, 128) }));
      plaque.position.set(x, H(x, z) + 1.15, z);
      plaque.rotation.y = yaw;
      plaque.translateZ(0.24);
      scene.add(plaque);
      physics.createCollider(RAPIER.ColliderDesc.cuboid(0.8, 0.9, 0.25).setTranslation(x, H(x, z) + 0.9, z)
        .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)));
    }

    // ---------- biblioteca ----------
    const lib = libraryBuildings(map);
    if (lib.length) this.library(map, lib, parts, scene, physics, H);

    const mesh = parts.mesh(new THREE.MeshLambertMaterial({ vertexColors: true }));
    if (mesh) { mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh); }
  }

  private library(map: MapData, ids: number[], parts: Parts, scene: THREE.Scene, physics: RAPIER.World, H: H) {
    const blue = '#2350b5';
    const rings = ids.map((i) => {
      const p = map.buildings[i].p, ring: [number, number][] = [];
      for (let k = 0; k < p.length; k += 2) ring.push([p[k], p[k + 1]]);
      return { ring, h: map.buildings[i].h };
    });
    let gmin = Infinity, gmax = -Infinity;
    for (const { ring } of rings) for (const [x, z] of ring) { gmin = Math.min(gmin, H(x, z)); gmax = Math.max(gmax, H(x, z)); }
    const insideAny = (x: number, z: number) => rings.some(({ ring }) => {
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, zi] = ring[i], [xj, zj] = ring[j];
        if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
      }
      return c;
    });
    // faixas verticais azuis nas fachadas (pulando a parede entre os dois prédios)
    for (const { ring, h } of rings) {
      const top = gmax + h;
      for (let i = 0; i < ring.length; i++) {
        const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 2) continue;
        let nx = (bz - az) / L, nz = -(bx - ax) / L;
        const mx = (ax + bx) / 2, mz = (az + bz) / 2;
        if (insideAny(mx + nx * 0.5, mz + nz * 0.5)) { nx = -nx; nz = -nz; }
        if (insideAny(mx + nx * 0.5, mz + nz * 0.5)) continue; // parede interna
        const n = Math.max(1, Math.round(L / 4.5));
        for (let k = 0; k <= n; k++) {
          const f = k / n, x = ax + (bx - ax) * f + nx * 0.08, z = az + (bz - az) * f + nz * 0.08;
          parts.add(new THREE.BoxGeometry(0.5, top - gmin + 0.5, 0.16), blue,
            new THREE.Matrix4().makeTranslation(x, (top + gmin - 0.5) / 2, z).multiply(new THREE.Matrix4().makeRotationY(Math.atan2(-(bz - az), bx - ax))));
        }
      }
    }
    // quina do lado do calçadão: painel de cobogó e o totem azul com o nome
    const corner = rings.flatMap((r) => r.ring).reduce((best, p) => {
      const [s, t] = this.l(p[0], p[1]);
      const [bs, bt] = this.l(best[0], best[1]);
      return s + Math.abs(t - STRIP.t1) < bs + Math.abs(bt - STRIP.t1) ? p : best;
    });
    const [cs, ct] = this.l(corner[0], corner[1]);
    const along = this.yaw(1, 0);
    const at = (s: number, t: number, y: number, yaw: number) => {
      const [x, z] = this.w(s, t);
      return new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(yaw));
    };
    // cobogó: grade clara sobre fundo escuro, colada na fachada do calçadão
    const cbS = cs + 5.6, cbT = ct - 0.12, cy = gmin + 1.9;
    parts.add(new THREE.BoxGeometry(3.4, 3.0, 0.06), '#3a4048', at(cbS, cbT, cy, along));
    for (let k = 0; k <= 8; k++) {
      parts.add(new THREE.BoxGeometry(0.07, 3.0, 0.12), '#eef0f2', at(cbS - 1.7 + k * 0.425, cbT, cy, along));
      parts.add(new THREE.BoxGeometry(3.4, 0.07, 0.12), '#eef0f2', at(cbS, cbT, cy - 1.5 + k * 0.375, along));
    }
    // totem
    const tS = cs + 2.0, tT = ct - 1.6, [tx, tz] = this.w(tS, tT);
    const ty = H(tx, tz);
    const yaw = along + Math.PI / 4; // virado para a esquina
    parts.add(new THREE.BoxGeometry(1.1, 3.6, 0.35), blue, at(tS, tT, ty + 1.8, yaw));
    const signTex = librarySign();
    for (const side of [0, Math.PI]) {
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 3.4), new THREE.MeshLambertMaterial({ map: signTex }));
      pl.position.set(tx, ty + 1.8, tz);
      pl.rotation.y = yaw + side;
      pl.translateZ(0.18);
      scene.add(pl);
    }
    physics.createCollider(RAPIER.ColliderDesc.cuboid(0.55, 1.8, 0.18).setTranslation(tx, ty + 1.8, tz)
      .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)));

    // entrada (no prédio da placa): porta de vidro e marquise azul
    const pl = map.places!.find((p) => p.n === 'Biblioteca Municipal de Penápolis')!;
    const py = H(pl.x, pl.z), pyaw = pl.a, [nx, nz] = [Math.sin(pl.a), Math.cos(pl.a)];
    const ent = (out: number, y: number) => new THREE.Matrix4().makeTranslation(pl.x + nx * out, py + y, pl.z + nz * out).multiply(new THREE.Matrix4().makeRotationY(pyaw));
    parts.add(new THREE.BoxGeometry(3.4, 2.6, 0.08), '#2d4a46', ent(0.05, 1.3));
    for (const d of [-1.7, 0, 1.7]) parts.add(new THREE.BoxGeometry(0.1, 2.6, 0.12), '#dfe4e8', ent(0.06, 1.3).multiply(new THREE.Matrix4().makeTranslation(d, 0, 0)));
    parts.add(new THREE.BoxGeometry(4.6, 0.14, 1.6), '#3d6fc4', ent(0.8, 2.95));
  }
}

/** Placa de texto simples (linhas centralizadas). */
function textSign(lines: string[], bg: string, fg: string, w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.strokeStyle = fg;
  g.lineWidth = 4;
  g.strokeRect(6, 6, w - 12, h - 12);
  g.fillStyle = fg;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let fs = Math.floor(((h - 24) / lines.length) * 0.75);
  g.font = `700 ${fs}px Georgia, serif`;
  const widest = Math.max(...lines.map((l) => g.measureText(l).width));
  if (widest > w - 28) { fs = Math.floor((fs * (w - 28)) / widest); g.font = `700 ${fs}px Georgia, serif`; }
  lines.forEach((l, i) => g.fillText(l, w / 2, 12 + ((i + 0.5) * (h - 24)) / lines.length));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Totem da biblioteca: livro aberto vermelho no alto e o nome na vertical. */
function librarySign() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 436;
  const g = c.getContext('2d')!;
  g.fillStyle = '#2350b5';
  g.fillRect(0, 0, c.width, c.height);
  // livro aberto
  g.fillStyle = '#e53935';
  g.beginPath();
  g.moveTo(64, 70); g.quadraticCurveTo(40, 40, 12, 46); g.lineTo(12, 84); g.quadraticCurveTo(40, 78, 64, 100);
  g.quadraticCurveTo(88, 78, 116, 84); g.lineTo(116, 46); g.quadraticCurveTo(88, 40, 64, 70);
  g.fill();
  g.strokeStyle = '#ffffff';
  g.lineWidth = 3;
  g.beginPath(); g.moveTo(64, 70); g.lineTo(64, 100); g.stroke();
  // nome, de baixo para cima
  g.save();
  g.translate(64, 272);
  g.rotate(-Math.PI / 2);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '700 21px Arial, sans-serif';
  const wmax = Math.max(g.measureText('BIBLIOTECA PÚBLICA MUNICIPAL').width, g.measureText('PROF. FAUSTO RIBEIRO DE BARROS').width);
  g.font = `700 ${Math.floor((21 * 300) / wmax)}px Arial, sans-serif`;
  g.fillText('BIBLIOTECA PÚBLICA MUNICIPAL', 0, -18);
  g.fillText('PROF. FAUSTO RIBEIRO DE BARROS', 0, 18);
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
