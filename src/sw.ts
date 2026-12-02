/// <reference lib="webworker" />
import {clientsClaim} from 'workbox-core';
import {cleanupOutdatedCaches, precacheAndRoute} from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{url: string; revision: string | null}>;
};

self.skipWaiting();
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);

interface PushPayload {
  title?: string;
  body?: string;
  taskId?: string;
  occurrenceId?: string;
  clientId?: string;
  scheduledFor?: number;
  intervalMinutes?: number;
  tag?: string;
  url?: string;
  isTest?: boolean;
}

interface ExtendedNotificationOptions extends NotificationOptions {
  actions?: Array<{action: string; title: string; icon?: string}>;
}

self.addEventListener('push', (event: PushEvent) => {
  let payload: PushPayload = {
    title: 'Hatırlat',
    body: 'Bekleyen bir hatırlatmanız var.',
    url: '/',
  };

  if (event.data) {
    try {
      const parsed = event.data.json() as PushPayload;
      payload = {...payload, ...parsed};
    } catch {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  const title = payload.title || 'Hatırlat';
  const tag =
    payload.tag ||
    (payload.taskId && payload.scheduledFor
      ? `hatirlat-${payload.taskId}-${payload.scheduledFor}`
      : `hatirlat-${Date.now()}`);

  const options: ExtendedNotificationOptions = {
    body: payload.body || 'Görevi tamamlayana kadar hatırlatmaya devam ediliyor.',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    data: {
      url: payload.url || '/',
      taskId: payload.taskId ?? null,
      occurrenceId: payload.occurrenceId ?? null,
      clientId: payload.clientId ?? null,
      scheduledFor: payload.scheduledFor ?? null,
      isTest: Boolean(payload.isTest),
    },
  };

  if (!payload.isTest && payload.occurrenceId) {
    options.actions = [
      {
        action: 'complete',
        title: 'Tamamlandı',
      },
    ];
  }

  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientList) {
        client.postMessage({
          type: 'PUSH_RECEIVED',
          taskId: payload.taskId ?? null,
          occurrenceId: payload.occurrenceId ?? null,
          scheduledFor: payload.scheduledFor ?? null,
          isTest: Boolean(payload.isTest),
        });
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();

  const data = (event.notification.data || {}) as {
    url?: string;
    taskId?: string | null;
    occurrenceId?: string | null;
    clientId?: string | null;
  };

  const targetUrl = typeof data.url === 'string' && data.url ? data.url : '/';

  event.waitUntil(
    (async () => {
      // Support direct "Tamamlandı" notification action where platform supports actions
      if (event.action === 'complete' && data.occurrenceId && data.clientId) {
        try {
          await fetch(`/api/occurrences/${encodeURIComponent(data.occurrenceId)}/complete`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Client-Id': data.clientId,
            },
          });
        } catch {
          // If offline, opening the app handles local completion sync
        }

        const clientsAfterComplete = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });
        for (const client of clientsAfterComplete) {
          client.postMessage({
            type: 'OCCURRENCE_COMPLETED_FROM_PUSH',
            occurrenceId: data.occurrenceId,
            taskId: data.taskId ?? null,
          });
        }
        return;
      }

      // Default tap (including iOS where action buttons are not shown): open/focus app
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        if ('focus' in client) {
          await client.focus();
          client.postMessage({
            type: 'NOTIFICATION_CLICKED',
            taskId: data.taskId ?? null,
            occurrenceId: data.occurrenceId ?? null,
          });
          return;
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});
