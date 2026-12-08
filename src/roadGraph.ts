import type { MapData } from './mapTypes';

// vias onde carro não anda
const NOT_ROUTABLE = new Set(['footway', 'cycleway', 'path', 'pedestrian', 'raceway', 'steps']);

export interface Pt { x: number; z: number }
interface Seg { a: number; b: number; oneway: boolean; len: number }
interface Snap { seg: Seg; t: number; x: number; z: number; d: number }

/** Grafo dirigido das ruas (respeita mão única) com busca de rota A*. */
export class RoadGraph {
  private xs: number[] = [];
  private zs: number[] = [];
  private adj: { to: number; w: number }[][] = [];
  private segs: Seg[] = [];
  private grid = new Map<number, number[]>();
  private readonly CELL = 50;

  constructor(map: MapData) {
    // vias que compartilham um vértice (mesmas coordenadas) ficam conectadas
    const ids = new Map<string, number>();
    const id = (x: number, z: number) => {
      const k = `${x},${z}`;
      let i = ids.get(k);
      if (i === undefined) {
        i = this.xs.length;
        ids.set(k, i);
        this.xs.push(x);
        this.zs.push(z);
        this.adj.push([]);
      }
      return i;
    };
    for (const r of map.roads) {
      if (NOT_ROUTABLE.has(r.t)) continue;
      for (let i = 0; i < r.p.length - 2; i += 2) {
        const a = id(r.p[i], r.p[i + 1]);
        const b = id(r.p[i + 2], r.p[i + 3]);
        if (a === b) continue;
        const len = Math.hypot(this.xs[b] - this.xs[a], this.zs[b] - this.zs[a]);
        this.adj[a].push({ to: b, w: len });
        if (!r.oneway) this.adj[b].push({ to: a, w: len });
        const s = this.segs.push({ a, b, oneway: r.oneway, len }) - 1;
        const C = this.CELL;
        for (let cx = Math.floor(Math.min(this.xs[a], this.xs[b]) / C); cx <= Math.floor(Math.max(this.xs[a], this.xs[b]) / C); cx++)
          for (let cz = Math.floor(Math.min(this.zs[a], this.zs[b]) / C); cz <= Math.floor(Math.max(this.zs[a], this.zs[b]) / C); cz++) {
            const k = this.key(cx, cz);
            if (!this.grid.has(k)) this.grid.set(k, []);
            this.grid.get(k)!.push(s);
          }
      }
    }
  }

  private key(cx: number, cz: number) { return cx * 100003 + cz; }

  /** Ponto mais próximo sobre alguma rua. */
  nearest(x: number, z: number, maxD = 400): Snap | null {
    const C = this.CELL;
    const cx = Math.floor(x / C), cz = Math.floor(z / C);
    let best: Snap | null = null;
    for (let ring = 0; ring * C <= maxD + C; ring++) {
      for (let dx = -ring; dx <= ring; dx++)
        for (let dz = -ring; dz <= ring; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          for (const si of this.grid.get(this.key(cx + dx, cz + dz)) ?? []) {
            const s = this.segs[si];
            const ax = this.xs[s.a], az = this.zs[s.a];
            const vx = this.xs[s.b] - ax, vz = this.zs[s.b] - az;
            const t = Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / (vx * vx + vz * vz || 1)));
            const px = ax + vx * t, pz = az + vz * t;
            const d = Math.hypot(px - x, pz - z);
            if (d <= maxD && (!best || d < best.d)) best = { seg: s, t, x: px, z: pz, d };
          }
        }
      // depois de achar algo, um anel a mais garante que é o mais próximo
      const found = best as Snap | null;
      if (found && found.d < ring * C) break;
    }
    return best;
  }

  /** Rota de `from` até `to` pelas ruas. Retorna a polilinha ou null se não houver caminho. */
  route(from: Pt, to: Pt): Pt[] | null {
    const S = this.nearest(from.x, from.z);
    const G = this.nearest(to.x, to.z);
    if (!S || !G) return null;
    const start: Pt = { x: S.x, z: S.z };
    const goal: Pt = { x: G.x, z: G.z };

    // mesmo segmento e sentido permitido: linha reta
    if (S.seg === G.seg && (G.t >= S.t || !S.seg.oneway)) return [start, goal];

    const N = this.xs.length;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const heap = new MinHeap();
    const h = (n: number) => Math.hypot(this.xs[n] - goal.x, this.zs[n] - goal.z);
    const seed = (n: number, d: number) => {
      if (d < dist[n]) { dist[n] = d; heap.push(d + h(n), n); }
    };
    // do ponto inicial até as pontas do segmento (só para frente se for mão única)
    seed(S.seg.b, (1 - S.t) * S.seg.len);
    if (!S.seg.oneway) seed(S.seg.a, S.t * S.seg.len);
    // custo extra de cada ponta do segmento final até o destino
    const goalExtra = new Map<number, number>([[G.seg.a, G.t * G.seg.len]]);
    if (!G.seg.oneway) goalExtra.set(G.seg.b, (1 - G.t) * G.seg.len);

    let bestTotal = Infinity, bestNode = -1;
    while (heap.size) {
      const [f, u] = heap.pop();
      if (f >= bestTotal) break;
      if (f - h(u) > dist[u] + 1e-9) continue; // entrada velha do heap
      const extra = goalExtra.get(u);
      if (extra !== undefined && dist[u] + extra < bestTotal) { bestTotal = dist[u] + extra; bestNode = u; }
      for (const { to: v, w } of this.adj[u]) {
        const nd = dist[u] + w;
        if (nd < dist[v]) { dist[v] = nd; prev[v] = u; heap.push(nd + h(v), v); }
      }
    }
    if (bestNode < 0) return null;
    const path: Pt[] = [];
    for (let n = bestNode; n >= 0; n = prev[n]) path.push({ x: this.xs[n], z: this.zs[n] });
    path.reverse();
    return [start, ...path, goal];
  }
}

class MinHeap {
  private f: number[] = [];
  private n: number[] = [];
  get size() { return this.f.length; }
  push(f: number, n: number) {
    const F = this.f, Nn = this.n;
    let i = F.push(f) - 1;
    Nn.push(n);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (F[p] <= F[i]) break;
      [F[p], F[i]] = [F[i], F[p]];
      [Nn[p], Nn[i]] = [Nn[i], Nn[p]];
      i = p;
    }
  }
  pop(): [number, number] {
    const F = this.f, Nn = this.n;
    const top: [number, number] = [F[0], Nn[0]];
    const lf = F.pop()!, ln = Nn.pop()!;
    if (F.length) {
      F[0] = lf; Nn[0] = ln;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < F.length && F[l] < F[m]) m = l;
        if (r < F.length && F[r] < F[m]) m = r;
        if (m === i) break;
        [F[m], F[i]] = [F[i], F[m]];
        [Nn[m], Nn[i]] = [Nn[i], Nn[m]];
        i = m;
      }
    }
    return top;
  }
}
