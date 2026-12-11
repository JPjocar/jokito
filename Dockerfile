FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM build AS test
RUN npm run typecheck && node --check public/chat.js && node --check public/admin.js
CMD ["sh", "-c", "node --test --test-reporter=spec dist/tests/*.test.js && node --test --test-reporter=spec tests/local-pipeline.test.mjs && node infra/ci-smoke.mjs"]

FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist/*.js ./dist/
COPY --from=build --chown=node:node /app/dist/src ./dist/src
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/sql ./sql
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node ["/app/Carta de Alta Cocina Peruana.pdf", "./Carta de Alta Cocina Peruana.pdf"]
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=5s --start-period=15s --retries=8 \
  CMD node -e "fetch('http://127.0.0.1:3000/health',{signal:AbortSignal.timeout(4000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
