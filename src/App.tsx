import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  BellRing,
  Check,
  CheckCircle2,
  ListTodo,
  Plus,
  Repeat,
  WifiOff,
  X,
} from 'lucide-react';
import {PushControlCard} from './components/PushControlCard';
import {OccurrenceCard, TemplateCard} from './components/TaskCard';
import {TaskSheetModal, type TaskFormValues} from './components/TaskSheetModal';
import {
  completeOccurrenceOnServer,
  createTaskOnServer,
  deleteTaskOnServer,
  fetchPushStatus,
  fetchServerState,
  syncStateWithServer,
  togglePauseOccurrenceOnServer,
  updateTaskOnServer,
} from './lib/api';
import {
  createTaskId,
  deleteTaskFromIDB,
  generateUuid,
  getAllStateFromIDB,
  getOrCreateClientId,
  replaceAllStateInIDB,
  saveOccurrenceToIDB,
  saveTaskToIDB,
} from './lib/db';
import {
  detectPushCapabilities,
  getActivePushSubscription,
  requestAndSubscribePush,
  syncExistingSubscriptionToServer,
  triggerServerTestPush,
  unsubscribePush,
  type PushCapabilities,
} from './lib/pushClient';
import {computeNextOccurrenceSlot} from './lib/recurrence';
import type {
  DeliveryLogItem,
  PushStatusSummary,
  ReminderTask,
  TaskOccurrence,
} from './types';

type ViewTab = 'active' | 'recurring' | 'completed';

export default function App() {
  const [clientId, setClientId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<ReminderTask[]>([]);
  const [occurrences, setOccurrences] = useState<TaskOccurrence[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<ViewTab>('active');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [promptOccurrenceId, setPromptOccurrenceId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    return params.get('completeOccurrence');
  });

  // Modal state
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<ReminderTask | null>(null);

  // Web Push state
  const [capabilities, setCapabilities] = useState<PushCapabilities>(() =>
    detectPushCapabilities(),
  );
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [serverSummary, setServerSummary] = useState<PushStatusSummary | null>(null);
  const [recentDeliveries, setRecentDeliveries] = useState<DeliveryLogItem[]>([]);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const refreshPushState = useCallback(async (cid: string) => {
    setCapabilities(detectPushCapabilities());
    const sub = await getActivePushSubscription();
    setIsSubscribed(Boolean(sub));
    if (sub) {
      await syncExistingSubscriptionToServer(cid).catch(() => false);
    }
    try {
      const status = await fetchPushStatus(cid);
      setServerSummary(status.summary);
      setRecentDeliveries(status.recentDeliveries);
    } catch {
      // Offline or DB not configured yet
    }
  }, []);

  const refreshFromServer = useCallback(async (cid: string) => {
    try {
      const serverState = await fetchServerState(cid);
      setTasks(serverState.tasks);
      setOccurrences(serverState.occurrences);
      await replaceAllStateInIDB(serverState.tasks, serverState.occurrences);
    } catch {
      // Retain IndexedDB state when offline or before Turso DB is connected
    }
  }, []);

  // Initial load: IndexedDB first, then sync with Turso libSQL
  useEffect(() => {
    let active = true;

    async function bootstrap() {
      try {
        const cid = await getOrCreateClientId();
        if (!active) return;
        setClientId(cid);

        const local = await getAllStateFromIDB(cid);
        if (!active) return;
        setTasks(local.tasks);
        setOccurrences(local.occurrences);
        setLoading(false);

        if (navigator.onLine) {
          try {
            const merged = await syncStateWithServer(cid, local.tasks, local.occurrences);
            if (!active) return;
            setTasks(merged.tasks);
            setOccurrences(merged.occurrences);
            await replaceAllStateInIDB(merged.tasks, merged.occurrences);
          } catch {
            // Keep local IndexedDB state if offline or DB unconfigured
          }
          await refreshPushState(cid);
        }
      } catch {
        if (active) setLoading(false);
      }
    }

    void bootstrap();

    return () => {
      active = false;
    };
  }, [refreshPushState]);

  // Display-only 1-second UI clock for countdown text (never triggers notifications)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Connectivity + visibility + Service Worker push message listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (clientId) {
        void getAllStateFromIDB(clientId)
          .then((local) => syncStateWithServer(clientId, local.tasks, local.occurrences))
          .then(async (merged) => {
            setTasks(merged.tasks);
            setOccurrences(merged.occurrences);
            await replaceAllStateInIDB(merged.tasks, merged.occurrences);
            await refreshPushState(clientId);
          })
          .catch(() => {});
      }
    };

    const handleOffline = () => setIsOnline(false);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && clientId && navigator.onLine) {
        void refreshFromServer(clientId);
        void refreshPushState(clientId);
      }
    };

    const handleSwMessage = (event: MessageEvent) => {
      if (!event.data) return;
      if (
        event.data.type === 'PUSH_RECEIVED' ||
        event.data.type === 'NOTIFICATION_CLICKED' ||
        event.data.type === 'OCCURRENCE_COMPLETED_FROM_PUSH'
      ) {
        if (
          event.data.type === 'NOTIFICATION_CLICKED' &&
          typeof event.data.occurrenceId === 'string'
        ) {
          setPromptOccurrenceId(event.data.occurrenceId);
        }
        if (clientId && navigator.onLine) {
          void refreshFromServer(clientId);
          void refreshPushState(clientId);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [clientId, refreshFromServer, refreshPushState]);

  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  const activeItems = useMemo(() => {
    const items: Array<{task: ReminderTask; occurrence: TaskOccurrence}> = [];
    for (const occ of occurrences) {
      const task = taskById.get(occ.taskId);
      if (!task) continue;
      if (
        occ.status === 'active' ||
        occ.status === 'pending' ||
        occ.status === 'paused'
      ) {
        items.push({task, occurrence: occ});
      }
    }
    items.sort((a, b) => {
      const aScore = a.occurrence.status === 'active' && a.task.enabled ? 0 : 1;
      const bScore = b.occurrence.status === 'active' && b.task.enabled ? 0 : 1;
      if (aScore !== bScore) return aScore - bScore;
      return a.occurrence.scheduledAt - b.occurrence.scheduledAt;
    });
    return items;
  }, [occurrences, taskById]);

  const runningCount = useMemo(
    () =>
      activeItems.filter(
        ({task, occurrence}) => task.enabled && occurrence.status === 'active',
      ).length,
    [activeItems],
  );

  const recurringTemplates = useMemo(
    () =>
      tasks
        .filter((t) => t.recurrenceType !== 'once')
        .sort((a, b) => b.createdAt - a.createdAt),
    [tasks],
  );

  const completedItems = useMemo(() => {
    const items: Array<{task: ReminderTask; occurrence: TaskOccurrence}> = [];
    for (const occ of occurrences) {
      const task = taskById.get(occ.taskId);
      if (!task) continue;
      if (occ.status === 'completed' || occ.status === 'sent') {
        items.push({task, occurrence: occ});
      }
    }
    items.sort(
      (a, b) =>
        (b.occurrence.completedAt ?? b.occurrence.lastNotifiedAt ?? b.occurrence.updatedAt) -
        (a.occurrence.completedAt ?? a.occurrence.lastNotifiedAt ?? a.occurrence.updatedAt),
    );
    return items;
  }, [occurrences, taskById]);

  const promptedItem = useMemo(() => {
    if (!promptOccurrenceId) return null;
    const occ = occurrences.find((o) => o.id === promptOccurrenceId);
    if (!occ || occ.status === 'completed' || occ.status === 'sent') return null;
    const task = taskById.get(occ.taskId);
    if (!task) return null;
    return {task, occurrence: occ};
  }, [promptOccurrenceId, occurrences, taskById]);

  const clearPromptParam = () => {
    setPromptOccurrenceId(null);
    if (window.location.search.includes('completeOccurrence')) {
      window.history.replaceState({}, '', '/');
    }
  };

  const handleOpenCreate = () => {
    setEditingTask(null);
    setIsSheetOpen(true);
  };

  const handleOpenEdit = (task: ReminderTask) => {
    setEditingTask(task);
    setIsSheetOpen(true);
  };

  const handleSubmitTask = async (values: TaskFormValues) => {
    const cid = clientId ?? (await getOrCreateClientId());
    if (!clientId) setClientId(cid);

    const now = Date.now();

    if (editingTask) {
      const nextSlot = editingTask.enabled
        ? computeNextOccurrenceSlot(
            {
              recurrenceType: values.recurrenceType,
              recurrenceDays: values.recurrenceDays,
              scheduledDate: values.scheduledDate,
              scheduledTime: values.scheduledTime,
              enabled: true,
            },
            now,
            {allowPastTodayForOnce: values.recurrenceType === 'once'},
          )
        : null;

      const updated: ReminderTask = {
        ...editingTask,
        title: values.title,
        recurrenceType: values.recurrenceType,
        recurrenceDays: values.recurrenceDays,
        scheduledDate: values.scheduledDate,
        scheduledTime: values.scheduledTime,
        timezone: 'Europe/Istanbul',
        repeatIntervalMinutes: values.repeatIntervalMinutes,
        notificationMode: values.notificationMode,
        nextOccurrenceAt: nextSlot ? nextSlot.scheduledAt : null,
        updatedAt: now,
      };

      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      await saveTaskToIDB(updated);

      if (nextSlot) {
        const isImmediate = nextSlot.scheduledAt <= now;
        const existingOcc = occurrences.find(
          (o) => o.taskId === updated.id && o.occurrenceDate === nextSlot.occurrenceDate,
        );
        const updatedOcc: TaskOccurrence = existingOcc
          ? {
              ...existingOcc,
              scheduledAt: nextSlot.scheduledAt,
              status:
                existingOcc.status === 'completed' || existingOcc.status === 'sent'
                  ? existingOcc.status
                  : isImmediate
                    ? 'active'
                    : 'pending',
              nextReminderAt:
                existingOcc.status === 'completed' || existingOcc.status === 'sent'
                  ? null
                  : isImmediate
                    ? nextSlot.scheduledAt
                    : null,
              updatedAt: now,
            }
          : {
              id: generateUuid(),
              taskId: updated.id,
              clientId: cid,
              occurrenceDate: nextSlot.occurrenceDate,
              scheduledAt: nextSlot.scheduledAt,
              completedAt: null,
              status: isImmediate ? 'active' : 'pending',
              nextReminderAt: isImmediate ? nextSlot.scheduledAt : null,
              lastNotifiedAt: null,
              reminderCount: 0,
              updatedAt: now,
            };

        setOccurrences((prev) => {
          const rest = prev.filter((o) => o.id !== updatedOcc.id);
          return [updatedOcc, ...rest];
        });
        await saveOccurrenceToIDB(updatedOcc);
      }

      if (navigator.onLine) {
        try {
          const saved = await updateTaskOnServer(cid, updated);
          setTasks((prev) => prev.map((t) => (t.id === saved.task.id ? saved.task : t)));
          await saveTaskToIDB(saved.task);
          if (saved.occurrences.length > 0) {
            setOccurrences((prev) => {
              const incomingIds = new Set(saved.occurrences.map((o) => o.id));
              const incomingKeys = new Set(
                saved.occurrences.map((o) => `${o.taskId}:${o.occurrenceDate}`),
              );
              const filtered = prev.filter(
                (o) => !incomingIds.has(o.id) && !incomingKeys.has(`${o.taskId}:${o.occurrenceDate}`),
              );
              return [...saved.occurrences, ...filtered];
            });
            for (const o of saved.occurrences) {
              await saveOccurrenceToIDB(o);
            }
          }
        } catch {
          // Will sync later when backend DB is available
        }
      }
      return;
    }

    const firstSlot = computeNextOccurrenceSlot(
      {
        recurrenceType: values.recurrenceType,
        recurrenceDays: values.recurrenceDays,
        scheduledDate: values.scheduledDate,
        scheduledTime: values.scheduledTime,
        enabled: true,
      },
      now,
      {allowPastTodayForOnce: true},
    );

    const createdTask: ReminderTask = {
      id: createTaskId(),
      clientId: cid,
      title: values.title,
      recurrenceType: values.recurrenceType,
      recurrenceDays: values.recurrenceDays,
      scheduledDate: values.scheduledDate,
      scheduledTime: values.scheduledTime,
      timezone: 'Europe/Istanbul',
      repeatIntervalMinutes: values.repeatIntervalMinutes,
      notificationMode: values.notificationMode,
      nextOccurrenceAt: firstSlot ? firstSlot.scheduledAt : null,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };

    const initialOcc: TaskOccurrence | null = firstSlot
      ? {
          id: generateUuid(),
          taskId: createdTask.id,
          clientId: cid,
          occurrenceDate: firstSlot.occurrenceDate,
          scheduledAt: firstSlot.scheduledAt,
          completedAt: null,
          status: firstSlot.scheduledAt <= now ? 'active' : 'pending',
          nextReminderAt: firstSlot.scheduledAt <= now ? firstSlot.scheduledAt : null,
          lastNotifiedAt: null,
          reminderCount: 0,
          updatedAt: now,
        }
      : null;

    setTasks((prev) => [createdTask, ...prev]);
    if (initialOcc) {
      setOccurrences((prev) => [initialOcc, ...prev]);
      await saveOccurrenceToIDB(initialOcc);
    }
    setActiveTab('active');
    await saveTaskToIDB(createdTask);

    if (navigator.onLine) {
      try {
        const saved = await createTaskOnServer(cid, createdTask, initialOcc?.id);
        setTasks((prev) => prev.map((t) => (t.id === saved.task.id ? saved.task : t)));
        await saveTaskToIDB(saved.task);
        if (saved.occurrence) {
          setOccurrences((prev) => {
            const withoutLocal = prev.filter(
              (o) =>
                o.id !== initialOcc?.id &&
                !(
                  o.taskId === saved.occurrence!.taskId &&
                  o.occurrenceDate === saved.occurrence!.occurrenceDate
                ),
            );
            return [saved.occurrence!, ...withoutLocal];
          });
          await saveOccurrenceToIDB(saved.occurrence);
        }
      } catch {
        // Offline or Turso DB unconfigured; preserved in IndexedDB
      }
    }
  };

  const handleCompleteOccurrence = async (occ: TaskOccurrence) => {
    const now = Date.now();
    const task = taskById.get(occ.taskId);
    const updatedOcc: TaskOccurrence = {
      ...occ,
      status: 'completed',
      completedAt: now,
      nextReminderAt: null,
      updatedAt: now,
    };

    setOccurrences((prev) => prev.map((o) => (o.id === updatedOcc.id ? updatedOcc : o)));
    await saveOccurrenceToIDB(updatedOcc);
    clearPromptParam();

    if (task) {
      if (task.recurrenceType === 'once') {
        const disabledTask: ReminderTask = {
          ...task,
          enabled: false,
          nextOccurrenceAt: null,
          updatedAt: now,
        };
        setTasks((prev) => prev.map((t) => (t.id === disabledTask.id ? disabledTask : t)));
        await saveTaskToIDB(disabledTask);
      } else {
        const nextSlot = computeNextOccurrenceSlot(
          {...task, enabled: true},
          Math.max(now, occ.scheduledAt) + 60_000,
          {excludeDates: new Set([occ.occurrenceDate])},
        );
        const advancedTask: ReminderTask = {
          ...task,
          nextOccurrenceAt: nextSlot ? nextSlot.scheduledAt : null,
          updatedAt: now,
        };
        setTasks((prev) => prev.map((t) => (t.id === advancedTask.id ? advancedTask : t)));
        await saveTaskToIDB(advancedTask);
      }
    }

    if (clientId && navigator.onLine) {
      try {
        const res = await completeOccurrenceOnServer(clientId, occ.id);
        setOccurrences((prev) =>
          prev.map((o) => (o.id === res.occurrence.id ? res.occurrence : o)),
        );
        await saveOccurrenceToIDB(res.occurrence);
        if (res.task) {
          setTasks((prev) => prev.map((t) => (t.id === res.task!.id ? res.task! : t)));
          await saveTaskToIDB(res.task);
        }
      } catch {
        // Sync later
      }
    }
  };

  const handleTogglePauseOccurrence = async (occ: TaskOccurrence) => {
    const now = Date.now();
    const task = taskById.get(occ.taskId);
    const intervalMs = Math.max(1, task?.repeatIntervalMinutes ?? 2) * 60_000;
    const willPause = occ.status === 'active' || occ.status === 'pending';

    const nextStatus = willPause
      ? 'paused'
      : occ.scheduledAt > now
        ? 'pending'
        : 'active';

    const updatedOcc: TaskOccurrence = {
      ...occ,
      status: nextStatus,
      nextReminderAt: nextStatus === 'active' ? now + intervalMs : null,
      updatedAt: now,
    };

    setOccurrences((prev) => prev.map((o) => (o.id === updatedOcc.id ? updatedOcc : o)));
    await saveOccurrenceToIDB(updatedOcc);

    if (task && !willPause && !task.enabled) {
      const enabledTask: ReminderTask = {...task, enabled: true, updatedAt: now};
      setTasks((prev) => prev.map((t) => (t.id === enabledTask.id ? enabledTask : t)));
      await saveTaskToIDB(enabledTask);
      if (clientId && navigator.onLine) {
        await updateTaskOnServer(clientId, enabledTask).catch(() => {});
      }
      return;
    }

    if (clientId && navigator.onLine) {
      try {
        const res = await togglePauseOccurrenceOnServer(clientId, occ.id);
        setOccurrences((prev) =>
          prev.map((o) => (o.id === res.occurrence.id ? res.occurrence : o)),
        );
        await saveOccurrenceToIDB(res.occurrence);
      } catch {
        // Sync later
      }
    }
  };

  const handleToggleTemplateEnabled = async (task: ReminderTask) => {
    const now = Date.now();
    const nextEnabled = !task.enabled;
    const nextSlot = nextEnabled
      ? computeNextOccurrenceSlot({...task, enabled: true}, now)
      : null;

    const updatedTask: ReminderTask = {
      ...task,
      enabled: nextEnabled,
      nextOccurrenceAt: nextSlot ? nextSlot.scheduledAt : null,
      updatedAt: now,
    };

    setTasks((prev) => prev.map((t) => (t.id === updatedTask.id ? updatedTask : t)));
    await saveTaskToIDB(updatedTask);

    if (!nextEnabled) {
      const nextOccs = occurrences.map((o) =>
        o.taskId === task.id && (o.status === 'active' || o.status === 'pending')
          ? {...o, status: 'paused' as const, nextReminderAt: null, updatedAt: now}
          : o,
      );
      setOccurrences(nextOccs);
      for (const o of nextOccs.filter((x) => x.taskId === task.id)) {
        await saveOccurrenceToIDB(o);
      }
    }

    if (clientId && navigator.onLine) {
      try {
        const saved = await updateTaskOnServer(clientId, updatedTask);
        setTasks((prev) => prev.map((t) => (t.id === saved.task.id ? saved.task : t)));
        await saveTaskToIDB(saved.task);
        if (saved.occurrences.length > 0) {
          setOccurrences((prev) => {
            const ids = new Set(saved.occurrences.map((o) => o.id));
            return [...saved.occurrences, ...prev.filter((o) => !ids.has(o.id))];
          });
          for (const o of saved.occurrences) {
            await saveOccurrenceToIDB(o);
          }
        }
      } catch {
        // Sync later
      }
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    setOccurrences((prev) => prev.filter((o) => o.taskId !== taskId));
    await deleteTaskFromIDB(taskId);
    if (clientId && navigator.onLine) {
      await deleteTaskOnServer(clientId, taskId).catch(() => {});
    }
  };

  const handleEnablePush = async () => {
    if (!clientId) return;
    setPushBusy(true);
    setPushFeedback(null);
    try {
      await requestAndSubscribePush(clientId);
      setIsSubscribed(true);
      await refreshPushState(clientId);
      setPushFeedback({
        type: 'success',
        text: 'Bildirim izni alındı ve cihaz aboneliği sunucuya kaydedildi.',
      });
    } catch (err) {
      setCapabilities(detectPushCapabilities());
      setPushFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Bildirimler etkinleştirilemedi.',
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    if (!clientId) return;
    setPushBusy(true);
    setPushFeedback(null);
    try {
      await unsubscribePush(clientId);
      setIsSubscribed(false);
      await refreshPushState(clientId);
      setPushFeedback({
        type: 'success',
        text: 'Bu cihazdaki bildirim aboneliği kaldırıldı.',
      });
    } catch (err) {
      setPushFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Abonelik kapatılamadı.',
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!clientId) return;
    setPushBusy(true);
    setPushFeedback(null);
    try {
      const result = await triggerServerTestPush(clientId);
      await refreshPushState(clientId);
      setPushFeedback({
        type: result.ok ? 'success' : 'error',
        text: result.message,
      });
    } catch (err) {
      setPushFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Test bildirimi gönderilemedi.',
      });
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-slate-900 pb-24 md:pb-12">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-[#F5F6F8]/90 backdrop-blur-md pt-safe">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="font-display text-xl font-extrabold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              Hatırlat
            </h1>
            <span className="text-xs font-medium tabular-nums text-slate-500 whitespace-nowrap shrink-0">
              {runningCount} aktif · {recurringTemplates.length} şablon
            </span>
          </div>

          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0A66FF] px-3.5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0855D6] active:scale-[0.98] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Yeni Hatırlatma Ekle</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4 sm:px-6 sm:pt-6">
        {!isOnline && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900"
          >
            <WifiOff className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              Çevrimdışı mod — Görevleriniz yerel olarak IndexedDB’de saklanıyor; bağlantı
              geldiğinde sunucu ile eşitlenir.
            </span>
          </div>
        )}

        {promptedItem && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#0A66FF] bg-white p-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-[#0A66FF]">Bildirimden açıldı</p>
              <p className="mt-0.5 font-display text-base font-bold text-slate-900 truncate">
                {promptedItem.task.title}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void handleCompleteOccurrence(promptedItem.occurrence);
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                Tamamlandı
              </button>
              <button
                type="button"
                onClick={clearPromptParam}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50"
                aria-label="Kapat"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
          {/* Primary Task Column */}
          <div className="space-y-4 lg:col-span-7">
            {/* Desktop / Tablet Segmented Tab Control */}
            <div className="hidden md:flex items-center justify-between gap-4">
              <div
                role="tablist"
                aria-label="Hatırlatma görünümleri"
                className="inline-flex rounded-xl bg-slate-200/70 p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'active'}
                  onClick={() => setActiveTab('active')}
                  className={`min-h-[40px] rounded-lg px-4 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeTab === 'active'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Aktif Hatırlatmalar ({activeItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'recurring'}
                  onClick={() => setActiveTab('recurring')}
                  className={`min-h-[40px] rounded-lg px-4 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeTab === 'recurring'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tekrarlayanlar ({recurringTemplates.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'completed'}
                  onClick={() => setActiveTab('completed')}
                  className={`min-h-[40px] rounded-lg px-4 py-1.5 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeTab === 'completed'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Tamamlananlar ({completedItems.length})
                </button>
              </div>
            </div>

            {/* Mobile section heading */}
            <div className="flex items-center justify-between md:hidden">
              <h2 className="font-display text-base font-bold text-slate-900">
                {activeTab === 'active'
                  ? `Aktif ve Planlı (${activeItems.length})`
                  : activeTab === 'recurring'
                    ? `Tekrarlayan Şablonlar (${recurringTemplates.length})`
                    : `Tamamlananlar (${completedItems.length})`}
              </h2>
            </div>

            {loading ? (
              <div className="space-y-3">
                {[1, 2].map((skeleton) => (
                  <div
                    key={skeleton}
                    className="h-36 animate-pulse rounded-2xl border border-slate-200/70 bg-white/70"
                  />
                ))}
              </div>
            ) : activeTab === 'active' ? (
              activeItems.length === 0 ? (
                <div className="rounded-2xl border border-slate-200/80 bg-white px-5 py-10 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0A66FF]/10 text-[#0A66FF]">
                    <BellRing className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <h3 className="mt-4 font-display text-base font-bold text-slate-900">
                    Bekleyen hatırlatma yok
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-sm text-sm text-slate-600">
                    Tek seferlik veya her gün / belirli günler tekrarlayan yeni bir hatırlatma
                    ekleyin.
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenCreate}
                    className="mt-5 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#0A66FF] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0855D6] active:scale-[0.98]"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Yeni Hatırlatma Ekle
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {activeItems.map(({task, occurrence}) => (
                    <OccurrenceCard
                      key={occurrence.id}
                      task={task}
                      occurrence={occurrence}
                      nowMs={nowMs}
                      highlighted={promptOccurrenceId === occurrence.id}
                      onCompleteOccurrence={(o) => {
                        void handleCompleteOccurrence(o);
                      }}
                      onTogglePauseOccurrence={(o) => {
                        void handleTogglePauseOccurrence(o);
                      }}
                      onEditTask={handleOpenEdit}
                      onDeleteTask={(id) => {
                        void handleDeleteTask(id);
                      }}
                    />
                  ))}
                </div>
              )
            ) : activeTab === 'recurring' ? (
              recurringTemplates.length === 0 ? (
                <div className="rounded-2xl border border-slate-200/80 bg-white px-5 py-10 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0A66FF]/10 text-[#0A66FF]">
                    <Repeat className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <h3 className="mt-4 font-display text-base font-bold text-slate-900">
                    Tekrarlayan görev şablonu yok
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-sm text-sm text-slate-600">
                    Her gün, hafta içi veya seçtiğiniz günlerde otomatik başlayan şablonlar
                    oluşturabilirsiniz.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {recurringTemplates.map((task) => (
                    <TemplateCard
                      key={task.id}
                      task={task}
                      nowMs={nowMs}
                      onToggleTemplateEnabled={(t) => {
                        void handleToggleTemplateEnabled(t);
                      }}
                      onEditTask={handleOpenEdit}
                      onDeleteTask={(id) => {
                        void handleDeleteTask(id);
                      }}
                    />
                  ))}
                </div>
              )
            ) : completedItems.length === 0 ? (
              <div className="rounded-2xl border border-slate-200/80 bg-white px-5 py-10 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                </div>
                <h3 className="mt-4 font-display text-base font-bold text-slate-900">
                  Tamamlanan kayıt bulunmuyor
                </h3>
                <p className="mx-auto mt-1.5 max-w-sm text-sm text-slate-600">
                  Tamamlanan günlük gerçekleşmeler ve gönderilen tek seferlik hatırlatmalar
                  burada geçmiş olarak saklanır.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {completedItems.map(({task, occurrence}) => (
                  <OccurrenceCard
                    key={occurrence.id}
                    task={task}
                    occurrence={occurrence}
                    nowMs={nowMs}
                    onCompleteOccurrence={(o) => {
                      void handleCompleteOccurrence(o);
                    }}
                    onTogglePauseOccurrence={(o) => {
                      void handleTogglePauseOccurrence(o);
                    }}
                    onEditTask={handleOpenEdit}
                    onDeleteTask={(id) => {
                      void handleDeleteTask(id);
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Right Column on Desktop / Below Tasks on Mobile: Web Push & iPhone PWA Setup */}
          <aside className="space-y-4 lg:col-span-5">
            <PushControlCard
              capabilities={capabilities}
              isSubscribed={isSubscribed}
              serverSummary={serverSummary}
              recentDeliveries={recentDeliveries}
              isBusy={pushBusy}
              feedbackMessage={pushFeedback}
              onEnablePush={handleEnablePush}
              onDisablePush={handleDisablePush}
              onSendTestPush={handleSendTestPush}
            />
          </aside>
        </div>
      </main>

      {/* Mobile Bottom Thumb-Zone Tab Switcher (3 destinations, <= 15% sticky cap) */}
      <nav
        aria-label="Alt görünüm menüsü"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200/90 bg-white/95 backdrop-blur-md pb-safe md:hidden"
      >
        <div className="mx-auto grid h-14 max-w-md grid-cols-3 items-center px-1">
          <button
            type="button"
            onClick={() => setActiveTab('active')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors ${
              activeTab === 'active'
                ? 'text-[#0A66FF]'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <ListTodo className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums">Aktif ({activeItems.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('recurring')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors ${
              activeTab === 'recurring'
                ? 'text-[#0A66FF]'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <Repeat className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums">Tekrar ({recurringTemplates.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors ${
              activeTab === 'completed'
                ? 'text-[#0A66FF]'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            <span className="tabular-nums">Tamamlanan ({completedItems.length})</span>
          </button>
        </div>
      </nav>

      <TaskSheetModal
        isOpen={isSheetOpen}
        editingTask={editingTask}
        onClose={() => {
          setIsSheetOpen(false);
          setEditingTask(null);
        }}
        onSubmit={handleSubmitTask}
      />
    </div>
  );
}
