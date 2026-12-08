// Baixa texturas CC0 (domínio público) do Poly Haven para public/textures/.
// Uso: node scripts/fetch-textures.mjs
import { mkdir, writeFile } from 'node:fs/promises';

// nome local -> [id no Poly Haven, mapas]  (diff = cor, nor_gl = normal no padrão OpenGL)
const TEXTURES = {
  asphalt: ['asphalt_04', ['diff', 'nor_gl']],
  sidewalk: ['square_concrete_pavers', ['diff', 'nor_gl']],
  wall: ['white_stucco', ['diff']],
  roof: ['clay_roof_tiles_02', ['diff']],
  slab: ['concrete_floor_worn_001', ['diff']],
  grass: ['sparse_grass', ['diff']],
  metal: ['corrugated_iron', ['diff']],
};
const RES = '1k';
const HEADERS = { 'User-Agent': 'texture-fetch-script/1.0' };

await mkdir('public/textures', { recursive: true });
const credits = ['Texturas CC0 (domínio público) de https://polyhaven.com', ''];
for (const [name, [id, maps]] of Object.entries(TEXTURES)) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`, { headers: HEADERS })).json();
  for (const map of maps) {
    const key = map === 'diff' ? 'Diffuse' : map;
    const url = files[key]?.[RES]?.jpg?.url;
    if (!url) throw new Error(`${id}: mapa ${key} ${RES} não encontrado`);
    const buf = Buffer.from(await (await fetch(url, { headers: HEADERS })).arrayBuffer());
    const out = `public/textures/${name}_${map === 'diff' ? 'color' : 'normal'}.jpg`;
    await writeFile(out, buf);
    console.log(`${out}  <- ${id} (${(buf.length / 1024).toFixed(0)} KB)`);
  }
  credits.push(`- ${name}: https://polyhaven.com/a/${id}`);
}
await writeFile('public/textures/CREDITS.md', credits.join('\n') + '\n');
