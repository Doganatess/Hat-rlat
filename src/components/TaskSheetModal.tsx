import React, {useEffect, useRef, useState} from 'react';
import {Calendar, Clock, Repeat, X} from 'lucide-react';
import {
  addDaysToDateStr,
  getIstanbulDateParts,
  normalizeRecurrenceDays,
  WEEKDAY_OPTIONS,
} from '../lib/recurrence';
import type {
  NotificationMode,
  RecurrenceType,
  ReminderTask,
  WeekdayNumber,
} from '../types';

export interface TaskFormValues {
  title: string;
  scheduledDate: string;
  scheduledTime: string;
  recurrenceType: RecurrenceType;
  recurrenceDays: WeekdayNumber[];
  notificationMode: NotificationMode;
  repeatIntervalMinutes: number;
}

interface TaskSheetModalProps {
  isOpen: boolean;
  editingTask: ReminderTask | null;
  onClose: () => void;
  onSubmit: (values: TaskFormValues) => Promise<void>;
}

const RECURRENCE_OPTIONS: Array<{value: RecurrenceType; label: string}> = [
  {value: 'once', label: 'Bir kez'},
  {value: 'daily', label: 'Her gün'},
  {value: 'weekdays', label: 'Hafta içi'},
  {value: 'weekends', label: 'Hafta sonu'},
  {value: 'custom_days', label: 'Belirli günler'},
  {value: 'monthly', label: 'Her ay'},
];

const PRESET_INTERVALS = [1, 2, 5, 10, 15, 30];
const HOURS_24 = Array.from({length: 24}, (_, i) => String(i).padStart(2, '0'));
const MINUTES_60 = Array.from({length: 60}, (_, i) => String(i).padStart(2, '0'));

export const TaskSheetModal: React.FC<TaskSheetModalProps> = ({
  isOpen,
  editingTask,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState('');
  const [scheduledDate, setScheduledDate] = useState('');
  const [hourStr, setHourStr] = useState('07');
  const [minuteStr, setMinuteStr] = useState('00');
  const [recurrenceType, setRecurrenceType] = useState<RecurrenceType>('once');
  const [recurrenceDays, setRecurrenceDays] = useState<WeekdayNumber[]>([1]);
  const [notificationMode, setNotificationMode] =
    useState<NotificationMode>('until_completed');
  const [repeatIntervalMinutes, setRepeatIntervalMinutes] = useState<number>(2);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const istNow = getIstanbulDateParts(Date.now());
    const inTwoMin = getIstanbulDateParts(Date.now() + 2 * 60_000);

    if (editingTask) {
      setTitle(editingTask.title);
      setScheduledDate(editingTask.scheduledDate || istNow.dateStr);
      const [h = '09', m = '00'] = (editingTask.scheduledTime || '09:00').split(':');
      setHourStr(h.padStart(2, '0'));
      setMinuteStr(m.padStart(2, '0'));
      setRecurrenceType(editingTask.recurrenceType);
      setRecurrenceDays(
        editingTask.recurrenceDays.length > 0
          ? editingTask.recurrenceDays
          : [istNow.weekdayIso],
      );
      setNotificationMode(editingTask.notificationMode);
      setRepeatIntervalMinutes(editingTask.repeatIntervalMinutes);
    } else {
      setTitle('');
      setScheduledDate(inTwoMin.dateStr);
      setHourStr(String(inTwoMin.hour).padStart(2, '0'));
      setMinuteStr(String(inTwoMin.minute).padStart(2, '0'));
      setRecurrenceType('once');
      setRecurrenceDays([istNow.weekdayIso]);
      setNotificationMode('until_completed');
      setRepeatIntervalMinutes(2);
    }

    setError(null);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [isOpen, editingTask]);

  if (!isOpen) return null;

  const applyQuickTime = (kind: 'in_2_min' | 'today_20' | 'tomorrow_07' | 'tomorrow_10') => {
    const now = Date.now();
    const istNow = getIstanbulDateParts(now);

    if (kind === 'in_2_min') {
      const target = getIstanbulDateParts(now + 2 * 60_000);
      setScheduledDate(target.dateStr);
      setHourStr(String(target.hour).padStart(2, '0'));
      setMinuteStr(String(target.minute).padStart(2, '0'));
      return;
    }

    if (kind === 'today_20') {
      setScheduledDate(istNow.dateStr);
      setHourStr('20');
      setMinuteStr('00');
      return;
    }

    const tomorrow = addDaysToDateStr(istNow.dateStr, 1);
    setScheduledDate(tomorrow);
    if (kind === 'tomorrow_07') {
      setHourStr('07');
      setMinuteStr('00');
    } else {
      setHourStr('10');
      setMinuteStr('00');
    }
  };

  const handleRecurrenceChange = (nextType: RecurrenceType) => {
    setRecurrenceType(nextType);
    if (nextType === 'weekdays') {
      setRecurrenceDays([1, 2, 3, 4, 5]);
    } else if (nextType === 'weekends') {
      setRecurrenceDays([6, 7]);
    } else if (nextType === 'daily') {
      setRecurrenceDays([1, 2, 3, 4, 5, 6, 7]);
    } else if (nextType === 'custom_days' && recurrenceDays.length === 0) {
      const istNow = getIstanbulDateParts(Date.now());
      setRecurrenceDays([istNow.weekdayIso]);
    }
  };

  const toggleWeekday = (day: WeekdayNumber) => {
    setRecurrenceType('custom_days');
    setRecurrenceDays((prev) => {
      const base =
        recurrenceType === 'custom_days'
          ? prev
          : normalizeRecurrenceDays(recurrenceType, prev);
      if (base.includes(day)) {
        if (base.length === 1) return base; // Keep at least one selected day
        return base.filter((d) => d !== day);
      }
      return [...base, day].sort((a, b) => a - b);
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('Lütfen bir hatırlatma başlığı yazın.');
      return;
    }

    if (recurrenceType === 'custom_days' && recurrenceDays.length === 0) {
      setError('Lütfen en az bir tekrar günü seçin.');
      return;
    }

    const istNow = getIstanbulDateParts(Date.now());
    const finalDate = scheduledDate || istNow.dateStr;
    const finalTime = `${hourStr}:${minuteStr}`;
    const safeInterval = Number.isFinite(repeatIntervalMinutes)
      ? Math.max(1, Math.min(1440, Math.round(repeatIntervalMinutes)))
      : 2;

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        title: trimmed,
        scheduledDate: finalDate,
        scheduledTime: finalTime,
        recurrenceType,
        recurrenceDays: normalizeRecurrenceDays(recurrenceType, recurrenceDays),
        notificationMode,
        repeatIntervalMinutes: safeInterval,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hatırlatma kaydedilemedi.');
    } finally {
      setSubmitting(false);
    }
  };

  const showDayGrid =
    recurrenceType === 'daily' ||
    recurrenceType === 'weekdays' ||
    recurrenceType === 'weekends' ||
    recurrenceType === 'custom_days';

  const displayedDays =
    recurrenceType === 'custom_days'
      ? recurrenceDays
      : normalizeRecurrenceDays(recurrenceType, recurrenceDays);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="task-sheet-title"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 pb-safe shadow-2xl sm:rounded-2xl sm:p-6">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-300 sm:hidden" />

        <div className="flex items-center justify-between gap-3">
          <div>
            <h2
              id="task-sheet-title"
              className="font-display text-lg font-bold text-slate-900"
            >
              {editingTask ? 'Hatırlatmayı Düzenle' : 'Yeni Hatırlatma Ekle'}
            </h2>
            <p className="text-xs text-slate-500">Saat dilimi: Europe/Istanbul (24 saat)</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Kapat"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-5">
          {/* 1. Hatırlatma Başlığı */}
          <div>
            <label
              htmlFor="task-title-input"
              className="block text-sm font-medium text-slate-800"
            >
              Hatırlatma başlığı
            </label>
            <input
              ref={inputRef}
              id="task-title-input"
              type="text"
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Örn. Su iç, İlacını al, Egzersiz yap"
              className="mt-1.5 block min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-[#0A66FF] focus:outline-hidden focus:ring-2 focus:ring-[#0A66FF]/20"
            />
          </div>

          {/* 2. Tarih ve 24 Saat Seçimi */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
                <Calendar className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
                Tarih ve Saat
              </span>
              <span className="text-xs text-slate-500">Hızlı seçim</span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => applyQuickTime('in_2_min')}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                2 dk sonra
              </button>
              <button
                type="button"
                onClick={() => applyQuickTime('today_20')}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                Bugün 20:00
              </button>
              <button
                type="button"
                onClick={() => applyQuickTime('tomorrow_07')}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                Yarın 07:00
              </button>
              <button
                type="button"
                onClick={() => applyQuickTime('tomorrow_10')}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
              >
                Yarın 10:00
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="task-date-input"
                  className="block text-xs font-medium text-slate-600"
                >
                  {recurrenceType === 'once' ? 'Tarih (Takvim)' : 'Başlangıç tarihi (Takvim)'}
                </label>
                <input
                  id="task-date-input"
                  type="date"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                  className="mt-1 block min-h-[46px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium tabular-nums text-slate-900 focus:border-[#0A66FF] focus:outline-hidden focus:ring-2 focus:ring-[#0A66FF]/20"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-600">
                  Saat (24 saat formatı)
                </span>
                <div className="mt-1 flex items-center gap-2">
                  <select
                    aria-label="Saat"
                    value={hourStr}
                    onChange={(e) => setHourStr(e.target.value)}
                    className="min-h-[46px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold tabular-nums text-slate-900 focus:border-[#0A66FF] focus:outline-hidden focus:ring-2 focus:ring-[#0A66FF]/20"
                  >
                    {HOURS_24.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                  <span className="font-mono text-lg font-bold text-slate-500">:</span>
                  <select
                    aria-label="Dakika"
                    value={minuteStr}
                    onChange={(e) => setMinuteStr(e.target.value)}
                    className="min-h-[46px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-base font-semibold tabular-nums text-slate-900 focus:border-[#0A66FF] focus:outline-hidden focus:ring-2 focus:ring-[#0A66FF]/20"
                  >
                    {MINUTES_60.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* 3. Tekrar Sıklığı ve Günler */}
          <div className="space-y-3">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
              <Repeat className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
              Tekrar sıklığı
            </span>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {RECURRENCE_OPTIONS.map((opt) => {
                const selected = recurrenceType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleRecurrenceChange(opt.value)}
                    className={`min-h-[44px] rounded-xl border px-3 text-xs font-semibold transition-colors ${
                      selected
                        ? 'border-[#0A66FF] bg-[#0A66FF] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {showDayGrid && (
              <div>
                <p className="mb-2 text-xs font-medium text-slate-600">
                  Tekrarlama günleri (birden fazla gün seçebilirsiniz)
                </p>
                <div className="grid grid-cols-7 gap-1.5">
                  {WEEKDAY_OPTIONS.map((w) => {
                    const active = displayedDays.includes(w.day);
                    return (
                      <button
                        key={w.day}
                        type="button"
                        onClick={() => toggleWeekday(w.day)}
                        aria-pressed={active}
                        aria-label={w.fullLabel}
                        className={`min-h-[44px] rounded-xl border text-xs font-semibold transition-colors ${
                          active
                            ? 'border-[#0A66FF] bg-[#0A66FF] text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {w.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 4. Bildirim Davranışı */}
          <div className="space-y-3">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800">
              <Clock className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
              Bildirim davranışı
            </span>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setNotificationMode('until_completed')}
                className={`min-h-[52px] rounded-xl border p-3 text-left transition-colors ${
                  notificationMode === 'until_completed'
                    ? 'border-[#0A66FF] bg-[#0A66FF]/5 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-semibold">Tamamlanana kadar tekrarla</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  Tamamlandı diyene kadar bildirim sürer
                </div>
              </button>

              <button
                type="button"
                onClick={() => setNotificationMode('single')}
                className={`min-h-[52px] rounded-xl border p-3 text-left transition-colors ${
                  notificationMode === 'single'
                    ? 'border-[#0A66FF] bg-[#0A66FF]/5 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-semibold">Tek seferlik</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  Belirlenen saatte 1 bildirim gönderir
                </div>
              </button>
            </div>

            {notificationMode === 'until_completed' && (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="task-interval-input"
                    className="text-xs font-medium text-slate-700"
                  >
                    Tekrar süresi (varsayılan 2 dk)
                  </label>
                  <span className="text-xs font-medium tabular-nums text-[#0A66FF]">
                    Her {repeatIntervalMinutes} dk
                  </span>
                </div>

                <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                  {PRESET_INTERVALS.map((preset) => {
                    const selected = repeatIntervalMinutes === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setRepeatIntervalMinutes(preset)}
                        className={`min-h-[40px] rounded-lg border text-xs font-semibold tabular-nums transition-colors ${
                          selected
                            ? 'border-[#0A66FF] bg-[#0A66FF] text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {preset} dk
                      </button>
                    );
                  })}
                </div>

                <div className="mt-2.5 flex items-center gap-2">
                  <input
                    id="task-interval-input"
                    type="number"
                    min={1}
                    max={1440}
                    step={1}
                    value={repeatIntervalMinutes}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      setRepeatIntervalMinutes(Number.isNaN(val) ? 1 : val);
                    }}
                    className="min-h-[42px] w-24 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold tabular-nums text-slate-900 focus:border-[#0A66FF] focus:outline-hidden"
                  />
                  <span className="text-xs text-slate-600">
                    dakikada bir tamamlanana kadar hatırlat
                  </span>
                </div>
              </div>
            )}
          </div>

          {error && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-800">
              {error}
            </p>
          )}

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[48px] flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[48px] flex-[2] rounded-xl bg-[#0A66FF] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0855D6] disabled:opacity-50"
            >
              {submitting ? 'Kaydediliyor...' : 'Kaydet'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
