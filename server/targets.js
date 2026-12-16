// What a share shows, server-wide (SHARE_TARGET): its container image and the limits that fit it.
// chrome keeps the values it always had; an emulator is heavier (memory) and slower to boot (timeouts).
const MIN = 60 * 1000;
export const TARGETS = {
  android: {
    image: 'cobrowse-android', memoryGiB: 4, cpus: 4, kvm: true,
    // 1 warm + 2 shares = 3 emulators x 4GB (measured ~3.1GB in use): leaves room for Janus and the server in a 15GB WSL2 VM
    poolSize: 1, maxShares: 2,
    // ~33s boot; with no warm one left, share-start waits for a fresh boot instead of failing
    startTimeoutMs: 3 * MIN, shareTimeoutMs: 2 * MIN,
    // a reboot costs 30s+ of CPU and an empty pool meanwhile; an idle emulator doesn't grow like Chrome does
    maxAgeMs: 4 * 60 * MIN,
  },
  chrome: {
    image: 'cobrowse-browser', memoryGiB: 2, cpus: 8, kvm: false, shmGiB: 1,
    poolSize: 2, maxShares: 3, startTimeoutMs: MIN, shareTimeoutMs: 15000, maxAgeMs: 30 * MIN,
  },
};

export function resolveTarget(value) {
  if (value === undefined) return 'android';
  if (!Object.hasOwn(TARGETS, value)) throw new Error(`SHARE_TARGET must be android or chrome, got "${value}"`);
  return value;
}
