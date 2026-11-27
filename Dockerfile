# --- compilación del cliente ---
FROM node:22-bookworm-slim AS client
WORKDIR /app
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci
COPY client client
RUN npm run build -w client

# --- imagen final ---
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      python3 python3-venv tesseract-ocr tesseract-ocr-eng qpdf \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY python python
RUN python3 -m venv python/.venv && python/.venv/bin/pip install --no-cache-dir -e "python[dev]"
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --omit=dev -w server --include-workspace-root=false
COPY server server
COPY fonts fonts
COPY glossaries glossaries
COPY --from=client /app/client/dist client/dist
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3001 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 3001
CMD ["node", "server/src/index.js"]
