import type { Pt, RoadGraph } from './roadGraph';

const OFF_ROUTE = 30; // metros fora da rota para recalcular
const ARRIVE = 18; // metros do destino para considerar que chegou

/** GPS: guarda o destino e a rota, acompanha o progresso do carro e recalcula ao sair do caminho. */
export class Navigator {
  dest: Pt | null = null;
  route: Pt[] | null = null;
  private idx = 0; // segmento da rota em que o carro está
  private proj: Pt = { x: 0, z: 0 }; // projeção do carro na rota
  private recalcCooldown = 0;

  constructor(private graph: RoadGraph) {}

  /** Marca o destino (encaixado na rua mais próxima). Retorna false se não há rua perto. */
  setDestination(x: number, z: number, car: Pt) {
    const snap = this.graph.nearest(x, z, 300);
    if (!snap) return false;
    this.dest = { x: snap.x, z: snap.z };
    this.recalc(car);
    return true;
  }

  clear() {
    this.dest = null;
    this.route = null;
  }

  private recalc(car: Pt) {
    if (!this.dest) return;
    this.route = this.graph.route(car, this.dest);
    this.idx = 0;
    this.proj = car;
    this.recalcCooldown = 1;
  }

  /** Atualiza o progresso; retorna 'arrived' quando chega. */
  update(dt: number, car: Pt): 'arrived' | null {
    if (!this.dest) return null;
    if (Math.hypot(car.x - this.dest.x, car.z - this.dest.z) < ARRIVE) {
      this.clear();
      return 'arrived';
    }
    this.recalcCooldown -= dt;
    if (!this.route) {
      if (this.recalcCooldown <= 0) this.recalc(car);
      return null;
    }
    // procura o segmento mais próximo a partir do atual (o carro só avança)
    const r = this.route;
    let best = Infinity;
    const end = Math.min(r.length - 1, this.idx + 25);
    for (let i = this.idx; i < end; i++) {
      const a = r[i], b = r[i + 1];
      const vx = b.x - a.x, vz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((car.x - a.x) * vx + (car.z - a.z) * vz) / (vx * vx + vz * vz || 1)));
      const px = a.x + vx * t, pz = a.z + vz * t;
      const d = Math.hypot(px - car.x, pz - car.z);
      if (d < best) { best = d; this.idx = i; this.proj = { x: px, z: pz }; }
    }
    if (best > OFF_ROUTE && this.recalcCooldown <= 0) this.recalc(car);
    return null;
  }

  /** Pontos restantes da rota, começando no carro. */
  remaining(car: Pt): Pt[] {
    if (!this.route) return [];
    return [car, this.proj, ...this.route.slice(this.idx + 1)];
  }

  /** Distância restante em metros (pela rota). */
  remainingDistance(car: Pt) {
    const pts = this.remaining(car);
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    return d;
  }
}
