// Service Worker for Mobile PWA Notifications & Instant Focus
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// Handle Web Push events (when triggered from backend in the future)
self.addEventListener('push', (event) => {
  let payload = {
    title: '🔔 Novo Chamado',
    body: 'Um cliente está aguardando atendimento agora.',
    icon: '/icon.svg',
    url: '/'
  };

  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch (e) {
    if (event.data) {
      payload.body = event.data.text() || payload.body;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: payload.icon || '/icon.svg',
      badge: payload.icon || '/icon.svg',
      silent: false,
      vibrate: [500, 200, 500, 200, 800],
      requireInteraction: true,
      renotify: true,
      tag: 'atendepro-push-alert',
      timestamp: Date.now(),
      data: { url: payload.url || '/' }
    })
  );
});

// Handle Notification Click (Focus existing app window or open it)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = event.notification.data?.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.postMessage({ type: 'NOTIFICATION_CLICKED', url: targetUrl });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
