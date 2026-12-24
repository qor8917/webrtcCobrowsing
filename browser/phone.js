// Who the shared browser is while the agent shares alone: an ordinary Android phone in Korea, so that sites show their
// phone pages. A customer who comes in brings their own (agent.js resize). version: puppeteer's browser.version().
export function phoneIdentity(version) {
  const major = version.match(/\/(\d+)/)[1];
  return {
    ua: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
    platform: 'Linux armv81', langs: ['ko-KR', 'ko'], tz: 'Asia/Seoul',
    uaData: { brands: ['Google Chrome', 'Chromium'].map(brand => ({ brand, version: major })), mobile: true, platform: 'Android',
      platformVersion: '', architecture: '', model: '', bitness: '', wow64: false },
  };
}
