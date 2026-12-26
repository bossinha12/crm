// Helper for cross-platform PWA / Mobile native notifications
export interface ExtendedNotificationOptions extends NotificationOptions {
  vibrate?: number[];
  renotify?: boolean;
  requireInteraction?: boolean;
  silent?: boolean;
  timestamp?: number;
  url?: string;
  companyLogo?: string;
}

function getServiceWorkerRegistrationWithTimeout(timeoutMs = 1500): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (reg && reg.active) {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(reg);
          }
          return;
        }
        return navigator.serviceWorker.ready.then((readyReg) => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve(readyReg || null);
          }
        });
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

export async function sendPwaPushNotification(
  title: string,
  options: ExtendedNotificationOptions = {}
) {
  if (typeof window === 'undefined') return;

  if (!('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const resolvedIcon = options.companyLogo || options.icon || '/icon.svg';

  const notifOptions: any = {
    icon: resolvedIcon,
    badge: resolvedIcon,
    silent: false,
    vibrate: [500, 200, 500, 200, 500, 200, 800],
    requireInteraction: true,
    tag: options.tag || 'atendepro-alert',
    renotify: true,
    timestamp: Date.now(),
    ...options,
    data: {
      url: options.url || window.location.href,
      ...(options.data || {})
    }
  };

  // Try Service Worker registration first (Required on Android PWA to ring phone and show heads-up banner)
  try {
    const reg = await getServiceWorkerRegistrationWithTimeout(1500);
    if (reg && 'showNotification' in reg) {
      await reg.showNotification(title, notifOptions);
      return;
    }
  } catch (e) {
    console.warn('Service Worker showNotification error, trying Window Notification fallback:', e);
  }

  // Fallback to standard Window Notification
  try {
    new Notification(title, notifOptions);
  } catch (e) {
    console.warn('Window Notification failed:', e);
  }
}
