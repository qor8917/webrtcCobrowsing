// Rings this device when a call comes in (server/phone.js pushes again every few seconds while it rings).
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));

const RING = { tag: 'call', renotify: true, requireInteraction: true, icon: '/icon-192.png?v=2', vibrate: [900, 400, 900, 400, 900],
  actions: [{ action: 'accept', title: '받기' }, { action: 'decline', title: '거절' }] };

addEventListener('push', e => e.waitUntil((async () => {
  const m = e.data.json();
  const pages = (await clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(c => c.visibilityState === 'visible' && new URL(c.url).pathname === '/phone.html' && new URL(c.url).searchParams.get('as') === m.as);
  for (const c of pages) c.postMessage(m);
  if (m.type === 'ring') return pages.length ? undefined : registration.showNotification(`📞 ${m.name} 전화`, { ...RING, body: '받으려면 누르세요', data: m });
  for (const n of await registration.getNotifications({ tag: 'call' })) if (n.data?.call === m.call) n.close();
  if (!pages.length) return registration.showNotification(m.reason === 'missed' ? `부재중 전화: ${m.name}` : '전화가 끝났어요',
    { tag: 'ended', icon: '/icon-192.png?v=2', silent: true, body: m.reason === 'missed' ? '' : '다른 기기에서 받았거나 거절했어요', data: { as: m.as } });
})()));

addEventListener('notificationclick', e => {
  const { call, as } = e.notification.data;
  e.notification.close();
  if (e.action === 'decline') {
    e.waitUntil(registration.pushManager.getSubscription().then(s => fetch(`/api/answer?as=${as}`, { method: 'POST', body: JSON.stringify({ call, accept: false, endpoint: s?.endpoint }) })));
  } else e.waitUntil(clients.openWindow(`/phone.html?as=${as}${call ? `&${e.action === 'accept' ? 'accept' : 'call'}=${call}` : ''}`));
});
