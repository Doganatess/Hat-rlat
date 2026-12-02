import type {ReminderTask, TaskOccurrence} from '../types';
import {migrateLegacyTask} from './recurrence';

const DB_NAME = 'hatirlat-db';
const DB_VERSION = 2;
const TASKS_STORE = 'tasks';
const OCCURRENCES_STORE = 'occurrences';
const META_STORE = 'meta';
const CLIENT_ID_KEY = 'clientId';

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TASKS_STORE)) {
        const taskStore = db.createObjectStore(TASKS_STORE, {keyPath: 'id'});
        taskStore.createIndex('updatedAt', 'updatedAt', {unique: false});
      }
      if (!db.objectStoreNames.contains(OCCURRENCES_STORE)) {
        const occStore = db.createObjectStore(OCCURRENCES_STORE, {keyPath: 'id'});
        occStore.createIndex('taskId', 'taskId', {unique: false});
        occStore.createIndex('occurrenceDate', 'occurrenceDate', {unique: false});
        occStore.createIndex('status', 'status', {unique: false});
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, {keyPath: 'key'});
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('IndexedDB açılamadı.'));
    };
  });

  return dbPromise;
}

export async function getOrCreateClientId(): Promise<string> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readwrite');
    const store = tx.objectStore(META_STORE);
    const getReq = store.get(CLIENT_ID_KEY);

    getReq.onsuccess = () => {
      const existing = getReq.result as {key: string; value: string} | undefined;
      if (existing?.value) {
        resolve(existing.value);
        return;
      }
      const created = generateUuid();
      store.put({key: CLIENT_ID_KEY, value: created});
      tx.oncomplete = () => resolve(created);
      tx.onerror = () => reject(tx.error ?? new Error('İstemci kimliği kaydedilemedi.'));
    };

    getReq.onerror = () => reject(getReq.error ?? new Error('İstemci kimliği okunamadı.'));
  });
}

export async function getAllStateFromIDB(clientId: string): Promise<{
  tasks: ReminderTask[];
  occurrences: TaskOccurrence[];
}> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TASKS_STORE, OCCURRENCES_STORE], 'readwrite');
    const taskStore = tx.objectStore(TASKS_STORE);
    const occStore = tx.objectStore(OCCURRENCES_STORE);

    const tasksReq = taskStore.getAll();
    const occsReq = occStore.getAll();

    let rawTasks: Array<Record<string, unknown>> = [];
    let rawOccs: TaskOccurrence[] = [];

    tasksReq.onsuccess = () => {
      rawTasks = (tasksReq.result as Array<Record<string, unknown>>) || [];
    };
    occsReq.onsuccess = () => {
      rawOccs = (occsReq.result as TaskOccurrence[]) || [];
    };

    tx.oncomplete = () => {
      const tasks: ReminderTask[] = [];
      const occByTaskDate = new Set(
        rawOccs.map((o) => `${o.taskId}:${o.occurrenceDate}`),
      );
      const occurrences: TaskOccurrence[] = [...rawOccs];

      let migratedAny = false;
      for (const raw of rawTasks) {
        const wasLegacy = typeof raw.recurrenceType !== 'string';
        const {task, occurrence} = migrateLegacyTask(raw, clientId);
        tasks.push(task);
        if (wasLegacy) {
          migratedAny = true;
          if (
            occurrence &&
            !occByTaskDate.has(`${occurrence.taskId}:${occurrence.occurrenceDate}`)
          ) {
            occByTaskDate.add(`${occurrence.taskId}:${occurrence.occurrenceDate}`);
            occurrences.push(occurrence);
          }
        }
      }

      if (migratedAny) {
        const writeTx = db.transaction([TASKS_STORE, OCCURRENCES_STORE], 'readwrite');
        const wTasks = writeTx.objectStore(TASKS_STORE);
        const wOccs = writeTx.objectStore(OCCURRENCES_STORE);
        for (const t of tasks) wTasks.put(t);
        for (const o of occurrences) wOccs.put(o);
      }

      tasks.sort((a, b) => b.createdAt - a.createdAt);
      occurrences.sort((a, b) => b.scheduledAt - a.scheduledAt);
      resolve({tasks, occurrences});
    };

    tx.onerror = () =>
      reject(tx.error ?? new Error('Veriler IndexedDB üzerinden okunamadı.'));
  });
}

export async function saveTaskToIDB(task: ReminderTask): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TASKS_STORE, 'readwrite');
    tx.objectStore(TASKS_STORE).put(task);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Görev IndexedDB içerisine kaydedilemedi.'));
  });
}

export async function saveOccurrenceToIDB(occurrence: TaskOccurrence): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OCCURRENCES_STORE, 'readwrite');
    tx.objectStore(OCCURRENCES_STORE).put(occurrence);
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(tx.error ?? new Error('Gerçekleşme IndexedDB içerisine kaydedilemedi.'));
  });
}

export async function replaceAllStateInIDB(
  tasks: ReminderTask[],
  occurrences: TaskOccurrence[],
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TASKS_STORE, OCCURRENCES_STORE], 'readwrite');
    const taskStore = tx.objectStore(TASKS_STORE);
    const occStore = tx.objectStore(OCCURRENCES_STORE);

    taskStore.clear();
    for (const task of tasks) {
      taskStore.put(task);
    }

    occStore.clear();
    for (const occ of occurrences) {
      occStore.put(occ);
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Yerel veriler güncellenemedi.'));
  });
}

export async function deleteTaskFromIDB(taskId: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TASKS_STORE, OCCURRENCES_STORE], 'readwrite');
    tx.objectStore(TASKS_STORE).delete(taskId);
    const occStore = tx.objectStore(OCCURRENCES_STORE);
    const req = occStore.getAll();
    req.onsuccess = () => {
      const all = (req.result as TaskOccurrence[]) || [];
      for (const occ of all) {
        if (occ.taskId === taskId) {
          occStore.delete(occ.id);
        }
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Görev IndexedDB üzerinden silinemedi.'));
  });
}

export function createTaskId(): string {
  return generateUuid();
}
