// service-worker.js — Gate2Block Push Notification Service Worker
// Handles push events when the website is closed or in background

const APP_NAME = 'Gate2Block';
const APP_URL = self.location.origin;

// ── Listen for push events from server ──────────────────────────
self.addEventListener('push', function(event) {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: APP_NAME, body: event.data ? event.data.text() : 'New notification' };
  }

  const title = data.title || APP_NAME;
  const options = {
    body: data.body || 'You have a new notification.',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/icon-192.png',
    tag: data.tag || 'g2b-notification',
    data: { url: data.url || APP_URL },
    requireInteraction: false,
    vibrate: [200, 100, 200],
  };

  event.waitUntil(
    self.registration.showNotification(title, options)
  );
});

// ── Open app when notification is clicked ────────────────────────
self.addEventListener('notificationclick', function(event) {
  event.notification.close();

  const targetUrl = (event.notification.data && event.notification.data.url)
    ? event.notification.data.url
    : APP_URL;

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
      // If app tab already open — focus it
      for (var i = 0; i < clientList.length; i++) {
        var client = clientList[i];
        if (client.url.startsWith(APP_URL) && 'focus' in client) {
          return client.focus();
        }
      }
      // Otherwise open a new tab
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});

// ── Activate immediately — no waiting ───────────────────────────
self.addEventListener('activate', function(event) {
  event.waitUntil(clients.claim());
});

self.addEventListener('install', function(event) {
  self.skipWaiting();
});
