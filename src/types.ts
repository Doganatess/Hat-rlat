export type RecurrenceType =
  | 'once'
  | 'daily'
  | 'weekdays'
  | 'weekends'
  | 'custom_days'
  | 'monthly';

export type NotificationMode = 'single' | 'until_completed';

export type OccurrenceStatus =
  | 'pending'
  | 'active'
  | 'paused'
  | 'completed'
  | 'sent'
  | 'skipped';

// ISO weekday numbers: 1 = Pazartesi ... 7 = Pazar
export type WeekdayNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface ReminderTask {
  id: string;
  clientId: string;
  title: string;
  recurrenceType: RecurrenceType;
  recurrenceDays: WeekdayNumber[];
  scheduledDate: string | null; // YYYY-MM-DD in Europe/Istanbul
  scheduledTime: string; // HH:mm (24h)
  timezone: 'Europe/Istanbul';
  repeatIntervalMinutes: number;
  notificationMode: NotificationMode;
  nextOccurrenceAt: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TaskOccurrence {
  id: string;
  taskId: string;
  clientId: string;
  occurrenceDate: string; // YYYY-MM-DD in Europe/Istanbul
  scheduledAt: number;
  completedAt: number | null;
  status: OccurrenceStatus;
  nextReminderAt: number | null;
  lastNotifiedAt: number | null;
  reminderCount: number;
  updatedAt: number;
}

export interface PushStatusSummary {
  vapidConfigured: boolean;
  databaseConfigured: boolean;
  subscriptionCount: number;
  lastDeliveredAt: number | null;
}

export interface DeliveryLogItem {
  id: string;
  taskId: string;
  occurrenceId: string | null;
  taskTitle: string;
  scheduledFor: number;
  status: 'sent' | 'failed' | 'expired';
  errorMessage: string | null;
  sentAt: number;
}
