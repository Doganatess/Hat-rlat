import crypto from 'node:crypto';
import express, {type NextFunction, type Request, type Response} from 'express';
import {
  computeNextOccurrenceSlot,
  getIstanbulDateParts,
  isValidDateStr,
  isValidTimeStr,
  migrateLegacyTask,
  normalizeRecurrenceDays,
} from '../src/lib/recurrence.ts';
import type {
  NotificationMode,
  RecurrenceType,
  ReminderTask,
  TaskOccurrence,
} from '../src/types.ts';
import {verifyCronRequestAuth} from './cronAuth.ts';
import {
  ensureSchema,
  executeSql,
  getDb,
  isDatabaseConfigured,
  mapOccurrenceRowToClient,
  mapTaskRowToClient,
  queryRows,
  type DbOccurrenceRow,
  type DbTaskRow,
} from './db.ts';
import {
  ensureVapidConfigured,
  isVapidConfigured,
  processDueReminders,
  sendTestPushForClient,
} from './pushScheduler.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VALID_RECURRENCE_TYPES: RecurrenceType[] = [
  'once',
  'daily',
  'weekdays',
  'weekends',
  'custom_days',
  'monthly',
];

function getValidatedClientId(req: Request): string | null {
  const raw = req.header('X-Client-Id')?.trim();
  if (!raw || !UUID_REGEX.test(raw)) {
    return null;
  }
  return raw;
}

function sanitizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 160) return null;
  return trimmed;
}

function sanitizeIntervalMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 2;
  const rounded = Math.round(value);
  if (rounded < 1) return 1;
  if (rounded > 1440) return 1440;
  return rounded;
}

function sanitizeRecurrenceType(value: unknown): RecurrenceType {
  if (typeof value === 'string' && VALID_RECURRENCE_TYPES.includes(value as RecurrenceType)) {
    return value as RecurrenceType;
  }
  return 'once';
}

function sanitizeNotificationMode(value: unknown): NotificationMode {
  return value === 'single' ? 'single' : 'until_completed';
}

function isValidHttpsEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function requireDatabaseMiddleware(_req: Request, res: Response, next: NextFunction): void {
  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'TURSO_DATABASE_URL tanımlı değil; Turso (libSQL) bağlantısı bekleniyor.',
      code: 'DATABASE_NOT_CONFIGURED',
    });
    return;
  }
  next();
}

export function createApiApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    express.json({
      limit: '256kb',
    }),
  );

  // Health endpoint for diagnostics
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      databaseProvider: 'turso',
      databaseConfigured: isDatabaseConfigured(),
      vapidConfigured: isVapidConfigured(),
      cronAuthConfigured: Boolean(process.env.CRON_SECRET?.trim()),
      timezone: 'Europe/Istanbul',
    });
  });

  // Public VAPID key endpoint
  app.get('/api/push/vapid-public-key', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!isVapidConfigured()) {
        res.status(503).json({
          error: 'VAPID_PUBLIC_KEY ve VAPID_PRIVATE_KEY ortam değişkenleri tanımlı değil.',
        });
        return;
      }
      const {publicKey} = await ensureVapidConfigured();
      res.json({publicKey});
    } catch (err) {
      next(err);
    }
  });

  // Push subscription status & recent deliveries for this device
  app.get('/api/push/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const clientId = getValidatedClientId(req);
      if (!clientId) {
        res.status(400).json({error: 'Geçersiz istemci kimliği.'});
        return;
      }

      if (!isDatabaseConfigured()) {
        res.json({
          summary: {
            vapidConfigured: isVapidConfigured(),
            databaseConfigured: false,
            subscriptionCount: 0,
            lastDeliveredAt: null,
          },
          recentDeliveries: [],
        });
        return;
      }

      await ensureSchema();
      const db = getDb();

      const [countRes, lastDeliveryRes, recentRes] = await db.batch(
        [
          {
            sql: `SELECT COUNT(*) AS count FROM push_subscriptions WHERE client_id = ?`,
            args: [clientId],
          },
          {
            sql: `SELECT MAX(nd.sent_at) AS last_delivered_at
                  FROM notification_deliveries nd
                  INNER JOIN tasks t ON t.id = nd.task_id
                  WHERE t.client_id = ? AND nd.status = 'sent'`,
            args: [clientId],
          },
          {
            sql: `SELECT nd.id, nd.task_id, nd.occurrence_id, t.title AS task_title,
                         nd.scheduled_for, nd.status, nd.error_message, nd.sent_at
                  FROM notification_deliveries nd
                  INNER JOIN tasks t ON t.id = nd.task_id
                  WHERE t.client_id = ?
                  ORDER BY nd.sent_at DESC
                  LIMIT 12`,
            args: [clientId],
          },
        ],
        'read',
      );

      const countRow = countRes.rows[0] as unknown as {count: number} | undefined;
      const lastDeliveryRow = lastDeliveryRes.rows[0] as unknown as
        | {last_delivered_at: string | number | null}
        | undefined;
      const recentRows = recentRes.rows as unknown as Array<{
        id: string;
        task_id: string;
        occurrence_id: string | null;
        task_title: string;
        scheduled_for: string | number;
        status: 'sent' | 'failed' | 'expired';
        error_message: string | null;
        sent_at: string | number;
      }>;

      const lastDeliveredRaw = lastDeliveryRow?.last_delivered_at;

      res.json({
        summary: {
          vapidConfigured: isVapidConfigured(),
          databaseConfigured: true,
          subscriptionCount: Number(countRow?.count ?? 0),
          lastDeliveredAt: lastDeliveredRaw ? Number(lastDeliveredRaw) : null,
        },
        recentDeliveries: recentRows.map((row) => ({
          id: row.id,
          taskId: row.task_id,
          occurrenceId: row.occurrence_id,
          taskTitle: row.task_title,
          scheduledFor: Number(row.scheduled_for),
          status: row.status,
          errorMessage: row.error_message,
          sentAt: Number(row.sent_at),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Save or refresh a browser Web Push subscription
  app.post(
    '/api/push/subscribe',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const body = req.body as {
          subscription?: {
            endpoint?: unknown;
            keys?: {p256dh?: unknown; auth?: unknown};
          };
          userAgent?: unknown;
        };

        const endpoint = body.subscription?.endpoint;
        const p256dh = body.subscription?.keys?.p256dh;
        const auth = body.subscription?.keys?.auth;

        if (
          !isValidHttpsEndpoint(endpoint) ||
          typeof p256dh !== 'string' ||
          p256dh.length < 16 ||
          typeof auth !== 'string' ||
          auth.length < 8
        ) {
          res.status(400).json({error: 'Geçersiz Web Push abonelik verisi.'});
          return;
        }

        await ensureSchema();
        const now = Date.now();
        const userAgent =
          typeof body.userAgent === 'string' ? body.userAgent.slice(0, 300) : null;

        await executeSql(
          `INSERT INTO push_subscriptions (client_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (endpoint) DO UPDATE SET
             client_id = excluded.client_id,
             p256dh = excluded.p256dh,
             auth = excluded.auth,
             user_agent = excluded.user_agent,
             updated_at = excluded.updated_at`,
          [clientId, endpoint, p256dh, auth, userAgent, now, now],
        );

        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  // Remove a Web Push subscription
  app.post(
    '/api/push/unsubscribe',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const endpoint = (req.body as {endpoint?: unknown})?.endpoint;
        if (typeof endpoint === 'string' && endpoint.length > 0) {
          await ensureSchema();
          await executeSql(
            `DELETE FROM push_subscriptions WHERE client_id = ? AND endpoint = ?`,
            [clientId, endpoint],
          );
        }
        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  // Send a real test notification via Web Push
  app.post(
    '/api/push/test',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        if (!isVapidConfigured()) {
          res.status(503).json({
            error: 'VAPID_PUBLIC_KEY ve VAPID_PRIVATE_KEY ortam değişkenleri tanımlı değil.',
          });
          return;
        }

        const result = await sendTestPushForClient(clientId);
        if (result.delivered === 0) {
          res.status(400).json({
            error: result.message,
            delivered: result.delivered,
            failed: result.failed,
          });
          return;
        }

        res.json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // List task templates and occurrences for this device
  app.get(
    '/api/tasks',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        await ensureSchema();
        const db = getDb();
        const [taskRes, occRes] = await db.batch(
          [
            {
              sql: `SELECT * FROM tasks WHERE client_id = ? ORDER BY created_at DESC`,
              args: [clientId],
            },
            {
              sql: `SELECT * FROM task_occurrences
                    WHERE client_id = ?
                    ORDER BY scheduled_at DESC
                    LIMIT 300`,
              args: [clientId],
            },
          ],
          'read',
        );

        const taskRows = taskRes.rows as unknown as DbTaskRow[];
        const occurrenceRows = occRes.rows as unknown as DbOccurrenceRow[];

        res.json({
          tasks: taskRows.map(mapTaskRowToClient),
          occurrences: occurrenceRows.map(mapOccurrenceRowToClient),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Sync local IndexedDB tasks & occurrences with Turso libSQL
  app.post(
    '/api/tasks/sync',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        await ensureSchema();

        const body = req.body as {tasks?: unknown[]; occurrences?: unknown[]};
        const incomingTasks = Array.isArray(body?.tasks) ? body.tasks : [];
        const incomingOccurrences = Array.isArray(body?.occurrences) ? body.occurrences : [];

        const existingTaskRows = await queryRows<DbTaskRow>(
          `SELECT * FROM tasks WHERE client_id = ?`,
          [clientId],
        );
        const existingTaskById = new Map<string, DbTaskRow>(
          existingTaskRows.map((r) => [r.id, r]),
        );
        const validClientTaskIds = new Set<string>(existingTaskRows.map((r) => r.id));

        const migratedOccurrences: TaskOccurrence[] = [];

        for (const raw of incomingTasks.slice(0, 200)) {
          if (!raw || typeof raw !== 'object') continue;
          const record = raw as Record<string, unknown>;
          const id =
            typeof record.id === 'string' && UUID_REGEX.test(record.id) ? record.id : null;
          const title = sanitizeTitle(record.title);
          if (!id || !title) continue;

          const {task, occurrence} = migrateLegacyTask(record, clientId);
          if (occurrence) migratedOccurrences.push(occurrence);

          const existing = existingTaskById.get(id);
          if (existing && Number(existing.updated_at) >= task.updatedAt) {
            continue;
          }

          await executeSql(
            `INSERT INTO tasks (
               id, client_id, title, recurrence_type, recurrence_days, scheduled_date,
               scheduled_time, timezone, repeat_interval_minutes, notification_mode,
               next_occurrence_at, enabled, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Europe/Istanbul', ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
               title = excluded.title,
               recurrence_type = excluded.recurrence_type,
               recurrence_days = excluded.recurrence_days,
               scheduled_date = excluded.scheduled_date,
               scheduled_time = excluded.scheduled_time,
               repeat_interval_minutes = excluded.repeat_interval_minutes,
               notification_mode = excluded.notification_mode,
               next_occurrence_at = excluded.next_occurrence_at,
               enabled = excluded.enabled,
               updated_at = excluded.updated_at
             WHERE tasks.client_id = excluded.client_id`,
            [
              task.id,
              clientId,
              task.title,
              task.recurrenceType,
              JSON.stringify(task.recurrenceDays),
              task.scheduledDate,
              task.scheduledTime,
              task.repeatIntervalMinutes,
              task.notificationMode,
              task.nextOccurrenceAt,
              task.enabled ? 1 : 0,
              task.createdAt,
              task.updatedAt,
            ],
          );

          // Confirm ownership if this task ID existed previously or was inserted for this client
          if (!existing) {
            const ownerCheck = await queryRows<{id: string}>(
              `SELECT id FROM tasks WHERE id = ? AND client_id = ?`,
              [task.id, clientId],
            );
            if (ownerCheck.length > 0) {
              validClientTaskIds.add(task.id);
            }
          }
        }

        const existingOccRows = await queryRows<DbOccurrenceRow>(
          `SELECT * FROM task_occurrences WHERE client_id = ?`,
          [clientId],
        );
        const existingOccByKey = new Map<string, DbOccurrenceRow>(
          existingOccRows.map((o) => [`${o.task_id}:${o.occurrence_date}`, o]),
        );

        const allOccCandidates = [...incomingOccurrences, ...migratedOccurrences];
        for (const rawOcc of allOccCandidates.slice(0, 300)) {
          if (!rawOcc || typeof rawOcc !== 'object') continue;
          const occ = rawOcc as Record<string, unknown>;
          const id = typeof occ.id === 'string' && UUID_REGEX.test(occ.id) ? occ.id : null;
          const taskId =
            typeof occ.taskId === 'string' && UUID_REGEX.test(occ.taskId) ? occ.taskId : null;
          const occurrenceDate =
            typeof occ.occurrenceDate === 'string' && isValidDateStr(occ.occurrenceDate)
              ? occ.occurrenceDate
              : null;

          if (!id || !taskId || !occurrenceDate) continue;
          if (!validClientTaskIds.has(taskId)) continue;

          const existingOcc = existingOccByKey.get(`${taskId}:${occurrenceDate}`);
          const clientUpdatedAt =
            typeof occ.updatedAt === 'number' && Number.isFinite(occ.updatedAt)
              ? occ.updatedAt
              : Date.now();
          if (existingOcc && Number(existingOcc.updated_at) >= clientUpdatedAt) {
            continue;
          }

          const scheduledAt =
            typeof occ.scheduledAt === 'number' && Number.isFinite(occ.scheduledAt)
              ? occ.scheduledAt
              : clientUpdatedAt;
          const status =
            occ.status === 'pending' ||
            occ.status === 'active' ||
            occ.status === 'paused' ||
            occ.status === 'completed' ||
            occ.status === 'sent' ||
            occ.status === 'skipped'
              ? occ.status
              : 'pending';
          const completedAt =
            typeof occ.completedAt === 'number' && Number.isFinite(occ.completedAt)
              ? occ.completedAt
              : null;
          const nextReminderAt =
            typeof occ.nextReminderAt === 'number' && Number.isFinite(occ.nextReminderAt)
              ? occ.nextReminderAt
              : null;

          await executeSql(
            `INSERT INTO task_occurrences (
               id, task_id, client_id, occurrence_date, scheduled_at,
               completed_at, status, next_reminder_at, last_notified_at, reminder_count, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)
             ON CONFLICT (task_id, occurrence_date) DO UPDATE SET
               status = excluded.status,
               completed_at = excluded.completed_at,
               next_reminder_at = excluded.next_reminder_at,
               updated_at = excluded.updated_at
             WHERE task_occurrences.updated_at < excluded.updated_at`,
            [
              id,
              taskId,
              clientId,
              occurrenceDate,
              scheduledAt,
              completedAt,
              status,
              nextReminderAt,
              clientUpdatedAt,
            ],
          );
        }

        const db = getDb();
        const [mergedTaskRes, mergedOccRes] = await db.batch(
          [
            {
              sql: `SELECT * FROM tasks WHERE client_id = ? ORDER BY created_at DESC`,
              args: [clientId],
            },
            {
              sql: `SELECT * FROM task_occurrences
                    WHERE client_id = ?
                    ORDER BY scheduled_at DESC
                    LIMIT 300`,
              args: [clientId],
            },
          ],
          'read',
        );

        const mergedTasks = mergedTaskRes.rows as unknown as DbTaskRow[];
        const mergedOccurrences = mergedOccRes.rows as unknown as DbOccurrenceRow[];

        res.json({
          tasks: mergedTasks.map(mapTaskRowToClient),
          occurrences: mergedOccurrences.map(mapOccurrenceRowToClient),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Create a task template and schedule its initial occurrence
  app.post(
    '/api/tasks',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const body = req.body as Record<string, unknown>;
        const id = typeof body.id === 'string' && UUID_REGEX.test(body.id) ? body.id : null;
        const title = sanitizeTitle(body.title);
        if (!id || !title) {
          res.status(400).json({error: 'Geçerli bir görev başlığı ve kimliği gerekli.'});
          return;
        }

        await ensureSchema();

        const now = Date.now();
        const istNow = getIstanbulDateParts(now);
        const recurrenceType = sanitizeRecurrenceType(body.recurrenceType);
        const recurrenceDays = normalizeRecurrenceDays(
          recurrenceType,
          Array.isArray(body.recurrenceDays) ? (body.recurrenceDays as number[]) : [],
        );
        const scheduledDate =
          typeof body.scheduledDate === 'string' && isValidDateStr(body.scheduledDate)
            ? body.scheduledDate
            : istNow.dateStr;
        const scheduledTime =
          typeof body.scheduledTime === 'string' && isValidTimeStr(body.scheduledTime)
            ? body.scheduledTime
            : istNow.timeStr;
        const repeatIntervalMinutes = sanitizeIntervalMinutes(body.repeatIntervalMinutes);
        const notificationMode = sanitizeNotificationMode(body.notificationMode);
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

        const firstSlot = enabled
          ? computeNextOccurrenceSlot(
              {
                recurrenceType,
                recurrenceDays,
                scheduledDate,
                scheduledTime,
                enabled,
              },
              now,
              {allowPastTodayForOnce: true},
            )
          : null;

        const nextOccurrenceAt = firstSlot ? firstSlot.scheduledAt : null;

        await executeSql(
          `INSERT INTO tasks (
             id, client_id, title, recurrence_type, recurrence_days, scheduled_date,
             scheduled_time, timezone, repeat_interval_minutes, notification_mode,
             next_occurrence_at, enabled, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Europe/Istanbul', ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET
             title = excluded.title,
             recurrence_type = excluded.recurrence_type,
             recurrence_days = excluded.recurrence_days,
             scheduled_date = excluded.scheduled_date,
             scheduled_time = excluded.scheduled_time,
             repeat_interval_minutes = excluded.repeat_interval_minutes,
             notification_mode = excluded.notification_mode,
             next_occurrence_at = excluded.next_occurrence_at,
             enabled = excluded.enabled,
             updated_at = excluded.updated_at
           WHERE tasks.client_id = excluded.client_id`,
          [
            id,
            clientId,
            title,
            recurrenceType,
            JSON.stringify(recurrenceDays),
            scheduledDate,
            scheduledTime,
            repeatIntervalMinutes,
            notificationMode,
            nextOccurrenceAt,
            enabled ? 1 : 0,
            now,
            now,
          ],
        );

        const savedRows = await queryRows<DbTaskRow>(
          `SELECT * FROM tasks WHERE id = ? AND client_id = ?`,
          [id, clientId],
        );

        if (!savedRows[0]) {
          res.status(403).json({error: 'Görev bu istemci için oluşturulamadı.'});
          return;
        }

        let createdOccurrence: TaskOccurrence | null = null;
        if (firstSlot && enabled) {
          const occId =
            typeof body.initialOccurrenceId === 'string' &&
            UUID_REGEX.test(body.initialOccurrenceId)
              ? body.initialOccurrenceId
              : crypto.randomUUID();
          const isImmediate = firstSlot.scheduledAt <= now;
          const occStatus = isImmediate ? 'active' : 'pending';
          const occNextReminder = isImmediate ? firstSlot.scheduledAt : null;

          const occRes = await executeSql(
            `INSERT INTO task_occurrences (
               id, task_id, client_id, occurrence_date, scheduled_at,
               completed_at, status, next_reminder_at, last_notified_at, reminder_count, updated_at
             ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?)
             ON CONFLICT (task_id, occurrence_date) DO UPDATE SET
               scheduled_at = excluded.scheduled_at,
               status = excluded.status,
               next_reminder_at = excluded.next_reminder_at,
               updated_at = excluded.updated_at
             RETURNING *`,
            [
              occId,
              id,
              clientId,
              firstSlot.occurrenceDate,
              firstSlot.scheduledAt,
              occStatus,
              occNextReminder,
              now,
            ],
          );

          const occRows = occRes.rows as unknown as DbOccurrenceRow[];
          if (occRows[0]) {
            createdOccurrence = mapOccurrenceRowToClient(occRows[0]);
          }
        }

        res.status(201).json({
          task: mapTaskRowToClient(savedRows[0]),
          occurrence: createdOccurrence,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Update task template (edit schedule/title, pause/disable, resume/enable)
  app.put(
    '/api/tasks/:id',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const taskId = String(req.params.id || '');
        if (!UUID_REGEX.test(taskId)) {
          res.status(400).json({error: 'Geçersiz görev kimliği.'});
          return;
        }

        await ensureSchema();

        const existingRows = await queryRows<DbTaskRow>(
          `SELECT * FROM tasks WHERE id = ? AND client_id = ?`,
          [taskId, clientId],
        );

        const body = req.body as Record<string, unknown>;
        const title = sanitizeTitle(body.title);
        if (!title) {
          res.status(400).json({error: 'Görev başlığı boş olamaz.'});
          return;
        }

        const now = Date.now();
        const istNow = getIstanbulDateParts(now);
        const recurrenceType = sanitizeRecurrenceType(body.recurrenceType);
        const recurrenceDays = normalizeRecurrenceDays(
          recurrenceType,
          Array.isArray(body.recurrenceDays) ? (body.recurrenceDays as number[]) : [],
        );
        const scheduledDate =
          typeof body.scheduledDate === 'string' && isValidDateStr(body.scheduledDate)
            ? body.scheduledDate
            : existingRows[0]?.scheduled_date ?? istNow.dateStr;
        const scheduledTime =
          typeof body.scheduledTime === 'string' && isValidTimeStr(body.scheduledTime)
            ? body.scheduledTime
            : existingRows[0]?.scheduled_time ?? istNow.timeStr;
        const repeatIntervalMinutes = sanitizeIntervalMinutes(body.repeatIntervalMinutes);
        const notificationMode = sanitizeNotificationMode(body.notificationMode);
        const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;

        let nextOccurrenceAt: number | null = null;

        if (!enabled) {
          nextOccurrenceAt = null;
          await executeSql(
            `UPDATE task_occurrences
             SET status = 'paused',
                 next_reminder_at = NULL,
                 updated_at = ?
             WHERE task_id = ?
               AND client_id = ?
               AND status IN ('active', 'pending')`,
            [now, taskId, clientId],
          );
        } else {
          const pausedRows = await queryRows<DbOccurrenceRow>(
            `SELECT * FROM task_occurrences
             WHERE task_id = ?
               AND client_id = ?
               AND status = 'paused'
             ORDER BY scheduled_at DESC
             LIMIT 1`,
            [taskId, clientId],
          );

          const completedOrSentToday = await queryRows<{occurrence_date: string}>(
            `SELECT occurrence_date FROM task_occurrences
             WHERE task_id = ?
               AND client_id = ?
               AND status IN ('completed', 'sent')
               AND occurrence_date >= ?`,
            [taskId, clientId, istNow.dateStr],
          );

          const excludeDates = new Set(completedOrSentToday.map((r) => r.occurrence_date));

          if (pausedRows[0] && pausedRows[0].occurrence_date >= istNow.dateStr) {
            const occ = pausedRows[0];
            const occScheduledAt = Number(occ.scheduled_at);
            const resumedNextReminder =
              occScheduledAt > now ? occScheduledAt : now + repeatIntervalMinutes * 60_000;
            const resumedStatus = occScheduledAt > now ? 'pending' : 'active';

            await executeSql(
              `UPDATE task_occurrences
               SET status = ?,
                   next_reminder_at = ?,
                   updated_at = ?
               WHERE id = ? AND client_id = ?`,
              [
                resumedStatus,
                resumedStatus === 'active' ? resumedNextReminder : null,
                now,
                occ.id,
                clientId,
              ],
            );

            if (recurrenceType !== 'once') {
              excludeDates.add(occ.occurrence_date);
              const nextSlot = computeNextOccurrenceSlot(
                {recurrenceType, recurrenceDays, scheduledDate, scheduledTime, enabled: true},
                now + 60_000,
                {excludeDates},
              );
              nextOccurrenceAt = nextSlot ? nextSlot.scheduledAt : null;
            } else {
              nextOccurrenceAt = resumedStatus === 'pending' ? occScheduledAt : null;
            }
          } else {
            const slot = computeNextOccurrenceSlot(
              {recurrenceType, recurrenceDays, scheduledDate, scheduledTime, enabled: true},
              now,
              {excludeDates, allowPastTodayForOnce: recurrenceType === 'once'},
            );
            nextOccurrenceAt = slot ? slot.scheduledAt : null;

            if (slot) {
              const isImmediate = slot.scheduledAt <= now;
              await executeSql(
                `INSERT INTO task_occurrences (
                   id, task_id, client_id, occurrence_date, scheduled_at,
                   completed_at, status, next_reminder_at, last_notified_at, reminder_count, updated_at
                 ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, NULL, 0, ?)
                 ON CONFLICT (task_id, occurrence_date) DO UPDATE SET
                   scheduled_at = excluded.scheduled_at,
                   status = CASE
                     WHEN task_occurrences.status IN ('completed', 'sent') THEN task_occurrences.status
                     ELSE excluded.status
                   END,
                   next_reminder_at = CASE
                     WHEN task_occurrences.status IN ('completed', 'sent') THEN NULL
                     ELSE excluded.next_reminder_at
                   END,
                   updated_at = excluded.updated_at`,
                [
                  crypto.randomUUID(),
                  taskId,
                  clientId,
                  slot.occurrenceDate,
                  slot.scheduledAt,
                  isImmediate ? 'active' : 'pending',
                  isImmediate ? slot.scheduledAt : null,
                  now,
                ],
              );
            }
          }
        }

        if (!existingRows[0]) {
          await executeSql(
            `INSERT INTO tasks (
               id, client_id, title, recurrence_type, recurrence_days, scheduled_date,
               scheduled_time, timezone, repeat_interval_minutes, notification_mode,
               next_occurrence_at, enabled, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Europe/Istanbul', ?, ?, ?, ?, ?, ?)`,
            [
              taskId,
              clientId,
              title,
              recurrenceType,
              JSON.stringify(recurrenceDays),
              scheduledDate,
              scheduledTime,
              repeatIntervalMinutes,
              notificationMode,
              nextOccurrenceAt,
              enabled ? 1 : 0,
              now,
              now,
            ],
          );
        } else {
          await executeSql(
            `UPDATE tasks
             SET title = ?,
                 recurrence_type = ?,
                 recurrence_days = ?,
                 scheduled_date = ?,
                 scheduled_time = ?,
                 repeat_interval_minutes = ?,
                 notification_mode = ?,
                 next_occurrence_at = ?,
                 enabled = ?,
                 updated_at = ?
             WHERE id = ? AND client_id = ?`,
            [
              title,
              recurrenceType,
              JSON.stringify(recurrenceDays),
              scheduledDate,
              scheduledTime,
              repeatIntervalMinutes,
              notificationMode,
              nextOccurrenceAt,
              enabled ? 1 : 0,
              now,
              taskId,
              clientId,
            ],
          );
        }

        const db = getDb();
        const [updatedTaskRes, updatedOccRes] = await db.batch(
          [
            {
              sql: `SELECT * FROM tasks WHERE id = ? AND client_id = ?`,
              args: [taskId, clientId],
            },
            {
              sql: `SELECT * FROM task_occurrences
                    WHERE task_id = ? AND client_id = ?
                    ORDER BY scheduled_at DESC
                    LIMIT 20`,
              args: [taskId, clientId],
            },
          ],
          'read',
        );

        const updatedRows = updatedTaskRes.rows as unknown as DbTaskRow[];
        const updatedOccRows = updatedOccRes.rows as unknown as DbOccurrenceRow[];

        res.json({
          task: mapTaskRowToClient(updatedRows[0]),
          occurrences: updatedOccRows.map(mapOccurrenceRowToClient),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Permanently delete task template + occurrences + delivery logs
  app.delete(
    '/api/tasks/:id',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const taskId = String(req.params.id || '');
        if (!UUID_REGEX.test(taskId)) {
          res.status(400).json({error: 'Geçersiz görev kimliği.'});
          return;
        }

        await ensureSchema();
        const owned = await queryRows<{id: string}>(
          `SELECT id FROM tasks WHERE id = ? AND client_id = ?`,
          [taskId, clientId],
        );

        if (owned.length === 0) {
          res.status(404).json({error: 'Görev bulunamadı.'});
          return;
        }

        const db = getDb();
        await db.batch(
          [
            {
              sql: `DELETE FROM notification_deliveries WHERE task_id = ?`,
              args: [taskId],
            },
            {
              sql: `DELETE FROM task_occurrences WHERE task_id = ? AND client_id = ?`,
              args: [taskId, clientId],
            },
            {
              sql: `DELETE FROM tasks WHERE id = ? AND client_id = ?`,
              args: [taskId, clientId],
            },
          ],
          'write',
        );

        res.json({ok: true});
      } catch (err) {
        next(err);
      }
    },
  );

  // Complete ONLY a single occurrence (preserving future days for recurring templates)
  app.post(
    '/api/occurrences/:id/complete',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const occId = String(req.params.id || '');
        if (!UUID_REGEX.test(occId)) {
          res.status(400).json({error: 'Geçersiz gerçekleşme kimliği.'});
          return;
        }

        await ensureSchema();
        const now = Date.now();

        const completedRes = await executeSql(
          `UPDATE task_occurrences
           SET status = 'completed',
               completed_at = ?,
               next_reminder_at = NULL,
               updated_at = ?
           WHERE id = ? AND client_id = ?
           RETURNING *`,
          [now, now, occId, clientId],
        );

        const completedRows = completedRes.rows as unknown as DbOccurrenceRow[];
        if (!completedRows[0]) {
          res.status(404).json({error: 'Gerçekleşme kaydı bulunamadı.'});
          return;
        }

        const occ = completedRows[0];
        const taskRows = await queryRows<DbTaskRow>(
          `SELECT * FROM tasks WHERE id = ? AND client_id = ?`,
          [occ.task_id, clientId],
        );

        let updatedTask: ReminderTask | null = null;
        if (taskRows[0]) {
          const task = mapTaskRowToClient(taskRows[0]);
          if (task.recurrenceType === 'once') {
            const tRes = await executeSql(
              `UPDATE tasks
               SET enabled = 0,
                   next_occurrence_at = NULL,
                   updated_at = ?
               WHERE id = ? AND client_id = ?
               RETURNING *`,
              [now, task.id, clientId],
            );
            const tRows = tRes.rows as unknown as DbTaskRow[];
            updatedTask = tRows[0] ? mapTaskRowToClient(tRows[0]) : task;
          } else {
            // Keep recurring template enabled and schedule next valid occurrence after completed date
            const nextSlot = computeNextOccurrenceSlot(
              {...task, enabled: true},
              Math.max(now, Number(occ.scheduled_at)) + 60_000,
              {excludeDates: new Set([occ.occurrence_date])},
            );
            const tRes = await executeSql(
              `UPDATE tasks
               SET next_occurrence_at = ?,
                   updated_at = ?
               WHERE id = ? AND client_id = ?
               RETURNING *`,
              [nextSlot ? nextSlot.scheduledAt : null, now, task.id, clientId],
            );
            const tRows = tRes.rows as unknown as DbTaskRow[];
            updatedTask = tRows[0] ? mapTaskRowToClient(tRows[0]) : task;
          }
        }

        res.json({
          occurrence: mapOccurrenceRowToClient(occ),
          task: updatedTask,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // Pause or resume an individual occurrence
  app.post(
    '/api/occurrences/:id/toggle-pause',
    requireDatabaseMiddleware,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientId = getValidatedClientId(req);
        if (!clientId) {
          res.status(400).json({error: 'Geçersiz istemci kimliği.'});
          return;
        }

        const occId = String(req.params.id || '');
        if (!UUID_REGEX.test(occId)) {
          res.status(400).json({error: 'Geçersiz gerçekleşme kimliği.'});
          return;
        }

        await ensureSchema();
        const now = Date.now();

        const existingRows = await queryRows<
          DbOccurrenceRow & {repeat_interval_minutes: number}
        >(
          `SELECT o.*, t.repeat_interval_minutes
           FROM task_occurrences o
           INNER JOIN tasks t ON t.id = o.task_id
           WHERE o.id = ? AND o.client_id = ?`,
          [occId, clientId],
        );

        if (!existingRows[0]) {
          res.status(404).json({error: 'Gerçekleşme kaydı bulunamadı.'});
          return;
        }

        const occ = existingRows[0];
        const intervalMs = Math.max(1, Number(occ.repeat_interval_minutes)) * 60_000;
        const willPause = occ.status === 'active' || occ.status === 'pending';

        let nextStatus: 'paused' | 'active' | 'pending' = 'paused';
        let nextReminderAt: number | null = null;

        if (!willPause) {
          const scheduledAt = Number(occ.scheduled_at);
          if (scheduledAt > now) {
            nextStatus = 'pending';
            nextReminderAt = null;
          } else {
            nextStatus = 'active';
            nextReminderAt = now + intervalMs;
          }
        }

        const updatedRes = await executeSql(
          `UPDATE task_occurrences
           SET status = ?,
               next_reminder_at = ?,
               updated_at = ?
           WHERE id = ? AND client_id = ?
           RETURNING *`,
          [nextStatus, nextReminderAt, now, occId, clientId],
        );

        const updatedRows = updatedRes.rows as unknown as DbOccurrenceRow[];
        res.json({occurrence: mapOccurrenceRowToClient(updatedRows[0])});
      } catch (err) {
        next(err);
      }
    },
  );

  // Secured cron endpoint for cron-job.org (also mounted for local dev / unified routing)
  app.post(
    '/api/cron/process-reminders',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const authResult = await verifyCronRequestAuth({
          authorizationHeader: req.header('Authorization'),
        });

        if (!authResult.authorized) {
          res.status(401).json({error: authResult.reason || 'Yetkisiz zamanlayıcı isteği.'});
          return;
        }

        if (!isDatabaseConfigured()) {
          res.status(503).json({
            error: 'TURSO_DATABASE_URL tanımlı değil; Turso (libSQL) bağlantısı bekleniyor.',
            code: 'DATABASE_NOT_CONFIGURED',
          });
          return;
        }

        if (!isVapidConfigured()) {
          res.status(503).json({
            error: 'VAPID_PUBLIC_KEY veya VAPID_PRIVATE_KEY tanımlı değil.',
          });
          return;
        }

        const summary = await processDueReminders();
        res.json({ok: true, ...summary});
      } catch (err) {
        next(err);
      }
    },
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Sunucu Hatası]', err);
    res.status(500).json({error: 'Sunucu tarafında beklenmeyen bir hata oluştu.'});
  });

  return app;
}
