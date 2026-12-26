// How large the customer's calling page is shown: three levels of our own, by a button. The phone's settings for text and display
// size do not count (their text size: app/lib/web_page.dart setTextZoom, IncomingActivity.kt). An agent's page is left alone.
const LEVELS = [1, 1.2, 1.4], WIDTH = 390; // the width the page is drawn for
const known = level => (LEVELS[level - 1] ? Number(level) : 1);
export const nextLevel = level => known(level) % LEVELS.length + 1;

// screen: the shorter side of the device. A phone set to show everything larger has fewer of our pixels: that is taken back.
export function sizes({ level, width, height, screen, agent = false }) {
  const z = agent ? 1 : LEVELS[known(level) - 1] * Math.max(.75, Math.min(1, screen / WIDTH));
  return { z, narrow: width / z <= 350, mid: width / z <= 440, short: height / z <= 560 };
}

export function initZoom({ button, agent, win = window }) {
  const root = win.document.documentElement;
  let level = known(win.localStorage.zoom);
  const fit = () => {
    const { z, ...is } = sizes({ level, agent, width: win.innerWidth, height: win.innerHeight, screen: Math.min(win.screen.width, win.screen.height) });
    root.style.setProperty('--z', z);
    for (const k of Object.keys(is)) root.classList.toggle(k, is[k]);
    button.dataset.level = level;
    button.setAttribute('aria-label', `화면 크기 ${level}단계. 누르면 ${nextLevel(level)}단계`);
  };
  button.hidden = agent;
  button.onclick = () => { level = nextLevel(level); win.localStorage.zoom = level; fit(); };
  win.addEventListener('resize', fit);
  fit();
}
