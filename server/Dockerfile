FROM node:20-bookworm-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY web/ /app/web/
# test page for checking native UI by hand: http://server:3001/fixture.html from the shared browser
COPY browser/test/fixtures/page.html /app/fixture.html
CMD ["node", "index.js"]
