import type { MapData } from './mapTypes';

/**
 * Densidade populacional pela Grade Estatística do Censo 2022 (IBGE) e mix de veículos pela frota
 * do município. Bicicletas não entram na frota do IBGE: a fatia delas é uma estimativa (BIKE_SHARE).
 */
export const BIKE_SHARE = 0.12;

export class Census {
  private cells = new Map<number, { pop: number; area: number }[]>();
  private places = new Map<number, number>();
  readonly mix: { car: number; moto: number; bike: number; truck: number; bus: number };
  readonly vehiclesPerCapita: number;

  constructor(map: MapData) {
    const c = map.ibge?.cells ?? [];
    for (let i = 0; i < c.length; i += 5) {
      const [x, z, size, pop] = [c[i], c[i + 1], c[i + 2], c[i + 3]];
      const cell = { pop, area: (size * size) / 1e6 };
      for (let a = Math.floor((x - size / 2) / 200); a <= Math.floor((x + size / 2 - 1) / 200); a++)
        for (let b = Math.floor((z - size / 2) / 200); b <= Math.floor((z + size / 2 - 1) / 200); b++) {
          const k = a * 100003 + b;
          if (!this.cells.has(k)) this.cells.set(k, []);
          this.cells.get(k)!.push(cell);
        }
    }
    for (const p of map.places ?? []) {
      const k = Math.floor(p.x / 100) * 100003 + Math.floor(p.z / 100);
      this.places.set(k, (this.places.get(k) ?? 0) + 1);
    }
    const f = map.ibge?.frota;
    const motor = f ? f.carros + f.motos + f.caminhoes + f.onibus : 1;
    const share = (n: number) => (f ? (n / motor) * (1 - BIKE_SHARE) : 0);
    this.mix = f
      ? { car: share(f.carros), moto: share(f.motos), truck: share(f.caminhoes), bus: share(f.onibus), bike: BIKE_SHARE }
      : { car: 0.55, moto: 0.3, truck: 0.02, bus: 0.01, bike: 0.12 };
    this.vehiclesPerCapita = f && map.ibge ? f.total / map.ibge.populacao : 0.9;
  }

  /** Moradores por km² em (x, z). */
  density(x: number, z: number) {
    const list = this.cells.get(Math.floor(x / 200) * 100003 + Math.floor(z / 200));
    if (!list) return 0;
    let d = 0;
    for (const c of list) d = Math.max(d, c.pop / c.area);
    return d;
  }

  /** Comércios/serviços no quarteirão de 100 m em volta de (x, z). */
  commerce(x: number, z: number) {
    return this.places.get(Math.floor(x / 100) * 100003 + Math.floor(z / 100)) ?? 0;
  }

  pickVehicle(r: number): 'car' | 'moto' | 'bike' | 'truck' | 'bus' {
    const m = this.mix;
    if ((r -= m.car) < 0) return 'car';
    if ((r -= m.moto) < 0) return 'moto';
    if ((r -= m.bike) < 0) return 'bike';
    if ((r -= m.truck) < 0) return 'truck';
    return 'bus';
  }
}
