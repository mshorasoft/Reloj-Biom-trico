import type { AttendanceRecord, DailySummaryRow, Employee, PunchMode, PunchType } from '../types';

export interface NextPunchResolution {
  type: PunchType;
  lastPunch: AttendanceRecord | null;
  elapsedHours: number | null;
  isOvernightOut: boolean; // True when closing a shift that started on a previous calendar day
  missedPreviousOut: boolean; // True when previous INGRESO expired (> maxShiftHours)
  note: string;
}

export interface EmployeeCurrentStatus {
  state: 'inside' | 'outside' | 'missed_out';
  lastPunch: AttendanceRecord | null;
  elapsedHours: number | null;
  isOvernightOpen: boolean;
}

export function formatDateKey(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getTodayKey(): string {
  return formatDateKey(new Date());
}

export function formatTime(isoOrDate: Date | string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return d.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatShortTime(isoOrDate: Date | string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return d.toLocaleTimeString('es-AR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDateShort(dateKey: string): string {
  const [y, m, d] = dateKey.split('-');
  if (!y || !m || !d) return dateKey;
  return `${d}/${m}/${y}`;
}

export function formatDateDayMonth(dateKey: string): string {
  const [, m, d] = dateKey.split('-');
  if (!m || !d) return dateKey;
  return `${d}/${m}`;
}

export function formatWeekday(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return '';
  const date = new Date(y, m - 1, d);
  const label = date.toLocaleDateString('es-AR', { weekday: 'long' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function formatClockDate(date: Date): string {
  const raw = date.toLocaleDateString('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatMinutesToDuration(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const mins = safe % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

export function formatElapsedHoursLabel(hours: number): string {
  const totalMins = Math.max(0, Math.round(hours * 60));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function calendarDayDiff(fromDateKey: string, toDateKey: string): number {
  const [fy, fm, fd] = fromDateKey.split('-').map(Number);
  const [ty, tm, td] = toDateKey.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.max(0, Math.round((toUtc - fromUtc) / 86400000));
}

/**
 * Finds the most recent punch globally across all days (supports overnight shifts).
 */
export function getLastPunchForEmployee(
  employeeId: string,
  records: AttendanceRecord[],
  beforeIso?: string
): AttendanceRecord | null {
  let latest: AttendanceRecord | null = null;
  for (const r of records) {
    if (r.employeeId !== employeeId) continue;
    if (beforeIso && r.timestamp >= beforeIso) continue;
    if (!latest || r.timestamp > latest.timestamp) {
      latest = r;
    }
  }
  return latest;
}

/**
 * Smart overnight-shift & missed-punch resolver:
 * - No prior punch or last punch was SALIDA -> INGRESO.
 * - Last punch was INGRESO and elapsed <= maxShiftHours -> SALIDA (even across midnight!).
 * - Last punch was INGRESO and elapsed > maxShiftHours -> assumes previous SALIDA was forgotten,
 *   registers INGRESO and flags note so HR can reconcile cleanly.
 */
export function resolveNextPunch(
  employeeId: string,
  records: AttendanceRecord[],
  mode: PunchMode,
  maxShiftHours = 16,
  now: Date = new Date()
): NextPunchResolution {
  const lastPunch = getLastPunchForEmployee(employeeId, records);
  const elapsedHours = lastPunch
    ? Math.max(0, (now.getTime() - new Date(lastPunch.timestamp).getTime()) / 3600000)
    : null;
  const todayKey = formatDateKey(now);

  if (mode === 'INGRESO') {
    const missedPreviousOut =
      Boolean(lastPunch) &&
      lastPunch?.type === 'INGRESO' &&
      elapsedHours !== null &&
      elapsedHours > maxShiftHours;
    return {
      type: 'INGRESO',
      lastPunch,
      elapsedHours,
      isOvernightOut: false,
      missedPreviousOut,
      note:
        missedPreviousOut && lastPunch
          ? `Salida anterior omitida (ingreso ${formatDateDayMonth(lastPunch.dateKey)} ${formatShortTime(lastPunch.timestamp)})`
          : '',
    };
  }

  if (mode === 'SALIDA') {
    const isOvernightOut =
      Boolean(lastPunch) &&
      lastPunch?.type === 'INGRESO' &&
      lastPunch.dateKey < todayKey &&
      elapsedHours !== null &&
      elapsedHours <= maxShiftHours;
    return {
      type: 'SALIDA',
      lastPunch,
      elapsedHours,
      isOvernightOut,
      missedPreviousOut: false,
      note:
        isOvernightOut && lastPunch
          ? `Salida turno noche (ingreso ${formatDateDayMonth(lastPunch.dateKey)} ${formatShortTime(lastPunch.timestamp)})`
          : !lastPunch || lastPunch.type === 'SALIDA'
          ? 'Salida sin ingreso previo registrado'
          : '',
    };
  }

  // AUTO mode
  if (!lastPunch || lastPunch.type === 'SALIDA') {
    return {
      type: 'INGRESO',
      lastPunch,
      elapsedHours,
      isOvernightOut: false,
      missedPreviousOut: false,
      note: '',
    };
  }

  // Last punch was INGRESO
  if (elapsedHours !== null && elapsedHours <= maxShiftHours) {
    const isOvernightOut = lastPunch.dateKey < todayKey;
    return {
      type: 'SALIDA',
      lastPunch,
      elapsedHours,
      isOvernightOut,
      missedPreviousOut: false,
      note: isOvernightOut
        ? `Salida turno noche (ingreso ${formatDateDayMonth(lastPunch.dateKey)} ${formatShortTime(lastPunch.timestamp)})`
        : '',
    };
  }

  // Exceeded max shift duration -> operator almost certainly forgot to clock out previously
  return {
    type: 'INGRESO',
    lastPunch,
    elapsedHours,
    isOvernightOut: false,
    missedPreviousOut: true,
    note: `Salida anterior omitida (ingreso ${formatDateDayMonth(lastPunch.dateKey)} ${formatShortTime(lastPunch.timestamp)}, hace ${Math.round(elapsedHours ?? 0)}h)`,
  };
}

export function getEmployeeCurrentStatus(
  employeeId: string,
  records: AttendanceRecord[],
  maxShiftHours = 16,
  now: Date = new Date()
): EmployeeCurrentStatus {
  const lastPunch = getLastPunchForEmployee(employeeId, records);
  if (!lastPunch || lastPunch.type === 'SALIDA') {
    return { state: 'outside', lastPunch, elapsedHours: null, isOvernightOpen: false };
  }
  const elapsedHours = Math.max(0, (now.getTime() - new Date(lastPunch.timestamp).getTime()) / 3600000);
  if (elapsedHours > maxShiftHours) {
    return { state: 'missed_out', lastPunch, elapsedHours, isOvernightOpen: false };
  }
  return {
    state: 'inside',
    lastPunch,
    elapsedHours,
    isOvernightOpen: lastPunch.dateKey < formatDateKey(now),
  };
}

/**
 * Pairs INGRESO -> SALIDA chronologically across midnight (night-shift aware).
 * Attributes each shift's worked duration and overnight exit to the shift's INGRESO dateKey.
 * If an INGRESO stays open beyond maxShiftHours without a SALIDA, marks it as 'Salida omitida'.
 */
export function buildDailySummaries(
  records: AttendanceRecord[],
  employees: Employee[],
  maxShiftHours = 16,
  now: Date = new Date()
): DailySummaryRow[] {
  const employeeMap = new Map<string, Employee>();
  for (const emp of employees) {
    employeeMap.set(emp.id, emp);
  }

  // Group all records by employee so cross-midnight shifts pair accurately
  const byEmployee = new Map<string, AttendanceRecord[]>();
  for (const rec of records) {
    const arr = byEmployee.get(rec.employeeId) ?? [];
    arr.push(rec);
    byEmployee.set(rec.employeeId, arr);
  }

  const rowMap = new Map<string, DailySummaryRow>();
  const ensureRow = (dateKey: string, rec: AttendanceRecord): DailySummaryRow => {
    const key = `${dateKey}__${rec.employeeId}`;
    const existing = rowMap.get(key);
    if (existing) return existing;
    const emp = employeeMap.get(rec.employeeId);
    const created: DailySummaryRow = {
      key,
      dateKey,
      employeeId: rec.employeeId,
      employeeCode: emp?.code ?? rec.employeeCode,
      employeeName: emp?.name ?? rec.employeeName,
      department: emp?.department ?? rec.department,
      firstIn: null,
      lastOut: null,
      lastOutDayOffset: 0,
      punchCount: 0,
      workedMinutes: 0,
      status: 'Jornada cerrada',
    };
    rowMap.set(key, created);
    return created;
  };

  const nowMs = now.getTime();
  const maxShiftMs = maxShiftHours * 3600000;

  for (const empRecords of byEmployee.values()) {
    empRecords.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    let openIn: AttendanceRecord | null = null;
    const openMissedSet = new Set<string>();
    const activeOpenSet = new Set<string>();
    const orphanOutSet = new Set<string>();

    const closeAsMissed = (rec: AttendanceRecord) => {
      openMissedSet.add(`${rec.dateKey}__${rec.employeeId}`);
    };

    for (const punch of empRecords) {
      const punchMs = new Date(punch.timestamp).getTime();

      if (punch.type === 'INGRESO') {
        if (openIn) {
          // Previous INGRESO had no SALIDA before this new INGRESO
          closeAsMissed(openIn);
        }
        const row = ensureRow(punch.dateKey, punch);
        if (!row.firstIn) row.firstIn = punch.timestamp;
        row.punchCount += 1;
        openIn = punch;
      } else {
        // SALIDA
        if (openIn) {
          const openMs = new Date(openIn.timestamp).getTime();
          const diffMs = punchMs - openMs;
          if (diffMs >= 0 && diffMs <= maxShiftMs) {
            // Pair cleanly with the shift start row (supports overnight shifts!)
            const startRow = ensureRow(openIn.dateKey, openIn);
            startRow.workedMinutes += Math.round(diffMs / 60000);
            startRow.lastOut = punch.timestamp;
            const offset = calendarDayDiff(openIn.dateKey, punch.dateKey);
            startRow.lastOutDayOffset = Math.max(startRow.lastOutDayOffset, offset);
            startRow.punchCount += 1;
            openIn = null;
          } else {
            // Open INGRESO was too old (> maxShiftHours); treat as missed exit + orphan out
            closeAsMissed(openIn);
            openIn = null;
            const row = ensureRow(punch.dateKey, punch);
            if (!row.lastOut || punch.timestamp > row.lastOut) {
              row.lastOut = punch.timestamp;
            }
            row.punchCount += 1;
            orphanOutSet.add(row.key);
          }
        } else {
          // SALIDA with no preceding INGRESO
          const row = ensureRow(punch.dateKey, punch);
          if (!row.lastOut || punch.timestamp > row.lastOut) {
            row.lastOut = punch.timestamp;
          }
          row.punchCount += 1;
          orphanOutSet.add(row.key);
        }
      }
    }

    if (openIn) {
      const openMs = new Date(openIn.timestamp).getTime();
      if (nowMs - openMs > maxShiftMs) {
        closeAsMissed(openIn);
      } else {
        activeOpenSet.add(`${openIn.dateKey}__${openIn.employeeId}`);
      }
    }

    for (const [key, row] of rowMap.entries()) {
      if (activeOpenSet.has(key)) {
        row.status = 'En turno';
      } else if (openMissedSet.has(key)) {
        row.status = 'Salida omitida';
      } else if (orphanOutSet.has(key) && !row.firstIn) {
        row.status = 'Incompleto';
      } else {
        row.status = 'Jornada cerrada';
      }
    }
  }

  const rows = Array.from(rowMap.values());
  rows.sort((a, b) => {
    const dateCmp = b.dateKey.localeCompare(a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    return a.employeeName.localeCompare(b.employeeName, 'es');
  });

  return rows;
}

export function getTodayMetrics(
  records: AttendanceRecord[],
  employees: Employee[],
  maxShiftHours = 16
) {
  const now = new Date();
  const today = formatDateKey(now);
  const todayRecords = records.filter((r) => r.dateKey === today);
  const ingresos = todayRecords.filter((r) => r.type === 'INGRESO').length;
  const salidas = todayRecords.filter((r) => r.type === 'SALIDA').length;

  let presentes = 0;
  let salidasOmitidas = 0;
  for (const emp of employees) {
    if (!emp.active) continue;
    const status = getEmployeeCurrentStatus(emp.id, records, maxShiftHours, now);
    if (status.state === 'inside') {
      presentes += 1;
    } else if (status.state === 'missed_out') {
      salidasOmitidas += 1;
    }
  }

  return {
    presentes,
    ingresos,
    salidas,
    salidasOmitidas,
    totalHoy: todayRecords.length,
  };
}
