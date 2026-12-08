// Baixa o relevo (Copernicus DEM GLO-30, 30 m, AWS Open Data) da região do mapa.
// O arquivo é um GeoTIFF "cloud optimized": só os blocos da área pedida são baixados.
// Uso: node scripts/fetch-dem.mjs [raioEmMetros]
import { fromUrl } from 'geotiff';
import { mkdir, writeFile } from 'node:fs/promises';
import { CENTER } from './config.mjs';

const radius = Number(process.argv[2] ?? 2000);
const margin = 900; // o chão do jogo vai além do mapa (raio + 600 m); folga para a suavização
const ext = radius + margin;
const dLat = ext / 110540;
const dLon = ext / (111320 * Math.cos((CENTER.lat * Math.PI) / 180));
const south = CENTER.lat - dLat, north = CENTER.lat + dLat, west = CENTER.lon - dLon, east = CENTER.lon + dLon;

// as folhas são de 1°x1°, nomeadas pelo canto sudoeste
const latTile = Math.floor(south), lonTile = Math.floor(west);
if (Math.floor(north) !== latTile || Math.floor(east) !== lonTile) throw new Error('A área cruza duas folhas do DEM; não suportado ainda.');
const ns = latTile < 0 ? `S${String(-latTile).padStart(2, '0')}` : `N${String(latTile).padStart(2, '0')}`;
const ew = lonTile < 0 ? `W${String(-lonTile).padStart(3, '0')}` : `E${String(lonTile).padStart(3, '0')}`;
const name = `Copernicus_DSM_COG_10_${ns}_00_${ew}_00_DEM`;
const url = `https://copernicus-dem-30m.s3.amazonaws.com/${name}/${name}.tif`;

console.log(`Lendo ${name} (só a janela do mapa)...`);
const tiff = await fromUrl(url);
const img = await tiff.getImage();
const [ox, oy] = img.getOrigin(); // canto superior esquerdo (lon, lat)
const [rx, ry] = img.getResolution(); // ry é negativo
const px = (lon) => Math.floor((lon - ox) / rx);
const py = (lat) => Math.floor((lat - oy) / ry);
const window = [px(west) - 1, py(north) - 1, px(east) + 2, py(south) + 2];
const [data] = await img.readRasters({ window });
const width = window[2] - window[0], height = window[3] - window[1];

let min = Infinity, max = -Infinity;
for (const v of data) { min = Math.min(min, v); max = Math.max(max, v); }
await mkdir('data/raw', { recursive: true });
await writeFile(
  'data/raw/dem.json',
  JSON.stringify({
    source: `Copernicus DEM GLO-30 (${name})`,
    // coordenadas do centro do pixel [0,0] e passo em graus
    lon0: ox + (window[0] + 0.5) * rx,
    lat0: oy + (window[1] + 0.5) * ry,
    dLon: rx,
    dLat: ry,
    width,
    height,
    data: Array.from(data, (v) => Math.round(v * 100) / 100),
  }),
);
console.log(`OK: ${width}x${height} pixels, altitude de ${min.toFixed(1)} a ${max.toFixed(1)} m -> data/raw/dem.json`);
