import type {
  NotificationMode,
  RecurrenceType,
  ReminderTask,
  TaskOccurrence,
  WeekdayNumber,
} from '../types';

export const ISTANBUL_TIMEZONE = 'Europe/Istanbul' as const;

export const WEEKDAY_OPTIONS: Array<{
  day: WeekdayNumber;
  shortLabel: string;
  fullLabel: string;
}> = [
  {day: 1, shortLabel: 'Pzt', fullLabel: 'Pazartesi'},
  {day: 2, shortLabel: 'Sal', fullLabel: 'Salı'},
  {day: 3, shortLabel: 'Çar', fullLabel: 'Çarşamba'},
  {day: 4, shortLabel: 'Per', fullLabel: 'Perşembe'},
  {day: 5, shortLabel: 'Cum', fullLabel: 'Cuma'},
  {day: 6, shortLabel: 'Cmt', fullLabel: 'Cumartesi'},
  {day: 7, shortLabel: 'Paz', fullLabel: 'Pazar'},
];

const ISTANBUL_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: ISTANBUL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export interface IstanbulDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayIso: WeekdayNumber;
  dateStr: string;
  timeStr: string;
}

export function getIstanbulDateParts(epochMs: number): IstanbulDateParts {
  const parts = ISTANBUL_FORMATTER.formatToParts(new Date(epochMs));
  const lookup: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      lookup[part.type] = part.value;
    }
  }

  const year = Number(lookup.year);
  const month = Number(lookup.month);
  const day = Number(lookup.day);
  const hour = Number(lookup.hour);
  const minute = Number(lookup.minute);
  const second = Number(lookup.second);

  // Day of week in UTC for calendar date YYYY-MM-DD (since date parts are already in Istanbul)
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekdayIso = (utcDay === 0 ? 7 : utcDay) as WeekdayNumber;

  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekdayIso,
    dateStr,
    timeStr,
  };
}

export function isValidDateStr(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidTimeStr(value: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

export function zonedIstanbulToEpochMs(dateStr: string, timeStr: string): number {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let estimate = targetAsUtc - 3 * 3600_000;
  for (let i = 0; i < 2; i += 1) {
    const p = getIstanbulDateParts(estimate);
    const observedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const delta = targetAsUtc - observedAsUtc;
    if (delta === 0) break;
    estimate += delta;
  }
  return estimate;
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getIsoWeekdayForDateStr(dateStr: string): WeekdayNumber {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (utcDay === 0 ? 7 : utcDay) as WeekdayNumber;
}

export function addMonthsClampedToDateStr(
  dateStr: string,
  monthsToAdd: number,
  anchorDay: number,
): string {
  const [y, m] = dateStr.split('-').map(Number);
  const targetZeroMonth = m - 1 + monthsToAdd;
  const targetYear = y + Math.floor(targetZeroMonth / 12);
  const targetMonth = ((targetZeroMonth % 12) + 12) % 12; // 0..11
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(anchorDay, lastDayOfTargetMonth);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function normalizeRecurrenceDays(
  recurrenceType: RecurrenceType,
  days: number[] | undefined,
): WeekdayNumber[] {
  if (recurrenceType === 'weekdays') return [1, 2, 3, 4, 5];
  if (recurrenceType === 'weekends') return [6, 7];
  if (recurrenceType === 'daily') return [1, 2, 3, 4, 5, 6, 7];
  if (recurrenceType !== 'custom_days') return [];

  const valid = new Set<WeekdayNumber>();
  for (const d of days || []) {
    if (Number.isInteger(d) && d >= 1 && d <= 7) {
      valid.add(d as WeekdayNumber);
    }
  }
  if (valid.size === 0) {
    return [1];
  }
  return Array.from(valid).sort((a, b) => a - b);
}

export function doesDateMatchRecurrence(
  dateStr: string,
  task: Pick<ReminderTask, 'recurrenceType' | 'recurrenceDays' | 'scheduledDate'>,
): boolean {
  if (task.scheduledDate && dateStr < task.scheduledDate && task.recurrenceType !== 'once') {
    return false;
  }

  const weekday = getIsoWeekdayForDateStr(dateStr);

  switch (task.recurrenceType) {
    case 'once':
      return task.scheduledDate === dateStr;
    case 'daily':
      return true;
    case 'weekdays':
      return weekday >= 1 && weekday <= 5;
    case 'weekends':
      return weekday === 6 || weekday === 7;
    case 'custom_days': {
      const days = normalizeRecurrenceDays('custom_days', task.recurrenceDays);
      return days.includes(weekday);
    }
    case 'monthly': {
      const anchorDay = task.scheduledDate ? Number(task.scheduledDate.split('-')[2]) : 1;
      const [y, m, d] = dateStr.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return d === Math.min(anchorDay, lastDay);
    }
    default:
      return false;
  }
}

export interface NextOccurrenceSlot {
  occurrenceDate: string;
  scheduledAt: number;
}

export function computeNextOccurrenceSlot(
  task: Pick<
    ReminderTask,
    'recurrenceType' | 'recurrenceDays' | 'scheduledDate' | 'scheduledTime' | 'enabled'
  >,
  fromEpochMs: number,
  options?: {
    excludeDates?: Set<string>;
    allowPastTodayForOnce?: boolean;
  },
): NextOccurrenceSlot | null {
  if (!task.enabled) return null;

  const timeStr = isValidTimeStr(task.scheduledTime) ? task.scheduledTime : '09:00';
  const istNow = getIstanbulDateParts(fromEpochMs);

  if (task.recurrenceType === 'once') {
    const targetDate =
      task.scheduledDate && isValidDateStr(task.scheduledDate)
        ? task.scheduledDate
        : istNow.dateStr;
    if (options?.excludeDates?.has(targetDate)) return null;
    const scheduledAt = zonedIstanbulToEpochMs(targetDate, timeStr);
    if (!options?.allowPastTodayForOnce && scheduledAt < fromEpochMs - 60_000) {
      return null;
    }
    return {occurrenceDate: targetDate, scheduledAt};
  }

  const startDate =
    task.scheduledDate && isValidDateStr(task.scheduledDate) && task.scheduledDate > istNow.dateStr
      ? task.scheduledDate
      : istNow.dateStr;

  if (task.recurrenceType === 'monthly') {
    const anchorDay =
      task.scheduledDate && isValidDateStr(task.scheduledDate)
        ? Number(task.scheduledDate.split('-')[2])
        : istNow.day;

    for (let monthOffset = 0; monthOffset <= 24; monthOffset += 1) {
      const candidateDate = addMonthsClampedToDateStr(startDate, monthOffset, anchorDay);
      if (candidateDate < startDate) continue;
      if (options?.excludeDates?.has(candidateDate)) continue;
      const scheduledAt = zonedIstanbulToEpochMs(candidateDate, timeStr);
      if (scheduledAt >= fromEpochMs - 30_000) {
        return {occurrenceDate: candidateDate, scheduledAt};
      }
    }
    return null;
  }

  for (let offset = 0; offset <= 370; offset += 1) {
    const candidateDate = addDaysToDateStr(startDate, offset);
    if (options?.excludeDates?.has(candidateDate)) continue;
    if (!doesDateMatchRecurrence(candidateDate, task)) continue;
    const scheduledAt = zonedIstanbulToEpochMs(candidateDate, timeStr);
    if (scheduledAt >= fromEpochMs - 30_000) {
      return {occurrenceDate: candidateDate, scheduledAt};
    }
  }

  return null;
}

export function formatRecurrenceSummary(
  recurrenceType: RecurrenceType,
  recurrenceDays: WeekdayNumber[],
): string {
  switch (recurrenceType) {
    case 'once':
      return 'Tek seferlik tarih';
    case 'daily':
      return 'Her gün';
    case 'weekdays':
      return 'Hafta içi (Pzt–Cum)';
    case 'weekends':
      return 'Hafta sonu (Cmt–Paz)';
    case 'custom_days': {
      const normalized = normalizeRecurrenceDays('custom_days', recurrenceDays);
      return normalized
        .map((d) => WEEKDAY_OPTIONS.find((w) => w.day === d)?.shortLabel || '')
        .filter(Boolean)
        .join(', ');
    }
    case 'monthly':
      return 'Her ay';
    default:
      return 'Her gün';
  }
}

export function formatNotificationModeLabel(
  mode: NotificationMode,
  repeatIntervalMinutes: number,
): string {
  if (mode === 'single') {
    return 'Tek bildirim';
  }
  return `Tamamlanana kadar · Her ${repeatIntervalMinutes} dk`;
}

// Helper to migrate legacy v1 tasks cleanly without data loss
export function migrateLegacyTask(raw: Record<string, unknown>, clientId: string): {
  task: ReminderTask;
  occurrence: TaskOccurrence | null;
} {
  const now = Date.now();
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;

  // Already new shape
  if (typeof raw.recurrenceType === 'string' && typeof raw.scheduledTime === 'string') {
    const recurrenceType = raw.recurrenceType as RecurrenceType;
    const recurrenceDays = normalizeRecurrenceDays(
      recurrenceType,
      Array.isArray(raw.recurrenceDays) ? (raw.recurrenceDays as number[]) : [],
    );
    const task: ReminderTask = {
      id: String(raw.id),
      clientId: typeof raw.clientId === 'string' ? raw.clientId : clientId,
      title: String(raw.title || 'Hatırlatma'),
      recurrenceType,
      recurrenceDays,
      scheduledDate: typeof raw.scheduledDate === 'string' ? raw.scheduledDate : null,
      scheduledTime: raw.scheduledTime,
      timezone: 'Europe/Istanbul',
      repeatIntervalMinutes:
        typeof raw.repeatIntervalMinutes === 'number' && raw.repeatIntervalMinutes >= 1
          ? Math.round(raw.repeatIntervalMinutes)
          : 2,
      notificationMode:
        raw.notificationMode === 'single' ? 'single' : 'until_completed',
      nextOccurrenceAt:
        typeof raw.nextOccurrenceAt === 'number' ? raw.nextOccurrenceAt : null,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      createdAt,
      updatedAt,
    };
    return {task, occurrence: null};
  }

  // Legacy v1 shape: { id, title, intervalMinutes, status, nextReminderAt, completedAt, lastNotifiedAt, reminderCount }
  const intervalMinutes =
    typeof raw.intervalMinutes === 'number' && raw.intervalMinutes >= 1
      ? Math.round(raw.intervalMinutes)
      : 2;
  const legacyStatus =
    raw.status === 'paused' || raw.status === 'completed' ? raw.status : 'active';
  const anchorTime =
    typeof raw.nextReminderAt === 'number' ? raw.nextReminderAt : createdAt + intervalMinutes * 60_000;
  const ist = getIstanbulDateParts(anchorTime);

  const task: ReminderTask = {
    id: String(raw.id),
    clientId: typeof raw.clientId === 'string' ? raw.clientId : clientId,
    title: String(raw.title || 'Hatırlatma'),
    recurrenceType: 'once',
    recurrenceDays: [],
    scheduledDate: ist.dateStr,
    scheduledTime: ist.timeStr,
    timezone: 'Europe/Istanbul',
    repeatIntervalMinutes: intervalMinutes,
    notificationMode: 'until_completed',
    nextOccurrenceAt: legacyStatus === 'active' ? anchorTime : null,
    enabled: legacyStatus === 'active',
    createdAt,
    updatedAt,
  };

  const occurrenceId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : task.id;

  const occurrence: TaskOccurrence = {
    id: occurrenceId,
    taskId: task.id,
    clientId: task.clientId,
    occurrenceDate: ist.dateStr,
    scheduledAt: anchorTime,
    completedAt: typeof raw.completedAt === 'number' ? raw.completedAt : null,
    status: legacyStatus === 'completed' ? 'completed' : legacyStatus === 'paused' ? 'paused' : 'active',
    nextReminderAt:
      legacyStatus === 'active'
        ? typeof raw.nextReminderAt === 'number'
          ? raw.nextReminderAt
          : now + intervalMinutes * 60_000
        : null,
    lastNotifiedAt: typeof raw.lastNotifiedAt === 'number' ? raw.lastNotifiedAt : null,
    reminderCount: typeof raw.reminderCount === 'number' ? raw.reminderCount : 0,
    updatedAt,
  };

  return {task, occurrence};
}
