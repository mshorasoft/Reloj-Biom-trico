import * as XLSX from 'xlsx';
import type { AttendanceRecord, Employee } from '../types';
import {
  buildDailySummaries,
  formatDateShort,
  formatMinutesToDuration,
  formatTime,
  formatWeekday,
} from './attendance';

export interface LinkedExcelHandle {
  name: string;
  handle: FileSystemFileHandle;
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: Array<{
    description: string;
    accept: Record<string, string[]>;
  }>;
}

type WindowWithPicker = Window & {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
};

export function isExcelAutoSyncSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const hasPicker = typeof (window as WindowWithPicker).showSaveFilePicker === 'function';
  if (!hasPicker) return false;
  // Inside cross-origin iframes browsers often block showSaveFilePicker with SecurityError
  return true;
}

function fitColumnWidths(rows: Array<Record<string, unknown>>, headers: string[]) {
  return headers.map((header) => {
    let maxLen = header.length;
    for (const row of rows) {
      const value = row[header];
      const str = value === null || value === undefined ? '' : String(value);
      if (str.length > maxLen) maxLen = str.length;
    }
    return { wch: Math.min(42, Math.max(11, maxLen + 3)) };
  });
}

export function buildAttendanceWorkbook(
  records: AttendanceRecord[],
  employees: Employee[],
  companyName: string,
  maxShiftHours = 16
): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  wb.Props = {
    Title: `Asistencia — ${companyName}`,
    Subject: 'Control horario biométrico facial',
    Author: companyName,
    CreatedDate: new Date(),
  };

  // Sheet 1: Registros detallados
  const sortedRecords = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const detailHeaders = [
    'Fecha',
    'Día',
    'Hora',
    'Legajo / DNI',
    'Nombre Completo',
    'Área / Cargo',
    'Tipo',
    'Modalidad',
    'Precisión (%)',
    'Notas',
  ];

  const detailRows = sortedRecords.map((r) => ({
    Fecha: formatDateShort(r.dateKey),
    Día: formatWeekday(r.dateKey),
    Hora: formatTime(r.timestamp),
    'Legajo / DNI': r.employeeCode || '-',
    'Nombre Completo': r.employeeName,
    'Área / Cargo': r.department || '-',
    Tipo: r.type,
    Modalidad: r.method === 'MANUAL' ? 'Manual' : 'Biométrico',
    'Precisión (%)': r.confidence !== null ? r.confidence : '',
    Notas: r.note || '',
  }));

  const wsDetail = XLSX.utils.json_to_sheet(
    detailRows.length > 0
      ? detailRows
      : [Object.fromEntries(detailHeaders.map((h) => [h, '']))],
    { header: detailHeaders }
  );
  wsDetail['!cols'] = fitColumnWidths(detailRows, detailHeaders);
  wsDetail['!autofilter'] = { ref: `A1:J${Math.max(1, detailRows.length + 1)}` };
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Registros');

  // Sheet 2: Resumen diario por empleado (con soporte turnos noche)
  const summaries = buildDailySummaries(records, employees, maxShiftHours);
  const summaryHeaders = [
    'Fecha',
    'Legajo / DNI',
    'Nombre Completo',
    'Área / Cargo',
    'Primer Ingreso',
    'Última Salida',
    'Marcaciones',
    'Horas (HH:MM)',
    'Horas (Decimal)',
    'Estado',
  ];

  const summaryRows = summaries.map((s) => ({
    Fecha: formatDateShort(s.dateKey),
    'Legajo / DNI': s.employeeCode || '-',
    'Nombre Completo': s.employeeName,
    'Área / Cargo': s.department || '-',
    'Primer Ingreso': s.firstIn ? formatTime(s.firstIn) : '-',
    'Última Salida': s.lastOut
      ? `${formatTime(s.lastOut)}${s.lastOutDayOffset > 0 ? ` (+${s.lastOutDayOffset}d)` : ''}`
      : '-',
    Marcaciones: s.punchCount,
    'Horas (HH:MM)': formatMinutesToDuration(s.workedMinutes),
    'Horas (Decimal)': Number((s.workedMinutes / 60).toFixed(2)),
    Estado: s.status,
  }));

  const wsSummary = XLSX.utils.json_to_sheet(
    summaryRows.length > 0
      ? summaryRows
      : [Object.fromEntries(summaryHeaders.map((h) => [h, '']))],
    { header: summaryHeaders }
  );
  wsSummary['!cols'] = fitColumnWidths(summaryRows, summaryHeaders);
  wsSummary['!autofilter'] = { ref: `A1:J${Math.max(1, summaryRows.length + 1)}` };
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen Diario');

  // Sheet 3: Personal registrado
  const empHeaders = [
    'Legajo / DNI',
    'Nombre Completo',
    'Área / Cargo',
    'Muestras Biométricas',
    'Estado',
    'Fecha de Alta',
  ];
  const empRows = [...employees]
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map((e) => ({
      'Legajo / DNI': e.code || '-',
      'Nombre Completo': e.name,
      'Área / Cargo': e.department || '-',
      'Muestras Biométricas': e.descriptors.length,
      Estado: e.active ? 'Activo' : 'Inactivo',
      'Fecha de Alta': formatDateShort(e.createdAt.slice(0, 10)),
    }));

  const wsEmp = XLSX.utils.json_to_sheet(
    empRows.length > 0 ? empRows : [Object.fromEntries(empHeaders.map((h) => [h, '']))],
    { header: empHeaders }
  );
  wsEmp['!cols'] = fitColumnWidths(empRows, empHeaders);
  XLSX.utils.book_append_sheet(wb, wsEmp, 'Personal');

  return wb;
}

export function buildExcelFilename(companyName: string, prefix = 'Asistencia'): string {
  const safeCompany = companyName
    .trim()
    .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ\s_-]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 28);
  const dateStamp = new Date().toISOString().slice(0, 10);
  return `${prefix}_${safeCompany || 'Personal'}_${dateStamp}.xlsx`;
}

export function downloadExcelWorkbook(
  records: AttendanceRecord[],
  employees: Employee[],
  companyName: string,
  filename?: string,
  maxShiftHours = 16
): string {
  const wb = buildAttendanceWorkbook(records, employees, companyName, maxShiftHours);
  const targetName = filename ?? buildExcelFilename(companyName);
  XLSX.writeFile(wb, targetName, { bookType: 'xlsx' });
  return targetName;
}

export function downloadCsvRecords(
  records: AttendanceRecord[],
  companyName: string
): string {
  const headers = [
    'Fecha',
    'Hora',
    'Legajo / DNI',
    'Nombre Completo',
    'Área / Cargo',
    'Tipo',
    'Modalidad',
    'Precisión (%)',
    'Notas',
  ];
  const sorted = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const lines = [headers.join(';')];
  for (const r of sorted) {
    const values = [
      formatDateShort(r.dateKey),
      formatTime(r.timestamp),
      r.employeeCode || '-',
      r.employeeName,
      r.department || '-',
      r.type,
      r.method === 'MANUAL' ? 'Manual' : 'Biométrico',
      r.confidence !== null ? String(r.confidence) : '',
      r.note || '',
    ].map((val) => `"${String(val).replace(/"/g, '""')}"`);
    lines.push(values.join(';'));
  }

  // UTF-8 BOM ensures Excel opens Spanish characters cleanly
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const targetName = buildExcelFilename(companyName).replace(/\.xlsx$/, '.csv');
  const a = document.createElement('a');
  a.href = url;
  a.download = targetName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return targetName;
}

export async function pickLinkedExcelFile(
  companyName: string
): Promise<LinkedExcelHandle> {
  const picker = (window as WindowWithPicker).showSaveFilePicker;
  if (!picker) {
    throw new Error(
      'Este navegador no admite guardado automático directo en archivo. Usá Chrome o Edge en PC, o descargá la planilla manualmente.'
    );
  }
  const handle = await picker({
    suggestedName: buildExcelFilename(companyName),
    types: [
      {
        description: 'Planilla de Microsoft Excel (.xlsx)',
        accept: {
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
        },
      },
    ],
  });
  return { name: handle.name, handle };
}

export async function writeWorkbookToLinkedFile(
  handle: FileSystemFileHandle,
  records: AttendanceRecord[],
  employees: Employee[],
  companyName: string,
  maxShiftHours = 16
): Promise<void> {
  const wb = buildAttendanceWorkbook(records, employees, companyName, maxShiftHours);
  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const writable = await handle.createWritable();
  await writable.write(buffer);
  await writable.close();
}
