FROM node:20-bookworm-slim
# Google Chrome (not Debian's chromium): proprietary codecs (H.264/AAC) and the same build users run.
# shortcut: "current" stable is whatever Google ships at build time; pin a version if builds must be reproducible
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
      xvfb ffmpeg pulseaudio fonts-noto-cjk fonts-noto-color-emoji \
    && curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && apt-get install -y --no-install-recommends /tmp/chrome.deb \
    && rm -rf /tmp/chrome.deb /var/lib/apt/lists/*
# Chrome plays into and ffmpeg records from this PulseAudio socket (chrome.js startAudio)
ENV PULSE_SERVER=unix:/tmp/pulse.sock
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "agent.js"]
