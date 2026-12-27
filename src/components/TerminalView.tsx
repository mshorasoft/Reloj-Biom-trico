import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  LogIn,
  LogOut,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  UserPlus,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AppSettings,
  AttendanceRecord,
  Employee,
  PunchMode,
} from '../types';
import {
  averageDescriptors,
  buildEmployeeCentroids,
  computeFaceSharpness,
  computeLightingStats,
  detectFacesInVideo,
  loadFaceModels,
  matchFaceDescriptor,
} from '../lib/biometrics';
import {
  formatClockDate,
  formatDateDayMonth,
  formatElapsedHoursLabel,
  formatShortTime,
  formatTime,
  getTodayKey,
  getTodayMetrics,
  resolveNextPunch,
} from '../lib/attendance';
import { playPunchChime, speakPunchAnnouncement, unlockAudio } from '../lib/audio';
import { PWAInstallButton } from './PWAInstallButton';

interface TerminalViewProps {
  employees: Employee[];
  records: AttendanceRecord[];
  settings: AppSettings;
  linkedExcelName: string | null;
  lastExcelSyncAt: string | null;
  onRecordPunch: (record: AttendanceRecord) => Promise<void>;
  onOpenEnrollment: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
}

interface PunchBanner {
  record: AttendanceRecord;
  photo: string;
  isOvernightOut: boolean;
  missedPreviousOut: boolean;
  previousInLabel: string | null;
}

export function TerminalView({
  employees,
  records,
  settings,
  linkedExcelName,
  lastExcelSyncAt,
  onRecordPunch,
  onOpenEnrollment,
  onUpdateSettings,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastVideoTimeRef = useRef<number>(-1);

  // Precomputed centroids for fast dual-metric biometric matching
  const employeeCentroids = useMemo(
    () => buildEmployeeCentroids(employees),
    [employees]
  );

  // Stable refs for detection loop without restarting webcam
  const centroidsRef = useRef(employeeCentroids);
  const recordsRef = useRef(records);
  const settingsRef = useRef(settings);
  const punchModeRef = useRef<PunchMode>(settings.defaultPunchMode);
  const pausedRef = useRef(false);
  const onRecordPunchRef = useRef(onRecordPunch);

  // Multi-frame confirmation + descriptor fusion tracker
  const confirmRef = useRef<{
    employeeId: string | null;
    descriptors: Float32Array[];
    missStreak: number;
  }>({ employeeId: null, descriptors: [], missStreak: 0 });
  const cooldownMapRef = useRef<Map<string, number>>(new Map());
  const punchInFlightRef = useRef(false);

  const [now, setNow] = useState(() => new Date());
  const [punchMode, setPunchMode] = useState<PunchMode>(settings.defaultPunchMode);
  const [paused, setPaused] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [modelsState, setModelsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetryTick, setCameraRetryTick] = useState(0);

  const [liveHint, setLiveHint] = useState('Listo para escanear');
  const [liveTone, setLiveTone] = useState<'neutral' | 'verifying' | 'warning' | 'cooldown'>('neutral');
  const [punchBanner, setPunchBanner] = useState<PunchBanner | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    centroidsRef.current = employeeCentroids;
  }, [employeeCentroids]);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  useEffect(() => {
    punchModeRef.current = punchMode;
  }, [punchMode]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    onRecordPunchRef.current = onRecordPunch;
  }, [onRecordPunch]);

  // Digital clock ticker
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Fullscreen listener
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
    };
  }, []);

  // Load models once (WebGL accelerated when available)
  useEffect(() => {
    let active = true;
    setModelsState('loading');
    loadFaceModels()
      .then(() => {
        if (active) setModelsState('ready');
      })
      .catch(() => {
        if (active) setModelsState('error');
      });
    return () => {
      active = false;
    };
  }, [cameraRetryTick]);

  // Start webcam with high-quality continuous constraints
  useEffect(() => {
    let cancelled = false;
    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setCameraError('Este navegador no admite acceso a cámara web.');
          return;
        }
        const constraints: MediaTrackConstraints = {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, min: 15 },
          facingMode: 'user',
        };
        if (settings.deviceId) {
          constraints.deviceId = { exact: settings.deviceId };
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: constraints,
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        // Try enabling continuous autofocus/autoexposure on supporting PC webcams
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.applyConstraints === 'function') {
          void track
            .applyConstraints({
              advanced: [
                { focusMode: 'continuous' } as MediaTrackConstraintSet,
                { exposureMode: 'continuous' } as MediaTrackConstraintSet,
              ],
            })
            .catch(() => {});
        }
        streamRef.current = stream;
        lastVideoTimeRef.current = -1;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraError(null);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Permiso de cámara denegado. Habilitalo desde la barra del navegador.'
            : err instanceof DOMException && err.name === 'NotFoundError'
            ? 'No se detectó ninguna cámara web conectada a esta PC.'
            : 'No se pudo iniciar la webcam. Verificá que no esté siendo usada por otro programa.';
        setCameraError(message);
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [settings.deviceId, cameraRetryTick]);

  const showPunchBanner = useCallback((banner: PunchBanner) => {
    setPunchBanner(banner);
    if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => {
      setPunchBanner(null);
    }, banner.missedPreviousOut ? 6500 : 4500);
  }, []);

  // Main real-time recognition loop with multi-frame fusion & night-shift intelligence
  useEffect(() => {
    if (modelsState !== 'ready' || cameraError) return;
    let running = true;
    let timer: number | null = null;

    const resetTracker = () => {
      confirmRef.current = { employeeId: null, descriptors: [], missStreak: 0 };
    };

    const tick = async () => {
      if (!running) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const cfg = settingsRef.current;
      const centroids = centroidsRef.current;

      if (pausedRef.current) {
        if (canvas) {
          const ctx = canvas.getContext('2d');
          ctx?.clearRect(0, 0, canvas.width, canvas.height);
        }
        setLiveTone('neutral');
        setLiveHint('Escáner en pausa');
        timer = window.setTimeout(() => void tick(), 260);
        return;
      }

      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0) {
        // Avoid wasting CPU on duplicate video frames
        if (video.currentTime === lastVideoTimeRef.current) {
          timer = window.setTimeout(() => void tick(), 60);
          return;
        }
        lastVideoTimeRef.current = video.currentTime;

        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);

          try {
            const faces = await detectFacesInVideo(video, 0.58, cfg.checkBrightness);
            if (!running) return;

            if (faces.length === 0) {
              // Allow 1 transient missed frame without wiping progress
              if (confirmRef.current.missStreak < 1 && confirmRef.current.descriptors.length > 0) {
                confirmRef.current.missStreak += 1;
              } else {
                resetTracker();
              }
              setLiveTone('neutral');
              setLiveHint(
                centroids.length === 0
                  ? 'Registrá al menos una persona en Personal para comenzar'
                  : 'Ubicá tu rostro frente a la cámara'
              );
            } else if (cfg.requireSingleFace && faces.length > 1) {
              resetTracker();
              setLiveTone('warning');
              setLiveHint('Hay más de una persona en cámara. Pasá de a una');
              if (cfg.showLandmarks) {
                for (const face of faces) {
                  drawFaceOverlay(
                    ctx,
                    face.box,
                    canvas.width,
                    cfg.mirrorCamera,
                    '#DC2626',
                    'Solo 1 persona',
                    0
                  );
                }
              }
            } else {
              const face = faces[0];
              const lighting = cfg.checkBrightness
                ? computeLightingStats(video, face.box, cfg.minBrightness)
                : null;
              const sharpness = cfg.checkSharpness
                ? computeFaceSharpness(video, face.box)
                : 100;

              if (face.sizeRatio < 0.13) {
                resetTracker();
                setLiveTone('warning');
                setLiveHint('Acercate un poco más a la cámara');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Acercate', 0);
                }
              } else if (Math.abs(face.yawEstimate) > 0.58 || face.rollDeg > 34) {
                setLiveTone('warning');
                setLiveHint('Mirá de frente a la cámara para mayor precisión');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Mirá de frente', 0);
                }
              } else if (lighting?.isBacklit) {
                resetTracker();
                setLiveTone('warning');
                setLiveHint('Contraluz detectado. Evitá luz fuerte detrás del rostro');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Contraluz', 0);
                }
              } else if (lighting?.isTooDark) {
                resetTracker();
                setLiveTone('warning');
                setLiveHint('Poca iluminación frontal para verificar el rostro');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Poca luz', 0);
                }
              } else if (lighting?.isOverexposed) {
                resetTracker();
                setLiveTone('warning');
                setLiveHint('Exceso de brillo sobre el rostro');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Mucho brillo', 0);
                }
              } else if (cfg.checkSharpness && sharpness < cfg.minSharpness) {
                setLiveTone('warning');
                setLiveHint('Imagen movida. Quedate un instante quieto');
                if (cfg.showLandmarks) {
                  drawFaceOverlay(ctx, face.box, canvas.width, cfg.mirrorCamera, '#D97706', 'Enfocando...', 0);
                }
              } else {
                const singleMatch = matchFaceDescriptor(face.descriptor, centroids, cfg.matchThreshold);

                if (singleMatch.ambiguous) {
                  resetTracker();
                  setLiveTone('warning');
                  setLiveHint('Coincidencia ambigua. Acercate y mirá de frente');
                  if (cfg.showLandmarks) {
                    drawFaceOverlay(
                      ctx,
                      face.box,
                      canvas.width,
                      cfg.mirrorCamera,
                      '#D97706',
                      'Verificando ángulo...',
                      0
                    );
                  }
                } else if (!singleMatch.employee) {
                  resetTracker();
                  setLiveTone('warning');
                  setLiveHint('Rostro no registrado');
                  if (cfg.showLandmarks) {
                    drawFaceOverlay(
                      ctx,
                      face.box,
                      canvas.width,
                      cfg.mirrorCamera,
                      '#EF4444',
                      'No reconocido',
                      0
                    );
                  }
                } else {
                  const emp = singleMatch.employee;
                  const lastTs = cooldownMapRef.current.get(emp.id) ?? 0;
                  const elapsedSec = (Date.now() - lastTs) / 1000;

                  if (elapsedSec < cfg.cooldownSeconds) {
                    resetTracker();
                    const remaining = Math.ceil(cfg.cooldownSeconds - elapsedSec);
                    setLiveTone('cooldown');
                    setLiveHint(`${emp.name} ya registró · Esperá ${remaining}s`);
                    if (cfg.showLandmarks) {
                      drawFaceOverlay(
                        ctx,
                        face.box,
                        canvas.width,
                        cfg.mirrorCamera,
                        '#16A34A',
                        `${emp.name} · Registrado (${remaining}s)`,
                        1
                      );
                    }
                  } else {
                    // Accumulate descriptors for multi-frame centroid fusion
                    if (confirmRef.current.employeeId === emp.id) {
                      confirmRef.current.descriptors.push(face.descriptor);
                      confirmRef.current.missStreak = 0;
                    } else {
                      confirmRef.current = {
                        employeeId: emp.id,
                        descriptors: [face.descriptor],
                        missStreak: 0,
                      };
                    }

                    const baseRequired = Math.max(1, cfg.confirmFrames);
                    // Smart fast-path: strong unambiguous matches confirm 1 frame sooner (~0.25-0.4s)
                    const isVeryStrongMatch =
                      singleMatch.distance <= Math.min(0.35, cfg.matchThreshold - 0.08);
                    const requiredFrames = isVeryStrongMatch
                      ? Math.max(2, baseRequired - 1)
                      : baseRequired;
                    const collected = confirmRef.current.descriptors;
                    const progress = Math.min(1, collected.length / requiredFrames);
                    const nowDate = new Date();
                    const resolution = resolveNextPunch(
                      emp.id,
                      recordsRef.current,
                      punchModeRef.current,
                      cfg.maxShiftHours,
                      nowDate
                    );

                    const color = resolution.type === 'INGRESO' ? '#16A34A' : '#D97706';
                    const tagSuffix = resolution.isOvernightOut
                      ? ' (turno noche)'
                      : resolution.missedPreviousOut
                      ? ' (salida previa omitida)'
                      : '';
                    setLiveTone('verifying');
                    setLiveHint(
                      `Verificando ${resolution.type.toLowerCase()} de ${emp.name}${tagSuffix}...`
                    );

                    if (cfg.showLandmarks) {
                      drawFaceOverlay(
                        ctx,
                        face.box,
                        canvas.width,
                        cfg.mirrorCamera,
                        color,
                        `${emp.name} · ${resolution.type}${tagSuffix} (${singleMatch.confidencePct}%)`,
                        progress
                      );
                    }

                    if (collected.length >= requiredFrames && !punchInFlightRef.current) {
                      // Final high-precision verification on fused multi-frame descriptor
                      const fusedDescriptor = cfg.useMultiFrameFusion
                        ? averageDescriptors(collected)
                        : face.descriptor;
                      const finalMatch = matchFaceDescriptor(
                        fusedDescriptor,
                        centroids,
                        cfg.matchThreshold
                      );

                      if (!finalMatch.employee || finalMatch.employee.id !== emp.id || finalMatch.ambiguous) {
                        resetTracker();
                        setLiveTone('warning');
                        setLiveHint('Confirmación inestable. Mantené el rostro quieto');
                      } else {
                        punchInFlightRef.current = true;
                        cooldownMapRef.current.set(emp.id, Date.now());
                        resetTracker();

                        const newRecord: AttendanceRecord = {
                          id: crypto.randomUUID(),
                          employeeId: emp.id,
                          employeeCode: emp.code,
                          employeeName: emp.name,
                          department: emp.department,
                          type: resolution.type,
                          timestamp: nowDate.toISOString(),
                          dateKey: getTodayKey(),
                          method: 'BIOMETRICO',
                          confidence: finalMatch.confidencePct,
                          distance: Number(finalMatch.distance.toFixed(3)),
                          note: resolution.note,
                        };

                        if (cfg.chimeEnabled) {
                          playPunchChime(resolution.type);
                        }
                        if (cfg.voiceEnabled) {
                          speakPunchAnnouncement(resolution.type, emp.name, cfg.voiceName);
                        }
                        showPunchBanner({
                          record: newRecord,
                          photo: emp.photo,
                          isOvernightOut: resolution.isOvernightOut,
                          missedPreviousOut: resolution.missedPreviousOut,
                          previousInLabel:
                            resolution.lastPunch && (resolution.missedPreviousOut || resolution.isOvernightOut)
                              ? `${formatDateDayMonth(resolution.lastPunch.dateKey)} ${formatShortTime(
                                  resolution.lastPunch.timestamp
                                )}${
                                  resolution.elapsedHours !== null
                                    ? ` · ${formatElapsedHoursLabel(resolution.elapsedHours)}`
                                    : ''
                                }`
                              : null,
                        });

                        try {
                          await onRecordPunchRef.current(newRecord);
                        } finally {
                          punchInFlightRef.current = false;
                        }
                      }
                    }
                  }
                }
              }
            }
          } catch {
            // Transient detection error — continue cleanly
          }
        }
      }

      if (running) {
        const nextDelay = confirmRef.current.descriptors.length > 0 ? 105 : 145;
        timer = window.setTimeout(() => void tick(), nextDelay);
      }
    };

    void tick();

    return () => {
      running = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [modelsState, cameraError, showPunchBanner]);

  const toggleFullscreen = async () => {
    unlockAudio();
    try {
      if (!document.fullscreenElement && containerRef.current) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked inside restricted iframes
    }
  };

  const todayMetrics = useMemo(
    () => getTodayMetrics(records, employees, settings.maxShiftHours),
    [records, employees, settings.maxShiftHours]
  );

  const recentRecords = useMemo(() => {
    return records.slice(0, 6);
  }, [records]);

  const employeePhotoMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const emp of employees) m.set(emp.id, emp.photo);
    return m;
  }, [employees]);

  const activeEmployeeCount = employeeCentroids.length;

  return (
    <div
      ref={containerRef}
      className={`mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 ${
        isFullscreen ? 'flex h-screen max-w-none flex-col bg-[#F4F6F8] p-5' : ''
      }`}
      onClick={unlockAudio}
    >
      <div
        className={`grid grid-cols-1 gap-6 lg:grid-cols-12 ${
          isFullscreen ? 'flex-1 items-stretch' : 'items-start'
        }`}
      >
        {/* Left Dominant Focal Anchor: Webcam Optical Terminal */}
        <section className="flex flex-col lg:col-span-8">
          <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl border border-[#CBD5E1] bg-[#0B1120] shadow-sm sm:aspect-[16/9]">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${
                settings.mirrorCamera ? '-scale-x-100' : ''
              } ${paused ? 'opacity-45 grayscale' : 'opacity-100'} transition-opacity duration-200`}
            />
            <canvas
              ref={canvasRef}
              className="pointer-events-none absolute inset-0 h-full w-full object-cover"
            />

            {/* Top subtle scrim: mode hint + controls */}
            <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-4 bg-gradient-to-b from-black/65 via-black/25 to-transparent px-4 py-3.5 sm:px-5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">
                  {cameraError
                    ? 'Cámara sin señal'
                    : modelsState === 'loading'
                    ? 'Cargando motor de reconocimiento...'
                    : modelsState === 'error'
                    ? 'Error al cargar modelos faciales'
                    : liveHint}
                </p>
                {modelsState === 'ready' && !cameraError && (
                  <p className="mt-0.5 text-xs text-white/75">
                    Modo{' '}
                    {punchMode === 'AUTO'
                      ? `Automático · turno máx. ${settings.maxShiftHours}h`
                      : punchMode === 'INGRESO'
                      ? 'Solo Ingreso'
                      : 'Solo Salida'}
                    {linkedExcelName ? ` · Excel vinculado: ${linkedExcelName}` : ''}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      voiceEnabled: !settings.voiceEnabled,
                      chimeEnabled: !settings.voiceEnabled ? true : settings.chimeEnabled,
                    })
                  }
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-black/45 text-white/90 transition-colors hover:bg-black/65"
                  title={settings.voiceEnabled ? 'Silenciar voz' : 'Activar voz'}
                  aria-label={settings.voiceEnabled ? 'Silenciar voz' : 'Activar voz'}
                >
                  {settings.voiceEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => setPaused((p) => !p)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-black/45 text-white/90 transition-colors hover:bg-black/65"
                  title={paused ? 'Reanudar escáner' : 'Pausar escáner'}
                  aria-label={paused ? 'Reanudar escáner' : 'Pausar escáner'}
                >
                  {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleFullscreen()}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-black/45 text-white/90 transition-colors hover:bg-black/65"
                  title={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
                  aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
                >
                  {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* Subtle alignment guide when idle */}
            {!cameraError && modelsState === 'ready' && !paused && !punchBanner && liveTone === 'neutral' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-[58%] w-[30%] max-w-[260px] min-w-[160px] rounded-[50%] border border-dashed border-white/25" />
              </div>
            )}

            {/* Empty camera error / loading overlay */}
            {(cameraError || modelsState === 'error') && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-[#0B1120] p-8 text-center text-white">
                <Camera className="h-10 w-10 text-[#94A3B8]" />
                <div>
                  <p className="text-base font-semibold">
                    {cameraError ? 'No se pudo acceder a la webcam' : 'No se pudieron cargar los modelos'}
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-sm text-[#CBD5E1]">
                    {cameraError || 'Verificá tu conexión local y volvé a intentarlo.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCameraRetryTick((n) => n + 1)}
                  className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2 text-sm font-medium text-[#0F172A] transition-colors hover:bg-[#F1F5F9]"
                >
                  <RefreshCw className="h-4 w-4" />
                  Reintentar
                </button>
              </div>
            )}

            {/* Punch confirmation banner */}
            {punchBanner && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 p-4 sm:p-5">
                <div
                  className={`animate-punch-pop rounded-xl border px-5 py-4 text-white shadow-2xl backdrop-blur-md ${
                    punchBanner.record.type === 'INGRESO'
                      ? 'border-[#4ADE80]/60 bg-[#14532D]/94'
                      : 'border-[#FCD34D]/60 bg-[#78350F]/94'
                  }`}
                  role="status"
                  aria-live="assertive"
                >
                  <div className="flex items-center gap-4">
                    <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full border-2 border-white/60 bg-black/30">
                      {punchBanner.photo ? (
                        <img
                          src={punchBanner.photo}
                          alt={punchBanner.record.employeeName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center">
                          <CheckCircle2 className="h-7 w-7 text-white" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-white/90">
                        {punchBanner.record.type === 'INGRESO' ? (
                          <LogIn className="h-4 w-4 shrink-0" />
                        ) : (
                          <LogOut className="h-4 w-4 shrink-0" />
                        )}
                        <span>
                          {punchBanner.record.type === 'INGRESO'
                            ? 'INGRESO REGISTRADO'
                            : punchBanner.isOvernightOut
                            ? 'SALIDA DE TURNO NOCHE REGISTRADA'
                            : 'SALIDA REGISTRADA'}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xl font-bold leading-tight">
                        {punchBanner.record.employeeName}
                      </p>
                      <p className="mt-0.5 text-xs text-white/85">
                        {punchBanner.record.employeeCode ? `Legajo ${punchBanner.record.employeeCode} · ` : ''}
                        {punchBanner.record.department || 'Personal'}
                        {punchBanner.record.confidence !== null
                          ? ` · Coincidencia ${punchBanner.record.confidence}%`
                          : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-mono text-2xl font-semibold tabular-nums">
                        {formatTime(punchBanner.record.timestamp)}
                      </p>
                      <p className="text-xs text-white/80">Guardado</p>
                    </div>
                  </div>

                  {punchBanner.isOvernightOut && punchBanner.previousInLabel && (
                    <div className="mt-3 flex items-center gap-2 border-t border-white/20 pt-2.5 text-xs text-white/90">
                      <Moon className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Cierra el turno iniciado el {punchBanner.previousInLabel}
                      </span>
                    </div>
                  )}

                  {punchBanner.missedPreviousOut && punchBanner.previousInLabel && (
                    <div className="mt-3 flex items-center gap-2 border-t border-white/25 pt-2.5 text-xs font-medium text-[#FEF08A]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Aviso: quedó pendiente la salida del turno anterior ({punchBanner.previousInLabel}). Se registró como nuevo ingreso.
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Prompt when no employees enrolled yet */}
          {activeEmployeeCount === 0 && (
            <div className="mt-4 flex flex-col items-start justify-between gap-4 rounded-xl border border-[#CBD5E1] bg-white p-5 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  Todavía no hay rostros registrados en este equipo
                </h2>
                <p className="mt-1 text-sm text-[#475569]">
                  Agregá a cada persona con 3 a 5 capturas desde distintos ángulos para que el reloj fiche sin errores.
                </p>
              </div>
              <button
                type="button"
                onClick={onOpenEnrollment}
                className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF]"
              >
                <UserPlus className="h-4 w-4" />
                Registrar primera persona
              </button>
            </div>
          )}

          {/* Quiet info line under camera */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#64748B]">
            <span>
              {settings.companyName} · {activeEmployeeCount}{' '}
              {activeEmployeeCount === 1 ? 'persona habilitada' : 'personas habilitadas'}
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <span>
                {settings.googleSheetId && settings.lastGoogleSyncAt
                  ? `Drive sincronizado: ${formatTime(settings.lastGoogleSyncAt)}`
                  : linkedExcelName && lastExcelSyncAt
                  ? `Excel sincronizado: ${formatTime(lastExcelSyncAt)}`
                  : 'Fusión multi-cuadro y procesamiento 100% local'}
              </span>
              <PWAInstallButton variant="inline" />
            </div>
          </div>
        </section>

        {/* Right Side Panel: Clock, Mode Switch, Metrics & Recent Punches */}
        <aside className="flex flex-col gap-5 lg:col-span-4">
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
            <p className="text-xs font-medium text-[#64748B]">{formatClockDate(now)}</p>
            <p className="mt-1 font-mono text-4xl font-semibold tracking-tight tabular-nums text-[#0F172A] sm:text-[44px] sm:leading-none">
              {formatTime(now)}
            </p>

            <div className="mt-5">
              <p className="mb-2 text-xs font-medium text-[#475569]">Modalidad de marcación</p>
              <div
                className="grid grid-cols-3 gap-1 rounded-lg bg-[#F1F5F9] p-1"
                role="group"
                aria-label="Modalidad de marcación"
              >
                {(
                  [
                    { id: 'AUTO', label: 'Automático' },
                    { id: 'INGRESO', label: 'Ingreso' },
                    { id: 'SALIDA', label: 'Salida' },
                  ] as Array<{ id: PunchMode; label: string }>
                ).map((item) => {
                  const active = punchMode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setPunchMode(item.id)}
                      className={`whitespace-nowrap rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
                        active
                          ? item.id === 'INGRESO'
                            ? 'bg-white text-[#15803D] shadow-sm'
                            : item.id === 'SALIDA'
                            ? 'bg-white text-[#B45309] shadow-sm'
                            : 'bg-white text-[#0F172A] shadow-sm'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-6 grid grid-cols-3 divide-x divide-[#E2E8F0] border-t border-[#E2E8F0] pt-5">
              <div className="pr-3">
                <p className="text-xs text-[#64748B]">En turno</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#0F172A]">
                  {todayMetrics.presentes}
                </p>
              </div>
              <div className="px-3">
                <p className="text-xs text-[#64748B]">Ingresos hoy</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#15803D]">
                  {todayMetrics.ingresos}
                </p>
              </div>
              <div className="pl-3">
                <p className="text-xs text-[#64748B]">Salidas hoy</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#B45309]">
                  {todayMetrics.salidas}
                </p>
              </div>
            </div>

            {todayMetrics.salidasOmitidas > 0 && (
              <p className="mt-4 border-t border-[#F1F5F9] pt-3 text-xs text-[#B45309]">
                {todayMetrics.salidasOmitidas}{' '}
                {todayMetrics.salidasOmitidas === 1
                  ? 'persona con salida omitida de un turno anterior.'
                  : 'personas con salida omitida de turnos anteriores.'}
              </p>
            )}
          </div>

          <div className="flex-1 rounded-2xl border border-[#E2E8F0] bg-white p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#0F172A]">Últimas marcaciones</h2>
              <span className="font-mono text-xs tabular-nums text-[#64748B]">
                {todayMetrics.totalHoy} hoy
              </span>
            </div>

            {recentRecords.length === 0 ? (
              <p className="mt-6 text-center text-sm text-[#64748B]">
                Aún no hay ingresos ni salidas registrados.
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-[#F1F5F9]">
                {recentRecords.map((rec) => {
                  const photo = employeePhotoMap.get(rec.employeeId);
                  return (
                    <li key={rec.id} className="flex items-center gap-3 py-3 first:pt-1 last:pb-0">
                      <div className="h-9 w-9 shrink-0 overflow-hidden rounded-full bg-[#E2E8F0]">
                        {photo ? (
                          <img src={photo} alt={rec.employeeName} className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-[#475569]">
                            {rec.employeeName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-[#0F172A]">
                          {rec.employeeName}
                        </p>
                        <p
                          className={`truncate text-xs font-medium ${
                            rec.type === 'INGRESO' ? 'text-[#15803D]' : 'text-[#B45309]'
                          }`}
                        >
                          {rec.type === 'INGRESO' ? 'Ingreso' : 'Salida'}
                          <span className="font-normal text-[#64748B]">
                            {rec.note
                              ? ` · ${rec.note.includes('turno noche') ? 'Turno noche' : rec.note.includes('omitida') ? 'Salida previa omitida' : rec.method === 'MANUAL' ? 'Manual' : ''}`
                              : rec.method === 'MANUAL'
                              ? ' · Manual'
                              : rec.confidence !== null
                              ? ` · ${rec.confidence}%`
                              : ''}
                          </span>
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="block font-mono text-xs tabular-nums text-[#334155]">
                          {formatTime(rec.timestamp)}
                        </span>
                        {rec.dateKey !== getTodayKey() && (
                          <span className="block font-mono text-[10px] tabular-nums text-[#94A3B8]">
                            {formatDateDayMonth(rec.dateKey)}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}

function drawFaceOverlay(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; width: number; height: number },
  canvasWidth: number,
  mirror: boolean,
  color: string,
  label: string,
  progress: number
) {
  const x = mirror ? canvasWidth - box.x - box.width : box.x;
  const { y, width, height } = box;
  const len = Math.max(20, Math.min(36, width * 0.2));

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.moveTo(x, y + len);
  ctx.lineTo(x, y);
  ctx.lineTo(x + len, y);

  ctx.moveTo(x + width - len, y);
  ctx.lineTo(x + width, y);
  ctx.lineTo(x + width, y + len);

  ctx.moveTo(x, y + height - len);
  ctx.lineTo(x, y + height);
  ctx.lineTo(x + len, y + height);

  ctx.moveTo(x + width - len, y + height);
  ctx.lineTo(x + width, y + height);
  ctx.lineTo(x + width, y + height - len);
  ctx.stroke();

  if (progress > 0 && progress < 1) {
    const barY = y + height + 8;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.fillRect(x, barY, width, 6);
    ctx.fillStyle = color;
    ctx.fillRect(x, barY, width * progress, 6);
  }

  if (label) {
    ctx.font = '600 14px "Plus Jakarta Sans", system-ui, sans-serif';
    const textW = ctx.measureText(label).width;
    const padX = 10;
    const pillH = 26;
    const lx = Math.max(6, Math.min(canvasWidth - textW - padX * 2 - 6, x));
    const ly = Math.max(8, y - pillH - 8);

    ctx.fillStyle = 'rgba(11, 17, 32, 0.84)';
    ctx.fillRect(lx, ly, textW + padX * 2, pillH);
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, lx + padX, ly + pillH / 2 + 0.5);
  }

  ctx.restore();
}
