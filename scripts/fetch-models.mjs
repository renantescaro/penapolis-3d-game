// Baixa os modelos 3D (GLB) do Poly Pizza para data/raw/models/. Depois rode build-models.mjs.
// Uso: node scripts/fetch-models.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { MODELS } from './models.config.mjs';

await mkdir('data/raw/models', { recursive: true });
for (const [name, m] of Object.entries(MODELS)) {
  const res = await fetch(`https://static.poly.pizza/${m.file}.glb`, { headers: { 'User-Agent': 'model-fetch-script/1.0' } });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.toString('latin1', 0, 4) !== 'glTF') throw new Error(`${name}: não é um GLB`);
  await writeFile(`data/raw/models/${name}.glb`, buf);
  console.log(`data/raw/models/${name}.glb  <- ${m.title}, de ${m.author} (${(buf.length / 1024).toFixed(0)} KB)`);
}
