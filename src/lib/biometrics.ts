import * as faceapi from '@vladmandic/face-api';
import type { Employee } from '../types';

export type ModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface DetectedFaceInfo {
  box: { x: number; y: number; width: number; height: number };
  score: number;
  landmarks: { x: number; y: number }[];
  descriptor: Float32Array;
  yawEstimate: number; // Normalized horizontal head turn (~0 = frontal)
  rollDeg: number; // Head tilt in degrees (~0 = level)
  centerOffset: number; // Distance of face center from frame center
  sizeRatio: number; // Face width relative to video width
}

export interface LightingStats {
  faceBrightness: number; // 0-255
  backgroundBrightness: number; // 0-255
  clippedRatio: number; // Fraction of near-white pixels on face
  isTooDark: boolean;
  isOverexposed: boolean;
  isBacklit: boolean;
}

export interface FaceMatchResult {
  employee: Employee | null;
  distance: number;
  confidencePct: number;
  ambiguous: boolean;
}

export interface EmployeeCentroidEntry {
  employee: Employee;
  centroid: number[];
  samples: number[][];
}

let modelsLoaded = false;
let loadingPromise: Promise<void> | null = null;
let analysisCanvas: HTMLCanvasElement | null = null;
let enhancedCanvas: HTMLCanvasElement | null = null;
let cachedOverallBrightness = 128;
let lastBrightnessCheckTs = 0;

const MODEL_BASE_URL = '/models';

/**
 * Converts raw image yaw estimate to screen-space yaw:
 * negative = looking toward screen left, positive = looking toward screen right.
 */
export function getScreenYaw(rawYawEstimate: number, mirror: boolean): number {
  return mirror ? -rawYawEstimate : rawYawEstimate;
}

export function areModelsReady(): boolean {
  return modelsLoaded;
}

export async function loadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    // Prefer WebGL hardware acceleration on PC GPUs with safe fallback
    try {
      const tf = faceapi.tf as unknown as {
        setBackend?: (name: string) => Promise<boolean>;
        ready?: () => Promise<void>;
      };
      if (tf?.setBackend) {
        await tf.setBackend('webgl').catch(() => tf.setBackend?.('cpu'));
      }
      if (tf?.ready) {
        await tf.ready();
      }
    } catch {
      // Continue with default backend
    }

    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_BASE_URL),
      faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_BASE_URL),
      faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_BASE_URL),
    ]);
    modelsLoaded = true;
  })().catch((err) => {
    loadingPromise = null;
    throw err;
  });

  return loadingPromise;
}

/**
 * Normalizes a 128D face embedding to unit L2 length for consistent cosine/Euclidean geometry.
 */
export function normalizeDescriptor(vec: ArrayLike<number>): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  const out = new Array<number>(vec.length);
  if (norm < 1e-8) {
    for (let i = 0; i < vec.length; i++) out[i] = vec[i];
    return out;
  }
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

/**
 * Computes the average (centroid) descriptor from multiple frames or enrolled samples.
 * Dramatically cancels out single-frame webcam noise, exposure flicker, and micro-blur.
 */
export function averageDescriptors(vectors: ArrayLike<number>[]): number[] {
  if (vectors.length === 0) return [];
  const len = vectors[0].length;
  const sum = new Array<number>(len).fill(0);
  let validCount = 0;
  for (const vec of vectors) {
    if (vec.length !== len) continue;
    for (let i = 0; i < len; i++) sum[i] += vec[i];
    validCount += 1;
  }
  if (validCount === 0) return [];
  for (let i = 0; i < len; i++) sum[i] /= validCount;
  // Return plain mean (preserves native face-api Euclidean scale)
  return sum;
}

export function buildEmployeeCentroids(employees: Employee[]): EmployeeCentroidEntry[] {
  const result: EmployeeCentroidEntry[] = [];
  for (const emp of employees) {
    if (!emp.active) continue;
    const validSamples = emp.descriptors.filter((d) => d.length === 128);
    if (validSamples.length === 0) continue;
    result.push({
      employee: emp,
      centroid: averageDescriptors(validSamples),
      samples: validSamples,
    });
  }
  return result;
}

function getDetectionInput(
  video: HTMLVideoElement,
  boostLowLight: boolean
): HTMLVideoElement | HTMLCanvasElement {
  if (!boostLowLight) return video;
  if (!enhancedCanvas) {
    enhancedCanvas = document.createElement('canvas');
  }
  const w = video.videoWidth;
  const h = video.videoHeight;
  enhancedCanvas.width = w;
  enhancedCanvas.height = h;
  const ctx = enhancedCanvas.getContext('2d');
  if (!ctx) return video;
  // Gentle luminance & contrast boost helps the neural network in dim entrances
  ctx.filter = 'brightness(1.22) contrast(1.08)';
  ctx.drawImage(video, 0, 0, w, h);
  ctx.filter = 'none';
  return enhancedCanvas;
}

export async function detectFacesInVideo(
  video: HTMLVideoElement,
  minConfidence = 0.66,
  enableLowLightBoost = false
): Promise<DetectedFaceInfo[]> {
  if (!modelsLoaded || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return [];
  }

  let input: HTMLVideoElement | HTMLCanvasElement = video;
  if (enableLowLightBoost) {
    const nowTs = Date.now();
    if (nowTs - lastBrightnessCheckTs > 700) {
      cachedOverallBrightness = computeFrameBrightness(video);
      lastBrightnessCheckTs = nowTs;
    }
    if (cachedOverallBrightness < 78) {
      input = getDetectionInput(video, true);
    }
  }

  const options = new faceapi.SsdMobilenetv1Options({
    minConfidence,
    maxResults: 4,
  });

  const detections = await faceapi
    .detectAllFaces(input, options)
    .withFaceLandmarks()
    .withFaceDescriptors();

  const vw = video.videoWidth;
  const vh = video.videoHeight;

  return detections.map((det) => {
    const { x, y, width, height } = det.detection.box;
    const pts = det.landmarks.positions.map((p) => ({ x: p.x, y: p.y }));

    // Bounded horizontal yaw using nose tip (30) relative to jaw edges (1, 15) in [-1, 1].
    // Unlike nose-to-eye-span, this stays smooth and linear during 30-50 degree head turns.
    const leftEyeOuter = pts[36];
    const rightEyeOuter = pts[45];
    const leftJaw = pts[1];
    const rightJaw = pts[15];
    const nose = pts[30];
    let yawEstimate = 0;
    let rollDeg = 0;
    if (leftEyeOuter && rightEyeOuter) {
      rollDeg = Math.abs(
        (Math.atan2(rightEyeOuter.y - leftEyeOuter.y, rightEyeOuter.x - leftEyeOuter.x) * 180) /
          Math.PI
      );
    }
    if (leftJaw && rightJaw && nose) {
      const leftDist = Math.max(0, nose.x - leftJaw.x);
      const rightDist = Math.max(0, rightJaw.x - nose.x);
      const denom = Math.max(1, leftDist + rightDist);
      yawEstimate = Math.max(-1, Math.min(1, (leftDist - rightDist) / denom));
    } else if (leftEyeOuter && rightEyeOuter && nose) {
      const eyeMidX = (leftEyeOuter.x + rightEyeOuter.x) / 2;
      const eyeSpan = Math.max(1, Math.abs(rightEyeOuter.x - leftEyeOuter.x));
      yawEstimate = Math.max(-1, Math.min(1, (nose.x - eyeMidX) / (eyeSpan * 1.4)));
    }

    const faceCenterX = x + width / 2;
    const faceCenterY = y + height / 2;
    const dx = (faceCenterX - vw / 2) / vw;
    const dy = (faceCenterY - vh / 2) / vh;
    const centerOffset = Math.sqrt(dx * dx + dy * dy);

    return {
      box: { x, y, width, height },
      score: det.detection.score,
      landmarks: pts,
      descriptor: det.descriptor,
      yawEstimate,
      rollDeg,
      centerOffset,
      sizeRatio: width / vw,
    };
  });
}

export function euclideanDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function distanceToConfidence(distance: number): number {
  const raw = Math.max(0, Math.min(1, 1 - Math.pow(distance / 0.85, 1.35)));
  return Math.round(raw * 100);
}

/**
 * Dual-metric biometric matcher:
 * Combines minimum distance across all enrolled angles (handles beard/glasses variations)
 * with distance to the employee's centroid descriptor (reduces single-sample outlier noise).
 * Enforces a strict ambiguity margin between the best and runner-up employee.
 */
export function matchFaceDescriptor(
  descriptor: Float32Array | number[],
  entries: EmployeeCentroidEntry[],
  threshold: number
): FaceMatchResult {
  const candidates: Array<{ employee: Employee; distance: number }> = [];

  for (const entry of entries) {
    let bestSampleDist = Infinity;
    for (const sample of entry.samples) {
      const dist = euclideanDistance(descriptor, sample);
      if (dist < bestSampleDist) bestSampleDist = dist;
    }
    if (bestSampleDist === Infinity) continue;

    const centroidDist =
      entry.centroid.length === 128 ? euclideanDistance(descriptor, entry.centroid) : bestSampleDist;

    // Favor best individual angle slightly so multi-style enrollments (e.g. shaved + beard) shine
    const combinedDist = bestSampleDist * 0.65 + centroidDist * 0.35;
    // Allow strong individual angle match even if centroid is slightly further
    const finalDist = Math.min(combinedDist, bestSampleDist + 0.015);
    candidates.push({ employee: entry.employee, distance: finalDist });
  }

  if (candidates.length === 0) {
    return { employee: null, distance: 1, confidencePct: 0, ambiguous: false };
  }

  candidates.sort((a, b) => a.distance - b.distance);
  const best = candidates[0];
  const runnerUp = candidates[1];

  if (best.distance > threshold) {
    return {
      employee: null,
      distance: best.distance,
      confidencePct: distanceToConfidence(best.distance),
      ambiguous: false,
    };
  }

  // Reject ambiguous near-ties between two distinct employees
  if (runnerUp && runnerUp.distance <= threshold + 0.05 && runnerUp.distance - best.distance < 0.048) {
    return {
      employee: null,
      distance: best.distance,
      confidencePct: distanceToConfidence(best.distance),
      ambiguous: true,
    };
  }

  return {
    employee: best.employee,
    distance: best.distance,
    confidencePct: distanceToConfidence(best.distance),
    ambiguous: false,
  };
}

export function findDuplicateFace(
  descriptor: number[],
  employees: Employee[],
  excludeEmployeeId?: string,
  threshold = 0.43
): { employee: Employee; distance: number } | null {
  let closest: { employee: Employee; distance: number } | null = null;
  for (const emp of employees) {
    if (emp.id === excludeEmployeeId || !emp.active) continue;
    for (const sample of emp.descriptors) {
      if (sample.length !== 128) continue;
      const dist = euclideanDistance(descriptor, sample);
      if (dist <= threshold && (!closest || dist < closest.distance)) {
        closest = { employee: emp, distance: dist };
      }
    }
  }
  return closest;
}

/**
 * Ensures newly captured enrollment samples belong to the same person as earlier samples.
 */
export function checkEnrollmentConsistency(
  newDescriptor: number[],
  existingDescriptors: number[][],
  maxDistance = 0.56
): boolean {
  if (existingDescriptors.length === 0) return true;
  let best = Infinity;
  for (const sample of existingDescriptors) {
    if (sample.length !== 128) continue;
    const d = euclideanDistance(newDescriptor, sample);
    if (d < best) best = d;
  }
  return best <= maxDistance;
}

function getAnalysisContext(w: number, h: number): CanvasRenderingContext2D | null {
  if (!analysisCanvas) analysisCanvas = document.createElement('canvas');
  analysisCanvas.width = w;
  analysisCanvas.height = h;
  return analysisCanvas.getContext('2d', { willReadFrequently: true });
}

export function computeFrameBrightness(
  video: HTMLVideoElement,
  box?: { x: number; y: number; width: number; height: number }
): number {
  if (video.readyState < 2 || video.videoWidth === 0) return 128;
  const w = 64;
  const h = 64;
  const ctx = getAnalysisContext(w, h);
  if (!ctx) return 128;

  if (box) {
    const sx = Math.max(0, box.x);
    const sy = Math.max(0, box.y);
    const sw = Math.min(video.videoWidth - sx, Math.max(10, box.width));
    const sh = Math.min(video.videoHeight - sy, Math.max(10, box.height));
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, w, h);
  } else {
    ctx.drawImage(video, 0, 0, w, h);
  }

  const data = ctx.getImageData(0, 0, w, h).data;
  let sum = 0;
  const count = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return Math.round(sum / count);
}

/**
 * Evaluates face brightness, background brightness (backlight detection),
 * and near-white glare/overexposure.
 */
export function computeLightingStats(
  video: HTMLVideoElement,
  box: { x: number; y: number; width: number; height: number },
  minBrightness: number
): LightingStats {
  const defaultStats: LightingStats = {
    faceBrightness: 128,
    backgroundBrightness: 128,
    clippedRatio: 0,
    isTooDark: false,
    isOverexposed: false,
    isBacklit: false,
  };
  if (video.readyState < 2 || video.videoWidth === 0) return defaultStats;

  const w = 64;
  const h = 64;
  const ctx = getAnalysisContext(w, h);
  if (!ctx) return defaultStats;

  // Draw full frame quickly to compare face vs background luminance
  ctx.drawImage(video, 0, 0, w, h);
  const full = ctx.getImageData(0, 0, w, h).data;

  const fx0 = Math.max(0, Math.floor((box.x / video.videoWidth) * w));
  const fy0 = Math.max(0, Math.floor((box.y / video.videoHeight) * h));
  const fx1 = Math.min(w - 1, Math.ceil(((box.x + box.width) / video.videoWidth) * w));
  const fy1 = Math.min(h - 1, Math.ceil(((box.y + box.height) / video.videoHeight) * h));

  let faceSum = 0;
  let faceCount = 0;
  let clippedCount = 0;
  let bgSum = 0;
  let bgCount = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = 0.299 * full[idx] + 0.587 * full[idx + 1] + 0.114 * full[idx + 2];
      if (x >= fx0 && x <= fx1 && y >= fy0 && y <= fy1) {
        faceSum += lum;
        faceCount += 1;
        if (lum >= 246) clippedCount += 1;
      } else {
        bgSum += lum;
        bgCount += 1;
      }
    }
  }

  const faceBrightness = faceCount > 0 ? Math.round(faceSum / faceCount) : 128;
  const backgroundBrightness = bgCount > 0 ? Math.round(bgSum / bgCount) : 128;
  const clippedRatio = faceCount > 0 ? clippedCount / faceCount : 0;

  return {
    faceBrightness,
    backgroundBrightness,
    clippedRatio,
    isTooDark: faceBrightness < minBrightness,
    isOverexposed: faceBrightness > 224 || clippedRatio > 0.28,
    isBacklit: backgroundBrightness - faceBrightness > 92 && faceBrightness < 86,
  };
}

/**
 * Estimates image sharpness inside the face crop via Laplacian variance.
 * Motion-blurred or out-of-focus frames score low and are rejected cleanly.
 */
export function computeFaceSharpness(
  video: HTMLVideoElement,
  box: { x: number; y: number; width: number; height: number }
): number {
  if (video.readyState < 2 || video.videoWidth === 0) return 100;
  const size = 64;
  const ctx = getAnalysisContext(size, size);
  if (!ctx) return 100;

  const sx = Math.max(0, box.x);
  const sy = Math.max(0, box.y);
  const sw = Math.min(video.videoWidth - sx, Math.max(16, box.width));
  const sh = Math.min(video.videoHeight - sy, Math.max(16, box.height));
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, size, size);

  const data = ctx.getImageData(0, 0, size, size).data;
  const gray = new Float32Array(size * size);
  for (let i = 0; i < gray.length; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  let sum = 0;
  let sumSq = 0;
  let n = 0;
  // Standard 3x3 discrete Laplacian kernel (4*c - top - bottom - left - right)
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const lap =
        4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - size] - gray[i + size];
      sum += lap;
      sumSq += lap * lap;
      n += 1;
    }
  }
  if (n === 0) return 100;
  const mean = sum / n;
  const variance = sumSq / n - mean * mean;
  return Math.sqrt(Math.max(0, variance));
}

export function captureFaceThumbnail(
  video: HTMLVideoElement,
  box: { x: number; y: number; width: number; height: number },
  mirror = true
): string {
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const pad = Math.max(box.width, box.height) * 0.35;
  const side = Math.max(box.width, box.height) + pad * 2;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2 - box.height * 0.05;

  const sx = Math.max(0, Math.min(video.videoWidth - 1, cx - side / 2));
  const sy = Math.max(0, Math.min(video.videoHeight - 1, cy - side / 2));
  const sw = Math.min(video.videoWidth - sx, side);
  const sh = Math.min(video.videoHeight - sy, side);

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, size, size);

  if (mirror) {
    ctx.translate(size, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, size, size);

  return canvas.toDataURL('image/jpeg', 0.85);
}

export function getAverageFaceShift(
  prevLandmarks: { x: number; y: number }[],
  nextLandmarks: { x: number; y: number }[]
): number {
  if (prevLandmarks.length === 0 || prevLandmarks.length !== nextLandmarks.length) return 0;
  const indices = [30, 36, 45, 48, 54];
  let sum = 0;
  for (const idx of indices) {
    const a = prevLandmarks[idx];
    const b = nextLandmarks[idx];
    if (!a || !b) continue;
    sum += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return sum / indices.length;
}
