import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { MapData } from './mapTypes';
import { Census } from './census';
import { Fleet, MODELS, type Colors, type ModelName } from './models';

const NOT_ROUTABLE = new Set(['footway', 'cycleway', 'path', 'pedestrian', 'raceway', 'steps', 'track']);
const SIDEWALK_TYPES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified']);
const WALKWAYS = new Set(['footway', 'pedestrian', 'path']);
const VMAX: Record<string, number> = {
  motorway: 22, trunk: 18, primary: 15, secondary: 14, tertiary: 12.5, residential: 11, unclassified: 11,
  living_street: 6, service: 6.5, primary_link: 11, secondary_link: 10, tertiary_link: 10,
};
const TYPE_SPEED: Record<string, number> = { car: 1, moto: 1.05, bike: 0.42, truck: 0.82, bus: 0.78 };
const CAPACITY: Record<string, number> = { car: 45, moto: 30, bike: 14, truck: 6, bus: 4 };
/** fração da frota do IBGE circulando ao mesmo tempo (estimativa de horário comum, não de pico) */
const CIRCULATING = 0.055;

// paletas (frota brasileira: muito branco, prata, preto e cinza)
const pick = <T,>(a: [T, number][]) => { let r = Math.random() * a.reduce((s, x) => s + x[1], 0); for (const [v, w] of a) if ((r -= w) < 0) return v; return a[0][0]; };
const C = (s: string) => new THREE.Color(s);
const CAR_COLORS: [string, number][] = [['#f2f2f0', 30], ['#b9bcc0', 24], ['#1c1d20', 15], ['#6d7075', 12], ['#9a1c1a', 8], ['#1f3f7a', 5], ['#5a2a1a', 2], ['#2f5a33', 2], ['#c8b58a', 2]];
const MOTO_COLORS: [string, number][] = [['#c0181b', 30], ['#1c1d20', 30], ['#1f3f9a', 15], ['#f2f2f0', 15], ['#e8a317', 5], ['#2f7a33', 5]];
const SHIRTS = ['#e8e8e8', '#1c1d20', '#2b4c8c', '#b3262b', '#3a7d44', '#e0b030', '#7a4b9a', '#e57f2a', '#5aa9d6', '#d9719a', '#6d6f72', '#f4e3c1'];
const PANTS = ['#2c3e66', '#1f2a44', '#1c1d20', '#4a4a4a', '#8a7a5a', '#5b4636', '#3a5a8c'];
const SKIN = ['#f1c9a5', '#e0ac85', '#c68a5f', '#a46a43', '#7d4b2a', '#5a341d'];
const HAIR = ['#1a1410', '#1a1410', '#2e1f15', '#4a3020', '#7a5a35', '#b08a50', '#8a8a8a'];
const rnd = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];

export interface Player { x: number; z: number; fx: number; fz: number; speed: number }
type H = (x: number, z: number) => number;

interface Edge { a: number; b: number; ax: number; az: number; ux: number; uz: number; len: number; off: number; vmax: number; t: string; R: number; w: number }
interface Turn { p0: [number, number]; p1: [number, number]; p2: [number, number]; L: number; t: number; node: number }
interface Veh {
  id: number; type: ModelName; slot: number; e: number; s: number; v: number; vf: number; lat: number;
  next: number; turn: Turn | null; x: number; z: number; yaw: number; wait: number; nudge: number; spin: number; vturn: number;
  /** parado por causa do jogador (para buzinar) */
  blockedByPlayer: boolean;
}

/** Trânsito de carros, motos, bicicletas, caminhões e ônibus nas ruas reais, com densidade pelo IBGE. */
export class Traffic {
  private xs: number[] = [];
  private zs: number[] = [];
  private out: number[][] = [];
  private deg: number[] = [];
  private edges: Edge[] = [];
  private spawnGrid = new Map<number, number[]>();
  private weight: number[] = [];
  private fleets = new Map<ModelName, Fleet>();
  private free = new Map<ModelName, number[]>();
  private bodies = new Map<string, RAPIER.RigidBody>();
  private colliders = new Map<string, RAPIER.Collider>();
  readonly vehicles: Veh[] = [];
  private reserved = new Map<number, { id: number; t: number }>();
  private nextId = 1;
  private clock = 0;
  private target = 0;
  private targetTimer = 0;
  private initial = true;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e3 = new THREE.Euler(0, 0, 0, 'YZX');
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();

  constructor(map: MapData, private scene: THREE.Scene, private physics: RAPIER.World, private H: H, readonly census: Census) {
    const ids = new Map<string, number>();
    const node = (x: number, z: number) => {
      const k = `${x},${z}`;
      let i = ids.get(k);
      if (i === undefined) { i = this.xs.length; ids.set(k, i); this.xs.push(x); this.zs.push(z); this.out.push([]); }
      return i;
    };
    const nb: Set<number>[] = [];
    for (const r of map.roads) {
      if (NOT_ROUTABLE.has(r.t)) continue;
      const vmax = VMAX[r.t] ?? 9;
      for (let i = 0; i < r.p.length - 2; i += 2) {
        const a = node(r.p[i], r.p[i + 1]), b = node(r.p[i + 2], r.p[i + 3]);
        if (a === b) continue;
        const add = (from: number, to: number) => {
          const ax = this.xs[from], az = this.zs[from];
          const len = Math.hypot(this.xs[to] - ax, this.zs[to] - az);
          const off = r.oneway ? Math.max(0.3, r.w / 2 - 1.8) : r.w / 4; // faixa da direita
          const e = this.edges.push({ a: from, b: to, ax, az, ux: (this.xs[to] - ax) / len, uz: (this.zs[to] - az) / len, len, off, vmax, t: r.t, R: Math.min(5, len * 0.45), w: r.w }) - 1;
          this.out[from].push(e);
          (nb[from] ??= new Set()).add(to);
          (nb[to] ??= new Set()).add(from);
          const mx = ax + (this.xs[to] - ax) / 2, mz = az + (this.zs[to] - az) / 2;
          const k = Math.floor(mx / 50) * 100003 + Math.floor(mz / 50);
          if (!this.spawnGrid.has(k)) this.spawnGrid.set(k, []);
          this.spawnGrid.get(k)!.push(e);
          this.weight[e] = len * (0.35 + census.density(mx, mz) / 4000 + Math.min(4, census.commerce(mx, mz)) * 0.25) * (r.t === 'service' ? 0.3 : 1);
        };
        add(a, b);
        if (!r.oneway) add(b, a);
      }
    }
    this.deg = this.xs.map((_, i) => nb[i]?.size ?? 0);
    for (const t of Object.keys(CAPACITY) as ModelName[]) {
      this.fleets.set(t, new Fleet(scene, t, CAPACITY[t]));
      this.free.set(t, Array.from({ length: CAPACITY[t] }, (_, i) => CAPACITY[t] - 1 - i));
    }
  }

  private lane(e: Edge, s: number, lat: number): [number, number] {
    const off = e.off + lat;
    return [e.ax + e.ux * s - e.uz * off, e.az + e.uz * s + e.ux * off];
  }

  private chooseNext(ei: number, type: ModelName) {
    const E = this.edges[ei];
    let opts = this.out[E.b].filter((n) => this.edges[n].b !== E.a);
    if ((type === 'truck' || type === 'bus') && opts.some((n) => !['service', 'living_street'].includes(this.edges[n].t)))
      opts = opts.filter((n) => !['service', 'living_street'].includes(this.edges[n].t));
    if (!opts.length) opts = this.out[E.b];
    if (!opts.length) return -1;
    let total = 0;
    const w = opts.map((n) => { const d = this.edges[n].ux * E.ux + this.edges[n].uz * E.uz; const v = 0.35 + Math.max(0, d) * 2; total += v; return v; });
    let r = Math.random() * total;
    for (let i = 0; i < opts.length; i++) if ((r -= w[i]) < 0) return opts[i];
    return opts[0];
  }

  /** Quantos veículos devem circular perto do jogador: moradores num raio de 260 m × frota per capita × fração em circulação. */
  private computeTarget(px: number, pz: number) {
    let pop = 0;
    for (let x = -260; x <= 260; x += 40)
      for (let z = -260; z <= 260; z += 40) if (x * x + z * z <= 260 * 260) pop += this.census.density(px + x, pz + z) * 0.0016;
    return Math.max(6, Math.min(70, Math.round(pop * this.census.vehiclesPerCapita * CIRCULATING)));
  }

  private spawn(p: Player, minR: number, maxR: number) {
    const cand: number[] = [];
    const wts: number[] = [];
    let total = 0;
    const cx = Math.floor(p.x / 50), cz = Math.floor(p.z / 50), cr = Math.ceil(maxR / 50);
    for (let a = -cr; a <= cr; a++)
      for (let b = -cr; b <= cr; b++)
        for (const e of this.spawnGrid.get((cx + a) * 100003 + cz + b) ?? []) {
          const E = this.edges[e];
          const d = Math.hypot(E.ax + E.ux * E.len / 2 - p.x, E.az + E.uz * E.len / 2 - p.z);
          if (d < minR || d > maxR || E.len < 4) continue;
          // prefere nascer à frente do jogador (é para onde ele está indo)
          const ahead = ((E.ax - p.x) * p.fx + (E.az - p.z) * p.fz) / (d || 1);
          cand.push(e);
          wts.push(this.weight[e] * (1 + Math.max(0, ahead) * 2));
          total += wts[wts.length - 1];
        }
    if (!cand.length) return;
    let r = Math.random() * total, ei = cand[0];
    for (let i = 0; i < cand.length; i++) if ((r -= wts[i]) < 0) { ei = cand[i]; break; }
    let type = this.census.pickVehicle(Math.random());
    if ((type === 'truck' || type === 'bus') && ['service', 'living_street'].includes(this.edges[ei].t)) type = 'car';
    const free = this.free.get(type)!;
    if (!free.length) return;
    const E = this.edges[ei];
    const s = E.R + Math.random() * Math.max(0, E.len - 2 * E.R);
    const lat = type === 'moto' || type === 'bike' ? Math.min(0.9, E.w / 2 - E.off - 0.6) : 0;
    const [x, z] = this.lane(E, s, Math.max(0, lat));
    if (Math.hypot(x - p.x, z - p.z) < 15) return;
    for (const o of this.vehicles) if (Math.hypot(o.x - x, o.z - z) < 12) return;
    const slot = free.pop()!;
    const v: Veh = {
      id: this.nextId++, type, slot, e: ei, s, v: E.vmax * TYPE_SPEED[type] * 0.7, vf: TYPE_SPEED[type] * (0.85 + Math.random() * 0.25),
      lat: Math.max(0, lat), next: -1, turn: null, x, z, yaw: Math.atan2(-E.uz, E.ux), wait: 0, nudge: 0, spin: 0, vturn: 99, blockedByPlayer: false,
    };
    v.next = this.chooseNext(ei, type);
    this.setTurnSpeed(v);
    this.vehicles.push(v);
    const fleet = this.fleets.get(type)!;
    const colors: Colors = { shirt: C(rnd(SHIRTS)), pants: C(rnd(PANTS)), skin: C(rnd(SKIN)), hair: C(rnd(HAIR)), helmet: C(pick(MOTO_COLORS)) };
    colors.body = C(type === 'car' ? pick(CAR_COLORS) : type === 'moto' ? pick(MOTO_COLORS) : type === 'bus' ? rnd(['#2a7ab8', '#e8a317', '#2f7a33']) : type === 'truck' ? rnd(['#f2f2f0', '#b3262b', '#1f3f7a']) : rnd(['#c0181b', '#1f3f9a', '#1c1d20', '#e8a317', '#3a7d44', '#d9719a']));
    fleet.setColors(slot, colors);
    // corpo cinemático: o carro do jogador bate nos veículos
    const k = `${type}:${slot}`;
    if (!this.bodies.has(k)) {
      const md = MODELS[type];
      const body = this.physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -500 - slot, 0));
      this.colliders.set(k, this.physics.createCollider(RAPIER.ColliderDesc.cuboid(md.len / 2, md.hei / 2, md.wid / 2).setTranslation(0, md.hei / 2, 0), body));
      this.bodies.set(k, body);
    }
    const body = this.bodies.get(k)!;
    body.setTranslation({ x, y: this.H(x, z), z }, true);
  }

  private remove(i: number) {
    const v = this.vehicles[i];
    this.fleets.get(v.type)!.hide(v.slot);
    this.free.get(v.type)!.push(v.slot);
    this.bodies.get(`${v.type}:${v.slot}`)!.setTranslation({ x: 0, y: -500 - v.slot, z: 0 }, true);
    for (const [n, r] of this.reserved) if (r.id === v.id) this.reserved.delete(n);
    this.vehicles.splice(i, 1);
  }

  private setTurnSpeed(v: Veh) {
    if (v.next < 0) { v.vturn = 0; return; }
    const E = this.edges[v.e], N = this.edges[v.next];
    const dot = E.ux * N.ux + E.uz * N.uz;
    v.vturn = dot > 0.9 ? 99 : dot > 0.3 ? 8 : 5;
  }

  private startTurn(v: Veh) {
    const E = this.edges[v.e], N = this.edges[v.next];
    const p0 = this.lane(E, E.len - E.R, v.lat), p2 = this.lane(N, N.R, v.lat);
    const a = this.lane(E, E.len, v.lat), b = this.lane(N, 0, v.lat);
    const p1: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    v.turn = { p0, p1, p2, L: Math.max(0.5, L), t: 0, node: E.b };
  }

  update(dt: number, p: Player, peds: { x: number; z: number }[]) {
    this.clock += dt;
    if ((this.targetTimer -= dt) <= 0) { this.targetTimer = 1; this.target = this.computeTarget(p.x, p.z); }
    // nasce longe da vista (dentro da neblina), menos no começo
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      const d = Math.hypot(v.x - p.x, v.z - p.z);
      if (d > 320 || (v.wait > 30 && d > 60) || v.next < 0 && v.turn === null && this.edges[v.e].len - v.s < 1) this.remove(i);
    }
    const tries = this.initial ? 200 : 2;
    for (let k = 0; k < tries && this.vehicles.length < this.target; k++) this.spawn(p, this.initial ? 25 : 120, 290);
    this.initial = false;

    const list = this.vehicles;
    for (const v of list) {
      const E = this.edges[v.e];
      const md = MODELS[v.type];
      const fx = Math.cos(v.yaw), fz = -Math.sin(v.yaw);
      // distância livre à frente (veículos, jogador, pedestres na pista)
      let gap = Infinity;
      const check = (ox: number, oz: number, olen: number, latMax: number) => {
        const rx = ox - v.x, rz = oz - v.z;
        const along = rx * fx + rz * fz;
        if (along <= 0 || along > 35) return;
        if (Math.abs(rx * fz - rz * fx) > latMax) return;
        gap = Math.min(gap, along - (md.len + olen) / 2);
      };
      if (v.nudge <= 0) {
        for (const o of list) if (o !== v) check(o.x, o.z, MODELS[o.type].len, o.type === 'bike' || o.type === 'moto' || v.type === 'bike' || v.type === 'moto' ? 1.1 : 1.7);
        for (const o of peds) check(o.x, o.z, 0.5, 1.2);
      } else v.nudge -= dt;
      const before = gap;
      check(p.x, p.z, 4.4, 2.0);
      v.blockedByPlayer = gap < before && gap < 6;

      const vmax = E.vmax * v.vf;
      let vT = Math.min(vmax, Math.max(0, gap - 2.2) * 1.1);
      if (!v.turn) {
        const toTurn = E.len - E.R - v.s;
        vT = Math.min(vT, Math.sqrt(v.vturn * v.vturn + 2 * 2.5 * Math.max(0, toTurn)));
        // preferência no cruzamento: um veículo de cada vez
        if (this.deg[E.b] >= 3 && toTurn < 12) {
          const r = this.reserved.get(E.b);
          if (r && r.id !== v.id && this.clock - r.t < 6) vT = Math.min(vT, Math.max(0, toTurn - 1.5) * 0.9);
          else if (!r || r.id !== v.id) this.reserved.set(E.b, { id: v.id, t: this.clock });
        }
      }
      v.v = v.v < vT ? Math.min(vT, v.v + 2.6 * dt) : Math.max(vT, v.v - 8 * dt);
      if (v.v < 0.2) { v.wait += dt; if (v.wait > 5 && v.nudge <= 0 && gap > 3) v.nudge = 1.5; } else v.wait = 0;

      // anda
      const ox = v.x, oz = v.z;
      let step = v.v * dt;
      if (!v.turn) {
        v.s += step;
        step = 0;
        if (v.s >= E.len - E.R && v.next >= 0) { step = v.s - (E.len - E.R); this.startTurn(v); }
        else if (v.next < 0) v.s = Math.min(v.s, E.len);
        if (!v.turn) [v.x, v.z] = this.lane(E, v.s, v.lat);
      }
      if (v.turn) {
        const T = v.turn;
        T.t += step / T.L;
        if (T.t >= 1) {
          const r = this.reserved.get(T.node);
          if (r?.id === v.id) this.reserved.delete(T.node);
          v.e = v.next;
          v.s = this.edges[v.e].R + (T.t - 1) * T.L;
          v.turn = null;
          v.next = this.chooseNext(v.e, v.type);
          this.setTurnSpeed(v);
          [v.x, v.z] = this.lane(this.edges[v.e], v.s, v.lat);
        } else {
          const t = T.t, a = (1 - t) * (1 - t), b = 2 * t * (1 - t), c = t * t;
          v.x = a * T.p0[0] + b * T.p1[0] + c * T.p2[0];
          v.z = a * T.p0[1] + b * T.p1[1] + c * T.p2[1];
        }
      }
      const mdx = v.x - ox, mdz = v.z - oz;
      if (mdx * mdx + mdz * mdz > 1e-6) {
        let dy = Math.atan2(-mdz, mdx) - v.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        v.yaw += dy * Math.min(1, dt * 12);
      }
      v.spin += (v.v * dt) / 0.33;

      // matriz e corpo físico (inclinação acompanha a rampa)
      const y = this.H(v.x, v.z) + 0.08;
      const hf = this.H(v.x + fx * md.len * 0.4, v.z + fz * md.len * 0.4), hb = this.H(v.x - fx * md.len * 0.4, v.z - fz * md.len * 0.4);
      this.e3.set(0, v.yaw, Math.atan2(hf - hb, md.len * 0.8));
      this.q.setFromEuler(this.e3);
      this.pos.set(v.x, y, v.z);
      this.m4.compose(this.pos, this.q, this.one);
      this.fleets.get(v.type)!.set(v.slot, this.m4, 0, v.spin);
      const body = this.bodies.get(`${v.type}:${v.slot}`)!;
      body.setNextKinematicTranslation({ x: v.x, y, z: v.z });
      body.setNextKinematicRotation(this.q);
    }
    for (const f of this.fleets.values()) f.commit();
  }
}

// ---------------------------------------------------------------------------------------------
interface Ped {
  r: number; k: number; dir: number; side: number; x: number; z: number; yaw: number; speed: number; phase: number;
  slot: number; decided: string; fall: number; vx: number; vz: number;
  /** timbre da voz (1 = médio; >1 mais agudo) */
  voice: number;
}

/** Pedestres andando pelas calçadas; mais gente onde o IBGE conta mais moradores e onde há comércio. */
export class Pedestrians {
  private roads: { p: number[]; off: number }[] = [];
  private at = new Map<string, { r: number; k: number }[]>();
  private spawnGrid = new Map<number, { r: number; i: number; w: number }[]>();
  private fleet: Fleet;
  private free: number[];
  readonly list: Ped[] = [];
  /** atropelamentos deste quadro (consumidos pelos efeitos sonoros) */
  readonly hits: { x: number; z: number; voice: number; force: number }[] = [];
  private target = 0;
  private targetTimer = 0;
  private initial = true;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e3 = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly pos = new THREE.Vector3();
  static readonly CAP = 110;

  constructor(map: MapData, scene: THREE.Scene, private H: H, private census: Census) {
    for (const r of map.roads) {
      const walk = WALKWAYS.has(r.t);
      if (!walk && !SIDEWALK_TYPES.has(r.t)) continue;
      const ri = this.roads.push({ p: r.p, off: walk ? 0.4 : r.w / 2 + 1.2 }) - 1;
      for (let k = 0; k < r.p.length / 2; k++) {
        const key = `${r.p[k * 2]},${r.p[k * 2 + 1]}`;
        if (!this.at.has(key)) this.at.set(key, []);
        this.at.get(key)!.push({ r: ri, k });
        if (k < r.p.length / 2 - 1) {
          const mx = (r.p[k * 2] + r.p[k * 2 + 2]) / 2, mz = (r.p[k * 2 + 1] + r.p[k * 2 + 3]) / 2;
          const len = Math.hypot(r.p[k * 2 + 2] - r.p[k * 2], r.p[k * 2 + 3] - r.p[k * 2 + 1]);
          const g = Math.floor(mx / 50) * 100003 + Math.floor(mz / 50);
          if (!this.spawnGrid.has(g)) this.spawnGrid.set(g, []);
          this.spawnGrid.get(g)!.push({ r: ri, i: k, w: len * (0.15 + census.density(mx, mz) / 5000 + Math.min(6, census.commerce(mx, mz)) * 0.5) });
        }
      }
    }
    this.fleet = new Fleet(scene, 'person', Pedestrians.CAP);
    this.free = Array.from({ length: Pedestrians.CAP }, (_, i) => Pedestrians.CAP - 1 - i);
  }

  /** Ponto da calçada no vértice k da via r, do lado `side` (+1 esquerda, -1 direita). */
  private wp(ri: number, k: number, side: number): [number, number] {
    const p = this.roads[ri].p, n = p.length / 2;
    const seg = (i: number) => { const dx = p[i * 2 + 2] - p[i * 2], dz = p[i * 2 + 3] - p[i * 2 + 1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const d0 = seg(Math.min(n - 2, Math.max(0, k - 1))); // trecho anterior
    const d1 = seg(Math.min(k, n - 2)); // trecho seguinte
    let tx = d0[0] + d1[0], tz = d0[1] + d1[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    const miter = Math.min(1.6, 1 / Math.max(0.5, -tz * -d1[1] + tx * d1[0]));
    const o = this.roads[ri].off * miter * side;
    return [p[k * 2] - tz * o, p[k * 2 + 1] + tx * o];
  }

  private computeTarget(px: number, pz: number) {
    let pop = 0, shops = 0;
    for (let x = -200; x <= 200; x += 40)
      for (let z = -200; z <= 200; z += 40) {
        if (x * x + z * z > 200 * 200) continue;
        pop += this.census.density(px + x, pz + z) * 0.0016;
      }
    for (let x = -200; x <= 200; x += 100) for (let z = -200; z <= 200; z += 100) shops += this.census.commerce(px + x, pz + z);
    return Math.max(4, Math.min(Pedestrians.CAP - 5, Math.round(pop * 0.02 + shops * 0.3)));
  }

  private spawn(px: number, pz: number, minR: number, maxR: number) {
    const cand: { r: number; i: number; w: number }[] = [];
    let total = 0;
    const cx = Math.floor(px / 50), cz = Math.floor(pz / 50), cr = Math.ceil(maxR / 50);
    for (let a = -cr; a <= cr; a++)
      for (let b = -cr; b <= cr; b++)
        for (const s of this.spawnGrid.get((cx + a) * 100003 + cz + b) ?? []) {
          const p = this.roads[s.r].p;
          const d = Math.hypot(p[s.i * 2] - px, p[s.i * 2 + 1] - pz);
          if (d < minR || d > maxR) continue;
          cand.push(s);
          total += s.w;
        }
    if (!cand.length || !this.free.length) return;
    let r = Math.random() * total, s = cand[0];
    for (const c of cand) if ((r -= c.w) < 0) { s = c; break; }
    const side = Math.random() < 0.5 ? 1 : -1, dir = Math.random() < 0.5 ? 1 : -1;
    const a = this.wp(s.r, s.i, side), b = this.wp(s.r, s.i + 1, side), t = Math.random();
    const slot = this.free.pop()!;
    const k = dir > 0 ? s.i + 1 : s.i;
    this.list.push({ r: s.r, k, dir, side, x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, yaw: 0, speed: 1.0 + Math.random() * 0.6, phase: Math.random() * 6, slot, decided: '', fall: 0, vx: 0, vz: 0, voice: Math.random() < 0.5 ? 0.75 + Math.random() * 0.25 : 1.25 + Math.random() * 0.35 });
    this.fleet.setColors(slot, { shirt: C(rnd(SHIRTS)), pants: C(rnd(PANTS)), skin: C(rnd(SKIN)), hair: C(rnd(HAIR)) });
  }

  /** Chegou num vértice: segue, vira numa esquina ou atravessa a rua. */
  private advance(ped: Ped) {
    const road = this.roads[ped.r];
    const n = road.p.length / 2;
    const key = `${road.p[ped.k * 2]},${road.p[ped.k * 2 + 1]}`;
    const here = this.at.get(key) ?? [];
    const junction = here.length > 1 || ped.k === 0 || ped.k === n - 1;
    if (!junction || ped.decided === key) {
      ped.decided = '';
      const nk = ped.k + ped.dir;
      if (nk >= 0 && nk < n) { ped.k = nk; return; }
    }
    // escolhe a próxima via/sentido
    const opts: { r: number; k: number; dir: number }[] = [];
    for (const h of here)
      for (const d of [1, -1]) {
        const nn = this.roads[h.r].p.length / 2;
        if (h.k + d < 0 || h.k + d >= nn) continue;
        if (h.r === ped.r && d === -ped.dir && here.length > 1) continue;
        opts.push({ r: h.r, k: h.k, dir: d });
      }
    if (!opts.length) { ped.dir = -ped.dir; return; }
    const o = rnd(opts);
    // lado: o mais perto (só contorna a esquina) ou, às vezes, atravessa a rua
    const pa = this.wp(o.r, o.k, 1), pb = this.wp(o.r, o.k, -1);
    const near = Math.hypot(pa[0] - ped.x, pa[1] - ped.z) < Math.hypot(pb[0] - ped.x, pb[1] - ped.z) ? 1 : -1;
    ped.side = Math.random() < 0.2 ? -near : near;
    ped.r = o.r;
    ped.k = o.k;
    ped.dir = o.dir;
    ped.decided = key;
  }

  update(dt: number, player: Player) {
    if ((this.targetTimer -= dt) <= 0) { this.targetTimer = 1; this.target = this.computeTarget(player.x, player.z); }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      if (Math.hypot(p.x - player.x, p.z - player.z) > 230) {
        this.fleet.hide(p.slot);
        this.free.push(p.slot);
        this.list.splice(i, 1);
      }
    }
    const tries = this.initial ? 300 : 2;
    for (let k = 0; k < tries && this.list.length < this.target; k++) this.spawn(player.x, player.z, this.initial ? 8 : 110, 210);
    this.initial = false;

    const pfx = player.fx, pfz = player.fz;
    for (const p of this.list) {
      // atropelamento: cai, fica no chão um pouco e levanta
      const rx = p.x - player.x, rz = p.z - player.z;
      const along = rx * pfx + rz * pfz, lat = rx * pfz - rz * pfx;
      if (p.fall <= 0 && Math.abs(along) < 2.5 && Math.abs(lat) < 1.2) {
        if (Math.abs(player.speed) > 2.5) {
          p.fall = 4;
          this.hits.push({ x: p.x, z: p.z, voice: p.voice, force: Math.min(1, Math.abs(player.speed) / 15) });
          const s = Math.min(8, Math.abs(player.speed) * 0.5) * Math.sign(player.speed);
          p.vx = pfx * s + (lat >= 0 ? pfz : -pfz) * 2;
          p.vz = pfz * s + (lat >= 0 ? -pfx : pfx) * 2;
        } else {
          // empurrado para o lado
          const push = (1.25 - Math.abs(lat)) * Math.sign(lat || 1);
          p.x += pfz * push; p.z -= pfx * push;
        }
      }
      let falling = false;
      if (p.fall > 0) {
        p.fall -= dt;
        p.x += p.vx * dt; p.z += p.vz * dt;
        p.vx *= Math.exp(-dt * 3); p.vz *= Math.exp(-dt * 3);
        falling = p.fall > 0.6;
      } else {
        const [tx, tz] = this.wp(p.r, p.k, p.side);
        const dx = tx - p.x, dz = tz - p.z, d = Math.hypot(dx, dz);
        if (d < 0.4) this.advance(p);
        else {
          const st = Math.min(d, p.speed * dt);
          p.x += (dx / d) * st;
          p.z += (dz / d) * st;
          let dy = Math.atan2(-dz, dx) - p.yaw;
          dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          p.yaw += dy * Math.min(1, dt * 8);
          p.phase += dt * p.speed * 5.5;
        }
      }
      const y = this.H(p.x, p.z) + 0.06;
      if (falling) {
        this.e3.set(Math.PI / 2, p.yaw, 0);
        this.q.setFromEuler(this.e3);
        this.pos.set(p.x, y + 0.15, p.z);
      } else {
        this.e3.set(0, p.yaw, 0);
        this.q.setFromEuler(this.e3);
        this.pos.set(p.x, y, p.z);
      }
      this.m4.compose(this.pos, this.q, this.one);
      this.fleet.set(p.slot, this.m4, falling ? 0 : p.phase);
    }
    this.fleet.commit();
  }
}
