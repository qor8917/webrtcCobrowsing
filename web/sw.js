// Rings this device when a call comes in (server/phone.js pushes again every few seconds while it rings).
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));

// An ordinary notification, shown again with every push. Not one that stays until it is pressed (requireInteraction): on a Mac
// those come from a helper of Chrome's with a permission of its own, and nothing is seen without it.
// Another one each time, and the one before it is closed: one under the same tag only changes what a Mac has in its list already.
const RING = { icon: '/icon-192.png?v=2', body: '받으려면 누르세요' };

const ringings = async call => (await registration.getNotifications()).filter(n => n.data?.call === call);

addEventListener('push', e => e.waitUntil((async () => {
  const m = e.data.json();
  const pages = (await clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(c => c.visibilityState === 'visible' && new URL(c.url).pathname === '/phone.html' && new URL(c.url).searchParams.get('as') === m.as);
  for (const c of pages) c.postMessage(m);
  if (m.type === 'ring') {
    const before = await ringings(m.call);
    const shown = !pages.length && await registration.showNotification(`📞 ${m.name} 전화`, { ...RING, tag: `call-${Date.now()}`, data: m }).then(() => true, () => false);
    if (shown) for (const n of before) n.close();
    // for the server's log: the push got here, and who shows it
    return fetch(`/api/rang?as=${m.as}`, { method: 'POST', body: JSON.stringify({ call: m.call, by: 'worker', pages: pages.length, shown, permission: Notification.permission }) }).catch(() => {});
  }
  for (const n of await ringings(m.call)) n.close();
  if (!pages.length) return registration.showNotification(m.reason === 'missed' ? `부재중 전화: ${m.name}` : '전화가 끝났어요',
    { tag: 'ended', icon: '/icon-192.png?v=2', silent: true, body: m.reason === 'missed' ? '' : '다른 기기에서 받았거나 거절했어요', data: { as: m.as } });
})()));

addEventListener('notificationclick', e => {
  const { call, as } = e.notification.data;
  e.notification.close();
  e.waitUntil(clients.openWindow(`/phone.html?as=${as}${call ? `&call=${call}` : ''}`));
});
