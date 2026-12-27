import type { AttendanceRecord, Employee } from '../types';
import {
  buildDailySummaries,
  formatDateShort,
  formatMinutesToDuration,
  formatTime,
  formatWeekday,
} from './attendance';

export const SHEETS_TAB_RECORDS = 'Registros';
export const SHEETS_TAB_SUMMARY = 'Resumen Diario';
export const SHEETS_TAB_EMPLOYEES = 'Personal';

export class GoogleAuthExpiredError extends Error {
  constructor(message = 'Tu sesión de Google expiró. Volvé a conectar tu cuenta para seguir sincronizando.') {
    super(message);
    this.name = 'GoogleAuthExpiredError';
  }
}

export interface DriveSpreadsheetItem {
  id: string;
  name: string;
  modifiedTime?: string;
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  sheetTitles: string[];
  sheetIdsByTitle: Record<string, number>;
}

async function googleFetch(url: string, accessToken: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  if (res.status === 401) {
    throw new GoogleAuthExpiredError();
  }
  return res;
}

export function getSpreadsheetEditUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
}

export function getSpreadsheetXlsxDownloadUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/export?format=xlsx`;
}

/**
 * Lists Google Sheets files created/authorized by this app via drive.file scope.
 */
export async function listAppSpreadsheets(accessToken: string): Promise<DriveSpreadsheetItem[]> {
  const query = encodeURIComponent(
    "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false"
  );
  const fields = encodeURIComponent('files(id,name,modifiedTime)');
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&orderBy=modifiedTime%20desc&pageSize=25`;
  const res = await googleFetch(url, accessToken);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`No se pudieron listar las planillas de Drive (${res.status}). ${errText.slice(0, 140)}`);
  }
  const data = (await res.json()) as { files?: DriveSpreadsheetItem[] };
  return data.files ?? [];
}

/**
 * Reads spreadsheet metadata to discover real tab names/IDs before mutating ranges.
 */
export async function getSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string
): Promise<SpreadsheetMetadata> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}?fields=spreadsheetId,properties.title,sheets(properties(sheetId,title))`;
  const res = await googleFetch(url, accessToken);
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error('No se encontró la planilla vinculada en Google Drive (puede haber sido eliminada).');
    }
    throw new Error(`No se pudo consultar la planilla en Google Sheets (${res.status}).`);
  }
  const json = (await res.json()) as {
    spreadsheetId: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };
  const sheetTitles: string[] = [];
  const sheetIdsByTitle: Record<string, number> = {};
  for (const s of json.sheets ?? []) {
    const t = s.properties?.title;
    const id = s.properties?.sheetId;
    if (typeof t === 'string') {
      sheetTitles.push(t);
      if (typeof id === 'number') sheetIdsByTitle[t] = id;
    }
  }
  return {
    spreadsheetId: json.spreadsheetId,
    title: json.properties?.title ?? 'Asistencia',
    sheetTitles,
    sheetIdsByTitle,
  };
}

/**
 * Creates a brand-new formatted attendance spreadsheet in the user's Google Drive
 * with the 3 tabs: Registros, Resumen Diario, and Personal.
 */
export async function createAttendanceSpreadsheet(
  accessToken: string,
  companyName: string
): Promise<SpreadsheetMetadata> {
  const cleanName = companyName.trim() || 'Personal';
  const title = `Asistencia Reloj Biométrico — ${cleanName}`;

  const body = {
    properties: {
      title,
      locale: 'es_AR',
    },
    sheets: [
      {
        properties: {
          title: SHEETS_TAB_RECORDS,
          index: 0,
          gridProperties: { frozenRowCount: 1, rowCount: 2000, columnCount: 12 },
        },
      },
      {
        properties: {
          title: SHEETS_TAB_SUMMARY,
          index: 1,
          gridProperties: { frozenRowCount: 1, rowCount: 1000, columnCount: 12 },
        },
      },
      {
        properties: {
          title: SHEETS_TAB_EMPLOYEES,
          index: 2,
          gridProperties: { frozenRowCount: 1, rowCount: 500, columnCount: 8 },
        },
      },
    ],
  };

  const res = await googleFetch('https://sheets.googleapis.com/v4/spreadsheets', accessToken, {
    method: 'POST',
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`No se pudo crear la planilla en Google Sheets (${res.status}). ${errText.slice(0, 140)}`);
  }

  const created = (await res.json()) as {
    spreadsheetId: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  };

  const sheetTitles: string[] = [];
  const sheetIdsByTitle: Record<string, number> = {};
  const formatRequests: unknown[] = [];

  for (const s of created.sheets ?? []) {
    const t = s.properties?.title;
    const sheetId = s.properties?.sheetId;
    if (typeof t === 'string') sheetTitles.push(t);
    if (typeof sheetId === 'number') {
      if (t) sheetIdsByTitle[t] = sheetId;
      // Style header row cleanly (dark slate background + bold white text)
      formatRequests.push({
        repeatCell: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 10 },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.059, green: 0.09, blue: 0.165 },
              textFormat: {
                bold: true,
                foregroundColor: { red: 1, green: 1, blue: 1 },
                fontSize: 10,
              },
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)',
        },
      });
      formatRequests.push({
        setBasicFilter: {
          filter: {
            range: { sheetId, startRowIndex: 0, endRowIndex: 1000, startColumnIndex: 0, endColumnIndex: t === SHEETS_TAB_EMPLOYEES ? 6 : 10 },
          },
        },
      });
    }
  }

  if (formatRequests.length > 0) {
    await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ requests: formatRequests }),
      }
    ).catch(() => {});
  }

  return {
    spreadsheetId: created.spreadsheetId,
    title: created.properties?.title ?? title,
    sheetTitles,
    sheetIdsByTitle,
  };
}

function quoteSheetName(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

async function ensureRequiredTabs(
  accessToken: string,
  meta: SpreadsheetMetadata
): Promise<SpreadsheetMetadata> {
  const required = [SHEETS_TAB_RECORDS, SHEETS_TAB_SUMMARY, SHEETS_TAB_EMPLOYEES];
  const missing = required.filter((tab) => !meta.sheetTitles.includes(tab));
  if (missing.length === 0) return meta;

  const requests = missing.map((title) => ({
    addSheet: {
      properties: {
        title,
        gridProperties: { frozenRowCount: 1 },
      },
    },
  }));

  const res = await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ requests }),
    }
  );
  if (!res.ok) {
    throw new Error('No se pudieron crear las pestañas requeridas en la planilla de Google Sheets.');
  }
  return getSpreadsheetMetadata(accessToken, meta.spreadsheetId);
}

/**
 * Replaces the 3 attendance tabs with the latest live records, overnight-aware daily summaries,
 * and enrolled staff directory. Always reads real sheet metadata first (never assumes "Sheet1").
 */
export async function syncAttendanceToGoogleSheet(
  accessToken: string,
  spreadsheetId: string,
  records: AttendanceRecord[],
  employees: Employee[],
  maxShiftHours = 16
): Promise<{ syncedAt: string; title: string }> {
  const metaRaw = await getSpreadsheetMetadata(accessToken, spreadsheetId);
  const meta = await ensureRequiredTabs(accessToken, metaRaw);

  const sortedRecords = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const detailValues: Array<Array<string | number>> = [
    [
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
    ],
    ...sortedRecords.map((r) => [
      formatDateShort(r.dateKey),
      formatWeekday(r.dateKey),
      formatTime(r.timestamp),
      r.employeeCode || '-',
      r.employeeName,
      r.department || '-',
      r.type,
      r.method === 'MANUAL' ? 'Manual' : 'Biométrico',
      r.confidence !== null ? r.confidence : '',
      r.note || '',
    ]),
  ];

  const summaries = buildDailySummaries(records, employees, maxShiftHours);
  const summaryValues: Array<Array<string | number>> = [
    [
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
    ],
    ...summaries.map((s) => [
      formatDateShort(s.dateKey),
      s.employeeCode || '-',
      s.employeeName,
      s.department || '-',
      s.firstIn ? formatTime(s.firstIn) : '-',
      s.lastOut
        ? `${formatTime(s.lastOut)}${s.lastOutDayOffset > 0 ? ` (+${s.lastOutDayOffset}d)` : ''}`
        : '-',
      s.punchCount,
      formatMinutesToDuration(s.workedMinutes),
      Number((s.workedMinutes / 60).toFixed(2)),
      s.status,
    ]),
  ];

  const empValues: Array<Array<string | number>> = [
    [
      'Legajo / DNI',
      'Nombre Completo',
      'Área / Cargo',
      'Muestras Biométricas',
      'Estado',
      'Fecha de Alta',
    ],
    ...[...employees]
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((e) => [
        e.code || '-',
        e.name,
        e.department || '-',
        e.descriptors.length,
        e.active ? 'Activo' : 'Inactivo',
        formatDateShort(e.createdAt.slice(0, 10)),
      ]),
  ];

  // Clear old rows cleanly before writing latest snapshot so deletions are reflected too
  const clearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values:batchClear`;
  const clearRes = await googleFetch(clearUrl, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      ranges: [
        `${quoteSheetName(SHEETS_TAB_RECORDS)}!A:J`,
        `${quoteSheetName(SHEETS_TAB_SUMMARY)}!A:J`,
        `${quoteSheetName(SHEETS_TAB_EMPLOYEES)}!A:F`,
      ],
    }),
  });
  if (!clearRes.ok) {
    throw new Error(`Error al preparar actualización de Google Sheets (${clearRes.status}).`);
  }

  const updateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values:batchUpdate`;
  const updateRes = await googleFetch(updateUrl, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'USER_ENTERED',
      data: [
        { range: `${quoteSheetName(SHEETS_TAB_RECORDS)}!A1`, values: detailValues },
        { range: `${quoteSheetName(SHEETS_TAB_SUMMARY)}!A1`, values: summaryValues },
        { range: `${quoteSheetName(SHEETS_TAB_EMPLOYEES)}!A1`, values: empValues },
      ],
    }),
  });

  if (!updateRes.ok) {
    const errText = await updateRes.text().catch(() => '');
    throw new Error(`No se pudieron escribir los datos en Google Sheets (${updateRes.status}). ${errText.slice(0, 140)}`);
  }

  return { syncedAt: new Date().toISOString(), title: meta.title };
}
