# The shared browser: Chrome renders, a headless Wayland compositor composites and NVENC encodes, all in GPU memory.
# Needs an NVIDIA host with nvidia-container-toolkit (docs/plans/2026-12-23-chrome-gpu.md).
# 26.04, not 24.04: the compositor plugin needs GStreamer >= 1.28 and libwayland >= 1.23, both packaged here.
# From Korea the default mirror took 10+ min: --build-arg APT_MIRROR=http://kr.archive.ubuntu.com
ARG APT_MIRROR=http://archive.ubuntu.com

FROM ubuntu:26.04 AS plugin
ARG APT_MIRROR
RUN sed -i "s,http://archive.ubuntu.com,$APT_MIRROR," /etc/apt/sources.list.d/ubuntu.sources \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl git build-essential pkg-config cmake clang libclang-dev glslang-tools \
      libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libgstreamer-plugins-bad1.0-dev \
      libwayland-dev wayland-protocols libdrm-dev libgbm-dev libegl-dev libgl-dev libinput-dev libudev-dev \
      libpixman-1-dev libshaderc-dev libssl-dev libvulkan-dev libxcb1-dev libxkbcommon-dev libxkbcommon-x11-dev
ENV PATH=/root/.cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain 1.94.0 --profile minimal
# pinned: the commit the spike was measured on
RUN git clone https://github.com/games-on-whales/gst-wayland-display /src \
    && git -C /src checkout bad0b4db9c7ebb5f1bea71ddae7edd26c7691561
WORKDIR /src
# Our changes, for showing Chrome's own UI:
# - windows fill the picture as maximized ones, not fullscreen: Chrome keeps its tabs and address bar on screen
# - mouse and touch reach the popup or subsurface under them, not just its window: Chrome draws autocomplete lists that way
# - no mouse cursor in the picture (everyone sees their own): the plugin draws one for 5s after a movement, without a switch
COPY gpu/compositor.patch /
RUN git apply /compositor.patch
RUN cargo build --release --locked -p gst-plugin-wayland-display --features cuda

FROM ubuntu:26.04
ARG APT_MIRROR
# Google Chrome, fonts, pulseaudio + ffmpeg (sound)
RUN sed -i "s,http://archive.ubuntu.com,$APT_MIRROR," /etc/apt/sources.list.d/ubuntu.sources \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl ffmpeg pulseaudio fonts-noto-cjk fonts-noto-color-emoji \
      python3 python3-gi gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 \
      gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
      libegl1 libgbm1 libgl1 libgles2 libinput10 libpixman-1-0 libshaderc1 libudev1 libvulkan1 \
      libwayland-egl1 libwayland-server0 libxkbcommon-x11-0 xkb-data \
    && curl -fsSL -o /tmp/chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/chrome.deb \
    && rm -rf /tmp/chrome.deb /var/lib/apt/lists/*
COPY --from=node:20-bookworm-slim /usr/local/ /usr/local/
COPY --from=plugin /src/target/release/libgstwaylanddisplaysrc.so /usr/lib/x86_64-linux-gnu/gstreamer-1.0/
# fail the build, not the share, if a library the plugin links is missing
RUN ! ldd /usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstwaylanddisplaysrc.so | grep 'not found'
# the Wayland socket lives here (compositor and Chrome)
ENV XDG_RUNTIME_DIR=/run/cobrowse
# An ordinary user, needed for Chrome's own sandbox. Not 1000: that is the usual person's account on the host.
RUN useradd --uid 10001 --create-home chrome && install -d -m 700 -o chrome -g chrome /run/cobrowse
# Chrome plays into and ffmpeg records from this PulseAudio socket (chrome.js startAudio)
ENV PULSE_SERVER=unix:/tmp/pulse.sock
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# What people may do with Chrome's own UI: no container files (file:, open/save dialogs), no developer tools.
# DeveloperToolsAvailability would also cut off puppeteer, so devtools: is blocked as an address instead.
COPY policy.json /etc/opt/chrome/policies/managed/cobrowse.json
# running it takes the rights in server/docker.js containerSpec: the syscall rules and the render node's group
USER chrome
CMD ["node", "agent.js"]
