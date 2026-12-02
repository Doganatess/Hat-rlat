import {createClient, type Client, type InArgs, type ResultSet} from '@libsql/client';
import type {
  NotificationMode,
  OccurrenceStatus,
  RecurrenceType,
  ReminderTask,
  TaskOccurrence,
  WeekdayNumber,
} from '../src/types.ts';

let dbClient: Client | null = null;
let cachedDbKey = '';
let schemaInitPromise: Promise<void> | null = null;
let cachedSchemaKey = '';

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.TURSO_DATABASE_URL?.trim());
}

export function getDb(): Client {
  const url = process.env.TURSO_DATABASE_URL?.trim();
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;

  if (!url) {
    throw new Error('TURSO_DATABASE_URL ortam değişkeni tanımlı değil.');
  }

  const key = `${url}::${authToken || ''}`;
  if (dbClient && cachedDbKey === key) {
    return dbClient;
  }

  dbClient = createClient({
    url,
    authToken,
  });
  cachedDbKey = key;
  if (cachedSchemaKey !== key) {
    schemaInitPromise = null;
  }
  return dbClient;
}

export async function queryRows<T>(sql: string, args: InArgs = []): Promise<T[]> {
  const db = getDb();
  const result = await db.execute({sql, args});
  return result.rows as unknown as T[];
}

export async function executeSql(sql: string, args: InArgs = []): Promise<ResultSet> {
  const db = getDb();
  return db.execute({sql, args});
}

export async function ensureSchema(): Promise<void> {
  if (!isDatabaseConfigured()) {
    throw new Error('TURSO_DATABASE_URL ortam değişkeni tanımlı değil.');
  }

  const db = getDb();
  const currentKey = cachedDbKey;
  if (schemaInitPromise && cachedSchemaKey === currentKey) {
    return schemaInitPromise;
  }

  cachedSchemaKey = currentKey;
  schemaInitPromise = (async () => {
    await db.execute('PRAGMA foreign_keys = ON');
    await db.batch(
      [
        `CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          title TEXT NOT NULL,
          recurrence_type TEXT NOT NULL DEFAULT 'once'
            CHECK (recurrence_type IN ('once', 'daily', 'weekdays', 'weekends', 'custom_days', 'monthly')),
          recurrence_days TEXT NOT NULL DEFAULT '[]',
          scheduled_date TEXT,
          scheduled_time TEXT NOT NULL DEFAULT '09:00',
          timezone TEXT NOT NULL DEFAULT 'Europe/Istanbul',
          repeat_interval_minutes INTEGER NOT NULL DEFAULT 2,
          notification_mode TEXT NOT NULL DEFAULT 'until_completed'
            CHECK (notification_mode IN ('single', 'until_completed')),
          next_occurrence_at INTEGER,
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_tasks_client ON tasks (client_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_tasks_next_occ ON tasks (enabled, next_occurrence_at)`,

        `CREATE TABLE IF NOT EXISTS task_occurrences (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          client_id TEXT NOT NULL,
          occurrence_date TEXT NOT NULL,
          scheduled_at INTEGER NOT NULL,
          completed_at INTEGER,
          status TEXT NOT NULL
            CHECK (status IN ('pending', 'active', 'paused', 'completed', 'sent', 'skipped')),
          next_reminder_at INTEGER,
          last_notified_at INTEGER,
          reminder_count INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          UNIQUE (task_id, occurrence_date)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_occurrences_client_date ON task_occurrences (client_id, occurrence_date DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_occurrences_due ON task_occurrences (status, next_reminder_at)`,
        `CREATE INDEX IF NOT EXISTS idx_occurrences_pending_due ON task_occurrences (status, scheduled_at)`,

        `CREATE TABLE IF NOT EXISTS push_subscriptions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          client_id TEXT NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          user_agent TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS idx_push_subs_client ON push_subscriptions (client_id)`,

        `CREATE TABLE IF NOT EXISTS notification_deliveries (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          occurrence_id TEXT REFERENCES task_occurrences(id) ON DELETE CASCADE,
          subscription_id INTEGER NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
          scheduled_for INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'expired')),
          error_message TEXT,
          sent_at INTEGER NOT NULL,
          UNIQUE (task_id, subscription_id, scheduled_for)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_deliveries_task ON notification_deliveries (task_id, sent_at DESC)`,
      ],
      'write',
    );
  })().catch((err) => {
    schemaInitPromise = null;
    throw err;
  });

  return schemaInitPromise;
}

export interface DbTaskRow {
  id: string;
  client_id: string;
  title: string;
  recurrence_type: RecurrenceType;
  recurrence_days: WeekdayNumber[] | string;
  scheduled_date: string | null;
  scheduled_time: string;
  timezone: 'Europe/Istanbul';
  repeat_interval_minutes: number;
  notification_mode: NotificationMode;
  next_occurrence_at: string | number | null;
  enabled: boolean | number;
  created_at: string | number;
  updated_at: string | number;
}

export interface DbOccurrenceRow {
  id: string;
  task_id: string;
  client_id: string;
  occurrence_date: string;
  scheduled_at: string | number;
  completed_at: string | number | null;
  status: OccurrenceStatus;
  next_reminder_at: string | number | null;
  last_notified_at: string | number | null;
  reminder_count: number;
  updated_at: string | number;
}

export interface DbSubscriptionRow {
  id: number;
  client_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string | number;
  updated_at: string | number;
}

function toNullableNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function parseRecurrenceDaysJson(raw: WeekdayNumber[] | string): WeekdayNumber[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (d): d is WeekdayNumber => typeof d === 'number' && d >= 1 && d <= 7,
        );
      }
    } catch {
      return [];
    }
  }
  return [];
}

export function mapTaskRowToClient(row: DbTaskRow): ReminderTask {
  return {
    id: row.id,
    clientId: row.client_id,
    title: row.title,
    recurrenceType: row.recurrence_type,
    recurrenceDays: parseRecurrenceDaysJson(row.recurrence_days),
    scheduledDate: row.scheduled_date,
    scheduledTime: row.scheduled_time,
    timezone: 'Europe/Istanbul',
    repeatIntervalMinutes: Number(row.repeat_interval_minutes),
    notificationMode: row.notification_mode,
    nextOccurrenceAt: toNullableNumber(row.next_occurrence_at),
    enabled: typeof row.enabled === 'boolean' ? row.enabled : Number(row.enabled) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapOccurrenceRowToClient(row: DbOccurrenceRow): TaskOccurrence {
  return {
    id: row.id,
    taskId: row.task_id,
    clientId: row.client_id,
    occurrenceDate: row.occurrence_date,
    scheduledAt: Number(row.scheduled_at),
    completedAt: toNullableNumber(row.completed_at),
    status: row.status,
    nextReminderAt: toNullableNumber(row.next_reminder_at),
    lastNotifiedAt: toNullableNumber(row.last_notified_at),
    reminderCount: Number(row.reminder_count),
    updatedAt: Number(row.updated_at),
  };
}
