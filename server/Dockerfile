FROM node:20-bookworm-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY web/ /app/web/
CMD ["node", "index.js"]
