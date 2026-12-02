export interface PushCapabilities {
  serviceWorkerSupported: boolean;
  pushManagerSupported: boolean;
  notificationSupported: boolean;
  isStandalone: boolean;
  isIOS: boolean;
  permission: NotificationPermission | 'unsupported';
}

export function detectPushCapabilities(): PushCapabilities {
  if (typeof window === 'undefined') {
    return {
      serviceWorkerSupported: false,
      pushManagerSupported: false,
      notificationSupported: false,
      isStandalone: false,
      isIOS: false,
      permission: 'unsupported',
    };
  }

  const ua = window.navigator.userAgent.toLowerCase();
  const isIOS =
    /iphone|ipad|ipod/.test(ua) ||
    (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as {standalone?: boolean}).standalone === true;

  const serviceWorkerSupported = 'serviceWorker' in navigator;
  const pushManagerSupported = 'PushManager' in window;
  const notificationSupported = 'Notification' in window;

  return {
    serviceWorkerSupported,
    pushManagerSupported,
    notificationSupported,
    isStandalone,
    isIOS,
    permission: notificationSupported ? Notification.permission : 'unsupported',
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Tarayıcı Service Worker desteklemiyor.');
  }

  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing?.active) {
    return existing;
  }

  const timeoutPromise = new Promise<never>((_, reject) => {
    window.setTimeout(() => {
      reject(new Error('Service Worker henüz hazır değil. Sayfayı yenileyip tekrar deneyin.'));
    }, 6000);
  });

  return Promise.race([navigator.serviceWorker.ready, timeoutPromise]);
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  const caps = detectPushCapabilities();
  if (!caps.serviceWorkerSupported || !caps.pushManagerSupported) {
    return null;
  }

  try {
    const registration = await getReadyRegistration();
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function requestAndSubscribePush(clientId: string): Promise<PushSubscription> {
  const caps = detectPushCapabilities();

  if (caps.isIOS && !caps.isStandalone) {
    throw new Error(
      'iPhone’da bildirim alabilmek için önce Safari’den “Paylaş > Ana Ekrana Ekle” ile uygulamayı ana ekrana eklemelisiniz.',
    );
  }

  if (!caps.notificationSupported || !caps.pushManagerSupported || !caps.serviceWorkerSupported) {
    throw new Error('Bu tarayıcı veya cihaz ortamı Web Push bildirimlerini desteklemiyor.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    if (permission === 'denied') {
      throw new Error(
        'Bildirim izni reddedildi. iPhone Ayarlar veya tarayıcı site ayarlarından bildirim iznini açmanız gerekir.',
      );
    }
    throw new Error('Bildirim izni verilmedi.');
  }

  const keyRes = await fetch('/api/push/vapid-public-key');
  if (!keyRes.ok) {
    throw new Error('Sunucudan bildirim anahtarı alınamadı.');
  }
  const {publicKey} = (await keyRes.json()) as {publicKey: string};
  if (!publicKey) {
    throw new Error('Sunucu VAPID genel anahtarı tanımlı değil.');
  }

  const registration = await getReadyRegistration();
  let subscription = await registration.pushManager.getSubscription();

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const saveRes = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Id': clientId,
    },
    body: JSON.stringify({
      subscription: subscription.toJSON(),
      userAgent: navigator.userAgent,
    }),
  });

  if (!saveRes.ok) {
    const errBody = (await saveRes.json().catch(() => ({}))) as {error?: string};
    throw new Error(errBody.error || 'Bildirim aboneliği sunucuya kaydedilemedi.');
  }

  return subscription;
}

export async function syncExistingSubscriptionToServer(clientId: string): Promise<boolean> {
  const sub = await getActivePushSubscription();
  if (!sub) return false;

  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Id': clientId,
    },
    body: JSON.stringify({
      subscription: sub.toJSON(),
      userAgent: navigator.userAgent,
    }),
  });

  return res.ok;
}

export async function unsubscribePush(clientId: string): Promise<void> {
  const sub = await getActivePushSubscription();
  if (!sub) return;

  const endpoint = sub.endpoint;
  await sub.unsubscribe();

  await fetch('/api/push/unsubscribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Id': clientId,
    },
    body: JSON.stringify({endpoint}),
  });
}

export interface TestPushResult {
  ok: boolean;
  delivered: number;
  failed: number;
  message: string;
}

export async function triggerServerTestPush(clientId: string): Promise<TestPushResult> {
  const res = await fetch('/api/push/test', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Client-Id': clientId,
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    delivered?: number;
    failed?: number;
    error?: string;
    message?: string;
  };

  if (!res.ok) {
    throw new Error(data.error || 'Test bildirimi gönderilemedi.');
  }

  return {
    ok: (data.delivered ?? 0) > 0,
    delivered: data.delivered ?? 0,
    failed: data.failed ?? 0,
    message: data.message || 'Test bildirimi sunucudan gönderildi.',
  };
}
