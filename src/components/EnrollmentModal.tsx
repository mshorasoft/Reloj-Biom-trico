import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSettings, Employee } from '../types';
import {
  captureFaceThumbnail,
  checkEnrollmentConsistency,
  computeFaceSharpness,
  computeLightingStats,
  detectFacesInVideo,
  findDuplicateFace,
  getScreenYaw,
  loadFaceModels,
  type DetectedFaceInfo,
} from '../lib/biometrics';
import { playSampleCapturedChime, speakEnrollmentPrompt, unlockAudio } from '../lib/audio';

interface EnrollmentModalProps {
  open: boolean;
  editingEmployee: Employee | null;
  employees: Employee[];
  settings: AppSettings;
  onSave: (employee: Employee) => Promise<void>;
  onClose: () => void;
}

interface CapturedSample {
  descriptor: number[];
  photo: string;
  label: string;
}

const GUIDE_STEPS = [
  { key: 'front', title: '1. De frente', hint: 'Mirá directo a la cámara con expresión natural' },
  { key: 'left', title: '2. Giro suave izquierda', hint: 'Girá levemente la cabeza hacia la izquierda' },
  { key: 'right', title: '3. Giro suave derecha', hint: 'Girá levemente la cabeza hacia la derecha' },
  { key: 'extra1', title: '4. Extra (opcional)', hint: 'Con otra luz, leve sonrisa, barba o anteojos' },
  { key: 'extra2', title: '5. Extra (opcional)', hint: 'Otra toma frontal para máxima precisión' },
] as const;

type PoseZone = 'left' | 'front' | 'right' | 'any';

const AUTO_HOLD_FRAMES = 3; // ~450ms steady target pose triggers hands-free capture
const AUTO_CAPTURE_COOLDOWN_MS = 1000;

function getStepTargetPose(stepIndex: number): PoseZone {
  if (stepIndex === 0) return 'front';
  if (stepIndex === 1) return 'left';
  if (stepIndex === 2) return 'right';
  return 'any';
}

function evaluatePose(
  screenYaw: number,
  target: PoseZone
): { ok: boolean; message: string; detectedZone: 'left' | 'front' | 'right' } {
  const detectedZone: 'left' | 'front' | 'right' =
    screenYaw <= -0.18 ? 'left' : screenYaw >= 0.18 ? 'right' : 'front';

  if (target === 'front') {
    if (Math.abs(screenYaw) <= 0.18) {
      return { ok: true, message: 'Rostro centrado — mantenete quieto', detectedZone };
    }
    return {
      ok: false,
      message:
        screenYaw < 0
          ? 'Centrá la mirada hacia el frente →'
          : '← Centrá la mirada hacia el frente',
      detectedZone,
    };
  }

  if (target === 'left') {
    if (screenYaw <= -0.18 && screenYaw >= -0.92) {
      return { ok: true, message: 'Giro izquierdo detectado — ¡listo!', detectedZone };
    }
    if (screenYaw > 0.15) {
      return {
        ok: false,
        message: 'Giraste a la derecha — girá hacia la izquierda ←',
        detectedZone,
      };
    }
    if (screenYaw < -0.92) {
      return {
        ok: false,
        message: 'Volvé apenas hacia el centro para ver ambos rasgos',
        detectedZone,
      };
    }
    return {
      ok: false,
      message: '← Girá suavemente la cabeza hacia la izquierda',
      detectedZone,
    };
  }

  if (target === 'right') {
    if (screenYaw >= 0.18 && screenYaw <= 0.92) {
      return { ok: true, message: 'Giro derecho detectado — ¡listo!', detectedZone };
    }
    if (screenYaw < -0.15) {
      return {
        ok: false,
        message: 'Giraste a la izquierda — girá hacia la derecha →',
        detectedZone,
      };
    }
    if (screenYaw > 0.92) {
      return {
        ok: false,
        message: 'Volvé apenas hacia el centro para ver ambos rasgos',
        detectedZone,
      };
    }
    return {
      ok: false,
      message: 'Girá suavemente la cabeza hacia la derecha →',
      detectedZone,
    };
  }

  if (Math.abs(screenYaw) <= 0.92) {
    return { ok: true, message: 'Rostro nítido — listo para captura extra', detectedZone };
  }
  return { ok: false, message: 'Volvé un poco hacia el centro', detectedZone };
}

export function EnrollmentModal({
  open,
  editingEmployee,
  employees,
  settings,
  onSave,
  onClose,
}: EnrollmentModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const latestFaceRef = useRef<DetectedFaceInfo | null>(null);
  const poseHoldRef = useRef<number>(0);
  const lastStepRef = useRef<number>(0);
  const captureCooldownUntilRef = useRef<number>(0);
  const capturingRef = useRef<boolean>(false);

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [department, setDepartment] = useState('');
  const [active, setActive] = useState(true);
  const [samples, setSamples] = useState<CapturedSample[]>([]);
  const [primaryPhoto, setPrimaryPhoto] = useState('');

  const [autoCapture, setAutoCapture] = useState(true);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelsReady, setModelsReady] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [qualityMsg, setQualityMsg] = useState('Iniciando cámara...');
  const [qualityOk, setQualityOk] = useState(false);
  const [liveYaw, setLiveYaw] = useState(0);
  const [hasSingleFace, setHasSingleFace] = useState(false);
  const [autoProgress, setAutoProgress] = useState(0);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [cameraSession, setCameraSession] = useState(0);

  // Refs kept in sync so the detection loop never restarts camera between captures
  const samplesRef = useRef(samples);
  const autoCaptureRef = useRef(autoCapture);
  const settingsRef = useRef(settings);
  const handleCaptureRef = useRef<(isAuto?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    samplesRef.current = samples;
    if (samples.length !== lastStepRef.current) {
      lastStepRef.current = samples.length;
      poseHoldRef.current = 0;
      setAutoProgress(0);
    }
  }, [samples]);

  useEffect(() => {
    autoCaptureRef.current = autoCapture;
    if (!autoCapture) {
      poseHoldRef.current = 0;
      setAutoProgress(0);
    }
  }, [autoCapture]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setDuplicateWarning(null);
    setCameraError(null);
    setModelsError(null);
    setAutoProgress(0);
    setLiveYaw(0);
    setHasSingleFace(false);
    poseHoldRef.current = 0;
    captureCooldownUntilRef.current = Date.now() + 600;
    capturingRef.current = false;

    if (editingEmployee) {
      setName(editingEmployee.name);
      setCode(editingEmployee.code);
      setDepartment(editingEmployee.department);
      setActive(editingEmployee.active);
      setPrimaryPhoto(editingEmployee.photo);
      setSamples(
        editingEmployee.descriptors.map((descriptor, idx) => ({
          descriptor,
          photo: idx === 0 ? editingEmployee.photo : '',
          label: GUIDE_STEPS[idx]?.title ?? `Muestra ${idx + 1}`,
        }))
      );
    } else {
      setName('');
      setCode('');
      setDepartment('');
      setActive(true);
      setPrimaryPhoto('');
      setSamples([]);
    }
  }, [open, editingEmployee]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const start = async () => {
      try {
        await loadFaceModels();
        if (!cancelled) setModelsReady(true);
      } catch {
        if (!cancelled) {
          setModelsError('No se pudieron cargar los modelos faciales locales. Recargá la página.');
        }
        return;
      }

      try {
        const videoConstraints: MediaTrackConstraints = {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, min: 15 },
          facingMode: 'user',
        };
        if (settings.deviceId) {
          videoConstraints.deviceId = { exact: settings.deviceId };
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCameraError(null);
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? 'Permiso de cámara denegado. Habilitá la webcam en el navegador para enrolar rostros.'
            : 'No se encontró una cámara web disponible o está en uso por otra aplicación.';
        setCameraError(msg);
      }
    };

    void start();

    return () => {
      cancelled = true;
      latestFaceRef.current = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [open, settings.deviceId, cameraSession]);

  const handleCapture = useCallback(
    async (isAuto = false) => {
      const video = videoRef.current;
      const face = latestFaceRef.current;
      const currentSamples = samplesRef.current;
      const cfg = settingsRef.current;
      if (!video || !face || capturingRef.current) return;
      if (currentSamples.length >= 5) return;

      capturingRef.current = true;
      setCapturing(true);
      setFormError(null);
      setDuplicateWarning(null);
      poseHoldRef.current = 0;
      setAutoProgress(0);
      captureCooldownUntilRef.current = Date.now() + AUTO_CAPTURE_COOLDOWN_MS;

      try {
        const descriptorArr = Array.from(face.descriptor);

        // Relaxed consistency gate (0.68) so valid 30-45 degree side profiles pass
        // while still blocking a completely different person.
        if (
          currentSamples.length > 0 &&
          !checkEnrollmentConsistency(
            descriptorArr,
            currentSamples.map((s) => s.descriptor),
            0.68
          )
        ) {
          setFormError(
            'Esta captura no coincide con las muestras anteriores. Mantené a la misma persona frente a la cámara.'
          );
          if (isAuto) {
            captureCooldownUntilRef.current = Date.now() + 1600;
          }
          return;
        }

        const duplicate = findDuplicateFace(
          descriptorArr,
          employees,
          editingEmployee?.id,
          Math.min(0.43, cfg.matchThreshold)
        );
        if (duplicate) {
          setDuplicateWarning(
            `Este rostro coincide con ${duplicate.employee.name}${
              duplicate.employee.code ? ` (${duplicate.employee.code})` : ''
            }. Verificá no duplicar a la misma persona.`
          );
        }

        const photo = captureFaceThumbnail(video, face.box, cfg.mirrorCamera);
        const capturedIndex = currentSamples.length;
        const stepLabel = GUIDE_STEPS[capturedIndex]?.title ?? `Muestra ${capturedIndex + 1}`;
        setSamples((prev) => [...prev, { descriptor: descriptorArr, photo, label: stepLabel }]);
        if (!primaryPhoto && photo) {
          setPrimaryPhoto(photo);
        }

        if (cfg.chimeEnabled) {
          playSampleCapturedChime();
        }
        if (cfg.voiceEnabled) {
          if (capturedIndex === 0) {
            speakEnrollmentPrompt('Listo. Ahora girá suavemente hacia la izquierda', cfg.voiceName);
          } else if (capturedIndex === 1) {
            speakEnrollmentPrompt('Perfecto. Ahora girá suavemente hacia la derecha', cfg.voiceName);
          } else if (capturedIndex === 2) {
            speakEnrollmentPrompt('Excelente. Las tres muestras están listas', cfg.voiceName);
          }
        }
      } finally {
        window.setTimeout(() => {
          capturingRef.current = false;
          setCapturing(false);
        }, 200);
      }
    },
    [employees, editingEmployee?.id, primaryPhoto]
  );

  useEffect(() => {
    handleCaptureRef.current = handleCapture;
  }, [handleCapture]);

  // Continuous AI pose-detection loop with hands-free auto-capture for steps 1-3
  useEffect(() => {
    if (!open || !modelsReady || cameraError) return;
    let activeLoop = true;
    let timeoutId: number | null = null;

    const tick = async () => {
      if (!activeLoop) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const cfg = settingsRef.current;
      const currentStepIndex = samplesRef.current.length;
      const targetPose = getStepTargetPose(currentStepIndex);
      const allCoreDone = currentStepIndex >= 3;
      const inCooldown = Date.now() < captureCooldownUntilRef.current;

      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0) {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          try {
            const faces = await detectFacesInVideo(video, 0.58, cfg.checkBrightness);
            if (!activeLoop) return;

            if (faces.length === 0) {
              latestFaceRef.current = null;
              poseHoldRef.current = 0;
              setHasSingleFace(false);
              setAutoProgress(0);
              setQualityOk(false);
              setQualityMsg(
                currentStepIndex >= 5
                  ? 'Máximo de 5 muestras alcanzado. Podés guardar el perfil'
                  : 'Ubicá el rostro dentro del encuadre'
              );
            } else if (faces.length > 1) {
              latestFaceRef.current = null;
              poseHoldRef.current = 0;
              setHasSingleFace(false);
              setAutoProgress(0);
              setQualityOk(false);
              setQualityMsg('Se detectó más de un rostro. Solo una persona en cámara');
              for (const f of faces) {
                drawBracket(ctx, f.box, canvas.width, cfg.mirrorCamera, '#DC2626');
              }
            } else {
              const face = faces[0];
              const screenYaw = getScreenYaw(face.yawEstimate, cfg.mirrorCamera);
              setHasSingleFace(true);
              setLiveYaw(screenYaw);

              const lighting = computeLightingStats(video, face.box, cfg.minBrightness);
              const sharpness = computeFaceSharpness(video, face.box);
              const isSideStep = targetPose === 'left' || targetPose === 'right';
              const minSharpnessForStep = isSideStep
                ? Math.max(8, cfg.minSharpness * 0.78)
                : cfg.minSharpness;

              let ok = true;
              let msg = '';
              let color = '#16A34A';
              let poseMatched = false;

              if (currentStepIndex >= 5) {
                ok = false;
                msg = 'Ya tenés las 5 muestras. Presioná Registrar persona';
                color = '#16A34A';
              } else if (face.sizeRatio < 0.13) {
                ok = false;
                msg = 'Acercate un poco más a la cámara';
                color = '#D97706';
              } else if (face.centerOffset > 0.28) {
                ok = false;
                msg = 'Centrá el rostro en el recuadro';
                color = '#D97706';
              } else if (lighting.isBacklit) {
                ok = false;
                msg = 'Contraluz detectado. Iluminá el rostro de frente';
                color = '#D97706';
              } else if (lighting.isTooDark) {
                ok = false;
                msg = 'Iluminación baja. Buscá mejor luz frontal';
                color = '#D97706';
              } else if (lighting.isOverexposed) {
                ok = false;
                msg = 'Exceso de brillo sobre el rostro';
                color = '#D97706';
              } else if (cfg.checkSharpness && sharpness < minSharpnessForStep) {
                ok = false;
                msg = 'Imagen algo movida. Quedate un instante quieto';
                color = '#D97706';
              } else if (face.rollDeg > 32) {
                ok = false;
                msg = 'Mantené la cabeza derecha (sin inclinar hacia el hombro)';
                color = '#D97706';
              } else if (face.score < 0.65) {
                ok = false;
                msg = 'Mantené el rostro visible y estable';
                color = '#D97706';
              } else {
                const poseCheck = evaluatePose(screenYaw, targetPose);
                poseMatched = poseCheck.ok;
                ok = poseCheck.ok;
                msg = allCoreDone && poseCheck.ok
                  ? '¡3 poses principales completas! Podés guardar o tomar un extra'
                  : poseCheck.message;
                color = poseCheck.ok ? '#16A34A' : '#3B82F6';
              }

              latestFaceRef.current = ok ? face : null;
              setQualityOk(ok);
              setQualityMsg(msg);
              drawBracket(ctx, face.box, canvas.width, cfg.mirrorCamera, color);

              // Hands-free AI auto-capture for core poses 0, 1, 2
              if (
                ok &&
                poseMatched &&
                !allCoreDone &&
                autoCaptureRef.current &&
                !capturingRef.current &&
                !inCooldown
              ) {
                poseHoldRef.current += 1;
                const progress = Math.min(1, poseHoldRef.current / AUTO_HOLD_FRAMES);
                setAutoProgress(progress);
                if (poseHoldRef.current >= AUTO_HOLD_FRAMES) {
                  poseHoldRef.current = 0;
                  setAutoProgress(0);
                  void handleCaptureRef.current(true);
                }
              } else {
                poseHoldRef.current = Math.max(0, poseHoldRef.current - 1);
                setAutoProgress(
                  poseHoldRef.current > 0 && !allCoreDone
                    ? Math.min(1, poseHoldRef.current / AUTO_HOLD_FRAMES)
                    : 0
                );
              }
            }
          } catch {
            // Skip occasional frame error
          }
        }
      }

      if (activeLoop) {
        timeoutId = window.setTimeout(() => {
          void tick();
        }, 145);
      }
    };

    void tick();

    return () => {
      activeLoop = false;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [open, modelsReady, cameraError]);

  const handleRemoveSample = (index: number) => {
    poseHoldRef.current = 0;
    setAutoProgress(0);
    captureCooldownUntilRef.current = Date.now() + 900;
    setSamples((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (index === 0) {
        const nextWithPhoto = next.find((s) => s.photo);
        setPrimaryPhoto(nextWithPhoto?.photo ?? '');
      }
      return next;
    });
  };

  const handleClearSamples = () => {
    poseHoldRef.current = 0;
    setAutoProgress(0);
    captureCooldownUntilRef.current = Date.now() + 700;
    setSamples([]);
    setPrimaryPhoto('');
    setDuplicateWarning(null);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedCode = code.trim();
    if (!trimmedName) {
      setFormError('Ingresá el nombre completo de la persona.');
      return;
    }

    if (trimmedCode) {
      const existingCode = employees.find(
        (emp) =>
          emp.id !== editingEmployee?.id &&
          emp.code.trim().toLowerCase() === trimmedCode.toLowerCase()
      );
      if (existingCode) {
        setFormError(
          `Ya existe otra persona con el legajo/DNI "${trimmedCode}" (${existingCode.name}).`
        );
        return;
      }
    }

    if (samples.length < 3) {
      setFormError('Capturá al menos 3 muestras faciales para evitar errores de reconocimiento.');
      return;
    }

    setIsSaving(true);
    try {
      const now = new Date().toISOString();
      const employee: Employee = {
        id: editingEmployee?.id ?? crypto.randomUUID(),
        name: trimmedName,
        code: trimmedCode,
        department: department.trim(),
        descriptors: samples.map((s) => s.descriptor),
        photo: primaryPhoto || samples.find((s) => s.photo)?.photo || '',
        active,
        createdAt: editingEmployee?.createdAt ?? now,
        updatedAt: now,
      };
      await onSave(employee);
      onClose();
    } catch {
      setFormError('No se pudo guardar el registro biométrico. Intentá nuevamente.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!open) return null;

  const currentStepIndex = samples.length;
  const currentStep = GUIDE_STEPS[Math.min(currentStepIndex, GUIDE_STEPS.length - 1)];
  const targetPose = getStepTargetPose(currentStepIndex);
  const allCoreDone = currentStepIndex >= 3;
  // Gauge marker position in [4%, 96%] matching screenYaw in [-0.75, 0.75]
  const clampedMarkerPct = Math.max(6, Math.min(94, 50 + (liveYaw / 0.75) * 44));
  // Ellipse perimeter approximation for SVG strokeDashoffset progress ring
  const ringPerimeter = 2 * Math.PI * Math.sqrt((46 * 46 + 64 * 64) / 2);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/55 p-3 backdrop-blur-[2px] sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="enrollment-modal-title"
      onClick={unlockAudio}
    >
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] px-6 py-4">
          <div>
            <h2 id="enrollment-modal-title" className="text-lg font-semibold text-[#0F172A]">
              {editingEmployee ? 'Actualizar perfil biométrico' : 'Registrar nueva persona'}
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              La cámara detecta automáticamente tus giros y captura las 3 poses principales sin tocar nada.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-2 text-[#64748B] transition-colors hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            aria-label="Cerrar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="grid flex-1 grid-cols-1 gap-6 overflow-y-auto p-6 lg:grid-cols-12"
        >
          <div className="flex flex-col gap-3 lg:col-span-7">
            <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-[#0B1120]">
              <video
                ref={videoRef}
                playsInline
                muted
                className={`h-full w-full object-cover ${
                  settings.mirrorCamera ? '-scale-x-100' : ''
                }`}
              />
              <canvas
                ref={canvasRef}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover"
              />

              {capturing && (
                <div className="pointer-events-none absolute inset-0 bg-white/45 transition-opacity" />
              )}

              {/* Top 3-zone live AI head-pose radar */}
              {!cameraError && !modelsError && modelsReady && (
                <div className="pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-4 pb-6 pt-3">
                  <div className="mx-auto max-w-sm">
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-medium">
                      {(
                        [
                          { id: 'left', label: 'Izquierda', idx: 1 },
                          { id: 'front', label: 'Frente', idx: 0 },
                          { id: 'right', label: 'Derecha', idx: 2 },
                        ] as const
                      ).map((zone) => {
                        const done = samples.length > zone.idx;
                        const isTarget = !allCoreDone && targetPose === zone.id;
                        return (
                          <div
                            key={zone.id}
                            className={`flex items-center justify-center gap-1 rounded-md border px-2 py-1 transition-colors ${
                              done
                                ? 'border-[#4ADE80]/60 bg-[#14532D]/70 text-[#BBF7D0]'
                                : isTarget
                                ? qualityOk
                                  ? 'border-[#4ADE80] bg-[#16A34A]/85 text-white'
                                  : 'border-[#60A5FA] bg-[#1D4ED8]/75 text-white'
                                : 'border-white/15 bg-black/35 text-white/60'
                            }`}
                          >
                            {done && <Check className="h-3 w-3 shrink-0" />}
                            {!done && zone.id === 'left' && (
                              <ArrowLeft className="h-3 w-3 shrink-0" />
                            )}
                            <span>{zone.label}</span>
                            {!done && zone.id === 'right' && (
                              <ArrowRight className="h-3 w-3 shrink-0" />
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Live yaw gauge track */}
                    <div className="relative mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                      <div
                        className="h-full w-3 -translate-x-1/2 rounded-full transition-[left] duration-100 ease-out"
                        style={{
                          position: 'absolute',
                          left: `${clampedMarkerPct}%`,
                          backgroundColor: !hasSingleFace
                            ? 'rgba(255,255,255,0.35)'
                            : qualityOk
                            ? '#4ADE80'
                            : '#60A5FA',
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Guide oval + SVG auto-capture progress ring */}
              {!cameraError && modelsReady && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <svg
                    viewBox="0 0 120 150"
                    className="h-[68%] w-auto"
                    aria-hidden="true"
                  >
                    <ellipse
                      cx="60"
                      cy="75"
                      rx="46"
                      ry="64"
                      fill="none"
                      stroke={qualityOk ? 'rgba(74,222,128,0.55)' : 'rgba(255,255,255,0.28)'}
                      strokeWidth="1.2"
                      strokeDasharray={qualityOk ? 'none' : '4 3'}
                    />
                    {autoProgress > 0 && (
                      <ellipse
                        cx="60"
                        cy="75"
                        rx="46"
                        ry="64"
                        fill="none"
                        stroke="#4ADE80"
                        strokeWidth="3.2"
                        strokeLinecap="round"
                        strokeDasharray={ringPerimeter}
                        strokeDashoffset={ringPerimeter * (1 - autoProgress)}
                        transform="rotate(-90 60 75)"
                        className="transition-[stroke-dashoffset] duration-150 ease-linear"
                      />
                    )}
                  </svg>
                </div>
              )}

              {/* Bottom direction scrim */}
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent px-4 pb-3 pt-8">
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <p
                      className={`text-sm font-medium ${
                        qualityOk ? 'text-[#86EFAC]' : 'text-white'
                      }`}
                    >
                      {cameraError || modelsError || qualityMsg}
                    </p>
                    {!cameraError && !modelsError && samples.length < 5 && (
                      <p className="mt-0.5 text-xs text-white/80">
                        {currentStep.title} — {currentStep.hint}
                      </p>
                    )}
                  </div>
                  {!allCoreDone && autoCapture && autoProgress > 0 && (
                    <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#86EFAC]">
                      {Math.round(autoProgress * 100)}%
                    </span>
                  )}
                </div>
              </div>

              {(cameraError || modelsError) && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0B1120]/95 p-6 text-center text-white">
                  <Camera className="h-9 w-9 text-[#94A3B8]" />
                  <p className="max-w-sm text-sm text-[#E2E8F0]">{cameraError || modelsError}</p>
                  <button
                    type="button"
                    onClick={() => setCameraSession((s) => s + 1)}
                    className="inline-flex items-center gap-2 rounded-lg bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F1F5F9]"
                  >
                    <RefreshCw className="h-4 w-4" />
                    Reintentar cámara
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCapture(false)}
                  disabled={
                    !qualityOk ||
                    samples.length >= 5 ||
                    Boolean(cameraError) ||
                    !modelsReady ||
                    capturing
                  }
                  className="inline-flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B]"
                >
                  <Camera className="h-4 w-4" />
                  Capturar ({samples.length}/5)
                </button>
                <button
                  type="button"
                  onClick={() => setAutoCapture((v) => !v)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border px-3 py-2.5 text-xs font-medium transition-colors ${
                    autoCapture
                      ? 'border-[#16A34A]/40 bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]'
                      : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-[#F8FAFC]'
                  }`}
                  title="Captura automáticamente cada pose cuando detecta el giro correcto"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Auto-captura: {autoCapture ? 'Activa' : 'Manual'}
                </button>
                {samples.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearSamples}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2.5 text-sm font-medium text-[#475569] transition-colors hover:bg-[#F8FAFC] hover:text-[#0F172A]"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Rehacer
                  </button>
                )}
              </div>
              <span className="font-mono text-xs tabular-nums text-[#64748B]">
                Mínimo: 3 muestras
              </span>
            </div>

            {duplicateWarning && (
              <div className="rounded-lg border border-[#F59E0B]/40 bg-[#FFFBEB] px-3.5 py-2.5 text-xs leading-relaxed text-[#92400E]">
                {duplicateWarning}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-4 lg:col-span-5">
            <div className="space-y-3.5">
              <div>
                <label htmlFor="emp-name" className="block text-xs font-medium text-[#334155]">
                  Nombre completo *
                </label>
                <input
                  id="emp-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ej: Laura Martínez"
                  className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="emp-code" className="block text-xs font-medium text-[#334155]">
                    Legajo / DNI
                  </label>
                  <input
                    id="emp-code"
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Ej: 1042"
                    className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 font-mono text-sm text-[#0F172A] placeholder:font-sans placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                  />
                </div>
                <div>
                  <label htmlFor="emp-dept" className="block text-xs font-medium text-[#334155]">
                    Área / Cargo
                  </label>
                  <input
                    id="emp-dept"
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="Ej: Administración"
                    className="mt-1 w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-sm text-[#334155]">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                Habilitado para fichar en el terminal
              </label>
            </div>

            <div className="border-t border-[#E2E8F0] pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#0F172A]">Muestras capturadas</h3>
                <span className="font-mono text-xs tabular-nums text-[#64748B]">
                  {samples.length} / 5
                </span>
              </div>

              {samples.length === 0 ? (
                <p className="mt-2.5 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-5 text-center text-xs text-[#64748B]">
                  Mirá al frente y seguí la guía superior: las fotos se capturan solas.
                </p>
              ) : (
                <div className="mt-2.5 grid grid-cols-5 gap-2">
                  {samples.map((sample, idx) => (
                    <div
                      key={idx}
                      className="group relative aspect-square overflow-hidden rounded-lg border border-[#E2E8F0] bg-[#0F172A]"
                    >
                      {sample.photo ? (
                        <img
                          src={sample.photo}
                          alt={`Muestra ${idx + 1}`}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center font-mono text-[11px] text-[#CBD5E1]">
                          #{idx + 1}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => handleRemoveSample(idx)}
                        className="absolute right-0.5 top-0.5 rounded bg-black/70 p-0.5 text-white opacity-0 transition-opacity hover:bg-[#DC2626] group-hover:opacity-100"
                        aria-label={`Eliminar muestra ${idx + 1}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                      <span className="absolute bottom-0.5 left-0.5 rounded bg-black/65 px-1 font-mono text-[10px] text-white">
                        {idx + 1}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-3 space-y-1">
                {GUIDE_STEPS.slice(0, 3).map((step, i) => {
                  const done = i < samples.length;
                  const activeStep = i === samples.length;
                  return (
                    <div
                      key={step.key}
                      className={`flex items-center gap-2 text-xs ${
                        done
                          ? 'font-medium text-[#15803D]'
                          : activeStep
                          ? 'font-medium text-[#1D4ED8]'
                          : 'text-[#64748B]'
                      }`}
                    >
                      <Check
                        className={`h-3.5 w-3.5 shrink-0 ${
                          done ? 'opacity-100' : 'opacity-25'
                        }`}
                      />
                      <span>{step.title}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {formError && (
              <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#B91C1C]">
                {formError}
              </div>
            )}

            <div className="mt-auto flex items-center justify-end gap-3 border-t border-[#E2E8F0] pt-4">
              <button
                type="button"
                onClick={onClose}
                className="whitespace-nowrap shrink-0 rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#334155] transition-colors hover:bg-[#F8FAFC]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSaving || samples.length < 3}
                className={`whitespace-nowrap shrink-0 rounded-lg px-4 py-2 text-sm font-medium text-white transition-colors disabled:cursor-not-allowed disabled:bg-[#CBD5E1] disabled:text-[#64748B] ${
                  samples.length >= 3
                    ? 'bg-[#15803D] hover:bg-[#166534]'
                    : 'bg-[#0F172A] hover:bg-[#1E293B]'
                }`}
              >
                {isSaving
                  ? 'Guardando...'
                  : editingEmployee
                  ? 'Guardar cambios'
                  : 'Registrar persona'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function drawBracket(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; width: number; height: number },
  canvasWidth: number,
  mirror: boolean,
  color: string
) {
  const x = mirror ? canvasWidth - box.x - box.width : box.x;
  const { y, width, height } = box;
  const len = Math.max(18, Math.min(34, width * 0.18));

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
  ctx.restore();
}
