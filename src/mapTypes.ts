// Formato de public/map/penapolis.json (gerado por scripts/build-map.mjs).
// Coordenadas em metros: x = leste, z = sul, origem no centro da cidade.
// Polígonos e linhas vêm "achatados": [x0, z0, x1, z1, ...].

export interface Road {
  t: string; // tipo OSM (residential, primary, ...)
  w: number; // largura da pista em metros
  n: string; // nome da rua
  oneway: boolean;
  p: number[];
}

export interface Building {
  k: 'house' | 'commercial' | 'industrial' | 'church' | 'public' | 'apartments';
  h: number;
  g?: 1; // gerado proceduralmente (não existe no OSM)
  p: number[]; // anel em sentido horário, sem repetir o 1º ponto
}

export interface Area {
  k: 'park' | 'grass' | 'water' | 'forest' | 'pitch' | 'scrub' | 'farm';
  p: number[];
}

/** Lugar com placa. t: 0 genérico, 1 igreja, 2 posto, 3 farmácia, 4 oficina, 5 hospital, 6 escola. */
export interface Place {
  n: string; // nome
  t: number;
  x: number; // ponto da placa (na fachada ou no totem)
  z: number;
  a: number; // ângulo da normal (placa olha para (sin a, cos a))
  w: number; // largura da placa (m)
  m: number; // altura do centro da placa acima do chão
  s: number; // 1 = totem (sem prédio)
  b: number; // índice do prédio, -1 se totem
  f: number; // espaço livre à frente da fachada (m)
  el?: number; // comprimento da fachada
}

export interface MapData {
  center: { lat: number; lon: number };
  radius: number;
  attribution: string;
  roads: Road[];
  buildings: Building[];
  areas: Area[];
  /** canais abertos: d profundidade, b meia-largura do fundo, tw meia-largura no topo */
  waterways: Waterway[];
  trees: number[];
  /** postes: [x, z, yaw, ...] — yaw alinha o +X local com o sentido da via */
  lights: number[];
  /** IBGE: população por célula da grade (x, z, tamanho, pessoas, domicílios) e frota do município */
  ibge?: { populacao: number; anoFrota: string; frota: { carros: number; motos: number; caminhoes: number; onibus: number; total: number }; cells: number[] };
  /** comércios e serviços com placa */
  places?: Place[];
  /** relevo: grade size x size, passo `step` m, começando em (origin, origin); h em decímetros, h[j*size+i] */
  terrain?: { step: number; size: number; origin: number; base: number; h: number[] };
}

export interface Waterway {
  n: string;
  d: number;
  b: number;
  tw: number;
  p: number[];
}
