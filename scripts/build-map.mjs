// Converte data/raw/osm.json em public/map/penapolis.json, no formato que o jogo carrega.
// - Projeta lat/lon em metros locais (x = leste, z = sul, origem no CENTER).
// - Classifica ruas (largura por tipo), prédios (altura estimada), áreas e árvores.
// - Preenche lotes vazios com casas procedurais, porque o OSM de cidades do interior
//   costuma ter poucos prédios mapeados.
// - Se existir data/raw/overture-buildings.geojsonl (npm run map:buildings), usa os contornos
//   reais de prédios da Overture Maps (OSM + Google + Microsoft) no lugar das casas procedurais.
// Uso: node scripts/build-map.mjs [--no-overture] [--procedural]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { CENTER } from './config.mjs';

const raw = JSON.parse(await readFile('data/raw/osm.json', 'utf8'));
const RADIUS = raw.radius ?? 2000;

// ---------- utilidades ----------
const cosLat = Math.cos((CENTER.lat * Math.PI) / 180);
const project = (lat, lon) => [(lon - CENTER.lon) * 111320 * cosLat, -(lat - CENTER.lat) * 110540];
const r1 = (v) => Math.round(v * 10) / 10;

// RNG determinístico (mulberry32): o mapa gerado é sempre igual
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(1234);

const signedArea = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return a / 2;
};
// O jogo espera anéis em sentido horário no plano (x,z), ou seja, área com sinal negativo
const toCW = (pts) => (signedArea(pts) > 0 ? [...pts].reverse() : pts);

function pointInPoly(x, z, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i];
    const [xj, zj] = pts[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz || 1e-9;
  let t = ((px - ax) * dx + (pz - az) * dz) / l2;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx - px, qz = az + t * dz - pz;
  return Math.hypot(qx, qz);
}

// grade espacial simples para consultas de vizinhança
class Grid {
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  key(ix, iz) { return ix * 100003 + iz; }
  insertBox(minX, minZ, maxX, maxZ, item) {
    const c = this.cell;
    for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++)
      for (let iz = Math.floor(minZ / c); iz <= Math.floor(maxZ / c); iz++) {
        const k = this.key(ix, iz);
        if (!this.map.has(k)) this.map.set(k, []);
        this.map.get(k).push(item);
      }
  }
  query(minX, minZ, maxX, maxZ) {
    const c = this.cell, out = new Set();
    for (let ix = Math.floor(minX / c); ix <= Math.floor(maxX / c); ix++)
      for (let iz = Math.floor(minZ / c); iz <= Math.floor(maxZ / c); iz++)
        for (const it of this.map.get(this.key(ix, iz)) ?? []) out.add(it);
    return out;
  }
}
const bboxOf = (pts) => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, z] of pts) { a = Math.min(a, x); b = Math.min(b, z); c = Math.max(c, x); d = Math.max(d, z); }
  return [a, b, c, d];
};

// ---------- leitura dos elementos ----------
const nodes = new Map();
for (const e of raw.elements) if (e.type === 'node') nodes.set(e.id, e);

const wayPts = (w) => w.nodes.map((id) => nodes.get(id)).filter(Boolean).map((n) => project(n.lat, n.lon));
const closedRing = (w) => {
  const pts = wayPts(w);
  if (pts.length < 4) return null;
  const [fx, fz] = pts[0], [lx, lz] = pts[pts.length - 1];
  if (fx !== lx || fz !== lz) return null;
  pts.pop();
  return pts;
};

const ROAD_WIDTH = {
  motorway: 14, trunk: 13, primary: 12, primary_link: 8, secondary: 10, secondary_link: 7,
  tertiary: 9, tertiary_link: 7, residential: 8, unclassified: 7, living_street: 6,
  service: 4.5, track: 3.5, pedestrian: 5, raceway: 8, footway: 2.5, cycleway: 2.5, path: 2,
};
// ruas onde faz sentido existir casa de frente
const BUILDABLE = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street']);

const AREA_KIND = (t) => {
  if (t.natural === 'water' || t.waterway === 'riverbank') return 'water';
  if (t.landuse === 'forest' || t.natural === 'wood') return 'forest';
  if (t.leisure === 'pitch' || t.leisure === 'stadium' || t.leisure === 'sports_centre') return 'pitch';
  if (t.leisure || t.landuse === 'recreation_ground' || t.landuse === 'village_green') return 'park';
  if (t.natural === 'scrub' || t.natural === 'grassland' || t.natural === 'wetland') return 'scrub';
  if (t.landuse === 'farmland' || t.landuse === 'orchard' || t.landuse === 'meadow') return 'farm';
  return 'grass';
};

function buildingInfo(t) {
  const type = t.building;
  let kind = 'house';
  if (/church|cathedral|chapel|temple/.test(type) || t.amenity === 'place_of_worship') kind = 'church';
  else if (/commercial|retail|supermarket|kiosk|office/.test(type) || t.shop) kind = 'commercial';
  else if (/industrial|warehouse|hangar|shed|garage|roof|service/.test(type)) kind = 'industrial';
  else if (/school|hospital|public|civic|government|university|college|train_station/.test(type) || t.amenity) kind = 'public';
  else if (/apartments|hotel/.test(type)) kind = 'apartments';

  let h = parseFloat(t.height);
  if (!(h > 0) && t['building:levels']) h = parseFloat(t['building:levels']) * 3 + 0.6;
  if (!(h > 0)) {
    h = {
      church: 14, commercial: 5.5 + rand() * 2.5, industrial: 6 + rand() * 3, public: 6 + rand() * 3,
      apartments: 12 + rand() * 12, house: 3.4 + rand() * 1.4,
    }[kind];
  }
  return { kind, h: Math.min(h, 120) };
}

const roads = [], buildings = [], areas = [], waterways = [], trees = [];

// Córregos viram canais: d = profundidade, b = meia-largura do fundo, tw = meia-largura no topo (m).
// O Maria Chica é um canal de ~2 m de fundura com um fio de água raso.
function channelOf(t) {
  if (/maria chica/i.test(t.name ?? '')) return { d: 2, b: 1.4, tw: 3.4 };
  if (t.waterway === 'river') return { d: 2.5, b: 3.5, tw: 6 };
  if (t.waterway === 'stream') return { d: 1.2, b: 0.6, tw: 2 };
  return { d: 0.8, b: 0.4, tw: 1.2 }; // valas, drenos
}

for (const e of raw.elements) {
  const t = e.tags;
  if (!t) continue;
  if (e.type === 'node' && t.natural === 'tree') { trees.push(project(e.lat, e.lon)); continue; }
  if (e.type !== 'way') continue;

  if (t.highway && ROAD_WIDTH[t.highway] && t.area !== 'yes') {
    const pts = wayPts(e);
    if (pts.length < 2) continue;
    let w = ROAD_WIDTH[t.highway];
    if (t.width && parseFloat(t.width) > 1) w = parseFloat(t.width);
    roads.push({ t: t.highway, w, n: t.name ?? '', oneway: t.oneway === 'yes', p: pts });
  } else if (t.building) {
    const ring = closedRing(e);
    if (!ring) continue;
    buildings.push({ ...buildingInfo(t), p: toCW(ring) });
  } else if (t.waterway && !t.area) {
    const pts = wayPts(e);
    if (pts.length >= 2 && !t.tunnel && t.covered !== 'yes') waterways.push({ ...channelOf(t), n: t.name ?? '', p: pts });
  } else if (t.leisure || t.landuse || t.natural) {
    const ring = closedRing(e);
    if (!ring) continue;
    areas.push({ k: AREA_KIND(t), p: toCW(ring) });
  }
}

// ---------- prédios reais da Overture Maps ----------
const OVERTURE = 'data/raw/overture-buildings.geojsonl';
const useOverture = existsSync(OVERTURE) && !process.argv.includes('--no-overture');
const procedural = !useOverture || process.argv.includes('--procedural');

/** Remove vértices quase colineares e arestas minúsculas (os contornos do Google vêm "serrilhados"). */
function simplifyRing(pts, tol = 0.35) {
  let ring = pts;
  for (let changed = true; changed && ring.length > 3; ) {
    changed = false;
    for (let i = 0; i < ring.length && ring.length > 3; i++) {
      const a = ring[(i - 1 + ring.length) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.4 || distToSeg(b[0], b[1], a[0], a[1], c[0], c[1]) < tol) {
        ring = ring.filter((_, j) => j !== i);
        changed = true;
      }
    }
  }
  return ring;
}

/** Retângulo orientado de menor área (rotating calipers sobre o fecho convexo). */
function minAreaRect(pts) {
  const P = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of P) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop(); lower.push(p); }
  for (const p of P.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop(); upper.push(p); }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const [ax, az] = hull[i], [bx, bz] = hull[(i + 1) % hull.length];
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 1e-6) continue;
    const ux = (bx - ax) / l, uz = (bz - az) / l;
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, z] of hull) {
      const pa = x * ux + z * uz, pb = -x * uz + z * ux;
      a0 = Math.min(a0, pa); a1 = Math.max(a1, pa); b0 = Math.min(b0, pb); b1 = Math.max(b1, pb);
    }
    const area = (a1 - a0) * (b1 - b0);
    if (!best || area < best.area) {
      const pt = (pa, pb) => [pa * ux - pb * uz, pa * uz + pb * ux];
      best = { area, corners: [pt(a0, b0), pt(a1, b0), pt(a1, b1), pt(a0, b1)] };
    }
  }
  return best;
}

function overtureInfo(props, ring) {
  const cls = `${props.class ?? ''} ${props.subtype ?? ''}`;
  const area = Math.abs(signedArea(ring));
  const [cx, cz] = ring.reduce((s, p) => [s[0] + p[0] / ring.length, s[1] + p[1] / ring.length], [0, 0]);
  const central = Math.hypot(cx, cz) < 650;
  let kind;
  if (/church|religious|chapel|cathedral|temple/.test(cls)) kind = 'church';
  else if (/school|hospital|medical|civic|government|university|college|station|post_office|transportation|public/.test(cls)) kind = 'public';
  else if (/industrial|warehouse|roof|carport|hangar|agricultural/.test(cls)) kind = 'industrial';
  else if (/commercial|retail|office|supermarket/.test(cls)) kind = 'commercial';
  else if (/apartments|hotel/.test(cls)) kind = 'apartments';
  else if (/house|residential|detached/.test(cls)) kind = 'house';
  else if (area >= 1500) kind = 'industrial';
  else if (area >= 450) kind = 'commercial';
  else if (central && area >= 90 && rand() < 0.55) kind = 'commercial';
  else kind = 'house';

  let h = props.height;
  if (!(h > 0) && props.num_floors) h = props.num_floors * 3 + 0.6;
  if (!(h > 0)) {
    if (kind === 'house') {
      if (area < 30) h = 2.6 + rand() * 0.5; // edícula, garagem
      else h = area > 90 && rand() < (central ? 0.25 : 0.08) ? 6.3 + rand() : 3.3 + rand();
    } else if (kind === 'commercial') {
      h = rand() < (central ? 0.18 : 0.06) ? 6.8 + rand() * 1.4 : rand() < 0.03 ? 9.5 + rand() * 2 : 4.2 + rand() * 1.6;
    } else {
      h = { church: 14, public: 6 + rand() * 3, industrial: 6.5 + rand() * 4, apartments: 12 + rand() * 12 }[kind];
    }
  }
  return { kind, h: Math.min(h, 120), area };
}

// prédios que existem nos dados do Overture mas não na rua de verdade: descarta o contorno que contém o ponto
const BUILDINGS_EXCLUDED = [
  { lat: -21.41595, lon: -50.07862 }, // casinha fantasma na R. Dr. Ramalho Franco, ao lado da prefeitura
].map((e) => project(e.lat, e.lon));

if (useOverture) {
  buildings.length = 0; // a Overture já inclui os prédios do OSM (conflacionados)
  let squared = 0;
  for (const line of (await readFile(OVERTURE, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    const f = JSON.parse(line);
    if (f.properties.is_underground) continue;
    const g = f.geometry;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const poly of polys) {
      let ring = poly[0].map(([lon, lat]) => project(lat, lon));
      ring.pop(); // GeoJSON repete o 1º ponto
      ring = simplifyRing(ring);
      if (ring.length < 3 || Math.abs(signedArea(ring)) < 6) continue;
      if (BUILDINGS_EXCLUDED.some(([ex, ez]) => pointInPoly(ex, ez, ring))) continue;
      const info = overtureInfo(f.properties, ring);
      // casas quase retangulares viram retângulos perfeitos -> ganham telhado de duas águas
      if (info.kind === 'house' && ring.length > 4) {
        const rect = minAreaRect(ring);
        if (rect && info.area / rect.area > 0.72) { ring = rect.corners; squared++; }
      }
      buildings.push({ kind: info.kind, h: info.h, p: toCW(ring) });
    }
  }
  console.log(`Overture: ${buildings.length} prédios reais (${squared} casas regularizadas para retângulo).`);
}

// ---------- casas procedurais (só sem Overture, ou com --procedural) ----------
const roadGrid = new Grid(30);
for (const r of roads)
  for (let i = 0; i < r.p.length - 1; i++) {
    const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
    const m = r.w / 2 + 3;
    roadGrid.insertBox(Math.min(ax, bx) - m, Math.min(az, bz) - m, Math.max(ax, bx) + m, Math.max(az, bz) + m,
      { ax, az, bx, bz, hw: r.w / 2 });
  }

const blockGrid = new Grid(30); // prédios OSM + casas geradas + áreas não edificáveis
const addBlocker = (pts) => { const [a, b, c, d] = bboxOf(pts); blockGrid.insertBox(a, b, c, d, pts); };
for (const b of buildings) addBlocker(b.p);
for (const a of areas) if (a.k !== 'farm') addBlocker(a.p);

const SIDEWALK = 2.2;
function rectFree(corners) {
  const [a, b, c, d] = bboxOf(corners);
  const [cx, cz] = [(a + c) / 2, (b + d) / 2];
  if (Math.hypot(cx, cz) > RADIUS - 30) return false;
  // longe das ruas (inclui a calçada)
  for (const s of roadGrid.query(a - 10, b - 10, c + 10, d + 10)) {
    for (const [px, pz] of [...corners, [cx, cz]])
      if (distToSeg(px, pz, s.ax, s.az, s.bx, s.bz) < s.hw + SIDEWALK - 0.2) return false;
  }
  // sem sobrepor prédios/áreas
  for (const poly of blockGrid.query(a, b, c, d)) {
    for (const [px, pz] of [...corners, [cx, cz]]) if (pointInPoly(px, pz, poly)) return false;
    for (const [px, pz] of poly) if (pointInPoly(px, pz, corners)) return false;
  }
  return true;
}

let generated = 0;
for (const r of procedural ? roads : []) {
  if (!BUILDABLE.has(r.t)) continue;
  const central = r.p.some(([x, z]) => Math.hypot(x, z) < 700);
  const mainStreet = r.t === 'primary' || r.t === 'secondary';
  for (const side of [1, -1]) {
    for (let i = 0; i < r.p.length - 1; i++) {
      const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 8) continue;
      const ux = (bx - ax) / len, uz = (bz - az) / len;
      const nx = -uz * side, nz = ux * side; // normal apontando para o lado do lote
      let s = 4 + rand() * 3;
      while (s < len - 4) {
        const commercial = (central || mainStreet) && rand() < (central ? 0.65 : 0.35);
        const width = commercial ? 7 + rand() * 6 : 7.5 + rand() * 4.5;
        const depth = commercial ? 12 + rand() * 14 : 9 + rand() * 9;
        const setback = commercial ? 0 : 1.5 + rand() * 3.5;
        const front = r.w / 2 + SIDEWALK + setback;
        const cx = ax + ux * (s + width / 2) + nx * (front + depth / 2);
        const cz = az + uz * (s + width / 2) + nz * (front + depth / 2);
        const hw = width / 2 - 0.4, hd = depth / 2; // 0,8 m de recuo lateral entre casas
        const corners = [
          [cx - ux * hw - nx * hd, cz - uz * hw - nz * hd],
          [cx + ux * hw - nx * hd, cz + uz * hw - nz * hd],
          [cx + ux * hw + nx * hd, cz + uz * hw + nz * hd],
          [cx - ux * hw + nx * hd, cz - uz * hw + nz * hd],
        ];
        if (rectFree(corners)) {
          const twoFloors = rand() < (commercial ? 0.35 : 0.12);
          const h = (twoFloors ? 6.2 : 3.3) + rand() * 1.2;
          const p = toCW(corners);
          buildings.push({ kind: commercial ? 'commercial' : 'house', h, gen: 1, p });
          addBlocker(p);
          generated++;
        }
        s += width;
      }
    }
  }
}

// ---------- árvores extras em praças e matas ----------
for (const a of areas) {
  const density = { park: 1 / 180, forest: 1 / 40, scrub: 1 / 120 }[a.k];
  if (!density) continue;
  const [minX, minZ, maxX, maxZ] = bboxOf(a.p);
  const n = Math.min(4000, Math.round(Math.abs(signedArea(a.p)) * density));
  for (let i = 0, tries = 0; i < n && tries < n * 4; tries++) {
    const x = minX + rand() * (maxX - minX), z = minZ + rand() * (maxZ - minZ);
    if (!pointInPoly(x, z, a.p)) continue;
    if (!onRoad(x, z, 1.5)) { trees.push([x, z]); i++; }
  }
}

// ---------- obstáculos: nada de árvore ou poste no meio da rua ou dentro de prédio ----------
// distância à pista de QUALQUER via (inclui as transversais nos cruzamentos)
function onRoad(x, z, margin) {
  for (const s of roadGrid.query(x, z, x, z))
    if (distToSeg(x, z, s.ax, s.az, s.bx, s.bz) < s.hw + margin) return true;
  return false;
}
const buildingGrid = new Grid(30);
for (const b of buildings) { const [a, c, d, e] = bboxOf(b.p); buildingGrid.insertBox(a, c, d, e, b.p); }
function inBuilding(x, z, margin = 0) {
  for (const poly of buildingGrid.query(x - margin, z - margin, x + margin, z + margin)) {
    if (pointInPoly(x, z, poly)) return true;
    for (let i = 0; i < poly.length; i++) {
      const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length];
      if (distToSeg(x, z, ax, az, bx, bz) < margin) return true;
    }
  }
  return false;
}

// árvores na calçada são válidas (arborização), mas o tronco não pode invadir a pista
const treesBefore = trees.length;
const channelGrid = new Grid(30);
for (const w of waterways)
  for (let i = 0; i < w.p.length - 1; i++) {
    const [ax, az] = w.p[i], [bx, bz] = w.p[i + 1];
    channelGrid.insertBox(Math.min(ax, bx) - w.tw, Math.min(az, bz) - w.tw, Math.max(ax, bx) + w.tw, Math.max(az, bz) + w.tw, { ax, az, bx, bz, r: w.tw });
  }
const inChannel = (x, z, margin) => [...channelGrid.query(x - margin, z - margin, x + margin, z + margin)].some((c) => distToSeg(x, z, c.ax, c.az, c.bx, c.bz) < c.r + margin);
const keptTrees = trees.filter(([x, z]) => !onRoad(x, z, 0.8) && !inBuilding(x, z, 0.4) && !inChannel(x, z, 1));
console.log(`Árvores: ${treesBefore - keptTrees.length} removidas da pista ou de dentro de prédios.`);

// ---------- postes de iluminação ----------
// um a cada ~35 m, do lado direito das ruas com calçada, na beira da calçada
const LIGHT_ROADS = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified']);
const LIGHT_SPACING = 35;
const lights = [];
let lightsRejected = 0;
const nearLight = new Grid(20);
for (const r of roads) {
  if (!LIGHT_ROADS.has(r.t)) continue;
  let total = 0;
  for (let i = 0; i < r.p.length - 1; i++) total += Math.hypot(r.p[i + 1][0] - r.p[i][0], r.p[i + 1][1] - r.p[i][1]);
  let acc = 0, next = 12;
  for (let i = 0; i < r.p.length - 1; i++) {
    const [ax, az] = r.p[i], [bx, bz] = r.p[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.01) continue;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    while (next <= acc + len && next < total - 12) {
      const s = next - acc;
      const off = r.w / 2 + 0.55;
      const x = ax + ux * s - uz * off, z = az + uz * s + ux * off;
      next += LIGHT_SPACING;
      // longe de qualquer pista, de prédios, de árvores e de outro poste
      const crowded = [...nearLight.query(x - 6, z - 6, x + 6, z + 6)].some(([px, pz]) => Math.hypot(px - x, pz - z) < 6);
      if (onRoad(x, z, 0.35) || inBuilding(x, z, 0.3) || inChannel(x, z, 0.6) || crowded) { lightsRejected++; continue; }
      lights.push([x, z, Math.atan2(-uz, ux)]);
      nearLight.insertBox(x, z, x, z, [x, z]);
    }
    acc += len;
  }
}
const treeGrid = new Grid(10);
for (const [x, z] of keptTrees) treeGrid.insertBox(x, z, x, z, [x, z]);
const finalLights = lights.filter(([x, z]) => {
  const ok = ![...treeGrid.query(x - 1.2, z - 1.2, x + 1.2, z + 1.2)].some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 1.2);
  if (!ok) lightsRejected++;
  return ok;
});
console.log(`Postes: ${finalLights.length} (${lightsRejected} descartados por cair na pista, em prédio, árvore ou outro poste).`);

// ---------- comércios e serviços (Overture Places) ----------
// Cada lugar vira uma placa na fachada do prédio real onde ele está, voltada para a rua.
// Tipos especiais ganham modelo 3D no jogo. Só nome e categoria são usados (sem telefone, e-mail etc.).
const PLACES_FILE = 'data/raw/overture-place.geojsonl';
const PT = { generic: 0, church: 1, gas: 2, pharmacy: 3, mechanic: 4, hospital: 5, school: 6 };
function placeType(tax) {
  if (/place_of_worship$/.test(tax)) return PT.church;
  if (tax === 'gas_station') return PT.gas;
  if (/^(pharmacy|drugstore)$/.test(tax)) return PT.pharmacy;
  if (/^(automotive_repair|automotive_service|auto_body_shop|tire_dealer_and_repair|tire_shop|motorcycle_repair|truck_repair)$/.test(tax)) return PT.mechanic;
  if (tax === 'hospital') return PT.hospital;
  if (/^(school|public_school|private_school|elementary_school|high_school|middle_school|college_university|vocational_and_technical_school|preschool|day_care_preschool|education)$/.test(tax)) return PT.school;
  return PT.generic;
}
const buildingIndex = new Map(buildings.map((b, i) => [b.p, i]));
const nearestRoad = (x, z, radius = 60) => {
  let best = null;
  for (const s of roadGrid.query(x - radius, z - radius, x + radius, z + radius)) {
    const vx = s.bx - s.ax, vz = s.bz - s.az;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * vx + (z - s.az) * vz) / (vx * vx + vz * vz || 1)));
    const px = s.ax + vx * t, pz = s.az + vz * t, d = Math.hypot(px - x, pz - z);
    if (!best || d < best.d) best = { d, px, pz, hw: s.hw, ux: vx, uz: vz };
  }
  return best;
};
// distância livre à frente de um ponto na direção (nx, nz) até encostar numa pista ou em outro prédio
const freeAhead = (x, z, nx, nz, host, max = 20) => {
  for (let s = 0.5; s <= max; s += 0.5) {
    const px = x + nx * s, pz = z + nz * s;
    if (onRoad(px, pz, 0.3)) return s - 0.5;
    for (const poly of buildingGrid.query(px, pz, px, pz)) if (poly !== host && pointInPoly(px, pz, poly)) return s - 0.5;
  }
  return max;
};

// lugares que existem nos dados do Overture mas não na rua de verdade (nome + coordenada aproximada)
const PLACES_EXCLUDED = [
  { name: 'Shell', lat: -21.41595, lon: -50.07858 }, // R. Dr. Ramalho Franco, ao lado da prefeitura: não há posto ali
];
const excludedPlace = (name, x, z) =>
  PLACES_EXCLUDED.some((e) => { const [ex, ez] = project(e.lat, e.lon); return e.name === name && Math.hypot(x - ex, z - ez) < 30; });

const places = [];
if (existsSync(PLACES_FILE)) {
  const raw = (await readFile(PLACES_FILE, 'utf8')).split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  const byEdge = new Map(); // "prédio:aresta" -> lugares, para distribuir as placas lado a lado
  let standalone = 0;
  for (const f of raw) {
    const name = f.properties.names?.primary?.trim();
    if (!name || f.geometry.type !== 'Point') continue;
    const [lon, lat] = f.geometry.coordinates;
    const [x, z] = project(lat, lon);
    if (excludedPlace(name, x, z)) continue;
    const t = placeType(f.properties.taxonomy?.primary ?? f.properties.basic_category ?? '');

    // prédio que contém o ponto, ou o mais próximo em até 25 m
    let host = null, hostD = 25;
    for (const poly of buildingGrid.query(x - 25, z - 25, x + 25, z + 25)) {
      if (pointInPoly(x, z, poly)) { host = poly; hostD = 0; break; }
      for (let i = 0; i < poly.length; i++) {
        const [ax, az] = poly[i], [bx, bz] = poly[(i + 1) % poly.length];
        const d = distToSeg(x, z, ax, az, bx, bz);
        if (d < hostD) { hostD = d; host = poly; }
      }
    }

    if (!host) {
      // sem prédio por perto: totem na beira da calçada da rua mais próxima
      const r = nearestRoad(x, z, 80);
      let sx = x, sz = z, a = 0;
      if (r) {
        const dx = x - r.px, dz = z - r.pz, d = Math.hypot(dx, dz) || 1;
        const off = r.hw + 1.6;
        sx = r.px + (dx / d) * off;
        sz = r.pz + (dz / d) * off;
        a = Math.atan2(-dx / d, -dz / d); // placa virada para a rua
        if (onRoad(sx, sz, 0.3) || inBuilding(sx, sz, 0.3)) { sx = x; sz = z; }
      }
      // vários lugares no mesmo ponto: enfileira os totens ao longo da rua
      if (r) {
        const ul = Math.hypot(r.ux, r.uz) || 1;
        for (let k = 1; k < 12 && places.some((q) => q.s && Math.hypot(q.x - sx, q.z - sz) < 3.4); k++) {
          const step = Math.ceil(k / 2) * 3.6 * (k % 2 ? 1 : -1);
          const nx2 = sx + (r.ux / ul) * step, nz2 = sz + (r.uz / ul) * step;
          if (!onRoad(nx2, nz2, 0.3) && !inBuilding(nx2, nz2, 0.3)) { sx = nx2; sz = nz2; }
        }
      }
      places.push({ n: name, t, x: sx, z: sz, a, w: Math.min(3.2, 1.4 + name.length * 0.09), m: 2.4, s: 1, b: -1, f: 0 });
      standalone++;
      continue;
    }

    // fachada: aresta voltada para a rua mais próxima (normal externa apontando para ela)
    let best = null;
    for (let i = 0; i < host.length; i++) {
      const [ax, az] = host[i], [bx, bz] = host[(i + 1) % host.length];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1.5) continue;
      const nx = -(bz - az) / len, nz = (bx - ax) / len; // anel horário => normal externa
      const mx = (ax + bx) / 2, mz = (az + bz) / 2;
      const r = nearestRoad(mx, mz);
      const facing = r ? (r.px - mx) * nx + (r.pz - mz) * nz : -1;
      const score = (r ? r.d : 999) + (facing > 0 ? 0 : 500) + distToSeg(x, z, ax, az, bx, bz) * 0.3;
      if (!best || score < best.score) best = { score, i, ax, az, bx, bz, len, nx, nz };
    }
    if (!best) continue;
    const proj = Math.max(0, Math.min(1, ((x - best.ax) * (best.bx - best.ax) + (z - best.az) * (best.bz - best.az)) / (best.len * best.len)));
    const key = `${buildingIndex.get(host)}:${best.i}`;
    if (!byEdge.has(key)) byEdge.set(key, []);
    byEdge.get(key).push({ name, t, proj, edge: best, host });
  }

  // distribui as placas de cada fachada lado a lado (e em fileiras, se não couberem)
  for (const [key, list] of byEdge) {
    const bi = Number(key.split(':')[0]);
    const bh = buildings[bi].h;
    list.sort((p, q) => p.proj - q.proj);
    const e = list[0].edge;
    const usable = Math.max(1, e.len - 0.6);
    const widths = list.map((p) => Math.min(6, Math.max(1.6, 1.2 + p.name.length * 0.13)));
    const rows = [];
    let row = [], used = 0;
    list.forEach((p, i) => {
      const w = Math.min(widths[i], usable);
      if (used + w > usable && row.length) { rows.push(row); row = []; used = 0; }
      row.push({ ...p, w });
      used += w + 0.2;
    });
    rows.push(row);
    const baseM = Math.max(2.0, Math.min(3.0, bh - 0.6));
    rows.forEach((r, ri) => {
      const total = r.reduce((s, p) => s + p.w + 0.2, -0.2);
      // centraliza a fileira na média das posições reais, sem sair da aresta
      const want = (r.reduce((s, p) => s + p.proj, 0) / r.length) * e.len;
      let cursor = Math.max(0.3, Math.min(e.len - 0.3 - total, want - total / 2));
      for (const p of r) {
        const along = cursor + p.w / 2;
        cursor += p.w + 0.2;
        const ux = (e.bx - e.ax) / e.len, uz = (e.bz - e.az) / e.len;
        const px = e.ax + ux * along, pz = e.az + uz * along;
        if ([PT.church].includes(p.t)) buildings[bi].kind = 'church';
        if ([PT.hospital, PT.school].includes(p.t)) buildings[bi].kind = 'public';
        places.push({
          n: p.name, t: p.t, x: px, z: pz,
          a: Math.atan2(e.nx, e.nz), // ângulo da normal da fachada (placa olha para a rua)
          w: p.w, m: baseM + ri * 1.1, s: 0, b: bi,
          f: freeAhead(px + e.nx * 0.2, pz + e.nz * 0.2, e.nx, e.nz, p.host), // espaço livre na frente
          el: e.len,
        });
      }
    });
  }
  const counts = {};
  for (const p of places) counts[p.t] = (counts[p.t] ?? 0) + 1;
  console.log(
    `Lugares: ${places.length} placas (${standalone} em totem, sem prédio por perto) — ` +
      `igrejas ${counts[1] ?? 0}, postos ${counts[2] ?? 0}, farmácias ${counts[3] ?? 0}, oficinas ${counts[4] ?? 0}, ` +
      `hospitais ${counts[5] ?? 0}, escolas ${counts[6] ?? 0}.`,
  );
}

// ---------- relevo ----------
// Grade de alturas (passo de 20 m) amostrada do Copernicus DEM e suavizada: o DEM é um modelo de
// superfície e "sente" um pouco prédios e árvores; o que interessa aqui é o terreno.
const DEM_FILE = 'data/raw/dem.json';
let terrain = null;
if (existsSync(DEM_FILE) && !process.argv.includes('--flat')) {
  const dem = JSON.parse(await readFile(DEM_FILE, 'utf8'));
  const demAt = (lat, lon) => {
    const fx = (lon - dem.lon0) / dem.dLon, fy = (lat - dem.lat0) / dem.dLat;
    const x0 = Math.max(0, Math.min(dem.width - 2, Math.floor(fx))), y0 = Math.max(0, Math.min(dem.height - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
    const v = (x, y) => dem.data[y * dem.width + x];
    return (v(x0, y0) * (1 - tx) + v(x0 + 1, y0) * tx) * (1 - ty) + (v(x0, y0 + 1) * (1 - tx) + v(x0 + 1, y0 + 1) * tx) * ty;
  };
  const STEP = 20, E = RADIUS + 600;
  const n = Math.round((2 * E) / STEP) + 1;
  let h = new Float64Array(n * n); // h[j * n + i], i = x, j = z
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = -E + i * STEP, z = -E + j * STEP;
      h[j * n + i] = demAt(CENTER.lat - z / 110540, CENTER.lon + x / (111320 * cosLat));
    }
  // desfoque gaussiano separável (sigma = 2 células = 40 m)
  const SIG = 2, KR = 6;
  const kernel = Array.from({ length: 2 * KR + 1 }, (_, k) => Math.exp(-((k - KR) ** 2) / (2 * SIG * SIG)));
  for (const horizontal of [true, false]) {
    const out = new Float64Array(n * n);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        let s = 0, w = 0;
        for (let k = -KR; k <= KR; k++) {
          const ii = horizontal ? Math.max(0, Math.min(n - 1, i + k)) : i;
          const jj = horizontal ? j : Math.max(0, Math.min(n - 1, j + k));
          s += h[jj * n + ii] * kernel[k + KR];
          w += kernel[k + KR];
        }
        out[j * n + i] = s / w;
      }
    h = out;
  }
  const mid = (n - 1) / 2;
  const base = h[mid * n + mid]; // altitude no centro do mapa = altura 0 no jogo
  let lo = Infinity, hi = -Infinity;
  for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  terrain = { step: STEP, size: n, origin: -E, base: Math.round(base * 10) / 10, h: Array.from(h, (v) => Math.round((v - base) * 10)) };
  console.log(`Relevo: grade ${n}x${n} (${STEP} m), ${lo.toFixed(1)}–${hi.toFixed(1)} m de altitude (centro ${base.toFixed(1)} m), ${dem.source}.`);
}

// ---------- IBGE: população (grade de 200 m do Censo 2022) e frota ----------
const IBGE_FILE = 'data/raw/ibge/ibge.json';
let ibge = null;
if (existsSync(IBGE_FILE)) {
  const d = JSON.parse(await readFile(IBGE_FILE, 'utf8'));
  const f = (k) => d.frota[k] ?? 0;
  ibge = {
    populacao: d.populacao,
    anoFrota: d.anoFrota,
    frota: {
      carros: f('Automóvel') + f('Caminhonete') + f('Camioneta') + f('Utilitário'),
      motos: f('Motocicleta') + f('Motoneta') + f('Ciclomotor'),
      caminhoes: f('Caminhão') + f('Caminhão trator'),
      onibus: f('Ônibus') + f('Micro-ônibus'),
      total: f('Veículo'),
    },
    cells: d.cells.flatMap(([x, z, size, pop, dom]) => [x, z, size, pop, dom]),
  };
  console.log(`IBGE: ${d.cells.length} células da grade, frota ${d.anoFrota}: ${ibge.frota.carros} carros, ${ibge.frota.motos} motos.`);
}

// ---------- saída ----------
const flat = (pts) => pts.flatMap(([x, z]) => [r1(x), r1(z)]);
const out = {
  center: CENTER,
  radius: RADIUS,
  attribution: '© OpenStreetMap contributors (ODbL) · Overture Maps · ' + (ibge ? 'IBGE (Censo 2022, frota) · ' : '') + (terrain ? 'Copernicus WorldDEM-30 © DLR e.V. 2010-2014 / Airbus 2014-2018 (UE/ESA)' : ''),
  roads: roads.map((r) => ({ ...r, p: flat(r.p) })),
  buildings: buildings.map((b) => ({ k: b.kind, h: r1(b.h), ...(b.gen ? { g: 1 } : {}), p: flat(b.p) })),
  areas: areas.map((a) => ({ k: a.k, p: flat(a.p) })),
  waterways: waterways.map((w) => ({ n: w.n, d: w.d, b: w.b, tw: w.tw, p: flat(w.p) })),
  trees: flat(keptTrees),
  ...(terrain ? { terrain } : {}),
  ...(ibge ? { ibge } : {}),
  places: places.map((p) => ({ n: p.n, t: p.t, x: r1(p.x), z: r1(p.z), a: Math.round(p.a * 1000) / 1000, w: r1(p.w), m: r1(p.m), s: p.s, b: p.b, f: r1(p.f), ...(p.el ? { el: r1(p.el) } : {}) })),
  lights: lights.length ? finalLights.flatMap(([x, z, yaw]) => [r1(x), r1(z), Math.round(yaw * 1000) / 1000]) : [],
};
await mkdir('public/map', { recursive: true });
await writeFile('public/map/penapolis.json', JSON.stringify(out));
console.log(
  `Mapa gerado: ${roads.length} ruas, ${buildings.length - generated} prédios ${useOverture ? 'reais (Overture)' : 'OSM'} + ${generated} procedurais, ` +
    `${areas.length} áreas, ${keptTrees.length} árvores, ${finalLights.length} postes.`,
);
