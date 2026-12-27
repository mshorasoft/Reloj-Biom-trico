import { useMemo, useState } from 'react';
import { Pencil, Search, Trash2, UserPlus } from 'lucide-react';
import type { AttendanceRecord, Employee } from '../types';
import {
  formatDateDayMonth,
  formatDateShort,
  formatTime,
  getEmployeeCurrentStatus,
  getTodayKey,
} from '../lib/attendance';
import { ConfirmDialog } from './ConfirmDialog';

interface PersonalViewProps {
  employees: Employee[];
  records: AttendanceRecord[];
  maxShiftHours: number;
  onAddNew: () => void;
  onEdit: (employee: Employee) => void;
  onToggleActive: (employee: Employee) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function PersonalView({
  employees,
  records,
  maxShiftHours,
  onAddNew,
  onEdit,
  onToggleActive,
  onDelete,
}: PersonalViewProps) {
  const [query, setQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'inactive'>('all');
  const [pendingDelete, setPendingDelete] = useState<Employee | null>(null);

  const today = getTodayKey();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter((emp) => {
      if (filterStatus === 'active' && !emp.active) return false;
      if (filterStatus === 'inactive' && emp.active) return false;
      if (!q) return true;
      return (
        emp.name.toLowerCase().includes(q) ||
        emp.code.toLowerCase().includes(q) ||
        emp.department.toLowerCase().includes(q)
      );
    });
  }, [employees, query, filterStatus]);

  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Personal registrado</h1>
          <p className="mt-1 text-sm text-[#475569]">
            Administrá los perfiles faciales habilitados para fichar en el terminal.
          </p>
        </div>
        <button
          type="button"
          onClick={onAddNew}
          className="inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF]"
        >
          <UserPlus className="h-4 w-4" />
          Nueva persona
        </button>
      </div>

      {/* Filters toolbar */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nombre, legajo/DNI o área..."
            className="w-full rounded-lg border border-[#CBD5E1] bg-white py-2 pl-9 pr-3.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
          />
        </div>

        <div className="flex items-center gap-1 self-start rounded-lg bg-[#E2E8F0]/70 p-1">
          {(
            [
              { id: 'all', label: `Todos (${employees.length})` },
              { id: 'active', label: 'Activos' },
              { id: 'inactive', label: 'Inactivos' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterStatus(tab.id)}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                filterStatus === tab.id
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Directory table */}
      <div className="mt-5 overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white">
        {employees.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <h2 className="text-base font-semibold text-[#0F172A]">
              No hay personal cargado todavía
            </h2>
            <p className="mt-1 max-w-md text-sm text-[#64748B]">
              Cada persona se enrola frente a la webcam en segundos con 3 a 5 capturas para garantizar máxima precisión.
            </p>
            <button
              type="button"
              onClick={onAddNew}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E293B]"
            >
              <UserPlus className="h-4 w-4" />
              Registrar primera persona
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-[#64748B]">
            No se encontraron personas que coincidan con el filtro aplicado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-medium text-[#475569]">
                  <th className="px-5 py-3">Persona</th>
                  <th className="px-4 py-3">Legajo / DNI</th>
                  <th className="px-4 py-3">Área / Cargo</th>
                  <th className="px-4 py-3 text-right">Muestras</th>
                  <th className="px-4 py-3">Estado hoy</th>
                  <th className="px-4 py-3">Alta</th>
                  <th className="px-5 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {filtered.map((emp) => {
                  const status = getEmployeeCurrentStatus(emp.id, records, maxShiftHours);
                  const isToday = status.lastPunch?.dateKey === today;
                  return (
                    <tr key={emp.id} className="transition-colors hover:bg-[#F8FAFC]">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[#E2E8F0]">
                            {emp.photo ? (
                              <img
                                src={emp.photo}
                                alt={emp.name}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-[#475569]">
                                {emp.name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[#0F172A]">{emp.name}</p>
                            {!emp.active && (
                              <p className="text-xs text-[#64748B]">Inhabilitado para fichar</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#334155]">
                        {emp.code || '—'}
                      </td>
                      <td className="px-4 py-3 text-[#475569]">{emp.department || '—'}</td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-[#334155]">
                        {emp.descriptors.length}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {status.state === 'inside' && status.lastPunch ? (
                          <span className="font-medium text-[#15803D]">
                            {status.isOvernightOpen ? 'En turno (noche)' : 'En turno'} ·{' '}
                            <span className="font-mono tabular-nums text-[#475569]">
                              {!isToday ? `${formatDateDayMonth(status.lastPunch.dateKey)} ` : ''}
                              {formatTime(status.lastPunch.timestamp)}
                            </span>
                          </span>
                        ) : status.state === 'missed_out' && status.lastPunch ? (
                          <span className="font-medium text-[#B45309]">
                            Salida omitida ·{' '}
                            <span className="font-mono tabular-nums text-[#64748B]">
                              {formatDateDayMonth(status.lastPunch.dateKey)} {formatTime(status.lastPunch.timestamp)}
                            </span>
                          </span>
                        ) : status.lastPunch ? (
                          <span className="text-[#475569]">
                            Salió ·{' '}
                            <span className="font-mono tabular-nums">
                              {!isToday ? `${formatDateDayMonth(status.lastPunch.dateKey)} ` : ''}
                              {formatTime(status.lastPunch.timestamp)}
                            </span>
                          </span>
                        ) : (
                          <span className="text-[#94A3B8]">Sin fichar</span>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#64748B]">
                        {formatDateShort(emp.createdAt.slice(0, 10))}
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void onToggleActive(emp)}
                            className="whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium text-[#475569] transition-colors hover:bg-[#E2E8F0]/70 hover:text-[#0F172A]"
                          >
                            {emp.active ? 'Desactivar' : 'Activar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onEdit(emp)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#475569] transition-colors hover:bg-[#E2E8F0]/70 hover:text-[#0F172A]"
                            title="Editar y re-enrolar rostro"
                            aria-label={`Editar ${emp.name}`}
                          >
                            <Pencil className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(emp)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#64748B] transition-colors hover:bg-[#FEE2E2] hover:text-[#DC2626]"
                            title="Eliminar persona"
                            aria-label={`Eliminar ${emp.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="Eliminar perfil biométrico"
        description={
          pendingDelete
            ? `Se eliminará el perfil facial de ${pendingDelete.name}. Los registros históricos de asistencia ya guardados se conservarán para la planilla Excel.`
            : ''
        }
        confirmLabel="Eliminar persona"
        destructive
        onConfirm={() => {
          if (pendingDelete) {
            void onDelete(pendingDelete.id);
          }
          setPendingDelete(null);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
