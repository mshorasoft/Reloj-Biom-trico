import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type AttendanceRecord,
  type BackupPayload,
  type Employee,
} from '../types';

const DB_NAME = 'reloj-biometrico-db';
const DB_VERSION = 1;
const STORE_EMPLOYEES = 'employees';
const STORE_RECORDS = 'records';
const SETTINGS_KEY = 'reloj-biometrico-settings-v1';
const FALLBACK_EMPLOYEES_KEY = 'reloj-biometrico-employees-v1';
const FALLBACK_RECORDS_KEY = 'reloj-biometrico-records-v1';

let dbPromise: Promise<IDBDatabase> | null = null;

function isIndexedDBAvailable(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_EMPLOYEES)) {
        db.createObjectStore(STORE_EMPLOYEES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
        store.createIndex('dateKey', 'dateKey', { unique: false });
        store.createIndex('employeeId', 'employeeId', { unique: false });
        store.createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('No se pudo abrir IndexedDB'));
  });
  return dbPromise;
}

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      matchThreshold: clampNumber(parsed.matchThreshold, 0.32, 0.62, DEFAULT_SETTINGS.matchThreshold),
      confirmFrames: clampNumber(parsed.confirmFrames, 1, 6, DEFAULT_SETTINGS.confirmFrames),
      cooldownSeconds: clampNumber(parsed.cooldownSeconds, 5, 600, DEFAULT_SETTINGS.cooldownSeconds),
      maxShiftHours: clampNumber(parsed.maxShiftHours, 6, 24, DEFAULT_SETTINGS.maxShiftHours),
      minBrightness: clampNumber(parsed.minBrightness, 15, 110, DEFAULT_SETTINGS.minBrightness),
      minSharpness: clampNumber(parsed.minSharpness, 5, 80, DEFAULT_SETTINGS.minSharpness),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Storage full or unavailable
  }
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || Number.isNaN(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export async function loadEmployees(): Promise<Employee[]> {
  if (!isIndexedDBAvailable()) {
    return readLocalFallback<Employee[]>(FALLBACK_EMPLOYEES_KEY, []);
  }
  try {
    const db = await openDatabase();
    return await new Promise<Employee[]>((resolve, reject) => {
      const tx = db.transaction(STORE_EMPLOYEES, 'readonly');
      const req = tx.objectStore(STORE_EMPLOYEES).getAll();
      req.onsuccess = () => {
        const list = (req.result as Employee[]).sort((a, b) =>
          a.name.localeCompare(b.name, 'es')
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return readLocalFallback<Employee[]>(FALLBACK_EMPLOYEES_KEY, []);
  }
}

export async function saveEmployee(employee: Employee): Promise<void> {
  if (!isIndexedDBAvailable()) {
    const current = readLocalFallback<Employee[]>(FALLBACK_EMPLOYEES_KEY, []);
    const next = [...current.filter((e) => e.id !== employee.id), employee];
    writeLocalFallback(FALLBACK_EMPLOYEES_KEY, next);
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_EMPLOYEES, 'readwrite');
    tx.objectStore(STORE_EMPLOYEES).put(employee);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteEmployee(id: string): Promise<void> {
  if (!isIndexedDBAvailable()) {
    const current = readLocalFallback<Employee[]>(FALLBACK_EMPLOYEES_KEY, []);
    writeLocalFallback(
      FALLBACK_EMPLOYEES_KEY,
      current.filter((e) => e.id !== id)
    );
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_EMPLOYEES, 'readwrite');
    tx.objectStore(STORE_EMPLOYEES).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadRecords(): Promise<AttendanceRecord[]> {
  if (!isIndexedDBAvailable()) {
    return readLocalFallback<AttendanceRecord[]>(FALLBACK_RECORDS_KEY, []);
  }
  try {
    const db = await openDatabase();
    return await new Promise<AttendanceRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_RECORDS, 'readonly');
      const req = tx.objectStore(STORE_RECORDS).getAll();
      req.onsuccess = () => {
        const list = (req.result as AttendanceRecord[]).sort((a, b) =>
          b.timestamp.localeCompare(a.timestamp)
        );
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return readLocalFallback<AttendanceRecord[]>(FALLBACK_RECORDS_KEY, []);
  }
}

export async function saveRecord(record: AttendanceRecord): Promise<void> {
  if (!isIndexedDBAvailable()) {
    const current = readLocalFallback<AttendanceRecord[]>(FALLBACK_RECORDS_KEY, []);
    const next = [record, ...current.filter((r) => r.id !== record.id)];
    writeLocalFallback(FALLBACK_RECORDS_KEY, next);
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteRecord(id: string): Promise<void> {
  if (!isIndexedDBAvailable()) {
    const current = readLocalFallback<AttendanceRecord[]>(FALLBACK_RECORDS_KEY, []);
    writeLocalFallback(
      FALLBACK_RECORDS_KEY,
      current.filter((r) => r.id !== id)
    );
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllRecords(): Promise<void> {
  if (!isIndexedDBAvailable()) {
    writeLocalFallback(FALLBACK_RECORDS_KEY, []);
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function replaceAllData(employees: Employee[], records: AttendanceRecord[]): Promise<void> {
  if (!isIndexedDBAvailable()) {
    writeLocalFallback(FALLBACK_EMPLOYEES_KEY, employees);
    writeLocalFallback(FALLBACK_RECORDS_KEY, records);
    return;
  }
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_EMPLOYEES, STORE_RECORDS], 'readwrite');
    const empStore = tx.objectStore(STORE_EMPLOYEES);
    const recStore = tx.objectStore(STORE_RECORDS);
    empStore.clear();
    recStore.clear();
    for (const emp of employees) empStore.put(emp);
    for (const rec of records) recStore.put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function exportBackupJson(
  employees: Employee[],
  records: AttendanceRecord[],
  settings: AppSettings
): void {
  const payload: BackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    companyName: settings.companyName,
    employees,
    records,
    settings,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `respaldo-reloj-biometrico-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function parseBackupJsonFile(file: File): Promise<BackupPayload> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Partial<BackupPayload>;
  if (
    !parsed ||
    !Array.isArray(parsed.employees) ||
    !Array.isArray(parsed.records)
  ) {
    throw new Error('El archivo no tiene el formato de respaldo válido.');
  }

  const validEmployees: Employee[] = parsed.employees
    .filter(
      (e): e is Employee =>
        Boolean(e) &&
        typeof e.id === 'string' &&
        typeof e.name === 'string' &&
        Array.isArray(e.descriptors)
    )
    .map((e) => ({
      id: e.id,
      code: typeof e.code === 'string' ? e.code : '',
      name: e.name.trim(),
      department: typeof e.department === 'string' ? e.department : '',
      descriptors: e.descriptors.filter(
        (d): d is number[] => Array.isArray(d) && d.length === 128 && d.every((n) => typeof n === 'number')
      ),
      photo: typeof e.photo === 'string' && e.photo.startsWith('data:image/') ? e.photo : '',
      active: typeof e.active === 'boolean' ? e.active : true,
      createdAt: typeof e.createdAt === 'string' ? e.createdAt : new Date().toISOString(),
      updatedAt: typeof e.updatedAt === 'string' ? e.updatedAt : new Date().toISOString(),
    }));

  const validRecords: AttendanceRecord[] = parsed.records
    .filter(
      (r): r is AttendanceRecord =>
        Boolean(r) &&
        typeof r.id === 'string' &&
        typeof r.employeeId === 'string' &&
        (r.type === 'INGRESO' || r.type === 'SALIDA') &&
        typeof r.timestamp === 'string'
    )
    .map((r) => ({
      ...r,
      employeeCode: typeof r.employeeCode === 'string' ? r.employeeCode : '',
      employeeName: typeof r.employeeName === 'string' ? r.employeeName : 'Desconocido',
      department: typeof r.department === 'string' ? r.department : '',
      dateKey: typeof r.dateKey === 'string' ? r.dateKey : r.timestamp.slice(0, 10),
      method: r.method === 'MANUAL' ? 'MANUAL' : 'BIOMETRICO',
      confidence: typeof r.confidence === 'number' ? r.confidence : null,
      distance: typeof r.distance === 'number' ? r.distance : null,
      note: typeof r.note === 'string' ? r.note : '',
    }));

  return {
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    companyName: typeof parsed.companyName === 'string' ? parsed.companyName : 'Mi Empresa',
    employees: validEmployees,
    records: validRecords,
    settings: parsed.settings,
  };
}

function readLocalFallback<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalFallback(key: string, data: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}
