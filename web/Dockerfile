# Control de cajones C/D — imagen del servicio web.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app

# Dependencias primero (aprovecha la caché de capas).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY db ./db
COPY public ./public
COPY scripts ./scripts

# Corre sin privilegios (usuario "node" que trae la imagen oficial).
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/salud >/dev/null || exit 1
CMD ["node", "src/servidor.js"]
