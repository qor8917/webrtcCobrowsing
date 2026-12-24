// What a share shows, server-wide (SHARE_TARGET): its container image and the limits that fit it.
// chrome keeps the values it always had; an emulator is heavier (memory) and slower to boot (timeouts).
const MIN = 60 * 1000;
export const TARGETS = {
  android: {
    // The emulator uses every cpu it gets while the screen moves; under the quota it stalls (throttled 99% of periods
    // on 3-6 cpus, 2% on 8). 720x1600 panel (android/Dockerfile) at 30 fps: measured 30 fps on 4 cpus.
    image: 'cobrowse-android', memoryGiB: 4, cpus: 8, kvm: true,
    // the emulator draws with the GPU (android/emulator.js): scrolling took 2.5 cores instead of 3.8 at the same 30 fps.
    // ANDROID_GPU=0 on a Docker without WSL GPU support (container create fails there otherwise)
    gpu: process.env.ANDROID_GPU !== '0' && 'wsl',
    // one emulator at a time: the warm one is replaced only after its share ends
    poolSize: 1, maxShares: 1, maxContainers: 1,
    // ~33s boot; with no warm one left, share-start waits for a fresh boot instead of failing
    startTimeoutMs: 3 * MIN, shareTimeoutMs: 2 * MIN,
    // a reboot costs 30s+ of CPU and an empty pool meanwhile; an idle emulator doesn't grow like Chrome does
    maxAgeMs: 4 * 60 * MIN,
  },
  chrome: {
    image: 'cobrowse-browser', memoryGiB: 2, cpus: 8, kvm: false, shmGiB: 1,
    poolSize: 2, maxShares: 3, startTimeoutMs: MIN, shareTimeoutMs: 15000, maxAgeMs: 30 * MIN,
  },
  // Chrome drawn, composited and encoded on an NVIDIA GPU (browser/Dockerfile.gpu); a Linux host only.
  // maxShares: GeForce drivers cap concurrent NVENC sessions; waiting containers don't encode, so they don't count.
  'chrome-gpu': {
    image: 'cobrowse-browser-gpu', memoryGiB: 2, cpus: 4, kvm: false, shmGiB: 1, gpu: 'nvidia',
    poolSize: 2, maxShares: 3, startTimeoutMs: MIN, shareTimeoutMs: 15000, maxAgeMs: 30 * MIN,
  },
};

export function resolveTarget(value) {
  if (value === undefined) return 'android';
  if (!Object.hasOwn(TARGETS, value)) throw new Error(`SHARE_TARGET must be one of ${Object.keys(TARGETS).join(', ')}, got "${value}"`);
  return value;
}
