import { useMemo, useState, type ReactNode } from 'react';
import {
  Download,
  FileSpreadsheet,
  Link2,
  Plus,
  Search,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import type { AttendanceRecord, Employee, PunchType } from '../types';
import {
  buildDailySummaries,
  formatDateKey,
  formatDateShort,
  formatMinutesToDuration,
  formatTime,
  getTodayKey,
} from '../lib/attendance';
import { isExcelAutoSyncSupported } from '../lib/excel';
import { ConfirmDialog } from './ConfirmDialog';

interface RegistrosViewProps {
  employees: Employee[];
  records: AttendanceRecord[];
  maxShiftHours: number;
  linkedExcelName: string | null;
  lastExcelSyncAt: string | null;
  googleDriveSection?: ReactNode;
  onExportExcel: (recordsToExport?: AttendanceRecord[]) => void;
  onExportCsv: (recordsToExport?: AttendanceRecord[]) => void;
  onLinkExcelFile: () => Promise<void>;
  onUnlinkExcelFile: () => void;
  onSyncNow: () => Promise<void>;
  onAddManualRecord: (record: AttendanceRecord) => Promise<void>;
  onDeleteRecord: (id: string) => Promise<void>;
}

type DatePreset = 'today' | '7d' | 'month' | 'all' | 'custom';

export function RegistrosView({
  employees,
  records,
  maxShiftHours,
  linkedExcelName,
  lastExcelSyncAt,
  googleDriveSection,
  onExportExcel,
  onExportCsv,
  onLinkExcelFile,
  onUnlinkExcelFile,
  onSyncNow,
  onAddManualRecord,
  onDeleteRecord,
}: RegistrosViewProps) {
  const [subView, setSubView] = useState<'detail' | 'summary'>('detail');
  const [preset, setPreset] = useState<DatePreset>('all');
  const [startDate, setStartDate] = useState(getTodayKey());
  const [endDate, setEndDate] = useState(getTodayKey());
  const [typeFilter, setTypeFilter] = useState<'ALL' | PunchType>('ALL');
  const [query, setQuery] = useState('');

  const [pendingDelete, setPendingDelete] = useState<AttendanceRecord | null>(null);
  const [manualOpen, setManualOpen] = useState(false);

  // Manual form state
  const [manualEmpId, setManualEmpId] = useState('');
  const [manualType, setManualType] = useState<PunchType>('INGRESO');
  const [manualDate, setManualDate] = useState(getTodayKey());
  const [manualTime, setManualTime] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [manualNote, setManualNote] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const autoSyncSupported = isExcelAutoSyncSupported();

  const dateBounds = useMemo(() => {
    const today = new Date();
    if (preset === 'today') {
      const k = formatDateKey(today);
      return { from: k, to: k };
    }
    if (preset === '7d') {
      const d = new Date(today);
      d.setDate(d.getDate() - 6);
      return { from: formatDateKey(d), to: formatDateKey(today) };
    }
    if (preset === 'month') {
      const first = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: formatDateKey(first), to: formatDateKey(today) };
    }
    if (preset === 'custom') {
      return { from: startDate, to: endDate };
    }
    return { from: '', to: '' };
  }, [preset, startDate, endDate]);

  const filteredRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((rec) => {
      if (dateBounds.from && rec.dateKey < dateBounds.from) return false;
      if (dateBounds.to && rec.dateKey > dateBounds.to) return false;
      if (typeFilter !== 'ALL' && rec.type !== typeFilter) return false;
      if (!q) return true;
      return (
        rec.employeeName.toLowerCase().includes(q) ||
        rec.employeeCode.toLowerCase().includes(q) ||
        rec.department.toLowerCase().includes(q)
      );
    });
  }, [records, dateBounds, typeFilter, query]);

  const summaryRows = useMemo(
    () => buildDailySummaries(filteredRecords, employees, maxShiftHours),
    [filteredRecords, employees, maxShiftHours]
  );

  const totalWorkedMinutes = useMemo(
    () => summaryRows.reduce((acc, row) => acc + row.workedMinutes, 0),
    [summaryRows]
  );

  const handleOpenManual = () => {
    setManualError(null);
    setManualEmpId(employees[0]?.id ?? '');
    setManualType('INGRESO');
    setManualDate(getTodayKey());
    const d = new Date();
    setManualTime(
      `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    );
    setManualNote('');
    setManualOpen(true);
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const emp = employees.find((item) => item.id === manualEmpId);
    if (!emp) {
      setManualError('Seleccioná una persona.');
      return;
    }
    const [year, month, day] = manualDate.split('-').map(Number);
    const [hour, minute] = manualTime.split(':').map(Number);
    if (!year || !month || !day || Number.isNaN(hour) || Number.isNaN(minute)) {
      setManualError('Verificá la fecha y hora ingresadas.');
      return;
    }
    const dt = new Date(year, month - 1, day, hour, minute, 0);
    const rec: AttendanceRecord = {
      id: crypto.randomUUID(),
      employeeId: emp.id,
      employeeCode: emp.code,
      employeeName: emp.name,
      department: emp.department,
      type: manualType,
      timestamp: dt.toISOString(),
      dateKey: manualDate,
      method: 'MANUAL',
      confidence: null,
      distance: null,
      note: manualNote.trim() || 'Carga manual de administración',
    };
    await onAddManualRecord(rec);
    setManualOpen(false);
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">
            Registros y exportación Excel
          </h1>
          <p className="mt-1 text-sm text-[#475569]">
            Consultá ingresos, salidas, horas trabajadas y sincronizá o descargá tu planilla <span className="font-mono text-xs">.xlsx</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleOpenManual}
            disabled={employees.length === 0}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm font-medium text-[#334155] transition-colors hover:bg-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Carga manual
          </button>
          <button
            type="button"
            onClick={() => onExportCsv(filteredRecords)}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm font-medium text-[#334155] transition-colors hover:bg-[#F8FAFC]"
          >
            <Download className="h-4 w-4" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => onExportExcel(filteredRecords)}
            className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E293B]"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Descargar Excel (.xlsx)
          </button>
        </div>
      </div>

      {/* Google Drive & Sheets cloud sync */}
      {googleDriveSection && <div className="mt-5">{googleDriveSection}</div>}

      {/* Real-time Excel file auto-sync banner */}
      <div className="mt-3 flex flex-col justify-between gap-4 rounded-xl border border-[#E2E8F0] bg-white px-5 py-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#0F172A]">
            {linkedExcelName
              ? `Sincronización automática activa: ${linkedExcelName}`
              : 'Guardado automático en archivo Excel de tu PC'}
          </p>
          <p className="mt-0.5 text-xs text-[#64748B]">
            {linkedExcelName
              ? `Cada ingreso o salida actualiza automáticamente esta planilla en disco.${
                  lastExcelSyncAt ? ` Última actualización: ${formatTime(lastExcelSyncAt)}.` : ''
                }`
              : autoSyncSupported
              ? 'Elegí una planilla .xlsx una sola vez (Chrome o Edge en PC) para que cada fichada se escriba automáticamente sin descargar archivos repetidos.'
              : 'Tu navegador actual no admite sobrescritura directa en disco; usá Descargar Excel (.xlsx) para obtener la planilla actualizada con 3 hojas.'}
          </p>
        </div>

        {autoSyncSupported && (
          <div className="flex shrink-0 items-center gap-2">
            {linkedExcelName ? (
              <>
                <button
                  type="button"
                  onClick={() => void onSyncNow()}
                  className="whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
                >
                  Actualizar ahora
                </button>
                <button
                  type="button"
                  onClick={onUnlinkExcelFile}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#FECACA] bg-white px-3 py-2 text-xs font-medium text-[#B91C1C] hover:bg-[#FEF2F2]"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  Desvincular
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void onLinkExcelFile()}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#15803D] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#166534]"
              >
                <Link2 className="h-4 w-4" />
                Vincular planilla .xlsx
              </button>
            )}
          </div>
        )}
      </div>

      {/* Filters & view switcher */}
      <div className="mt-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1">
            <button
              type="button"
              onClick={() => setSubView('detail')}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                subView === 'detail'
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Detalle ({filteredRecords.length})
            </button>
            <button
              type="button"
              onClick={() => setSubView('summary')}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                subView === 'summary'
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              Resumen diario ({summaryRows.length})
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1">
            {(
              [
                { id: 'today', label: 'Hoy' },
                { id: '7d', label: '7 días' },
                { id: 'month', label: 'Este mes' },
                { id: 'all', label: 'Todo' },
                { id: 'custom', label: 'Rango' },
              ] as Array<{ id: DatePreset; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPreset(opt.id)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  preset === opt.id
                    ? 'bg-white text-[#0F172A] shadow-sm'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {preset === 'custom' && (
            <div className="flex items-center gap-2 text-xs text-[#475569]">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-mono text-xs text-[#0F172A]"
              />
              <span>a</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="rounded-lg border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-mono text-xs text-[#0F172A]"
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {subView === 'detail' && (
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'ALL' | PunchType)}
              className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] focus:border-[#1D4ED8] focus:outline-none"
              aria-label="Filtrar por tipo"
            >
              <option value="ALL">Ingresos y salidas</option>
              <option value="INGRESO">Solo ingresos</option>
              <option value="SALIDA">Solo salidas</option>
            </select>
          )}
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrar nombre o legajo..."
              className="w-full rounded-lg border border-[#CBD5E1] bg-white py-1.5 pl-9 pr-3 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Summary quiet metadata line */}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#64748B]">
        <span>
          Total filtrado: <strong className="font-mono tabular-nums text-[#0F172A]">{filteredRecords.length}</strong> marcaciones
        </span>
        <span aria-hidden="true">·</span>
        <span>
          Horas acumuladas: <strong className="font-mono tabular-nums text-[#0F172A]">{formatMinutesToDuration(totalWorkedMinutes)} hs</strong>
        </span>
      </div>

      {/* Data Grid */}
      <div className="mt-3 overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white">
        {subView === 'detail' ? (
          filteredRecords.length === 0 ? (
            <div className="px-6 py-14 text-center text-sm text-[#64748B]">
              No hay registros de ingreso o salida para los filtros seleccionados.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                    <th className="px-5 py-3">Fecha</th>
                    <th className="px-4 py-3">Hora</th>
                    <th className="px-4 py-3">Persona</th>
                    <th className="px-4 py-3">Legajo / DNI</th>
                    <th className="px-4 py-3">Área</th>
                    <th className="px-4 py-3">Tipo</th>
                    <th className="px-4 py-3">Modalidad</th>
                    <th className="px-4 py-3 text-right">Precisión</th>
                    <th className="px-5 py-3 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {filteredRecords.map((rec) => (
                    <tr key={rec.id} className="transition-colors hover:bg-[#F8FAFC]">
                      <td className="px-5 py-3 font-mono text-xs tabular-nums text-[#334155]">
                        {formatDateShort(rec.dateKey)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-medium tabular-nums text-[#0F172A]">
                        {formatTime(rec.timestamp)}
                      </td>
                      <td className="px-4 py-3 font-medium text-[#0F172A]">
                        {rec.employeeName}
                        {rec.note && (
                          <span className="block text-xs font-normal text-[#64748B]">
                            {rec.note}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#475569]">
                        {rec.employeeCode || '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#475569]">
                        {rec.department || '—'}
                      </td>
                      <td
                        className={`px-4 py-3 text-xs font-semibold ${
                          rec.type === 'INGRESO' ? 'text-[#15803D]' : 'text-[#B45309]'
                        }`}
                      >
                        {rec.type}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#475569]">
                        {rec.method === 'MANUAL' ? 'Manual' : 'Biométrico'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-[#334155]">
                        {rec.confidence !== null ? `${rec.confidence}%` : '—'}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => setPendingDelete(rec)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#64748B] transition-colors hover:bg-[#FEE2E2] hover:text-[#DC2626]"
                          title="Eliminar marcación"
                          aria-label={`Eliminar marcación de ${rec.employeeName}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : summaryRows.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-[#64748B]">
            No hay jornadas resumidas para los filtros seleccionados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                  <th className="px-5 py-3">Fecha</th>
                  <th className="px-4 py-3">Persona</th>
                  <th className="px-4 py-3">Legajo / DNI</th>
                  <th className="px-4 py-3">Primer ingreso</th>
                  <th className="px-4 py-3">Última salida</th>
                  <th className="px-4 py-3 text-right">Marcaciones</th>
                  <th className="px-4 py-3 text-right">Horas</th>
                  <th className="px-5 py-3">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {summaryRows.map((row) => (
                  <tr key={row.key} className="transition-colors hover:bg-[#F8FAFC]">
                    <td className="px-5 py-3 font-mono text-xs tabular-nums text-[#334155]">
                      {formatDateShort(row.dateKey)}
                    </td>
                    <td className="px-4 py-3 font-medium text-[#0F172A]">
                      {row.employeeName}
                      {row.department && (
                        <span className="ml-2 text-xs font-normal text-[#64748B]">
                          · {row.department}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#475569]">
                      {row.employeeCode || '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#15803D]">
                      {row.firstIn ? formatTime(row.firstIn) : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#B45309]">
                      {row.lastOut ? (
                        <>
                          {formatTime(row.lastOut)}
                          {row.lastOutDayOffset > 0 && (
                            <span className="ml-1 text-[10px] text-[#64748B]">
                              (+{row.lastOutDayOffset}d)
                            </span>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-[#334155]">
                      {row.punchCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums text-[#0F172A]">
                      {formatMinutesToDuration(row.workedMinutes)}
                    </td>
                    <td
                      className={`px-5 py-3 text-xs font-medium ${
                        row.status === 'En turno'
                          ? 'text-[#15803D]'
                          : row.status === 'Salida omitida' || row.status === 'Incompleto'
                          ? 'text-[#B45309]'
                          : 'text-[#475569]'
                      }`}
                    >
                      {row.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete record confirmation */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Eliminar marcación"
        description={
          pendingDelete
            ? `¿Querés eliminar el registro de ${pendingDelete.type} de ${pendingDelete.employeeName} (${formatDateShort(
                pendingDelete.dateKey
              )} ${formatTime(pendingDelete.timestamp)})?`
            : ''
        }
        confirmLabel="Eliminar"
        destructive
        onConfirm={() => {
          if (pendingDelete) void onDeleteRecord(pendingDelete.id);
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />

      {/* Manual entry modal */}
      {manualOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-entry-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="manual-entry-title" className="text-lg font-semibold text-[#0F172A]">
                Agregar marcación manual
              </h2>
              <button
                type="button"
                onClick={() => setManualOpen(false)}
                className="rounded-lg p-1.5 text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                aria-label="Cerrar"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveManual} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#334155]">Persona</label>
                <select
                  value={manualEmpId}
                  onChange={(e) => setManualEmpId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A]"
                >
                  {employees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.name}
                      {emp.code ? ` (${emp.code})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155]">Tipo de movimiento</label>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setManualType('INGRESO')}
                    className={`rounded-lg border py-2 text-sm font-medium transition-colors ${
                      manualType === 'INGRESO'
                        ? 'border-[#16A34A] bg-[#F0FDF4] text-[#15803D]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    Ingreso
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualType('SALIDA')}
                    className={`rounded-lg border py-2 text-sm font-medium transition-colors ${
                      manualType === 'SALIDA'
                        ? 'border-[#D97706] bg-[#FFFBEB] text-[#B45309]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    Salida
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#334155]">Fecha</label>
                  <input
                    type="date"
                    required
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm text-[#0F172A]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155]">Hora</label>
                  <input
                    type="time"
                    required
                    value={manualTime}
                    onChange={(e) => setManualTime(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm text-[#0F172A]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#334155]">Motivo / Nota</label>
                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="Ej: Corrección por corte de luz"
                  className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A]"
                />
              </div>
              {manualError && <p className="text-xs text-[#B91C1C]">{manualError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setManualOpen(false)}
                  className="rounded-lg border border-[#CBD5E1] px-4 py-2 text-sm font-medium text-[#334155] hover:bg-[#F8FAFC]"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B]"
                >
                  Guardar registro
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
