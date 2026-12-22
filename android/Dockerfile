FROM node:20-bookworm-slim
# JDK only for sdkmanager/avdmanager at build time; the rest is what the emulator binary links against
RUN apt-get update && apt-get install -y --no-install-recommends \
      openjdk-17-jre-headless unzip wget ca-certificates \
      libpulse0 libgl1 libnss3 libxcomposite1 libxcursor1 libxdamage1 libxi6 libxtst6 libasound2 \
      libxkbfile1 libdbus-1-3 libbsd0 libx11-xcb1 libxrandr2 libxfixes3 libegl1 \
      xvfb \
    && rm -rf /var/lib/apt/lists/*
ENV ANDROID_HOME=/sdk
ENV PATH=/sdk/cmdline-tools/latest/bin:/sdk/platform-tools:/sdk/emulator:$PATH
RUN wget -q https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip -O /t.zip \
    && mkdir -p /sdk/cmdline-tools && unzip -q /t.zip -d /sdk/cmdline-tools \
    && mv /sdk/cmdline-tools/cmdline-tools /sdk/cmdline-tools/latest && rm /t.zip
# Android 14 with Google APIs (no Play Store: root shell, so input and `wm size` work)
RUN (yes | sdkmanager --licenses > /dev/null || true) \
    && sdkmanager "platform-tools" "emulator" "system-images;android-34;google_apis;x86_64" > /dev/null \
    && test -x /sdk/emulator/emulator
# no hardware keyboard: Android shows its own on-screen keyboard in the shared video.
# 720x1600 panel: the emulator renders all of it in software every frame (1080x2400 held a scroll to 22 fps on 4 cpus, this 30)
RUN echo no | avdmanager create avd -n a -k "system-images;android-34;google_apis;x86_64" -d pixel_6 \
    && printf 'hw.keyboard=no\nhw.ramSize=2048\n' >> /root/.android/avd/a.avd/config.ini \
    && sed -i -e 's/^hw.lcd.width.*/hw.lcd.width = 720/' -e 's/^hw.lcd.height.*/hw.lcd.height = 1600/' -e 's/^hw.lcd.density.*/hw.lcd.density = 280/' /root/.android/avd/a.avd/config.ini
# pinned: android/scrcpy.js speaks this version's wire format
RUN wget -q https://github.com/Genymobile/scrcpy/releases/download/v3.1/scrcpy-server-v3.1 -O /scrcpy-server.jar
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "agent.js"]
