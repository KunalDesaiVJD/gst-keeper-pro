/* GST Keeper phone notifications (Web Push, the phone app Phase 6, 19 Dec 2026).
 * Imported by the app's service worker (vite.config.ts, workbox importScripts).
 * A push from the Edge Function push-notify carries { title, body, url, tag }:
 * it is shown as a notification, and a tap opens url inside the app (an open
 * window of the app is focused and taken there; else a new one opens).
 * Only paths of the app itself are opened, never another site. */
self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  var title = typeof data.title === 'string' && data.title ? data.title : 'GST Keeper';
  var url = typeof data.url === 'string' && data.url.charAt(0) === '/' && data.url.charAt(1) !== '/' ? data.url : '/';
  var options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
    data: { url: url },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var path = (event.notification.data && event.notification.data.url) || '/';
  var target = new URL(path, self.location.origin).href;
  event.waitUntil((async function () {
    var wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (var i = 0; i < wins.length; i++) {
      var w = wins[i];
      if (new URL(w.url).origin !== self.location.origin) continue;
      try {
        await w.focus();
        if ('navigate' in w) await w.navigate(target);
        return;
      } catch (e) { /* try the next, or open a new one */ }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});
