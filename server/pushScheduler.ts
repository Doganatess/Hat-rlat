import crypto from 'node:crypto';
import type * as webpushTypes from 'web-push';
import {
  computeNextOccurrenceSlot,
  getIstanbulDateParts,
  normalizeRecurrenceDays,
} from '../src/lib/recurrence.ts';
import type {NotificationMode, RecurrenceType, WeekdayNumber} from '../src/types.ts';
import {
  ensureSchema,
  executeSql,
  getDb,
  parseRecurrenceDaysJson,
  queryRows,
  type DbSubscriptionRow,
  type DbTaskRow,
} from './db.ts';

type WebPushModule = typeof webpushTypes;
let webpushPromise: Promise<WebPushModule> | null = null;

async function getWebPush(): Promise<WebPushModule> {
  if (!webpushPromise) {
    webpushPromise = import('web-push')
      .then((mod) => {
        const candidate =
          'sendNotification' in mod && typeof mod.sendNotification === 'function'
            ? mod
            : ((mod as unknown as {default?: WebPushModule}).default ?? mod);
        if (
          typeof candidate?.setVapidDetails !== 'function' ||
          typeof candidate?.sendNotification !== 'function'
        ) {
          throw new Error('web-push modülü beklenen dışa aktarımları sağlamadı.');
        }
        return candidate as WebPushModule;
      })
      .catch((err) => {
        webpushPromise = null;
        throw err;
      });
  }
  return webpushPromise;
}

let vapidConfigured = false;
let vapidKeyFingerprint = '';

export function isVapidConfigured(): boolean {
  return Boolean(
    process.env.VAPID_PUBLIC_KEY?.trim() && process.env.VAPID_PRIVATE_KEY?.trim(),
  );
}

export async function ensureVapidConfigured(): Promise<{publicKey: string; subject: string}> {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:hatirlat@example.com';

  if (!publicKey || !privateKey) {
    throw new Error(
      'VAPID_PUBLIC_KEY ve VAPID_PRIVATE_KEY ortam değişkenleri tanımlı olmalıdır.',
    );
  }

  const fingerprint = `${subject}::${publicKey}::${privateKey}`;
  if (!vapidConfigured || vapidKeyFingerprint !== fingerprint) {
    const webpush = await getWebPush();
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
    vapidKeyFingerprint = fingerprint;
  }

  return {publicKey, subject};
}

async function hasDueWork(now: number): Promise<{
  hasDueTemplates: boolean;
  hasPendingOccurrences: boolean;
  hasActiveOccurrences: boolean;
}> {
  const db = getDb();
  const [templateProbe, pendingProbe, activeProbe] = await db.batch(
    [
      {
        sql: `SELECT id FROM tasks
              WHERE enabled = 1
                AND next_occurrence_at IS NOT NULL
                AND next_occurrence_at <= ?
              LIMIT 1`,
        args: [now],
      },
      {
        sql: `SELECT o.id FROM task_occurrences o
              INNER JOIN tasks t ON t.id = o.task_id
              WHERE o.status = 'pending'
                AND o.scheduled_at <= ?
                AND t.enabled = 1
              LIMIT 1`,
        args: [now],
      },
      {
        sql: `SELECT o.id FROM task_occurrences o
              INNER JOIN tasks t ON t.id = o.task_id
              WHERE o.status = 'active'
                AND o.next_reminder_at IS NOT NULL
                AND o.next_reminder_at <= ?
                AND t.enabled = 1
              LIMIT 1`,
        args: [now],
      },
    ],
    'read',
  );

  return {
    hasDueTemplates: templateProbe.rows.length > 0,
    hasPendingOccurrences: pendingProbe.rows.length > 0,
    hasActiveOccurrences: activeProbe.rows.length > 0,
  };
}

async function activateDueTaskTemplates(
  now: number,
  hasDueTemplates: boolean,
  hasPendingOccurrences: boolean,
): Promise<void> {
  if (hasDueTemplates) {
    const dueTemplates = await queryRows<DbTaskRow>(
      `SELECT * FROM tasks
       WHERE enabled = 1
         AND next_occurrence_at IS NOT NULL
         AND next_occurrence_at <= ?
       ORDER BY next_occurrence_at ASC
       LIMIT 100`,
      [now],
    );

    for (const row of dueTemplates) {
      if (row.next_occurrence_at === null || row.next_occurrence_at === undefined) {
        continue;
      }

      const scheduledAt = Number(row.next_occurrence_at);
      const ist = getIstanbulDateParts(scheduledAt);
      const occurrenceDate = ist.dateStr;

      // Compute next future occurrence slot before optimistic claim
      let nextOccurrenceAt: number | null = null;
      if (row.recurrence_type !== 'once') {
        const parsedDays = parseRecurrenceDaysJson(row.recurrence_days);
        const days =
          parsedDays.length > 0
            ? parsedDays
            : normalizeRecurrenceDays(row.recurrence_type, []);
        const nextSlot = computeNextOccurrenceSlot(
          {
            recurrenceType: row.recurrence_type as RecurrenceType,
            recurrenceDays: days as WeekdayNumber[],
            scheduledDate: row.scheduled_date,
            scheduledTime: row.scheduled_time,
            enabled: true,
          },
          Math.max(now, scheduledAt) + 60_000,
          {excludeDates: new Set([occurrenceDate])},
        );
        nextOccurrenceAt = nextSlot ? nextSlot.scheduledAt : null;
      }

      // Optimistic compare-and-swap claim on the template's next_occurrence_at
      const claimRes = await executeSql(
        `UPDATE tasks
         SET next_occurrence_at = ?,
             updated_at = ?
         WHERE id = ?
           AND enabled = 1
           AND next_occurrence_at = ?`,
        [nextOccurrenceAt, now, row.id, scheduledAt],
      );

      if (claimRes.rowsAffected !== 1) {
        continue;
      }

      // Create occurrence for this date if missing, or activate existing 'pending' occurrence
      await executeSql(
        `INSERT INTO task_occurrences (
           id, task_id, client_id, occurrence_date, scheduled_at,
           completed_at, status, next_reminder_at, last_notified_at, reminder_count, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, 'active', ?, NULL, 0, ?)
         ON CONFLICT (task_id, occurrence_date) DO UPDATE SET
           status = CASE
             WHEN task_occurrences.status = 'pending' THEN 'active'
             ELSE task_occurrences.status
           END,
           next_reminder_at = CASE
             WHEN task_occurrences.status = 'pending' THEN MIN(task_occurrences.scheduled_at, excluded.updated_at)
             ELSE task_occurrences.next_reminder_at
           END,
           updated_at = excluded.updated_at`,
        [
          crypto.randomUUID(),
          row.id,
          row.client_id,
          occurrenceDate,
          scheduledAt,
          scheduledAt,
          now,
        ],
      );
    }
  }

  if (hasPendingOccurrences || hasDueTemplates) {
    // Promote any manually created pending occurrences whose scheduled_at <= now
    await executeSql(
      `UPDATE task_occurrences
       SET status = 'active',
           next_reminder_at = scheduled_at,
           updated_at = ?
       WHERE status = 'pending'
         AND scheduled_at <= ?
         AND EXISTS (
           SELECT 1 FROM tasks t
           WHERE t.id = task_occurrences.task_id
             AND t.enabled = 1
         )`,
      [now, now],
    );
  }
}

interface CandidateOccurrenceDispatch {
  occurrence_id: string;
  task_id: string;
  client_id: string;
  occurrence_date: string;
  scheduled_at: string | number;
  claimed_scheduled_for: string | number;
  title: string;
  recurrence_type: RecurrenceType;
  notification_mode: NotificationMode;
  repeat_interval_minutes: number;
}

interface ClaimedOccurrenceDispatch extends CandidateOccurrenceDispatch {
  next_reminder_at: number | null;
  new_status: 'active' | 'sent';
}

async function claimDueOccurrences(now: number): Promise<ClaimedOccurrenceDispatch[]> {
  const candidates = await queryRows<CandidateOccurrenceDispatch>(
    `SELECT
       o.id AS occurrence_id,
       o.task_id,
       o.client_id,
       o.occurrence_date,
       o.scheduled_at,
       o.next_reminder_at AS claimed_scheduled_for,
       t.title,
       t.recurrence_type,
       t.notification_mode,
       t.repeat_interval_minutes
     FROM task_occurrences o
     INNER JOIN tasks t ON t.id = o.task_id
     WHERE o.status = 'active'
       AND o.next_reminder_at IS NOT NULL
       AND o.next_reminder_at <= ?
       AND t.enabled = 1
     ORDER BY o.next_reminder_at ASC
     LIMIT 100`,
    [now],
  );

  const claimed: ClaimedOccurrenceDispatch[] = [];

  for (const row of candidates) {
    const claimedFor = Number(row.claimed_scheduled_for);
    const intervalMin = Math.max(1, Number(row.repeat_interval_minutes));
    const intervalMs = intervalMin * 60_000;
    const isSingle = row.notification_mode === 'single';

    const nextReminderAt = isSingle
      ? null
      : now - claimedFor < intervalMs
        ? claimedFor + intervalMs
        : now + intervalMs;
    const newStatus: 'active' | 'sent' = isSingle ? 'sent' : 'active';

    // Atomic optimistic claim: only one concurrent cron invocation can match next_reminder_at
    const updateRes = await executeSql(
      `UPDATE task_occurrences
       SET next_reminder_at = ?,
           status = ?,
           last_notified_at = ?,
           reminder_count = reminder_count + 1,
           updated_at = ?
       WHERE id = ?
         AND status = 'active'
         AND next_reminder_at = ?`,
      [nextReminderAt, newStatus, now, now, row.occurrence_id, claimedFor],
    );

    if (updateRes.rowsAffected !== 1) {
      continue;
    }

    if (row.recurrence_type === 'once' && isSingle) {
      await executeSql(
        `UPDATE tasks
         SET enabled = 0,
             next_occurrence_at = NULL,
             updated_at = ?
         WHERE id = ?`,
        [now, row.task_id],
      );
    }

    claimed.push({
      ...row,
      next_reminder_at: nextReminderAt,
      new_status: newStatus,
    });
  }

  return claimed;
}

async function sendWebPushToSubscription(
  sub: DbSubscriptionRow,
  payload: Record<string, unknown>,
  ttlSeconds: number,
  sendNotificationFn?: (
    subscription: webpushTypes.PushSubscription,
    data: string,
    options: webpushTypes.RequestOptions,
  ) => Promise<unknown>,
): Promise<{ok: boolean; expired: boolean; errorMessage: string | null}> {
  await ensureVapidConfigured();
  const sender =
    sendNotificationFn ??
    (await getWebPush()).sendNotification;

  try {
    await sender(
      {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      },
      JSON.stringify(payload),
      {
        TTL: Math.max(60, ttlSeconds),
        urgency: 'high',
      },
    );
    return {ok: true, expired: false, errorMessage: null};
  } catch (err: unknown) {
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err
        ? Number((err as {statusCode?: number}).statusCode)
        : 0;
    const message = err instanceof Error ? err.message : 'Push gönderim hatası';
    const expired = statusCode === 404 || statusCode === 410;
    return {ok: false, expired, errorMessage: message};
  }
}

export async function processDueReminders(options?: {
  sendNotification?: (
    subscription: webpushTypes.PushSubscription,
    data: string,
    requestOptions: webpushTypes.RequestOptions,
  ) => Promise<unknown>;
}): Promise<{
  activated: boolean;
  claimedCount: number;
  sentCount: number;
  failedCount: number;
}> {
  await ensureSchema();
  await ensureVapidConfigured();

  const now = Date.now();

  // Fast exit when no due templates, pending promotions, or active reminders exist
  const probe = await hasDueWork(now);
  if (
    !probe.hasDueTemplates &&
    !probe.hasPendingOccurrences &&
    !probe.hasActiveOccurrences
  ) {
    return {
      activated: false,
      claimedCount: 0,
      sentCount: 0,
      failedCount: 0,
    };
  }

  await activateDueTaskTemplates(
    now,
    probe.hasDueTemplates,
    probe.hasPendingOccurrences,
  );
  const claimedList = await claimDueOccurrences(now);

  let sentCount = 0;
  let failedCount = 0;
  const subsCache = new Map<string, DbSubscriptionRow[]>();

  for (const item of claimedList) {
    const scheduledFor = Number(item.claimed_scheduled_for);
    let subs = subsCache.get(item.client_id);
    if (!subs) {
      subs = await queryRows<DbSubscriptionRow>(
        `SELECT * FROM push_subscriptions WHERE client_id = ?`,
        [item.client_id],
      );
      subsCache.set(item.client_id, subs);
    }

    if (subs.length === 0) continue;

    const intervalMin = Math.max(1, Number(item.repeat_interval_minutes));
    const bodyText =
      item.notification_mode === 'single'
        ? 'Planlanan tek seferlik hatırlatma zamanı geldi.'
        : intervalMin === 1
          ? 'Tamamlandı olarak işaretlenene kadar her dakika hatırlatılır.'
          : `Tamamlandı olarak işaretlenene kadar her ${intervalMin} dakikada bir hatırlatılır.`;

    const payload = {
      title: `Hatırlat: ${item.title}`,
      body: bodyText,
      taskId: item.task_id,
      occurrenceId: item.occurrence_id,
      clientId: item.client_id,
      scheduledFor,
      intervalMinutes: intervalMin,
      notificationMode: item.notification_mode,
      tag: `hatirlat-${item.task_id}-${scheduledFor}`,
      url: `/?completeOccurrence=${encodeURIComponent(item.occurrence_id)}&taskId=${encodeURIComponent(item.task_id)}`,
    };

    for (const sub of subs) {
      const deliveryId = crypto.randomUUID();
      const insertRes = await executeSql(
        `INSERT OR IGNORE INTO notification_deliveries (
           id, task_id, occurrence_id, subscription_id, scheduled_for, status, error_message, sent_at
         ) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?)`,
        [deliveryId, item.task_id, item.occurrence_id, sub.id, scheduledFor, now],
      );

      // Idempotency guard: skip if already attempted for this task+subscription+slot
      if (insertRes.rowsAffected === 0) {
        continue;
      }

      const outcome = await sendWebPushToSubscription(
        sub,
        payload,
        intervalMin * 60,
        options?.sendNotification,
      );
      const finishedAt = Date.now();

      if (outcome.ok) {
        sentCount += 1;
        await executeSql(
          `UPDATE notification_deliveries
           SET status = 'sent', error_message = NULL, sent_at = ?
           WHERE id = ?`,
          [finishedAt, deliveryId],
        );
      } else if (outcome.expired) {
        failedCount += 1;
        await executeSql(
          `UPDATE notification_deliveries
           SET status = 'expired', error_message = ?, sent_at = ?
           WHERE id = ?`,
          [outcome.errorMessage, finishedAt, deliveryId],
        );
        await executeSql(`DELETE FROM push_subscriptions WHERE id = ?`, [sub.id]);
      } else {
        failedCount += 1;
        await executeSql(
          `UPDATE notification_deliveries
           SET status = 'failed', error_message = ?, sent_at = ?
           WHERE id = ?`,
          [outcome.errorMessage, finishedAt, deliveryId],
        );
      }
    }
  }

  return {
    activated: true,
    claimedCount: claimedList.length,
    sentCount,
    failedCount,
  };
}

export async function sendTestPushForClient(clientId: string): Promise<{
  delivered: number;
  failed: number;
  message: string;
}> {
  await ensureSchema();
  await ensureVapidConfigured();

  const subs = await queryRows<DbSubscriptionRow>(
    `SELECT * FROM push_subscriptions WHERE client_id = ?`,
    [clientId],
  );

  if (subs.length === 0) {
    return {
      delivered: 0,
      failed: 0,
      message: 'Bu cihaz için kayıtlı bildirim aboneliği bulunamadı.',
    };
  }

  let delivered = 0;
  let failed = 0;

  for (const sub of subs) {
    const outcome = await sendWebPushToSubscription(
      sub,
      {
        title: 'Hatırlat — Test Bildirimi',
        body: 'Turso + cron-job.org sunucu Web Push bağlantısı hazır. Hatırlatmalar kapalıyken de gönderilebilir.',
        tag: `hatirlat-test-${Date.now()}`,
        url: '/',
        isTest: true,
      },
      120,
    );

    if (outcome.ok) {
      delivered += 1;
    } else {
      failed += 1;
      if (outcome.expired) {
        await executeSql(`DELETE FROM push_subscriptions WHERE id = ?`, [sub.id]);
      }
    }
  }

  return {
    delivered,
    failed,
    message:
      delivered > 0
        ? `Sunucudan ${delivered} aboneliğe test bildirimi gönderildi.`
        : 'Test bildirimi gönderilemedi; abonelik süresi dolmuş veya reddedilmiş olabilir.',
  };
}
