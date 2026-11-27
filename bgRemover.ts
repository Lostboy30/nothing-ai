import * as ort from 'onnxruntime-web/wasm';
import {
  analyzeAlphaMaskCoverage,
  detectChromaScreenBackdrop,
  formatBgProgressMessage,
  normalizeMatteProbability,
  refineMatteAlpha,
} from './compositorLogic';
import { createThumbnailDataUrl, loadImageElement } from './pdfLoader';

export type CutoutEngineMode = 'auto' | 'portrait' | 'general';

export interface NeuralCutoutResult {
  cutoutSrc: string;
  cutoutThumbSrc: string;
  cutoutImage: HTMLImageElement;
  engineUsed: 'portrait' | 'general';
}

interface ModelSpec {
  id: 'portrait' | 'general';
  cacheKeyUrl: string;
  urls: string[];
  inputSize: number;
  normMode: '-1to1' | '0to1';
  lowCut: number;
  highCut: number;
}

const ORT_CDN_WASM_PATHS = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';

const MODELS: Record<'portrait' | 'general', ModelSpec> = {
  // Apache-2.0 Xenova/modnet (24.7 MB): fast portrait/subject matting that preserves dark jackets, helmets, and hair
  portrait: {
    id: 'portrait',
    cacheKeyUrl: 'https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx',
    urls: [
      'https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx',
      'https://hf-mirror.com/Xenova/modnet/resolve/main/onnx/model.onnx',
      '/api/models/modnet',
    ],
    inputSize: 512,
    normMode: '-1to1',
    lowCut: 14,
    highCut: 222,
  },
  // Apache-2.0 onnx-community/ormbg-ONNX (42.3 MB): general object fallback for cars, products, icons, closeups
  general: {
    id: 'general',
    cacheKeyUrl: 'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx',
    urls: [
      'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx',
      'https://hf-mirror.com/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx',
      '/api/models/ormbg',
    ],
    inputSize: 1024,
    normMode: '0to1',
    lowCut: 16,
    highCut: 212,
  },
};

const MAX_OUTPUT_DIM = 2400;
const MODEL_CACHE_NAME = 'nothing-ai-bg-models-v3';

const cutoutCache = new Map<string, Promise<NeuralCutoutResult>>();
let activeSession: { id: 'portrait' | 'general'; session: ort.InferenceSession } | null = null;
let sessionLock: Promise<ort.InferenceSession> | null = null;
let resolvedWasmPathsPromise: Promise<string> | null = null;

async function resolveOrtWasmPaths(): Promise<string> {
  if (resolvedWasmPathsPromise) return resolvedWasmPathsPromise;

  resolvedWasmPathsPromise = (async () => {
    if (typeof window === 'undefined') return ORT_CDN_WASM_PATHS;
    const localBase = new URL('./ort/', window.location.href).href;

    if (window.location.protocol === 'file:' || window.location.protocol === 'capacitor:') {
      return localBase;
    }

    try {
      const probe = await fetch(`${localBase}ort-wasm-simd-threaded.mjs`, { method: 'HEAD' });
      const contentType = (probe.headers.get('content-type') || '').toLowerCase();
      if (probe.ok && !contentType.includes('text/html')) {
        return localBase;
      }
    } catch {
      // Fall through to public CDN for standalone online WebView/APK deployments
    }
    return ORT_CDN_WASM_PATHS;
  })();

  return resolvedWasmPathsPromise;
}

export function detectImageChromaBackdrop(img: HTMLImageElement): 'green' | 'blue' | 'none' {
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return 'none';
  }
  const sampleSize = 48;
  const canvas = document.createElement('canvas');
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 'none';
  ctx.drawImage(img, 0, 0, sampleSize, sampleSize);
  const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);
  const samples: Array<{ r: number; g: number; b: number; a: number }> = [];
  for (let i = 0; i < data.length; i += 4) {
    samples.push({
      r: data[i],
      g: data[i + 1],
      b: data[i + 2],
      a: data[i + 3],
    });
  }
  return detectChromaScreenBackdrop(samples);
}

async function fetchModelBufferWithProgress(
  url: string,
  modelId: string,
  onProgress?: (message: string) => void
): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Model download returned HTTP ${response.status}`);
  }
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Endpoint returned HTML instead of ONNX weights');
  }
  const total = Number(response.headers.get('content-length') || 0);
  if (!response.body) {
    return response.arrayBuffer();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      if (total > 0) {
        onProgress?.(formatBgProgressMessage(`fetch:${modelId}`, loaded, total));
      }
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function loadModelBytes(
  spec: ModelSpec,
  onProgress?: (message: string) => void
): Promise<ArrayBuffer> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(spec.cacheKeyUrl);
      if (cached) {
        return await cached.arrayBuffer();
      }
    } catch {
      // Ignore CacheStorage restrictions in private/iframe/WebView contexts
    }
  }

  onProgress?.(formatBgProgressMessage(`fetch:${spec.id}`, 0, 100));

  let buffer: ArrayBuffer | null = null;
  let lastError: unknown = null;

  for (const url of spec.urls) {
    if (url.startsWith('/') && typeof window !== 'undefined' && !window.location.protocol.startsWith('http')) {
      continue;
    }
    try {
      buffer = await fetchModelBufferWithProgress(url, spec.id, onProgress);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (!buffer) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Internet connection is required on first use to download the cutout model.');
    }
    throw lastError instanceof Error ? lastError : new Error('Unable to download cutout model.');
  }

  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(MODEL_CACHE_NAME);
      await cache.put(
        spec.cacheKeyUrl,
        new Response(buffer.slice(0), {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );
    } catch {
      // Safe to continue without persistent cache if quota/sandbox prevents write
    }
  }

  return buffer;
}

async function getModelSession(
  spec: ModelSpec,
  onProgress?: (message: string) => void
): Promise<ort.InferenceSession> {
  if (activeSession && activeSession.id === spec.id) {
    return activeSession.session;
  }

  // Wait if another session initialization is already in flight
  if (sessionLock) {
    try {
      await sessionLock;
    } catch {
      // Previous lock rejected cleanly
    }
    if (activeSession && activeSession.id === spec.id) {
      return activeSession.session;
    }
  }

  const loadPromise = (async () => {
    // Release any previous session first so mobile/WASM heap stays bounded to 1 model
    if (activeSession) {
      const prev = activeSession.session;
      activeSession = null;
      try {
        await prev.release();
      } catch {
        // Ignore release cleanup error
      }
    }

    ort.env.wasm.wasmPaths = await resolveOrtWasmPaths();
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;

    const modelBytes = await loadModelBytes(spec, onProgress);
    const session = await ort.InferenceSession.create(modelBytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    activeSession = { id: spec.id, session };
    return session;
  })();

  sessionLock = loadPromise;
  try {
    return await loadPromise;
  } finally {
    if (sessionLock === loadPromise) {
      sessionLock = null;
    }
  }
}

function buildInputTensor(
  img: HTMLImageElement,
  spec: ModelSpec
): {
  tensor: ort.Tensor;
  origLowResAlpha: Uint8ClampedArray;
} {
  const size = spec.inputSize;
  const prepCanvas = document.createElement('canvas');
  prepCanvas.width = size;
  prepCanvas.height = size;
  const pctx = prepCanvas.getContext('2d', { willReadFrequently: true });
  if (!pctx) {
    throw new Error('Could not allocate canvas context for segmentation.');
  }

  pctx.clearRect(0, 0, size, size);
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(img, 0, 0, size, size);
  const rawRgba = pctx.getImageData(0, 0, size, size).data;
  const origLowResAlpha = new Uint8ClampedArray(size * size);
  let hasTransparency = false;
  for (let i = 0; i < origLowResAlpha.length; i++) {
    const a = rawRgba[i * 4 + 3];
    origLowResAlpha[i] = a;
    if (a < 250) hasTransparency = true;
  }

  let rgbRgba = rawRgba;
  if (hasTransparency) {
    pctx.globalCompositeOperation = 'destination-over';
    pctx.fillStyle = '#808080';
    pctx.fillRect(0, 0, size, size);
    pctx.globalCompositeOperation = 'source-over';
    rgbRgba = pctx.getImageData(0, 0, size, size).data;
  }

  const pixelCount = size * size;
  const chw = new Float32Array(3 * pixelCount);
  const chG = pixelCount;
  const chB = 2 * pixelCount;

  if (spec.normMode === '-1to1') {
    for (let i = 0; i < pixelCount; i++) {
      const p = i * 4;
      chw[i] = rgbRgba[p] / 127.5 - 1.0;
      chw[chG + i] = rgbRgba[p + 1] / 127.5 - 1.0;
      chw[chB + i] = rgbRgba[p + 2] / 127.5 - 1.0;
    }
  } else {
    for (let i = 0; i < pixelCount; i++) {
      const p = i * 4;
      chw[i] = rgbRgba[p] / 255.0;
      chw[chG + i] = rgbRgba[p + 1] / 255.0;
      chw[chB + i] = rgbRgba[p + 2] / 255.0;
    }
  }

  return {
    tensor: new ort.Tensor('float32', chw, [1, 3, size, size]),
    origLowResAlpha,
  };
}

function buildMaskFromPredictions(
  rawPredictions: Float32Array,
  origLowResAlpha: Uint8ClampedArray,
  spec: ModelSpec
): { maskCanvas: HTMLCanvasElement; foregroundRatio: number } {
  const size = spec.inputSize;
  const count = size * size;
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < count; i++) {
    const v = rawPredictions[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = size;
  maskCanvas.height = size;
  const mctx = maskCanvas.getContext('2d');
  if (!mctx) {
    throw new Error('Could not allocate mask canvas.');
  }

  const maskImageData = mctx.createImageData(size, size);
  const out = maskImageData.data;
  const refinedAlphaBytes = new Uint8ClampedArray(count);

  for (let i = 0; i < count; i++) {
    const normalized = normalizeMatteProbability(rawPredictions[i], minVal, maxVal);
    const refined = refineMatteAlpha(normalized, spec.lowCut, spec.highCut);
    const finalAlpha = Math.min(refined, origLowResAlpha[i]);
    refinedAlphaBytes[i] = finalAlpha;
    const p = i * 4;
    out[p] = 255;
    out[p + 1] = 255;
    out[p + 2] = 255;
    out[p + 3] = finalAlpha;
  }

  const coverage = analyzeAlphaMaskCoverage(refinedAlphaBytes);
  mctx.putImageData(maskImageData, 0, 0);
  return { maskCanvas, foregroundRatio: coverage.foregroundRatio };
}

async function runSingleModel(
  img: HTMLImageElement,
  spec: ModelSpec,
  onProgress?: (message: string) => void
): Promise<{ maskCanvas: HTMLCanvasElement; foregroundRatio: number }> {
  const session = await getModelSession(spec, onProgress);
  onProgress?.(formatBgProgressMessage('compute:inference', 1, 3));

  const { tensor, origLowResAlpha } = buildInputTensor(img, spec);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const outputs = await session.run({ [inputName]: tensor });
  const prediction = outputs[outputName];
  const predData = prediction.data as Float32Array;
  return buildMaskFromPredictions(predData, origLowResAlpha, spec);
}

async function compositeMaskToHighResCutout(
  img: HTMLImageElement,
  maskCanvas: HTMLCanvasElement
): Promise<{ src: string; thumbSrc: string; image: HTMLImageElement }> {
  const natW = Math.max(1, img.naturalWidth);
  const natH = Math.max(1, img.naturalHeight);
  const ratio = Math.min(1, MAX_OUTPUT_DIM / Math.max(natW, natH));
  const outW = Math.max(1, Math.round(natW * ratio));
  const outH = Math.max(1, Math.round(natH * ratio));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const octx = outCanvas.getContext('2d');
  if (!octx) {
    throw new Error('Could not allocate output cutout canvas.');
  }

  octx.clearRect(0, 0, outW, outH);
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(img, 0, 0, outW, outH);
  octx.globalCompositeOperation = 'destination-in';
  octx.drawImage(maskCanvas, 0, 0, outW, outH);
  octx.globalCompositeOperation = 'source-over';

  const thumbSrc = createThumbnailDataUrl(outCanvas, 96);
  const pngBlob = await new Promise<Blob | null>((resolve) =>
    outCanvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!pngBlob) {
    throw new Error('Failed to encode transparent PNG cutout.');
  }

  const src = URL.createObjectURL(pngBlob);
  const image = await loadImageElement(src);
  return { src, thumbSrc, image };
}

export async function removeImageBackground(
  imageSrc: string,
  onProgress?: (message: string) => void,
  preloadedImage?: HTMLImageElement,
  preferredEngine: CutoutEngineMode = 'auto'
): Promise<NeuralCutoutResult> {
  const cacheKey = `${imageSrc}|${preferredEngine}`;
  const existing = cutoutCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const job = (async (): Promise<NeuralCutoutResult> => {
    try {
      const img =
        preloadedImage && preloadedImage.complete && preloadedImage.naturalWidth > 0
          ? preloadedImage
          : await loadImageElement(imageSrc);

      let chosenEngine: 'portrait' | 'general' =
        preferredEngine === 'general' ? 'general' : 'portrait';
      let run = await runSingleModel(img, MODELS[chosenEngine], onProgress);

      // In auto mode, if fast portrait matting finds almost no person/pet (<4.5% foreground)
      // or leaves >96% solid, automatically switch to general object segmentation (cars, products, icons).
      if (
        preferredEngine === 'auto' &&
        (run.foregroundRatio < 0.045 || run.foregroundRatio > 0.96)
      ) {
        const fallbackRun = await runSingleModel(img, MODELS.general, onProgress);
        if (fallbackRun.foregroundRatio >= 0.012) {
          run = fallbackRun;
          chosenEngine = 'general';
        }
      }

      if (run.foregroundRatio < 0.008) {
        throw new Error('Could not isolate a distinct foreground subject on this image.');
      }

      onProgress?.(formatBgProgressMessage('compute:encode', 2, 3));
      const result = await compositeMaskToHighResCutout(img, run.maskCanvas);

      return {
        cutoutSrc: result.src,
        cutoutThumbSrc: result.thumbSrc,
        cutoutImage: result.image,
        engineUsed: chosenEngine,
      };
    } catch (err) {
      cutoutCache.delete(cacheKey);
      throw err;
    }
  })();

  cutoutCache.set(cacheKey, job);
  return job;
}
