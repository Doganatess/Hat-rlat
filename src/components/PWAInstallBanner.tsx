import React, {useState} from 'react';
import {Download, PlusSquare, Share, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export const PWAInstallControl: React.FC = () => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 active:scale-[0.98] whitespace-nowrap shrink-0"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
        Ana Ekrana Yükle
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 active:scale-[0.98] whitespace-nowrap shrink-0"
        >
          <Smartphone className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
          iPhone Ana Ekrana Ekle
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-xs sm:items-center sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
          >
            <div className="w-full max-w-md rounded-t-3xl bg-white p-6 pb-safe shadow-xl sm:rounded-2xl">
              <div className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-slate-300 sm:hidden" />
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2
                    id="ios-install-title"
                    className="font-display text-lg font-bold text-slate-900"
                  >
                    iPhone Ana Ekranına Ekle
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    iOS’ta arka plan Web Push bildirimleri yalnızca Ana Ekrana eklenen PWA
                    uygulamalarında çalışır.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Kapat"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <ol className="mt-5 space-y-4 text-sm text-slate-700">
                <li className="flex items-start gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0A66FF]/10 font-mono text-xs font-semibold text-[#0A66FF]">
                    1
                  </span>
                  <div className="pt-0.5">
                    Safari alt çubuğundaki{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <Share className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
                      Paylaş
                    </span>{' '}
                    simgesine dokunun.
                  </div>
                </li>
                <li className="flex items-start gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0A66FF]/10 font-mono text-xs font-semibold text-[#0A66FF]">
                    2
                  </span>
                  <div className="pt-0.5">
                    Listeyi aşağı kaydırıp{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <PlusSquare className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
                      Ana Ekrana Ekle
                    </span>{' '}
                    seçeneğine dokunun.
                  </div>
                </li>
                <li className="flex items-start gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0A66FF]/10 font-mono text-xs font-semibold text-[#0A66FF]">
                    3
                  </span>
                  <div className="pt-0.5">
                    Sağ üstten <strong className="text-slate-900">Ekle</strong>’ye dokunun ve
                    uygulamayı ana ekrandaki <strong className="text-slate-900">Hatırlat</strong>{' '}
                    simgesinden açıp <strong className="text-slate-900">Bildirimleri Aç</strong>{' '}
                    butonuna basın.
                  </div>
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-6 min-h-[48px] w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-slate-800"
              >
                Anladım
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
