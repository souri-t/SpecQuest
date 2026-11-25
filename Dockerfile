FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json tsconfig.node.json ./
COPY web ./web
COPY server ./server
COPY shared ./shared
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git poppler-utils fonts-noto-cjk default-jre-headless graphviz \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /opt/plantuml \
    && curl -fsSLo /opt/plantuml/plantuml.jar https://repo.maven.apache.org/maven2/net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar \
    && printf '%s  %s\n' 71972b58fe9208a78bbed614c806042b8404ca5f24022581d986bd9a1cc9463e /opt/plantuml/plantuml.jar | sha256sum -c - \
    && npm install -g --no-audit --no-fund @openai/codex@0.171.0 \
    && codex --version
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/build ./build
COPY package.json ./
COPY server/git-askpass.sh ./server/git-askpass.sh
RUN chmod +x /app/server/git-askpass.sh \
    && mkdir -p /app/data /home/node/.codex \
    && chown node:node /app/data /home/node/.codex \
    && chmod 700 /home/node/.codex
USER node
ENV HOST=0.0.0.0 PORT=4173 SPECQUEST_DATA=/app/data CODEX_HOME=/home/node/.codex NODE_ENV=production
EXPOSE 4173
CMD ["node", "build/server/index.js"]
