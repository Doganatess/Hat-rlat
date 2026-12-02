import React, {useState} from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  Pause,
  Pencil,
  Play,
  Repeat,
  Send,
  Trash2,
} from 'lucide-react';
import {
  formatNotificationModeLabel,
  formatRecurrenceSummary,
} from '../lib/recurrence';
import {formatCountdown, formatDateLabel, formatShortDateTime} from '../lib/time';
import type {ReminderTask, TaskOccurrence} from '../types';

interface OccurrenceCardProps {
  task: ReminderTask;
  occurrence: TaskOccurrence;
  nowMs: number;
  highlighted?: boolean;
  onCompleteOccurrence: (occurrence: TaskOccurrence) => void;
  onTogglePauseOccurrence: (occurrence: TaskOccurrence) => void;
  onEditTask: (task: ReminderTask) => void;
  onDeleteTask: (taskId: string) => void;
}

export const OccurrenceCard: React.FC<OccurrenceCardProps> = ({
  task,
  occurrence,
  nowMs,
  highlighted = false,
  onCompleteOccurrence,
  onTogglePauseOccurrence,
  onEditTask,
  onDeleteTask,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isActive = occurrence.status === 'active' && task.enabled;
  const isPending = occurrence.status === 'pending' && task.enabled;
  const isPaused = occurrence.status === 'paused' || !task.enabled;
  const isCompleted = occurrence.status === 'completed';
  const isSent = occurrence.status === 'sent';
  const isDone = isCompleted || isSent;

  const isRecurring = task.recurrenceType !== 'once';
  const recurrenceLabel = formatRecurrenceSummary(
    task.recurrenceType,
    task.recurrenceDays,
  );
  const modeLabel = formatNotificationModeLabel(
    task.notificationMode,
    task.repeatIntervalMinutes,
  );

  return (
    <article
      className={`rounded-2xl border bg-white p-4 sm:p-5 transition-colors ${
        highlighted ? 'border-[#0A66FF] ring-2 ring-[#0A66FF]/15' : 'border-slate-200/85'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
            {isActive && (
              <span className="inline-flex items-center gap-1.5 text-[#0A66FF]">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Aktif
              </span>
            )}
            {isPending && (
              <span className="inline-flex items-center gap-1.5 text-slate-700">
                <CalendarClock className="h-3.5 w-3.5 text-[#0A66FF]" aria-hidden="true" />
                Planlı
              </span>
            )}
            {isPaused && (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Duraklatıldı
              </span>
            )}
            {isCompleted && (
              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                Tamamlandı
              </span>
            )}
            {isSent && (
              <span className="inline-flex items-center gap-1.5 text-slate-700">
                <Send className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                Tek bildirim gönderildi
              </span>
            )}

            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-600">{modeLabel}</span>

            {isRecurring && (
              <>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="inline-flex items-center gap-1 text-slate-600">
                  <Repeat className="h-3 w-3" aria-hidden="true" />
                  {recurrenceLabel}
                </span>
              </>
            )}
          </div>

          <h3
            className={`mt-1.5 font-display text-[17px] font-semibold leading-snug ${
              isCompleted ? 'text-slate-500 line-through' : 'text-slate-900'
            }`}
          >
            {task.title}
          </h3>
        </div>

        {!isDone && (
          <button
            type="button"
            onClick={() => onEditTask(task)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            aria-label={`${task.title} hatırlatmasını düzenle`}
            title="Düzenle"
          >
            <Pencil className="h-4 w-4" />
          </button>
        )}
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-1.5 border-t border-slate-100 pt-3 text-xs text-slate-600 sm:grid-cols-2">
        <div className="flex items-center justify-between gap-2 sm:block">
          <dt className="text-slate-500">Tarih ve Saat (İstanbul)</dt>
          <dd className="font-medium tabular-nums text-slate-700">
            {formatDateLabel(occurrence.occurrenceDate)} · {task.scheduledTime}
          </dd>
        </div>

        <div className="flex items-center justify-between gap-2 sm:block">
          <dt className="text-slate-500">
            {isCompleted
              ? 'Tamamlanma'
              : isSent
                ? 'Gönderilme'
                : 'Sonraki hatırlatma'}
          </dt>
          <dd className="font-medium tabular-nums text-slate-900">
            {isCompleted && occurrence.completedAt
              ? formatShortDateTime(occurrence.completedAt)
              : isSent && occurrence.lastNotifiedAt
                ? formatShortDateTime(occurrence.lastNotifiedAt)
                : isPaused
                  ? 'Duraklatıldı'
                  : isPending
                    ? `${formatShortDateTime(occurrence.scheduledAt)} (${formatCountdown(occurrence.scheduledAt, nowMs)})`
                    : occurrence.nextReminderAt
                      ? `${formatShortDateTime(occurrence.nextReminderAt)} (${formatCountdown(occurrence.nextReminderAt, nowMs)})`
                      : 'Planlanıyor'}
          </dd>
        </div>
      </dl>

      {occurrence.reminderCount > 0 && (
        <p className="mt-2 text-xs tabular-nums text-slate-500">
          Bu gün için {occurrence.reminderCount} bildirim gönderildi
        </p>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {!isDone && (
          <>
            <button
              type="button"
              onClick={() => onCompleteOccurrence(occurrence)}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-800 active:scale-[0.98] whitespace-nowrap"
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              Tamamlandı
            </button>

            <button
              type="button"
              onClick={() => onTogglePauseOccurrence(occurrence)}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 active:scale-[0.98] whitespace-nowrap"
            >
              {isPaused ? (
                <>
                  <Play className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
                  Devam Et
                </>
              ) : (
                <>
                  <Pause className="h-4 w-4 text-amber-700" aria-hidden="true" />
                  Duraklat
                </>
              )}
            </button>
          </>
        )}

        {!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 whitespace-nowrap"
            aria-label={`${task.title} görevini sil`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span className={isDone ? 'inline' : 'hidden sm:inline'}>Sil</span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDeleteTask(task.id)}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-rose-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-rose-800 whitespace-nowrap"
            >
              Kalıcı Sil
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Vazgeç
            </button>
          </div>
        )}
      </div>
    </article>
  );
};

interface TemplateCardProps {
  task: ReminderTask;
  nowMs: number;
  onToggleTemplateEnabled: (task: ReminderTask) => void;
  onEditTask: (task: ReminderTask) => void;
  onDeleteTask: (taskId: string) => void;
}

export const TemplateCard: React.FC<TemplateCardProps> = ({
  task,
  nowMs,
  onToggleTemplateEnabled,
  onEditTask,
  onDeleteTask,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const recurrenceLabel = formatRecurrenceSummary(
    task.recurrenceType,
    task.recurrenceDays,
  );
  const modeLabel = formatNotificationModeLabel(
    task.notificationMode,
    task.repeatIntervalMinutes,
  );

  return (
    <article className="rounded-2xl border border-slate-200/85 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium">
            {task.enabled ? (
              <span className="inline-flex items-center gap-1.5 text-[#0A66FF]">
                <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
                Tekrarlayan · Etkin
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Devre dışı
              </span>
            )}
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-600">
              {recurrenceLabel} · {task.scheduledTime}
            </span>
          </div>

          <h3 className="mt-1.5 font-display text-[17px] font-semibold text-slate-900">
            {task.title}
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            {modeLabel} · Oluşturuldu: {formatShortDateTime(task.createdAt)}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onEditTask(task)}
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          aria-label={`${task.title} şablonunu düzenle`}
        >
          <Pencil className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
        <span className="text-slate-500">Sonraki başlangıç: </span>
        <span className="font-medium tabular-nums text-slate-900">
          {task.enabled && task.nextOccurrenceAt
            ? `${formatShortDateTime(task.nextOccurrenceAt)} (${formatCountdown(task.nextOccurrenceAt, nowMs)})`
            : task.enabled
              ? 'Bugün aktif'
              : 'Duraklatıldı'}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onToggleTemplateEnabled(task)}
          className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap"
        >
          {task.enabled ? (
            <>
              <Pause className="h-4 w-4 text-amber-700" aria-hidden="true" />
              Şablonu Duraklat
            </>
          ) : (
            <>
              <Play className="h-4 w-4 text-[#0A66FF]" aria-hidden="true" />
              Etkinleştir
            </>
          )}
        </button>

        {!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 whitespace-nowrap"
            aria-label={`${task.title} şablonunu sil`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Sil</span>
          </button>
        ) : (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDeleteTask(task.id)}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-rose-700 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-800 whitespace-nowrap"
            >
              Kalıcı Sil
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Vazgeç
            </button>
          </div>
        )}
      </div>
    </article>
  );
};
