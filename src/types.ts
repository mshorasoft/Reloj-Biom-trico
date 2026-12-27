export type AppView = 'terminal' | 'registros' | 'personal' | 'ajustes';

export type PunchType = 'INGRESO' | 'SALIDA';

export type PunchMode = 'AUTO' | 'INGRESO' | 'SALIDA';

export type PunchMethod = 'BIOMETRICO' | 'MANUAL';

export interface Employee {
  id: string;
  code: string; // Legajo o DNI
  name: string;
  department: string; // Área o cargo
  descriptors: number[][]; // 128-dim float arrays stored as plain arrays
  photo: string; // Data URL thumbnail (160x160 JPEG)
  active: boolean;
  createdAt: string; // ISO
  updatedAt: string; // ISO
}

export interface AttendanceRecord {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  type: PunchType;
  timestamp: string; // ISO
  dateKey: string; // YYYY-MM-DD (local time)
  method: PunchMethod;
  confidence: number | null; // 0-100 percentage for biometric punches
  distance: number | null; // Euclidean distance
  note: string;
}

export interface AppSettings {
  companyName: string;
  matchThreshold: number; // Euclidean distance threshold (lower = stricter), default 0.45
  confirmFrames: number; // Consecutive matching frames required, default 4
  cooldownSeconds: number; // Seconds before same person can punch again, default 60
  maxShiftHours: number; // Max hours an open INGRESO stays valid for overnight SALIDA (default 16)
  requireSingleFace: boolean; // Block punch if >1 face detected
  checkBrightness: boolean; // Warn if camera frame is too dark / backlit / overexposed
  checkSharpness: boolean; // Reject blurry/motion-blurred frames
  minBrightness: number; // 0-255 average luminance
  minSharpness: number; // Laplacian variance threshold
  useMultiFrameFusion: boolean; // Average 128D descriptors across confirmFrames before final match
  voiceEnabled: boolean; // Speak confirmation in Spanish
  voiceName: string; // Preferred SpeechSynthesis voice URI/name (empty = auto Spanish)
  chimeEnabled: boolean; // Play Web Audio confirmation chime
  mirrorCamera: boolean; // Horizontally mirror webcam feed
  showLandmarks: boolean; // Draw subtle face tracking brackets/points
  deviceId: string; // Selected webcam deviceId (empty = default)
  autoDownloadDailyEnd: boolean;
  defaultPunchMode: PunchMode;
  autoExcelOnPunch: boolean; // Auto-write linked .xlsx file whenever a punch is saved
  googleSheetId: string; // Linked Google Sheets file ID in Drive (non-secret)
  googleSheetTitle: string; // Display title of linked spreadsheet
  googleSheetAutoSync: boolean; // Explicitly confirmed auto-sync on every punch
  lastGoogleSyncAt: string; // ISO timestamp of last successful Drive/Sheets update
}

export const DEFAULT_SETTINGS: AppSettings = {
  companyName: 'Mi Empresa',
  matchThreshold: 0.45,
  confirmFrames: 4,
  cooldownSeconds: 60,
  maxShiftHours: 16,
  requireSingleFace: true,
  checkBrightness: true,
  checkSharpness: true,
  minBrightness: 42,
  minSharpness: 22,
  useMultiFrameFusion: true,
  voiceEnabled: true,
  voiceName: '',
  chimeEnabled: true,
  mirrorCamera: true,
  showLandmarks: true,
  deviceId: '',
  autoDownloadDailyEnd: false,
  defaultPunchMode: 'AUTO',
  autoExcelOnPunch: true,
  googleSheetId: '',
  googleSheetTitle: '',
  googleSheetAutoSync: false,
  lastGoogleSyncAt: '',
};

export interface DailySummaryRow {
  key: string;
  dateKey: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  department: string;
  firstIn: string | null; // ISO
  lastOut: string | null; // ISO
  lastOutDayOffset: number; // 0 = same day, 1 = next day (night shift), etc.
  punchCount: number;
  workedMinutes: number;
  status: 'En turno' | 'Jornada cerrada' | 'Salida omitida' | 'Incompleto';
}

export interface ToastNotice {
  id: number;
  tone: 'success' | 'warning' | 'error' | 'info';
  message: string;
}

export interface BackupPayload {
  version: 1;
  exportedAt: string;
  companyName: string;
  employees: Employee[];
  records: AttendanceRecord[];
  settings?: Partial<AppSettings>;
}
