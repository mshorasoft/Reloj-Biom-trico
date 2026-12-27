import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  LogOut,
  RefreshCw,
  Unlink,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { AppSettings, AttendanceRecord, Employee } from '../types';
import {
  getSpreadsheetEditUrl,
  getSpreadsheetXlsxDownloadUrl,
  type DriveSpreadsheetItem,
} from '../lib/googleSheets';
import { formatTime } from '../lib/attendance';
import { GoogleSignInButton } from './GoogleSignInButton';
import { ConfirmDialog } from './ConfirmDialog';

interface GoogleDriveSyncCardProps {
  user: User | null;
  hasToken: boolean;
  isSigningIn: boolean;
  authNotice: string | null;
  settings: AppSettings;
  records: AttendanceRecord[];
  employees: Employee[];
  isSyncing: boolean;
  availableSheets: DriveSpreadsheetItem[];
  loadingSheets: boolean;
  hasPendingChanges: boolean;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onCreateSheet: () => Promise<void>;
  onRefreshSheets: () => Promise<void>;
  onSelectSheet: (sheet: DriveSpreadsheetItem) => void;
  onSyncNow: () => Promise<void>;
  onToggleAutoSync: (enabled: boolean) => void;
  onUnlinkSheet: () => void;
}

export function GoogleDriveSyncCard({
  user,
  hasToken,
  isSigningIn,
  authNotice,
  settings,
  records,
  employees,
  isSyncing,
  availableSheets,
  loadingSheets,
  hasPendingChanges,
  onSignIn,
  onSignOut,
  onCreateSheet,
  onRefreshSheets,
  onSelectSheet,
  onSyncNow,
  onToggleAutoSync,
  onUnlinkSheet,
}: GoogleDriveSyncCardProps) {
  const [copied, setCopied] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [confirmSyncOpen, setConfirmSyncOpen] = useState(false);
  const [confirmAutoSyncOpen, setConfirmAutoSyncOpen] = useState(false);
  const [confirmUnlinkOpen, setConfirmUnlinkOpen] = useState(false);

  const hasLinkedSheet = Boolean(settings.googleSheetId);
  const editUrl = hasLinkedSheet ? getSpreadsheetEditUrl(settings.googleSheetId) : '';
  const xlsxUrl = hasLinkedSheet ? getSpreadsheetXlsxDownloadUrl(settings.googleSheetId) : '';

  const handleCopyLink = async () => {
    if (!editUrl) return;
    try {
      await navigator.clipboard.writeText(editUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  };

  const handleOpenPicker = () => {
    setShowPicker((prev) => {
      const next = !prev;
      if (next) void onRefreshSheets();
      return next;
    });
  };

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-white p-5">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 max-w-2xl">
          <h2 className="text-sm font-semibold text-[#0F172A]">
            Planilla en Google Drive (acceso para Gerencia y RRHH)
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#475569]">
            {hasLinkedSheet
              ? `Vinculada con "${settings.googleSheetTitle || 'Asistencia'}". Compartila desde Google Drive con el gerente y Recursos Humanos para que vean ingresos, salidas y horas actualizadas desde cualquier navegador o celular.`
              : 'Conectá tu cuenta de Google para crear o vincular una planilla compartida en Google Drive con las 3 hojas (Registros, Resumen Diario y Personal) y compartirla con Gerencia y RRHH.'}
          </p>

          {user && hasToken && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B]">
              <span>Conectado como {user.email || user.displayName}</span>
              {settings.lastGoogleSyncAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Última subida:{' '}
                    <span className="font-mono tabular-nums text-[#0F172A]">
                      {formatTime(settings.lastGoogleSyncAt)}
                    </span>
                  </span>
                </>
              )}
              {hasPendingChanges && hasLinkedSheet && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[#B45309]">
                    Cambios locales pendientes de subir
                  </span>
                </>
              )}
            </div>
          )}

          {authNotice && (
            <p className="mt-2 text-xs font-medium text-[#B45309]">{authNotice}</p>
          )}
        </div>

        {/* Right actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {!hasToken ? (
            <GoogleSignInButton
              onClick={() => void onSignIn()}
              disabled={isSigningIn}
              label={
                isSigningIn
                  ? 'Conectando...'
                  : hasLinkedSheet
                  ? 'Reconectar Google'
                  : 'Acceder con Google'
              }
            />
          ) : !hasLinkedSheet ? (
            <>
              <button
                type="button"
                onClick={() => void onCreateSheet()}
                disabled={isSyncing}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#15803D] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-60"
              >
                <FilePlus2 className="h-4 w-4" />
                {isSyncing ? 'Creando...' : 'Crear planilla en Drive'}
              </button>
              <button
                type="button"
                onClick={handleOpenPicker}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
              >
                <FolderOpen className="h-4 w-4" />
                Elegir existente
              </button>
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-xs font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                title="Cerrar sesión de Google"
              >
                <LogOut className="h-3.5 w-3.5" />
                Salir
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setConfirmSyncOpen(true)}
                disabled={isSyncing}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E293B] disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                {isSyncing ? 'Actualizando...' : 'Sincronizar ahora'}
              </button>
              <a
                href={editUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Abrir en Drive
              </a>
              <button
                type="button"
                onClick={() => void handleCopyLink()}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#15803D]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copiado' : 'Copiar link'}
              </button>
              <a
                href={xlsxUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
                title="Descargar copia Excel (.xlsx) directo desde Google Drive"
              >
                <Download className="h-3.5 w-3.5" />
                .xlsx
              </a>
            </>
          )}
        </div>
      </div>

      {/* Existing spreadsheet selector */}
      {hasToken && showPicker && !hasLinkedSheet && (
        <div className="mt-4 border-t border-[#E2E8F0] pt-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[#0F172A]">
              Planillas creadas o autorizadas con esta app
            </h3>
            <button
              type="button"
              onClick={() => void onRefreshSheets()}
              className="text-xs font-medium text-[#1D4ED8] hover:underline"
            >
              Actualizar lista
            </button>
          </div>
          {loadingSheets ? (
            <p className="mt-3 text-xs text-[#64748B]">Buscando planillas en Google Drive...</p>
          ) : availableSheets.length === 0 ? (
            <p className="mt-3 text-xs text-[#64748B]">
              No hay planillas previas creadas desde esta app. Usá &ldquo;Crear planilla en Drive&rdquo;.
            </p>
          ) : (
            <ul className="mt-2.5 divide-y divide-[#F1F5F9] rounded-lg border border-[#E2E8F0]">
              {availableSheets.map((sheet) => (
                <li
                  key={sheet.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm hover:bg-[#F8FAFC]"
                >
                  <span className="truncate font-medium text-[#0F172A]">{sheet.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSheet(sheet);
                      setShowPicker(false);
                    }}
                    className="whitespace-nowrap rounded-md bg-[#0F172A] px-3 py-1 text-xs font-medium text-white hover:bg-[#1E293B]"
                  >
                    Vincular
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Linked sheet options row */}
      {hasLinkedSheet && hasToken && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#F1F5F9] pt-3.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#334155]">
            <input
              type="checkbox"
              checked={settings.googleSheetAutoSync}
              onChange={(e) => {
                if (e.target.checked) {
                  setConfirmAutoSyncOpen(true);
                } else {
                  onToggleAutoSync(false);
                }
              }}
              className="h-4 w-4 rounded border-[#CBD5E1] text-[#15803D]"
            />
            Actualizar automáticamente en Google Drive con cada ingreso o salida
          </label>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setConfirmUnlinkOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#64748B] hover:text-[#B91C1C]"
            >
              <Unlink className="h-3.5 w-3.5" />
              Desvincular
            </button>
            <button
              type="button"
              onClick={() => void onSignOut()}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#64748B] hover:text-[#0F172A]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Salir de Google
            </button>
          </div>
        </div>
      )}

      {/* Mandatory user confirmation before updating/overwriting Drive spreadsheet */}
      <ConfirmDialog
        open={confirmSyncOpen}
        title="Actualizar planilla en Google Drive"
        description={`Se actualizarán las hojas "Registros", "Resumen Diario" y "Personal" de "${
          settings.googleSheetTitle || 'Asistencia'
        }" con ${records.length} marcaciones y ${employees.length} personas registradas en este equipo.`}
        confirmLabel="Sí, actualizar planilla"
        onConfirm={() => {
          setConfirmSyncOpen(false);
          void onSyncNow();
        }}
        onCancel={() => setConfirmSyncOpen(false)}
      />

      <ConfirmDialog
        open={confirmAutoSyncOpen}
        title="Activar sincronización automática en Drive"
        description={`Cada vez que el reloj registre un ingreso, salida o cambio de personal, actualizará automáticamente "${
          settings.googleSheetTitle || 'Asistencia'
        }" en tu Google Drive (si no hay internet en ese momento, queda pendiente para subirlo luego).`}
        confirmLabel="Activar sincronización"
        onConfirm={() => {
          setConfirmAutoSyncOpen(false);
          onToggleAutoSync(true);
        }}
        onCancel={() => setConfirmAutoSyncOpen(false)}
      />

      <ConfirmDialog
        open={confirmUnlinkOpen}
        title="Desvincular planilla de Google Drive"
        description="El reloj dejará de actualizar esta planilla. El archivo y su historial permanecerán intactos en tu Google Drive."
        confirmLabel="Desvincular"
        onConfirm={() => {
          setConfirmUnlinkOpen(false);
          onUnlinkSheet();
        }}
        onCancel={() => setConfirmUnlinkOpen(false)}
      />
    </div>
  );
}
