import {addDaysToDateStr, getIstanbulDateParts, ISTANBUL_TIMEZONE} from './recurrence';

export function formatClockTime(timestamp: number): string {
  return new Intl.DateTimeFormat('tr-TR', {
    timeZone: ISTANBUL_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(timestamp));
}

export function formatShortDateTime(timestamp: number): string {
  const istTarget = getIstanbulDateParts(timestamp);
  const istNow = getIstanbulDateParts(Date.now());
  const tomorrowStr = addDaysToDateStr(istNow.dateStr, 1);

  if (istTarget.dateStr === istNow.dateStr) {
    return `Bugün ${istTarget.timeStr}`;
  }
  if (istTarget.dateStr === tomorrowStr) {
    return `Yarın ${istTarget.timeStr}`;
  }

  const dayStr = new Intl.DateTimeFormat('tr-TR', {
    timeZone: ISTANBUL_TIMEZONE,
    day: 'numeric',
    month: 'short',
  }).format(new Date(timestamp));

  return `${dayStr}, ${istTarget.timeStr}`;
}

export function formatDateLabel(dateStr: string): string {
  const istNow = getIstanbulDateParts(Date.now());
  const tomorrowStr = addDaysToDateStr(istNow.dateStr, 1);

  if (dateStr === istNow.dateStr) return 'Bugün';
  if (dateStr === tomorrowStr) return 'Yarın';

  const [y, m, d] = dateStr.split('-').map(Number);
  const utcMidday = Date.UTC(y, m - 1, d, 12, 0, 0);
  return new Intl.DateTimeFormat('tr-TR', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    weekday: 'short',
  }).format(new Date(utcMidday));
}

export function formatCountdown(targetTimestamp: number | null, nowMs: number): string {
  if (!targetTimestamp) return 'Planlanmadı';

  const diffMs = targetTimestamp - nowMs;
  if (diffMs <= 0) {
    return 'Zamanlayıcı bekleniyor';
  }

  const totalSeconds = Math.ceil(diffMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds} sn sonra`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes} dk ${seconds} sn sonra` : `${minutes} dk sonra`;
  }

  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours < 24) {
    return remMinutes > 0 ? `${hours} sa ${remMinutes} dk sonra` : `${hours} sa sonra`;
  }

  const days = Math.floor(hours / 24);
  return `${days} gün sonra`;
}
