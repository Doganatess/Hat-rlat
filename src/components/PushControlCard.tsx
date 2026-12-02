import React, {useState} from 'react';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Database,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type {PushCapabilities} from '../lib/pushClient';
import {formatShortDateTime} from '../lib/time';
import type {DeliveryLogItem, PushStatusSummary} from '../types';
import {PWAInstallControl} from './PWAInstallBanner';

interface PushControlCardProps {
  capabilities: PushCapabilities;
  isSubscribed: boolean;
  serverSummary: PushStatusSummary | null;
  recentDeliveries: DeliveryLogItem[];
  isBusy: boolean;
  feedbackMessage: {type: 'success' | 'error'; text: string} | null;
  onEnablePush: () => Promise<void>;
  onDisablePush: () => Promise<void>;
  onSendTestPush: () => Promise<void>;
}

export const PushControlCard: React.FC<PushControlCardProps> = ({
  capabilities,
  isSubscribed,
  serverSummary,
  recentDeliveries,
  isBusy,
  feedbackMessage,
  onEnablePush,
  onDisablePush,
  onSendTestPush,
}) => {
  const [showHistory, setShowHistory] = useState(false);

  const needsIOSInstall = capabilities.isIOS && !capabilities.isStandalone;
  const permissionDenied = capabilities.permission === 'denied';
  const pushUnsupported =
    !needsIOSInstall &&
    (!capabilities.serviceWorkerSupported ||
      !capabilities.pushManagerSupported ||
      !capabilities.notificationSupported);

  const dbMissing = serverSummary !== null && !serverSummary.databaseConfigured;
  const vapidMissing = serverSummary !== null && !serverSummary.vapidConfigured;
  const serverReady = !dbMissing && !vapidMissing;
  const serverSynced =
    serverReady && isSubscribed && (serverSummary?.subscriptionCount ?? 0) > 0;

  return (
    <section
      aria-label="Bildirim ve Sunucu Durumu"
      className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            {serverSynced ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
            ) : needsIOSInstall || permissionDenied || pushUnsupported || !serverReady ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            ) : (
              <Bell className="h-4 w-4 shrink-0 text-[#0A66FF]" aria-hidden="true" />
            )}
            <span>
              {serverSynced
                ? 'Push Bildirimleri Aktif'
                : dbMissing
                  ? 'Turso Veritabanı Bağlantısı Bekleniyor'
                  : vapidMissing
                    ? 'VAPID Anahtarları Eksik'
                    : needsIOSInstall
                      ? 'iPhone Ana Ekran Kurulumu Gerekli'
                      : permissionDenied
                        ? 'Bildirim İzni Engellendi'
                        : pushUnsupported
                          ? 'Web Push Desteklenmiyor'
                          : 'Bildirimler Kapalı'}
            </span>
          </div>

          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            {serverSynced
              ? 'Zamanlanan hatırlatmalar uygulama kapalıyken cron-job.org zamanlayıcısı üzerinden bu cihaza gönderilir.'
              : dbMissing
                ? 'TURSO_DATABASE_URL ortam değişkeni henüz tanımlanmamış. Görevleriniz şimdilik tarayıcıda IndexedDB içinde saklanır.'
                : vapidMissing
                  ? 'VAPID_PUBLIC_KEY ve VAPID_PRIVATE_KEY ortam değişkenleri tanımlanmadan Web Push aboneliği başlatılamaz.'
                  : needsIOSInstall
                    ? 'iOS Safari tarayıcı sekmesinde Web Push sunmaz. Önce Ana Ekrana ekleyip oradan açın.'
                    : permissionDenied
                      ? 'İzin tarayıcı veya iOS Ayarlar > Bildirimler içinden engellenmiş. Yeniden açmadan push gönderilemez.'
                      : pushUnsupported
                        ? 'Bu tarayıcı PushManager veya Service Worker API desteği sunmuyor.'
                        : 'Sunucu taraflı tekrarlı hatırlatmalar için aşağıdaki butona dokunarak izin verin.'}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span>Ortam: {capabilities.isStandalone ? 'Ana Ekran PWA' : 'Tarayıcı'}</span>
            <span aria-hidden="true">·</span>
            <span>
              İzin:{' '}
              {capabilities.permission === 'granted'
                ? 'Verildi'
                : capabilities.permission === 'denied'
                  ? 'Reddedildi'
                  : capabilities.permission === 'default'
                    ? 'İstenmedi'
                    : 'Desteklenmiyor'}
            </span>
            {serverSummary && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Database className="h-3 w-3" aria-hidden="true" />
                  {serverSummary.databaseConfigured ? 'Turso Bağlı' : 'Yalnızca Yerel (IndexedDB)'}
                </span>
              </>
            )}
            {serverSummary?.lastDeliveredAt && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  Son gönderim: {formatShortDateTime(serverSummary.lastDeliveredAt)}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallControl />

          {!needsIOSInstall && !pushUnsupported && !serverSynced && serverReady && (
            <button
              type="button"
              disabled={isBusy || permissionDenied}
              onClick={() => {
                void onEnablePush();
              }}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0A66FF] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#0855D6] disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98] whitespace-nowrap shrink-0"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {isBusy ? 'Bağlanıyor...' : 'Bildirimleri Aç'}
            </button>
          )}

          {serverSynced && (
            <>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  void onSendTestPush();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 active:scale-[0.98] whitespace-nowrap shrink-0"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                Test Gönder
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  void onDisablePush();
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <BellOff className="h-4 w-4" aria-hidden="true" />
                Kapat
              </button>
            </>
          )}
        </div>
      </div>

      {feedbackMessage && (
        <div
          role="status"
          className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs ${
            feedbackMessage.type === 'success'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : 'border-rose-200 bg-rose-50/70 text-rose-900'
          }`}
        >
          {feedbackMessage.type === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          ) : (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
          )}
          <span>{feedbackMessage.text}</span>
        </div>
      )}

      {recentDeliveries.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className="min-h-[36px] text-xs font-medium text-slate-600 underline-offset-4 hover:text-slate-900 hover:underline"
          >
            {showHistory
              ? 'Sunucu bildirim geçmişini gizle'
              : `Son sunucu bildirim kayıtları (${recentDeliveries.length})`}
          </button>

          {showHistory && (
            <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
              {recentDeliveries.slice(0, 6).map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 border-b border-slate-100 py-1.5 last:border-b-0"
                >
                  <span className="truncate font-medium text-slate-800">{item.taskTitle}</span>
                  <span className="shrink-0 tabular-nums text-slate-500">
                    {item.status === 'sent'
                      ? 'Gönderildi'
                      : item.status === 'expired'
                        ? 'Süresi doldu'
                        : 'Başarısız'}{' '}
                    · {formatShortDateTime(item.sentAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};
