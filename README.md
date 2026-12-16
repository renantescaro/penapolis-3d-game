# Penápolis

Jogo 3D de mundo aberto que roda no navegador, montado sobre o mapa real de Penápolis-SP (dados do OpenStreetMap).

**Stack:** TypeScript + Vite · Three.js (renderização) · Rapier (física, via WASM).

## Rodando

```bash
npm install
npm run dev        # http://localhost:5173
```

### Docker

```bash
docker compose up -d --build   # http://localhost:3042
```

A imagem compila o jogo com Vite e serve os arquivos estáticos com nginx na porta **3042** (com gzip). O mapa já gerado em `public/map` vai junto; o pipeline de dados (`npm run map`) não roda dentro do container.

### Celular e tablet

Em telas de toque aparecem controles na tela: setas para virar, **ACELERAR**, **FREIO/RÉ** e **FREIO DE MÃO**, além de botões para mapa, rádio, buzina, câmera, desvirar e gráficos. Vários dedos funcionam ao mesmo tempo. O HUD fica compacto, e no mapa grande dá para tocar para marcar o destino, arrastar e usar a pinça para zoom. O jogo começa com gráficos baixos e visão curta. Para forçar os controles de toque no computador, abra com `?touch`.

Controles: **W/↑** acelerar · **S/↓** freio/ré · **A/D** virar · **Espaço** freio de mão · **R** desvirar o carro · **F** sair do carro / entrar num carro (o seu ou qualquer estacionado, que dispara o alarme por 5 s; a pé: **W/S** andar, **A/D** virar, **Espaço** correr) · **C** câmera aérea · **M** mapa/GPS · **Q/E** rádio · **H** buzina · **G** qualidade gráfica (resolução e sombras; GPU integrada começa na média). O contador de FPS fica abaixo da ajuda.

No mapa (**M**): clique para marcar o destino, botão direito limpa, roda do mouse dá zoom e arrastar move. O minimapa passa a mostrar a rota, que é recalculada se você sair do caminho.

## Mapa

O mapa já processado fica em `public/map/penapolis.json`. Para regenerar:

```bash
npm run map:fetch      # ruas, praças, água e árvores do OSM (via Overpass), num quadrado de 4 km -> data/raw/osm.json
npm run map:buildings  # contornos reais de prédios da Overture Maps -> data/raw/overture-buildings.geojsonl
npm run map:dem        # relevo real (Copernicus DEM 30 m, só a janela do mapa) -> data/raw/dem.json
npm run map:ibge       # IBGE: população (grade de 200 m do Censo 2022) e frota de veículos -> data/raw/ibge/ibge.json
npm run map:build      # converte tudo para o formato do jogo -> public/map/penapolis.json
# ou todos juntos: npm run map
```

Para mudar o tamanho do recorte, rode `node scripts/fetch-osm.mjs 3000`. O centro fica em `scripts/config.mjs`.

O `map:buildings` usa o CLI Python da Overture, instalado num venv do projeto:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install overturemaps   # Windows (Linux/macOS: .venv/bin/pip install overturemaps)
```

O pipeline (`scripts/build-map.mjs`):

- projeta lat/lon em metros locais (x = leste, z = sul, origem no centro da cidade);
- define a largura das ruas pelo tipo da via;
- usa os **~27 mil contornos reais de prédios da Overture Maps**, que junta OSM, Google Open Buildings e Microsoft. O OSM sozinho tem só ~800 em Penápolis. Os contornos são simplificados, as casas quase retangulares viram retângulos (para ganhar telhado de duas águas) e a altura é estimada pela área e pela distância do centro, já que a base quase nunca a informa;
- sem o arquivo da Overture (ou com `--procedural`), gera casas procedurais ao longo das ruas, com sementes fixas;
- espalha árvores em praças e matas;
- coloca uma placa para cada comércio/serviço do Overture Places (`data/raw/overture-place.geojsonl`) na fachada do prédio real, voltada para a rua (ou em totem, se não houver prédio). Só nome e categoria são usados;
- gera a grade de relevo (20 m, suavizada) a partir do Copernicus DEM. Use `--flat` para um mapa plano.

## Texturas

As texturas em `public/textures/` são CC0 (domínio público) do [Poly Haven](https://polyhaven.com). A lista com a origem de cada uma está em `public/textures/CREDITS.md`. Para baixá-las de novo ou trocar alguma, edite e rode:

```bash
node scripts/fetch-textures.mjs
```

## Modelos 3D

Pessoas, cachorros, carros, motos e bicicletas são modelos prontos do [Poly Pizza](https://poly.pizza), de Quaternius (CC0), jeremy e Poly by Google (CC-BY 3.0, o crédito é obrigatório). A lista está em `public/models/CREDITS.md`. Para baixar de novo, trocar ou ajustar algum, edite `scripts/models.config.mjs` e rode:

```bash
npm run models   # baixa os GLBs para data/raw/models e gera public/models/models.bin
```

O `build-models.mjs` junta tudo num arquivo só (~1,8 MB, menos da metade com gzip): guarda só as animações usadas, cria as poses de pilotar e de pedalar, separa rodas/guidão/pedais e gera uma malha simplificada para longe. No jogo, cada modelo custa no máximo duas chamadas de desenho por passada, e a animação roda inteira na GPU.

O carro do jogador é sorteado a cada início entre os quatro modelos. Para escolher um, abra com `?carro=sedan`, `hatch`, `suv` ou `pickup`.

## Estrutura

| Arquivo | O que faz |
|---|---|
| `src/main.ts` | renderer, luz/sombra, câmera de perseguição, loop com física em passo fixo, HUD |
| `src/world.ts` | gera a malha da cidade (ruas, calçadas, faixas, prédios com janelas no shader, telhados de duas águas, árvores instanciadas) e os colisores, dividida em blocos de 250 m |
| `src/car.ts` | carro com `DynamicRayCastVehicleController` do Rapier, modelo extrudado com pintura com verniz |
| `src/textures.ts` | carrega as texturas e as aplica como "detalhe" (textura ÷ cor média), mantendo a cor de cada superfície |
| `src/minimap.ts` | minimapa circular que gira com o carro, com a rota do GPS |
| `src/bigMap.ts` | mapa em tela cheia (tecla M) para escolher o destino |
| `src/places.ts` | placas com nome (texto só nas ~120 mais próximas, em canvas reaproveitado) e modelos 3D de igreja, posto, farmácia, oficina, hospital e escola |
| `src/channels.ts` | córregos como canais escavados (Maria Chica com 2 m de fundura), interrompidos sob as ruas, com máscara que recorta chão e calçadas |
| `src/census.ts` | densidade de moradores (grade do Censo 2022) e mix de veículos (frota do IBGE) |
| `src/traffic.ts` | trânsito (carros, motos, bicicletas, caminhões, ônibus), carros estacionados, pedestres e cachorros nas calçadas, e pedestres que entram nos estacionados e saem dirigindo |
| `src/crowd.ts` | pessoas, cachorros, carros, motos e bicicletas em lote: animação na GPU, malha de perto/longe e corte pelo campo de visão |
| `src/models.ts` | caminhão e ônibus low-poly instanciados |
| `src/radio.ts` | rádio do carro (Q/E): emissoras reais de Penápolis ao vivo, com chiado de sintonia |
| `src/sfx.ts` | efeitos sonoros sintetizados (Web Audio): motor com marchas, pneus, batidas, buzina (H), trânsito em 3D, gritos |
| `src/terrain.ts` | relevo: altura do chão, malha e colisor (heightfield do Rapier, com a mesma triangulação da malha) |
| `src/roadGraph.ts` | grafo de ruas montado a partir do OSM (respeita mão única), com rota por A* |
| `src/navigation.ts` | GPS: progresso na rota, recálculo e chegada |
| `src/input.ts` | teclado |

## Próximos passos

1. Personagem a pé, com entrar e sair do carro (`KinematicCharacterController` do Rapier).
2. Trânsito NPC seguindo o grafo de ruas, com mão e contramão.
3. Relevo real (Copernicus DEM) e marcos modelados à mão (Igreja Matriz, praças).
4. Streaming de blocos em glTF (meshopt/KTX2), para crescer o mapa sem pesar o carregamento.
5. Ciclo dia/noite, sons e missões.

Dados do mapa: © OpenStreetMap contributors, licença ODbL. Relevo: Copernicus DEM GLO-30, © DLR e Airbus, fornecido pelo programa Copernicus da União Europeia.

## Rádio

Q/E trocam de emissora (Q volta, E avança; a posição "desligado" faz parte do ciclo). As rádios tocam ao vivo pelo stream público de cada emissora, sem cópia ou hospedagem do áudio:

| Emissora | Frequência | Stream obtido de |
|---|---|---|
| Difusora de Penápolis | 88,3 FM | player do site difusoradepenapolis.com.br |
| Rede Show FM | 93,5 FM | página de Penápolis em redeshowfm.com.br |
| Sertaneja FM Penápolis | web | Radio Browser (radio-browser.info) |

Para publicar o jogo, peça autorização às emissoras: o áudio e as marcas são delas. Links de stream mudam; se uma rádio ficar "sem sinal", atualize a URL em `src/radio.ts`.
