FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js ./
COPY web ./web
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git poppler-utils fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g --no-audit --no-fund @openai/codex@0.171.0 \
    && codex --version
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
RUN chmod +x /app/server/git-askpass.sh \
    && mkdir -p /app/data /home/node/.codex \
    && chown node:node /app/data /home/node/.codex \
    && chmod 700 /home/node/.codex
USER node
ENV HOST=0.0.0.0 PORT=4173 SPECQUEST_DATA=/app/data CODEX_HOME=/home/node/.codex NODE_ENV=production
EXPOSE 4173
CMD ["node", "server/index.js"]
