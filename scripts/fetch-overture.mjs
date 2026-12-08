// Baixa os contornos de prédios e os lugares (comércios/serviços) da Overture Maps (OSM + Google Open Buildings + Microsoft)
// para o mesmo recorte do fetch-osm. Requer o CLI Python `overturemaps` instalado em .venv:
//   python -m venv .venv && .venv/Scripts/python -m pip install overturemaps   (Windows)
//   python3 -m venv .venv && .venv/bin/pip install overturemaps                (Linux/macOS)
// Uso: node scripts/fetch-overture.mjs [raioEmMetros]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { CENTER } from './config.mjs';

const radius = Number(process.argv[2] ?? 2000);
const dLat = radius / 110540;
const dLon = radius / (111320 * Math.cos((CENTER.lat * Math.PI) / 180));
const bbox = [CENTER.lon - dLon, CENTER.lat - dLat, CENTER.lon + dLon, CENTER.lat + dLat].map((v) => v.toFixed(6)).join(',');

const cli = ['.venv/Scripts/overturemaps.exe', '.venv/bin/overturemaps'].find(existsSync);
if (!cli) {
  console.error('CLI overturemaps não encontrado em .venv. Veja as instruções no topo deste arquivo.');
  process.exit(1);
}
mkdirSync('data/raw', { recursive: true });
// prédios e lugares (comércios e serviços, usados para as placas)
for (const [type, file] of [['building', 'overture-buildings'], ['place', 'overture-place']]) {
  execFileSync(cli, ['download', `--bbox=${bbox}`, '-f', 'geojsonseq', '-t', type, '-o', `data/raw/${file}.geojsonl`], { stdio: 'inherit' });
  console.log(`OK: data/raw/${file}.geojsonl`);
}
