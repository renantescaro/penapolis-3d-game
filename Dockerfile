# Penápolis 3D — build estático com Vite, servido por nginx na porta 3042.
# O mapa já gerado (public/map) e as texturas (public/textures) vão junto; o pipeline de dados não roda aqui.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json index.html ./
COPY src ./src
COPY public ./public
RUN npm run build

FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3042
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3042/ >/dev/null || exit 1
