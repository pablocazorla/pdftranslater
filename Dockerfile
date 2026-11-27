# --- compilación de la aplicación (incluye el motor PDF en WebAssembly) ---
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json client/
RUN npm ci
COPY client client
COPY scripts scripts
COPY python/pdftr python/pdftr
COPY fonts fonts
COPY glossaries glossaries
RUN npm run build

# --- servidor web estático ---
FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/client/dist /usr/share/nginx/html
EXPOSE 8080
