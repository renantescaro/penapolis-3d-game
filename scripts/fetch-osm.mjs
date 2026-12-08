// Baixa do OpenStreetMap (via Overpass API) as ruas, prédios, áreas verdes e água
// de um recorte quadrado em volta do centro de Penápolis-SP.
// Uso: node scripts/fetch-osm.mjs [raioEmMetros]
import { mkdir, writeFile } from 'node:fs/promises';
import { CENTER } from './config.mjs';

const radius = Number(process.argv[2] ?? 2000);
const dLat = radius / 110540;
const dLon = radius / (111320 * Math.cos((CENTER.lat * Math.PI) / 180));
const bbox = [CENTER.lat - dLat, CENTER.lon - dLon, CENTER.lat + dLat, CENTER.lon + dLon]
  .map((v) => v.toFixed(6))
  .join(',');

const query = `
[out:json][timeout:180];
(
  way["highway"](${bbox});
  way["building"](${bbox});
  way["leisure"~"^(park|pitch|stadium|garden|playground|sports_centre)$"](${bbox});
  way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|farmland|orchard)$"](${bbox});
  way["natural"~"^(water|wood|scrub|grassland|wetland)$"](${bbox});
  way["waterway"~"^(river|stream|canal)$"](${bbox});
  node["natural"="tree"](${bbox});
  node["highway"~"^(traffic_signals|stop|give_way)$"](${bbox});
);
out body;
>;
out skel qt;
`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

let json;
const attempts = [...ENDPOINTS, ...ENDPOINTS];
for (const [i, url] of attempts.entries()) {
  if (i >= ENDPOINTS.length) await new Promise((r) => setTimeout(r, 5000));
  try {
    console.log(`Consultando ${url} (raio ${radius} m)...`);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'osm-fetch-script/1.0',
      },
      body: 'data=' + encodeURIComponent(query),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!text.trimStart().startsWith('{')) throw new Error(`resposta não-JSON: ${text.slice(0, 200)}`);
    json = JSON.parse(text);
    break;
  } catch (err) {
    console.warn(`  falhou: ${err.message}`);
  }
}
if (!json) {
  console.error('Nenhum servidor Overpass respondeu. Tente novamente mais tarde.');
  process.exitCode = 1;
} else {
  await mkdir('data/raw', { recursive: true });
  await writeFile('data/raw/osm.json', JSON.stringify({ radius, bbox, ...json }));
  console.log(`OK: ${json.elements.length} elementos salvos em data/raw/osm.json`);
}
