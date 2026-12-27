import { useEffect, useRef, useState } from 'react';
import { Download, FolderArchive, Trash2, Upload, Volume2 } from 'lucide-react';
import type { AppSettings, AttendanceRecord, Employee } from '../types';
import { getSpanishVoices, playPunchChime, speakPunchAnnouncement, unlockAudio } from '../lib/audio';
import { exportBackupJson, parseBackupJsonFile } from '../lib/storage';
import { ConfirmDialog } from './ConfirmDialog';
import { PWAInstallButton } from './PWAInstallButton';

interface AjustesViewProps {
  settings: AppSettings;
  employees: Employee[];
  records: AttendanceRecord[];
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onImportBackup: (employees: Employee[], records: AttendanceRecord[], importedSettings?: Partial<AppSettings>) => Promise<void>;
  onClearRecords: () => Promise<void>;
  onNotify: (tone: 'success' | 'warning' | 'error' | 'info', message: string) => void;
}

interface VideoDeviceOption {
  deviceId: string;
  label: string;
}

export function AjustesView({
  settings,
  employees,
  records,
  onUpdateSettings,
  onImportBackup,
  onClearRecords,
  onNotify,
}: AjustesViewProps) {
  const [devices, setDevices] = useState<VideoDeviceOption[]>([]);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const loadDevices = async () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        const cams = list
          .filter((d) => d.kind === 'videoinput')
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label || `Cámara web ${idx + 1}`,
          }));
        setDevices(cams);
      } catch {
        // Ignore device enumeration restrictions
      }
    };
    void loadDevices();
  }, []);

  useEffect(() => {
    const refreshVoices = () => setVoices(getSpanishVoices());
    refreshVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
      return () => {
        window.speechSynthesis.onvoiceschanged = null;
      };
    }
  }, []);

  const handleTestAnnouncement = (type: 'INGRESO' | 'SALIDA') => {
    unlockAudio();
    if (settings.chimeEnabled) playPunchChime(type);
    if (settings.voiceEnabled) {
      speakPunchAnnouncement(type, 'Carlos Gómez', settings.voiceName);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const payload = await parseBackupJsonFile(file);
      await onImportBackup(payload.employees, payload.records, payload.settings);
      onNotify(
        'success',
        `Respaldo restaurado: ${payload.employees.length} personas y ${payload.records.length} registros.`
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'No se pudo leer el archivo de respaldo.'
      );
    }
  };

  const strictnessLabel =
    settings.matchThreshold <= 0.41
      ? 'Muy estricto (mínimo riesgo de falso positivo)'
      : settings.matchThreshold <= 0.47
      ? 'Equilibrado (recomendado)'
      : 'Flexible (útil si cambia mucho la iluminación)';

  return (
    <div className="mx-auto w-full max-w-[1040px] px-4 py-6 sm:px-6 lg:px-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#0F172A]">Ajustes del terminal</h1>
        <p className="mt-1 text-sm text-[#475569]">
          Calibrá la precisión biométrica, la cámara, los avisos de audio y voz, y los respaldos locales.
        </p>
      </div>

      <div className="mt-6 space-y-6">
        {/* General & Camera */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">Empresa y cámara</h2>
          <div className="mt-4 grid grid-cols-1 gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="company-name" className="block text-xs font-medium text-[#334155]">
                Nombre de empresa / sede
              </label>
              <input
                id="company-name"
                type="text"
                value={settings.companyName}
                onChange={(e) => onUpdateSettings({ companyName: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
              />
              <p className="mt-1 text-xs text-[#64748B]">
                Aparece en el encabezado y nombre del archivo Excel exportado.
              </p>
            </div>

            <div>
              <label htmlFor="camera-select" className="block text-xs font-medium text-[#334155]">
                Cámara web seleccionada
              </label>
              <select
                id="camera-select"
                value={settings.deviceId}
                onChange={(e) => onUpdateSettings({ deviceId: e.target.value })}
                className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none"
              >
                <option value="">Cámara predeterminada del sistema</option>
                {devices.map((cam) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-6 border-t border-[#F1F5F9] pt-4">
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
              <input
                type="checkbox"
                checked={settings.mirrorCamera}
                onChange={(e) => onUpdateSettings({ mirrorCamera: e.target.checked })}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
              />
              Vista espejo en la webcam
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
              <input
                type="checkbox"
                checked={settings.showLandmarks}
                onChange={(e) => onUpdateSettings({ showLandmarks: e.target.checked })}
                className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
              />
              Mostrar recuadro guía sobre el rostro
            </label>
          </div>
        </section>

        {/* Precision & Shift Intelligence Controls */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Precisión biométrica y turnos noche
          </h2>
          <p className="mt-1 text-xs text-[#64748B]">
            Estos parámetros evitan confusiones entre personas, duplicados accidentales y errores por turnos que cruzan la medianoche u olvidos de fichada.
          </p>

          <div className="mt-5 grid grid-cols-1 gap-6 sm:grid-cols-2">
            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="threshold-range" className="font-medium text-[#334155]">
                  Exigencia de coincidencia facial
                </label>
                <span className="font-mono tabular-nums text-[#0F172A]">
                  {settings.matchThreshold.toFixed(2)}
                </span>
              </div>
              <input
                id="threshold-range"
                type="range"
                min={0.36}
                max={0.56}
                step={0.01}
                value={settings.matchThreshold}
                onChange={(e) =>
                  onUpdateSettings({ matchThreshold: Number(e.target.value) })
                }
                className="mt-2 w-full accent-[#1D4ED8]"
              />
              <p className="mt-1 text-xs text-[#64748B]">{strictnessLabel}</p>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="confirm-frames" className="font-medium text-[#334155]">
                  Cuadros consecutivos de confirmación
                </label>
                <span className="font-mono tabular-nums text-[#0F172A]">
                  {settings.confirmFrames} cuadros
                </span>
              </div>
              <input
                id="confirm-frames"
                type="range"
                min={2}
                max={6}
                step={1}
                value={settings.confirmFrames}
                onChange={(e) =>
                  onUpdateSettings({ confirmFrames: Number(e.target.value) })
                }
                className="mt-2 w-full accent-[#1D4ED8]"
              />
              <p className="mt-1 text-xs text-[#64748B]">
                Promedia los descriptores de varios cuadros seguidos antes de validar la identidad.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="max-shift-hours" className="font-medium text-[#334155]">
                  Duración máxima de turno abierto (turnos noche)
                </label>
                <span className="font-mono tabular-nums text-[#0F172A]">
                  {settings.maxShiftHours} hs
                </span>
              </div>
              <input
                id="max-shift-hours"
                type="range"
                min={8}
                max={24}
                step={1}
                value={settings.maxShiftHours}
                onChange={(e) =>
                  onUpdateSettings({ maxShiftHours: Number(e.target.value) })
                }
                className="mt-2 w-full accent-[#1D4ED8]"
              />
              <p className="mt-1 text-xs text-[#64748B]">
                Si un operador ingresa y sale al día siguiente dentro de {settings.maxShiftHours} hs, marca <strong>SALIDA</strong> automáticamente. Si pasa ese plazo (olvidó fichar), marca un nuevo <strong>INGRESO</strong> y avisa.
              </p>
            </div>

            <div>
              <label htmlFor="cooldown-sec" className="block text-xs font-medium text-[#334155]">
                Espera anti-duplicado por persona (segundos)
              </label>
              <input
                id="cooldown-sec"
                type="number"
                min={10}
                max={600}
                value={settings.cooldownSeconds}
                onChange={(e) =>
                  onUpdateSettings({
                    cooldownSeconds: Math.max(10, Math.min(600, Number(e.target.value) || 60)),
                  })
                }
                className="mt-1.5 w-36 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A]"
              />
              <p className="mt-1 text-xs text-[#64748B]">
                Evita que alguien que permanece parado frente a la PC fiche dos veces seguidas.
              </p>
            </div>

            <div className="flex flex-col gap-3 sm:col-span-2 sm:grid sm:grid-cols-2 sm:gap-3.5 border-t border-[#F1F5F9] pt-4">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.useMultiFrameFusion}
                  onChange={(e) =>
                    onUpdateSettings({ useMultiFrameFusion: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Fusión multi-cuadro (máxima precisión facial)
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.checkSharpness}
                  onChange={(e) =>
                    onUpdateSettings({ checkSharpness: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Rechazar cuadros movidos o desenfocados
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.requireSingleFace}
                  onChange={(e) =>
                    onUpdateSettings({ requireSingleFace: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Bloquear si hay más de un rostro a la vez
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.checkBrightness}
                  onChange={(e) =>
                    onUpdateSettings({ checkBrightness: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Control de luz baja, brillo y contraluz
              </label>
            </div>
          </div>
        </section>

        {/* Audio & Voice */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Aviso de ingreso y salida (audio y voz)
          </h2>
          <div className="mt-4 space-y-4">
            <div className="flex flex-wrap gap-6">
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.chimeEnabled}
                  onChange={(e) => onUpdateSettings({ chimeEnabled: e.target.checked })}
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Sonido de confirmación (tono distinto para ingreso y salida)
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={settings.voiceEnabled}
                  onChange={(e) => onUpdateSettings({ voiceEnabled: e.target.checked })}
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Anunciar por voz el nombre y tipo de fichada
              </label>
            </div>

            {voices.length > 0 && (
              <div className="max-w-sm">
                <label htmlFor="voice-select" className="block text-xs font-medium text-[#334155]">
                  Voz del navegador
                </label>
                <select
                  id="voice-select"
                  value={settings.voiceName}
                  onChange={(e) => onUpdateSettings({ voiceName: e.target.value })}
                  className="mt-1.5 w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A]"
                >
                  <option value="">Automática (español recomendado)</option>
                  {voices.map((v) => (
                    <option key={v.voiceURI} value={v.name}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => handleTestAnnouncement('INGRESO')}
                className="inline-flex items-center gap-2 rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2 text-xs font-medium text-[#15803D] hover:bg-[#DCFCE7]"
              >
                <Volume2 className="h-4 w-4" />
                Probar aviso de Ingreso
              </button>
              <button
                type="button"
                onClick={() => handleTestAnnouncement('SALIDA')}
                className="inline-flex items-center gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-xs font-medium text-[#B45309] hover:bg-[#FEF3C7]"
              >
                <Volume2 className="h-4 w-4" />
                Probar aviso de Salida
              </button>
            </div>
          </div>
        </section>

        {/* Backup & Reset */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Copia de seguridad y mantenimiento
          </h2>
          <p className="mt-1 text-xs text-[#64748B]">
            Todos los rostros e historiales se guardan localmente en este navegador (IndexedDB). Exportá un respaldo JSON para mover los datos a otra PC o prevenir pérdidas.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                exportBackupJson(employees, records, settings);
                onNotify('success', 'Respaldo JSON descargado correctamente.');
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0F172A] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E293B]"
            >
              <Download className="h-4 w-4" />
              Exportar respaldo (.json)
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#334155] hover:bg-[#F8FAFC]"
            >
              <Upload className="h-4 w-4" />
              Restaurar respaldo (.json)
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => void handleImportFile(e)}
            />

            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              disabled={records.length === 0}
              className="inline-flex items-center gap-2 rounded-lg border border-[#FECACA] bg-white px-4 py-2 text-sm font-medium text-[#B91C1C] hover:bg-[#FEF2F2] disabled:cursor-not-allowed disabled:opacity-45 sm:ml-auto"
            >
              <Trash2 className="h-4 w-4" />
              Vaciar registros ({records.length})
            </button>
          </div>

          <div className="mt-5 flex flex-col justify-between gap-3 border-t border-[#F1F5F9] pt-4 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-medium text-[#0F172A]">Código fuente + paquete instalador Windows (.zip)</p>
              <p className="mt-0.5 text-xs text-[#64748B]">
                Estructura completa en raíz (54 archivos, 8,6 MB): código en <code className="font-mono text-[#334155]">src/</code>, modelos faciales, proyecto Electron, ícono <code className="font-mono text-[#334155]">.ico</code> y <code className="font-mono text-[#334155]">generar-setup-exe.bat</code> para compilar tu <code className="font-mono text-[#334155]">Setup.exe</code>.
              </p>
            </div>
            <a
              href="/reloj-biometrico-codigo.zip"
              download="reloj-biometrico-codigo.zip"
              className="inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-[#1D4ED8]/30 bg-[#EFF6FF] px-4 py-2 text-sm font-medium text-[#1D4ED8] transition-colors hover:bg-[#DBEAFE]"
            >
              <FolderArchive className="h-4 w-4" />
              Descargar .zip
            </a>
          </div>
        </section>

        {/* Installed App / Offline PWA */}
        <section className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="max-w-xl">
              <h2 className="text-base font-semibold text-[#0F172A]">
                Aplicación de escritorio y modo sin conexión
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                Instalá el <strong>Reloj Biométrico</strong> con ícono propio en tu PC o celular desde la barra de direcciones o con este botón. Los modelos faciales (12 MB) y tus datos quedan almacenados en caché para abrir y fichar <strong>sin internet</strong>.
              </p>
            </div>
            <div className="shrink-0">
              <PWAInstallButton variant="panel" />
            </div>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={confirmClearOpen}
        title="Vaciar todos los registros de asistencia"
        description="Esta acción borrará todas las marcaciones de ingreso y salida guardadas localmente. Los perfiles faciales del personal se mantendrán intactos. Recomendamos descargar el Excel o respaldo antes de continuar."
        confirmLabel="Sí, vaciar registros"
        destructive
        onConfirm={() => {
          void onClearRecords();
          setConfirmClearOpen(false);
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
