import type {
  DeliveryLogItem,
  PushStatusSummary,
  ReminderTask,
  TaskOccurrence,
} from '../types';

function headersWithClient(clientId: string): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'X-Client-Id': clientId,
  };
}

export async function fetchServerState(clientId: string): Promise<{
  tasks: ReminderTask[];
  occurrences: TaskOccurrence[];
}> {
  const res = await fetch('/api/tasks', {
    headers: {'X-Client-Id': clientId},
  });
  if (!res.ok) {
    throw new Error('Sunucudan görevler alınamadı.');
  }
  return (await res.json()) as {
    tasks: ReminderTask[];
    occurrences: TaskOccurrence[];
  };
}

export async function syncStateWithServer(
  clientId: string,
  localTasks: ReminderTask[],
  localOccurrences: TaskOccurrence[],
): Promise<{
  tasks: ReminderTask[];
  occurrences: TaskOccurrence[];
}> {
  const res = await fetch('/api/tasks/sync', {
    method: 'POST',
    headers: headersWithClient(clientId),
    body: JSON.stringify({tasks: localTasks, occurrences: localOccurrences}),
  });
  if (!res.ok) {
    throw new Error('Görevler sunucuyla eşitlenemedi.');
  }
  return (await res.json()) as {
    tasks: ReminderTask[];
    occurrences: TaskOccurrence[];
  };
}

export async function createTaskOnServer(
  clientId: string,
  task: ReminderTask,
  initialOccurrenceId?: string,
): Promise<{task: ReminderTask; occurrence: TaskOccurrence | null}> {
  const res = await fetch('/api/tasks', {
    method: 'POST',
    headers: headersWithClient(clientId),
    body: JSON.stringify({...task, initialOccurrenceId}),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || 'Görev sunucuya kaydedilemedi.');
  }
  return (await res.json()) as {task: ReminderTask; occurrence: TaskOccurrence | null};
}

export async function updateTaskOnServer(
  clientId: string,
  task: ReminderTask,
): Promise<{task: ReminderTask; occurrences: TaskOccurrence[]}> {
  const res = await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
    method: 'PUT',
    headers: headersWithClient(clientId),
    body: JSON.stringify(task),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {error?: string};
    throw new Error(err.error || 'Görev sunucuda güncellenemedi.');
  }
  return (await res.json()) as {task: ReminderTask; occurrences: TaskOccurrence[]};
}

export async function deleteTaskOnServer(clientId: string, taskId: string): Promise<void> {
  const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    headers: {'X-Client-Id': clientId},
  });
  if (!res.ok && res.status !== 404) {
    throw new Error('Görev sunucudan silinemedi.');
  }
}

export async function completeOccurrenceOnServer(
  clientId: string,
  occurrenceId: string,
): Promise<{occurrence: TaskOccurrence; task: ReminderTask | null}> {
  const res = await fetch(`/api/occurrences/${encodeURIComponent(occurrenceId)}/complete`, {
    method: 'POST',
    headers: headersWithClient(clientId),
  });
  if (!res.ok) {
    throw new Error('Günlük görev tamamlanamadı.');
  }
  return (await res.json()) as {occurrence: TaskOccurrence; task: ReminderTask | null};
}

export async function togglePauseOccurrenceOnServer(
  clientId: string,
  occurrenceId: string,
): Promise<{occurrence: TaskOccurrence}> {
  const res = await fetch(
    `/api/occurrences/${encodeURIComponent(occurrenceId)}/toggle-pause`,
    {
      method: 'POST',
      headers: headersWithClient(clientId),
    },
  );
  if (!res.ok) {
    throw new Error('Hatırlatma durumu güncellenemedi.');
  }
  return (await res.json()) as {occurrence: TaskOccurrence};
}

export async function fetchPushStatus(clientId: string): Promise<{
  summary: PushStatusSummary;
  recentDeliveries: DeliveryLogItem[];
}> {
  const res = await fetch('/api/push/status', {
    headers: {'X-Client-Id': clientId},
  });
  if (!res.ok) {
    throw new Error('Bildirim durumu alınamadı.');
  }
  return (await res.json()) as {
    summary: PushStatusSummary;
    recentDeliveries: DeliveryLogItem[];
  };
}
