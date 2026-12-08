// Dados do IBGE para povoar a cidade:
//  - população residente (Censo 2022) e frota de veículos do município (API de serviços do IBGE);
//  - Grade Estatística do Censo 2022 (células de 200 m com população e domicílios), recortada no mapa.
// Uso: node scripts/fetch-ibge.mjs [raioEmMetros]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readSync, closeSync, createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CENTER } from './config.mjs';

const MUNICIPIO = 3537305; // Penápolis-SP
const QUADRANTE = 'id35'; // quadrante da grade que contém Penápolis (ver articulacao.jpg no FTP do IBGE)
const GRADE_URL = `https://geoftp.ibge.gov.br/recortes_para_fins_estatisticos/grade_estatistica/censo_2022/grade_estatistica/grade_${QUADRANTE}.zip`;
const DIR = 'data/raw/ibge';
const radius = Number(process.argv[2] ?? 2000) + 600;
mkdirSync(DIR, { recursive: true });

const getJson = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} em ${url}`);
  return r.json();
};

// ---------- população e frota ----------
const pop = await getJson(`https://servicodados.ibge.gov.br/api/v3/agregados/4709/periodos/2022/variaveis/93?localidades=N6[${MUNICIPIO}]`);
const populacao = Number(pop[0].resultados[0].series[0].serie['2022']);
const ind = await getJson('https://servicodados.ibge.gov.br/api/v1/pesquisas/22/indicadores/0');
const names = {};
const walk = (a) => a.forEach((i) => { names[i.id] = i.indicador; if (i.children) walk(i.children); });
walk(ind);
const res = await getJson(`https://servicodados.ibge.gov.br/api/v1/pesquisas/22/periodos/all/indicadores/0/resultados/${MUNICIPIO}`);
const frota = {};
let ano = '';
for (const x of res) {
  const serie = x.res[0]?.res ?? {};
  const last = Object.keys(serie).filter((k) => serie[k] != null && serie[k] !== '-').sort().pop();
  if (!last) continue;
  ano = last > ano ? last : ano;
  frota[names[x.id] ?? x.id] = Number(serie[last]);
}
console.log(`População (Censo 2022): ${populacao}. Frota ${ano}: ${frota['Automóvel']} automóveis, ${frota['Motocicleta']} motocicletas, ${frota['Motoneta']} motonetas.`);

// ---------- grade estatística ----------
const zip = `${DIR}/grade_${QUADRANTE}.zip`;
if (!existsSync(zip)) {
  console.log(`Baixando ${GRADE_URL} (~27 MB)...`);
  const r = await fetch(GRADE_URL);
  if (!r.ok) throw new Error(`${r.status} ao baixar a grade`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(zip));
}
const shp = `${DIR}/grade_${QUADRANTE}.shp`, dbf = `${DIR}/grade_${QUADRANTE}.dbf`;
if (!existsSync(shp) || !existsSync(dbf)) execFileSync('tar', ['-xf', zip, '-C', DIR, `grade_${QUADRANTE}.shp`, `grade_${QUADRANTE}.dbf`]);

const cosLat = Math.cos((CENTER.lat * Math.PI) / 180);
const dLat = radius / 110540, dLon = radius / (111320 * cosLat);
const box = [CENTER.lon - dLon, CENTER.lat - dLat, CENTER.lon + dLon, CENTER.lat + dLat];

// leitura direta do .shp (polígonos) e do .dbf, sem dependências
const fs = openSync(shp, 'r'), fd = openSync(dbf, 'r');
const dh = Buffer.alloc(32);
readSync(fd, dh, 0, 32, 0);
const nrec = dh.readUInt32LE(4), hlen = dh.readUInt16LE(8), rlen = dh.readUInt16LE(10);
const fdesc = Buffer.alloc(hlen);
readSync(fd, fdesc, 0, hlen, 0);
const fields = {};
for (let o = 32, off = 1; fdesc[o] !== 0x0d; o += 32) {
  const name = fdesc.toString('latin1', o, o + 11).replace(/\0.*/, '');
  fields[name] = { off, len: fdesc[o + 16] };
  off += fdesc[o + 16];
}
const BUF = 1 << 20;
const buf = Buffer.alloc(BUF);
let bufStart = -1, bufLen = 0;
const at = (pos, n) => {
  if (pos < bufStart || pos + n > bufStart + bufLen) {
    bufStart = pos;
    bufLen = readSync(fs, buf, 0, BUF, pos);
  }
  return pos - bufStart;
};
const cells = [];
let pos = 100;
const rec = Buffer.alloc(rlen);
for (let i = 0; i < nrec; i++) {
  let o = at(pos, 8 + 4 + 32);
  const len = buf.readInt32BE(o + 4) * 2;
  const [x0, y0, x1, y1] = [0, 8, 16, 24].map((k) => buf.readDoubleLE(o + 12 + k));
  pos += 8 + len;
  if (x1 < box[0] || x0 > box[2] || y1 < box[1] || y0 > box[3]) continue;
  readSync(fd, rec, 0, rlen, hlen + i * rlen);
  const num = (f) => Number(rec.toString('latin1', fields[f].off, fields[f].off + fields[f].len).trim()) || 0;
  const total = num('TOTAL'), dom = num('TOTAL_DOM');
  if (!total && !dom) continue;
  const lon = (x0 + x1) / 2, lat = (y0 + y1) / 2;
  const x = (lon - CENTER.lon) * 111320 * cosLat, z = -(lat - CENTER.lat) * 110540;
  const size = (x1 - x0) * 111320 * cosLat;
  cells.push([Math.round(x), Math.round(z), Math.round(size), total, dom]);
}
closeSync(fs);
closeSync(fd);
const soma = cells.reduce((s, c) => s + c[3], 0);
console.log(`Grade estatística: ${cells.length} células com moradores no recorte, ${soma} pessoas.`);

await writeFile(`${DIR}/ibge.json`, JSON.stringify({
  fonte: 'IBGE — Censo Demográfico 2022 (Grade Estatística) e Frota de veículos (SENATRAN, via IBGE Cidades)',
  municipio: MUNICIPIO, populacao, anoFrota: ano, frota, cells,
}));
console.log(`OK -> ${DIR}/ibge.json`);
