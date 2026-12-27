import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import type {
  AppSettings,
  AppView,
  AttendanceRecord,
  Employee,
  ToastNotice,
} from './types';
import {
  clearAllRecords,
  deleteEmployee,
  deleteRecord,
  loadEmployees,
  loadRecords,
  loadSettings,
  replaceAllData,
  saveEmployee,
  saveRecord,
  saveSettings,
} from './lib/storage';
import {
  downloadCsvRecords,
  downloadExcelWorkbook,
  pickLinkedExcelFile,
  writeWorkbookToLinkedFile,
  type LinkedExcelHandle,
} from './lib/excel';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  googleSignOut,
  initGoogleAuth,
} from './lib/googleAuth';
import {
  createAttendanceSpreadsheet,
  GoogleAuthExpiredError,
  listAppSpreadsheets,
  syncAttendanceToGoogleSheet,
  type DriveSpreadsheetItem,
} from './lib/googleSheets';
import { TopBar } from './components/TopBar';
import { TerminalView } from './components/TerminalView';
import { RegistrosView } from './components/RegistrosView';
import { PersonalView } from './components/PersonalView';
import { AjustesView } from './components/AjustesView';
import { EnrollmentModal } from './components/EnrollmentModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { GoogleDriveSyncCard } from './components/GoogleDriveSyncCard';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('terminal');
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [hydrated, setHydrated] = useState(false);

  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);

  const [linkedExcel, setLinkedExcel] = useState<LinkedExcelHandle | null>(null);
  const [lastExcelSyncAt, setLastExcelSyncAt] = useState<string | null>(null);

  // Google Drive & Sheets state (token kept strictly in memory via googleAuth.ts)
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [hasGoogleToken, setHasGoogleToken] = useState(false);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);
  const [googleAuthNotice, setGoogleAuthNotice] = useState<string | null>(null);
  const [isGoogleSyncing, setIsGoogleSyncing] = useState(false);
  const [availableSheets, setAvailableSheets] = useState<DriveSpreadsheetItem[]>([]);
  const [loadingSheets, setLoadingSheets] = useState(false);
  const [hasPendingDriveChanges, setHasPendingDriveChanges] = useState(false);

  const [toast, setToast] = useState<ToastNotice | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const toastIdRef = useRef(0);
  const recordsRef = useRef<AttendanceRecord[]>([]);
  const employeesRef = useRef<Employee[]>([]);
  const settingsRef = useRef<AppSettings>(settings);

  useEffect(() => {
    recordsRef.current = records;
  }, [records]);
  useEffect(() => {
    employeesRef.current = employees;
  }, [employees]);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const notify = useCallback((tone: ToastNotice['tone'], message: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, tone, message });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  }, []);

  // Initialize Firebase Google Auth listener
  useEffect(() => {
    const unsubscribe = initGoogleAuth(
      (user) => {
        setGoogleUser(user);
        setHasGoogleToken(true);
        setGoogleAuthNotice(null);
      },
      (user) => {
        setGoogleUser(user);
        setHasGoogleToken(false);
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([loadEmployees(), loadRecords()])
      .then(([loadedEmps, loadedRecs]) => {
        if (!active) return;
        setEmployees(loadedEmps);
        setRecords(loadedRecs);
        employeesRef.current = loadedEmps;
        recordsRef.current = loadedRecs;
        setHydrated(true);
      })
      .catch(() => {
        if (!active) return;
        setHydrated(true);
        notify('error', 'No se pudo cargar el almacenamiento local del navegador.');
      });
    return () => {
      active = false;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, [notify]);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      saveSettings(next);
      return next;
    });
  }, []);

  const syncGoogleDriveSheet = useCallback(
    async (
      nextRecords: AttendanceRecord[],
      nextEmployees: Employee[],
      overrideSheetId?: string,
      silent = false
    ) => {
      const cfg = settingsRef.current;
      const sheetId = overrideSheetId ?? cfg.googleSheetId;
      if (!sheetId) return;

      const token = getAccessToken();
      if (!token) {
        setHasPendingDriveChanges(true);
        if (!silent) {
          setGoogleAuthNotice('Volvé a conectar tu cuenta de Google para subir los últimos cambios a Drive.');
        }
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setHasPendingDriveChanges(true);
        if (!silent) {
          notify('info', 'Sin conexión: los registros quedan guardados en este equipo y pendientes de subir a Drive.');
        }
        return;
      }

      setIsGoogleSyncing(true);
      try {
        const result = await syncAttendanceToGoogleSheet(
          token,
          sheetId,
          nextRecords,
          nextEmployees,
          cfg.maxShiftHours
        );
        handleUpdateSettings({
          googleSheetTitle: result.title,
          lastGoogleSyncAt: result.syncedAt,
        });
        setHasPendingDriveChanges(false);
        setGoogleAuthNotice(null);
        if (!silent) {
          notify('success', `Planilla "${result.title}" actualizada en Google Drive.`);
        }
      } catch (err) {
        setHasPendingDriveChanges(true);
        if (err instanceof GoogleAuthExpiredError) {
          clearAccessToken();
          setHasGoogleToken(false);
          setGoogleAuthNotice(err.message);
          if (!silent) notify('warning', err.message);
        } else {
          const msg =
            err instanceof Error
              ? err.message
              : 'No se pudo actualizar la planilla en Google Drive.';
          if (!silent) notify('error', msg);
        }
      } finally {
        setIsGoogleSyncing(false);
      }
    },
    [handleUpdateSettings, notify]
  );

  // Automatically flush pending Drive changes when internet returns
  useEffect(() => {
    const handleOnline = () => {
      if (
        hasPendingDriveChanges &&
        settingsRef.current.googleSheetId &&
        settingsRef.current.googleSheetAutoSync &&
        getAccessToken()
      ) {
        void syncGoogleDriveSheet(recordsRef.current, employeesRef.current, undefined, true);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [hasPendingDriveChanges, syncGoogleDriveSheet]);

  const handleGoogleSignIn = useCallback(async () => {
    setIsGoogleSigningIn(true);
    setGoogleAuthNotice(null);
    try {
      const { user } = await googleSignIn();
      setGoogleUser(user);
      setHasGoogleToken(true);
      notify('success', `Conectado con Google (${user.email || user.displayName}).`);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') return;
      setGoogleAuthNotice(
        'No se pudo iniciar sesión con Google. Verificá que las ventanas emergentes estén permitidas.'
      );
    } finally {
      setIsGoogleSigningIn(false);
    }
  }, [notify]);

  const handleGoogleSignOut = useCallback(async () => {
    await googleSignOut();
    setGoogleUser(null);
    setHasGoogleToken(false);
    setAvailableSheets([]);
    notify('info', 'Se cerró la sesión de Google en este navegador.');
  }, [notify]);

  const handleRefreshSheets = useCallback(async () => {
    const token = getAccessToken();
    if (!token) return;
    setLoadingSheets(true);
    try {
      const files = await listAppSpreadsheets(token);
      setAvailableSheets(files);
    } catch (err) {
      if (err instanceof GoogleAuthExpiredError) {
        clearAccessToken();
        setHasGoogleToken(false);
        setGoogleAuthNotice(err.message);
      } else {
        notify('error', err instanceof Error ? err.message : 'No se pudieron listar las planillas.');
      }
    } finally {
      setLoadingSheets(false);
    }
  }, [notify]);

  const handleCreateGoogleSheet = useCallback(async () => {
    const token = getAccessToken();
    if (!token) {
      setGoogleAuthNotice('Conectá tu cuenta de Google primero.');
      return;
    }
    setIsGoogleSyncing(true);
    try {
      const created = await createAttendanceSpreadsheet(token, settingsRef.current.companyName);
      handleUpdateSettings({
        googleSheetId: created.spreadsheetId,
        googleSheetTitle: created.title,
        googleSheetAutoSync: true,
      });
      await syncGoogleDriveSheet(
        recordsRef.current,
        employeesRef.current,
        created.spreadsheetId,
        true
      );
      notify(
        'success',
        `Planilla "${created.title}" creada en Google Drive y lista para compartir con Gerencia y RRHH.`
      );
    } catch (err) {
      if (err instanceof GoogleAuthExpiredError) {
        clearAccessToken();
        setHasGoogleToken(false);
        setGoogleAuthNotice(err.message);
      } else {
        notify('error', err instanceof Error ? err.message : 'No se pudo crear la planilla en Drive.');
      }
    } finally {
      setIsGoogleSyncing(false);
    }
  }, [handleUpdateSettings, syncGoogleDriveSheet, notify]);

  const handleSelectGoogleSheet = useCallback(
    (sheet: DriveSpreadsheetItem) => {
      handleUpdateSettings({
        googleSheetId: sheet.id,
        googleSheetTitle: sheet.name,
        googleSheetAutoSync: false,
      });
      setHasPendingDriveChanges(true);
      notify(
        'info',
        `Planilla "${sheet.name}" vinculada. Tocá "Sincronizar ahora" para confirmar la primera actualización.`
      );
    },
    [handleUpdateSettings, notify]
  );

  const handleUnlinkGoogleSheet = useCallback(() => {
    handleUpdateSettings({
      googleSheetId: '',
      googleSheetTitle: '',
      googleSheetAutoSync: false,
      lastGoogleSyncAt: '',
    });
    setHasPendingDriveChanges(false);
    notify('info', 'Se desvinculó la planilla de Google Drive (el archivo sigue intacto en tu Drive).');
  }, [handleUpdateSettings, notify]);

  const syncLinkedExcel = useCallback(
    async (
      handle: FileSystemFileHandle,
      nextRecords: AttendanceRecord[],
      nextEmployees: Employee[],
      companyName: string,
      maxShiftHours: number,
      silent = false
    ) => {
      try {
        await writeWorkbookToLinkedFile(
          handle,
          nextRecords,
          nextEmployees,
          companyName,
          maxShiftHours
        );
        setLastExcelSyncAt(new Date().toISOString());
        if (!silent) {
          notify('success', 'Planilla Excel actualizada automáticamente en disco.');
        }
      } catch {
        notify(
          'warning',
          'No se pudo escribir en la planilla Excel vinculada. Cerrala si está abierta en Excel y volvé a vincular.'
        );
      }
    },
    [notify]
  );

  const handleRecordPunch = useCallback(
    async (record: AttendanceRecord) => {
      await saveRecord(record);
      const nextRecords = [record, ...recordsRef.current.filter((r) => r.id !== record.id)].sort(
        (a, b) => b.timestamp.localeCompare(a.timestamp)
      );
      recordsRef.current = nextRecords;
      setRecords(nextRecords);

      if (linkedExcel && settingsRef.current.autoExcelOnPunch) {
        await syncLinkedExcel(
          linkedExcel.handle,
          nextRecords,
          employeesRef.current,
          settingsRef.current.companyName,
          settingsRef.current.maxShiftHours,
          true
        );
      }

      if (settingsRef.current.googleSheetId) {
        if (settingsRef.current.googleSheetAutoSync) {
          void syncGoogleDriveSheet(nextRecords, employeesRef.current, undefined, true);
        } else {
          setHasPendingDriveChanges(true);
        }
      }
    },
    [linkedExcel, syncLinkedExcel, syncGoogleDriveSheet]
  );

  const handleSaveEmployee = useCallback(
    async (employee: Employee) => {
      await saveEmployee(employee);
      const nextEmployees = [
        ...employeesRef.current.filter((e) => e.id !== employee.id),
        employee,
      ].sort((a, b) => a.name.localeCompare(b.name, 'es'));
      employeesRef.current = nextEmployees;
      setEmployees(nextEmployees);
      notify(
        'success',
        `${employee.name} guardado con ${employee.descriptors.length} muestras faciales.`
      );
      if (linkedExcel) {
        await syncLinkedExcel(
          linkedExcel.handle,
          recordsRef.current,
          nextEmployees,
          settingsRef.current.companyName,
          settingsRef.current.maxShiftHours,
          true
        );
      }
      if (settingsRef.current.googleSheetId) {
        if (settingsRef.current.googleSheetAutoSync) {
          void syncGoogleDriveSheet(recordsRef.current, nextEmployees, undefined, true);
        } else {
          setHasPendingDriveChanges(true);
        }
      }
    },
    [linkedExcel, syncLinkedExcel, syncGoogleDriveSheet, notify]
  );

  const handleToggleEmployeeActive = useCallback(
    async (employee: Employee) => {
      const updated = { ...employee, active: !employee.active, updatedAt: new Date().toISOString() };
      await saveEmployee(updated);
      const nextEmployees = employeesRef.current
        .map((e) => (e.id === updated.id ? updated : e))
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));
      employeesRef.current = nextEmployees;
      setEmployees(nextEmployees);
      notify(
        'info',
        updated.active
          ? `${updated.name} quedó habilitado para fichar.`
          : `${updated.name} fue deshabilitado temporalmente.`
      );
      if (settingsRef.current.googleSheetId && settingsRef.current.googleSheetAutoSync) {
        void syncGoogleDriveSheet(recordsRef.current, nextEmployees, undefined, true);
      } else if (settingsRef.current.googleSheetId) {
        setHasPendingDriveChanges(true);
      }
    },
    [syncGoogleDriveSheet, notify]
  );

  const handleDeleteEmployee = useCallback(
    async (id: string) => {
      await deleteEmployee(id);
      const nextEmployees = employeesRef.current.filter((e) => e.id !== id);
      employeesRef.current = nextEmployees;
      setEmployees(nextEmployees);
      notify('info', 'Perfil biométrico eliminado.');
      if (settingsRef.current.googleSheetId && settingsRef.current.googleSheetAutoSync) {
        void syncGoogleDriveSheet(recordsRef.current, nextEmployees, undefined, true);
      } else if (settingsRef.current.googleSheetId) {
        setHasPendingDriveChanges(true);
      }
    },
    [syncGoogleDriveSheet, notify]
  );

  const handleDeleteRecord = useCallback(
    async (id: string) => {
      await deleteRecord(id);
      const nextRecords = recordsRef.current.filter((r) => r.id !== id);
      recordsRef.current = nextRecords;
      setRecords(nextRecords);
      notify('info', 'Marcación eliminada.');
      if (linkedExcel && settingsRef.current.autoExcelOnPunch) {
        await syncLinkedExcel(
          linkedExcel.handle,
          nextRecords,
          employeesRef.current,
          settingsRef.current.companyName,
          settingsRef.current.maxShiftHours,
          true
        );
      }
      if (settingsRef.current.googleSheetId && settingsRef.current.googleSheetAutoSync) {
        void syncGoogleDriveSheet(nextRecords, employeesRef.current, undefined, true);
      } else if (settingsRef.current.googleSheetId) {
        setHasPendingDriveChanges(true);
      }
    },
    [linkedExcel, syncLinkedExcel, syncGoogleDriveSheet, notify]
  );

  const handleExportExcel = useCallback(
    (recordsSubset?: AttendanceRecord[]) => {
      try {
        const list = recordsSubset ?? records;
        const filename = downloadExcelWorkbook(
          list,
          employees,
          settings.companyName,
          undefined,
          settings.maxShiftHours
        );
        notify('success', `Se descargó ${filename} (Registros, Resumen Diario y Personal).`);
      } catch {
        notify('error', 'No se pudo generar la planilla Excel.');
      }
    },
    [records, employees, settings.companyName, settings.maxShiftHours, notify]
  );

  const handleExportCsv = useCallback(
    (recordsSubset?: AttendanceRecord[]) => {
      try {
        const list = recordsSubset ?? records;
        const filename = downloadCsvRecords(list, settings.companyName);
        notify('success', `Se descargó ${filename}.`);
      } catch {
        notify('error', 'No se pudo exportar el archivo CSV.');
      }
    },
    [records, settings.companyName, notify]
  );

  const handleLinkExcelFile = useCallback(async () => {
    try {
      const linked = await pickLinkedExcelFile(settings.companyName);
      setLinkedExcel(linked);
      await syncLinkedExcel(
        linked.handle,
        records,
        employees,
        settings.companyName,
        settings.maxShiftHours,
        false
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      notify(
        'warning',
        err instanceof Error
          ? err.message
          : 'Este entorno no permite vincular archivos locales. Podés usar Descargar Excel (.xlsx).'
      );
    }
  }, [settings.companyName, settings.maxShiftHours, records, employees, syncLinkedExcel, notify]);

  const handleUnlinkExcelFile = useCallback(() => {
    setLinkedExcel(null);
    setLastExcelSyncAt(null);
    notify('info', 'Se desvinculó la planilla Excel automática.');
  }, [notify]);

  const handleSyncNow = useCallback(async () => {
    if (!linkedExcel) return;
    await syncLinkedExcel(
      linkedExcel.handle,
      records,
      employees,
      settings.companyName,
      settings.maxShiftHours,
      false
    );
  }, [linkedExcel, records, employees, settings.companyName, settings.maxShiftHours, syncLinkedExcel]);

  const handleImportBackup = useCallback(
    async (
      importedEmployees: Employee[],
      importedRecords: AttendanceRecord[],
      importedSettings?: Partial<AppSettings>
    ) => {
      await replaceAllData(importedEmployees, importedRecords);
      const sortedEmps = importedEmployees.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      const sortedRecs = importedRecords.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      employeesRef.current = sortedEmps;
      recordsRef.current = sortedRecs;
      setEmployees(sortedEmps);
      setRecords(sortedRecs);
      if (importedSettings) {
        handleUpdateSettings(importedSettings);
      }
      if (settingsRef.current.googleSheetId) {
        setHasPendingDriveChanges(true);
      }
    },
    [handleUpdateSettings]
  );

  const handleClearRecords = useCallback(async () => {
    await clearAllRecords();
    recordsRef.current = [];
    setRecords([]);
    notify('info', 'Se vaciaron los registros de asistencia.');
    if (settingsRef.current.googleSheetId) {
      setHasPendingDriveChanges(true);
    }
  }, [notify]);

  const openNewEnrollment = () => {
    setEditingEmployee(null);
    setEnrollmentOpen(true);
  };

  const openEditEnrollment = (emp: Employee) => {
    setEditingEmployee(emp);
    setEnrollmentOpen(true);
  };

  const googleDriveCard = (
    <GoogleDriveSyncCard
      user={googleUser}
      hasToken={hasGoogleToken}
      isSigningIn={isGoogleSigningIn}
      authNotice={googleAuthNotice}
      settings={settings}
      records={records}
      employees={employees}
      isSyncing={isGoogleSyncing}
      availableSheets={availableSheets}
      loadingSheets={loadingSheets}
      hasPendingChanges={hasPendingDriveChanges}
      onSignIn={handleGoogleSignIn}
      onSignOut={handleGoogleSignOut}
      onCreateSheet={handleCreateGoogleSheet}
      onRefreshSheets={handleRefreshSheets}
      onSelectSheet={handleSelectGoogleSheet}
      onSyncNow={() => syncGoogleDriveSheet(recordsRef.current, employeesRef.current, undefined, false)}
      onToggleAutoSync={(enabled) => {
        handleUpdateSettings({ googleSheetAutoSync: enabled });
        if (enabled && hasPendingDriveChanges) {
          void syncGoogleDriveSheet(recordsRef.current, employeesRef.current, undefined, false);
        }
      }}
      onUnlinkSheet={handleUnlinkGoogleSheet}
    />
  );

  return (
    <div className="flex min-h-screen flex-col bg-[#F4F6F8] text-[#0F172A]">
      <TopBar
        activeView={activeView}
        onChangeView={setActiveView}
        onExportExcel={() => handleExportExcel()}
      />

      <main className="flex-1 pb-10">
        {!hydrated ? (
          <div className="mx-auto max-w-[1440px] px-6 py-16 text-center text-sm text-[#64748B]">
            Cargando datos locales del reloj biométrico...
          </div>
        ) : activeView === 'terminal' ? (
          <TerminalView
            employees={employees}
            records={records}
            settings={settings}
            linkedExcelName={linkedExcel?.name ?? null}
            lastExcelSyncAt={lastExcelSyncAt}
            onRecordPunch={handleRecordPunch}
            onOpenEnrollment={openNewEnrollment}
            onUpdateSettings={handleUpdateSettings}
          />
        ) : activeView === 'registros' ? (
          <RegistrosView
            employees={employees}
            records={records}
            maxShiftHours={settings.maxShiftHours}
            linkedExcelName={linkedExcel?.name ?? null}
            lastExcelSyncAt={lastExcelSyncAt}
            googleDriveSection={googleDriveCard}
            onExportExcel={handleExportExcel}
            onExportCsv={handleExportCsv}
            onLinkExcelFile={handleLinkExcelFile}
            onUnlinkExcelFile={handleUnlinkExcelFile}
            onSyncNow={handleSyncNow}
            onAddManualRecord={handleRecordPunch}
            onDeleteRecord={handleDeleteRecord}
          />
        ) : activeView === 'personal' ? (
          <PersonalView
            employees={employees}
            records={records}
            maxShiftHours={settings.maxShiftHours}
            onAddNew={openNewEnrollment}
            onEdit={openEditEnrollment}
            onToggleActive={handleToggleEmployeeActive}
            onDelete={handleDeleteEmployee}
          />
        ) : (
          <AjustesView
            settings={settings}
            employees={employees}
            records={records}
            onUpdateSettings={handleUpdateSettings}
            onImportBackup={handleImportBackup}
            onClearRecords={handleClearRecords}
            onNotify={notify}
          />
        )}
      </main>

      <EnrollmentModal
        open={enrollmentOpen}
        editingEmployee={editingEmployee}
        employees={employees}
        settings={settings}
        onSave={handleSaveEmployee}
        onClose={() => setEnrollmentOpen(false)}
      />

      {/* Non-blocking Toast */}
      {toast && (
        <div
          key={toast.id}
          className="animate-punch-pop fixed bottom-5 right-5 z-50 flex max-w-md items-center gap-3 rounded-xl border border-[#CBD5E1] bg-white px-4 py-3 text-sm shadow-xl"
          role="status"
          aria-live="polite"
        >
          {toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A]" />
          ) : toast.tone === 'warning' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#D97706]" />
          ) : toast.tone === 'error' ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#DC2626]" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-[#1D4ED8]" />
          )}
          <span className="flex-1 text-[#0F172A]">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="rounded p-0.5 text-[#64748B] hover:text-[#0F172A]"
            aria-label="Cerrar aviso"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
