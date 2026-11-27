import { jsPDF } from 'jspdf';
import type { CanvasSettings, ChromaKeyConfig, EditorLayer, SpliceConfig } from '../types/editor';
import {
  applyChromaKeyToRgba,
  computeLayerDrawRect,
  resolveCanvasBackdropFill,
  type ExportFormat,
} from './compositorLogic';

interface CachedKeyedImage {
  signature: string;
  canvas: HTMLCanvasElement;
}

const keyedImageCache = new Map<string, CachedKeyedImage>();
const spliceLayerCache = new Map<string, CachedKeyedImage>();
let sharedMaskCanvas: HTMLCanvasElement | null = null;
let underlayCache: {
  signature: string;
  canvas: HTMLCanvasElement;
} | null = null;

function getKeyedSource(
  layer: EditorLayer,
  img: HTMLImageElement,
  imageMap: Map<string, HTMLImageElement>
): HTMLCanvasElement | HTMLImageElement {
  const { mode, threshold, softness, keyColor = '#00B140', spillSuppression = 80 } = layer.chromaKey;
  if (mode === 'none') return img;

  if (mode === 'auto') {
    if (layer.cutoutSrc) {
      const cutoutImg = imageMap.get(layer.cutoutSrc);
      if (cutoutImg && cutoutImg.complete && cutoutImg.naturalWidth > 0) {
        return cutoutImg;
      }
    }
    return img;
  }

  const signature = `${layer.src.slice(0, 80)}|${layer.src.length}|${mode}|${threshold}|${softness}|${keyColor}|${spillSuppression}`;
  const cached = keyedImageCache.get(layer.id);
  if (cached && cached.signature === signature) {
    return cached.canvas;
  }

  // Preserve high-resolution PDF/image fidelity for white/black chroma keying
  const maxDim = 4096;
  const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * ratio));
  const h = Math.max(1, Math.round(img.naturalHeight * ratio));

  const offscreen = document.createElement('canvas');
  offscreen.width = w;
  offscreen.height = h;
  const octx = offscreen.getContext('2d', { willReadFrequently: true });
  if (!octx) return img;

  octx.drawImage(img, 0, 0, w, h);
  const imgData = octx.getImageData(0, 0, w, h);
  applyChromaKeyPixels(imgData.data, w, h, layer.chromaKey);
  octx.putImageData(imgData, 0, 0);

  keyedImageCache.set(layer.id, { signature, canvas: offscreen });
  return offscreen;
}

function applyChromaKeyPixels(
  data: Uint8ClampedArray,
  _width: number,
  _height: number,
  chroma: ChromaKeyConfig
) {
  applyChromaKeyToRgba(data, chroma);
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function applySpliceMask(
  mctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  splice: SpliceConfig
) {
  if (splice.shape === 'none') return;

  if (!sharedMaskCanvas) {
    sharedMaskCanvas = document.createElement('canvas');
  }
  const maskCanvas = sharedMaskCanvas;
  if (maskCanvas.width !== width) maskCanvas.width = width;
  if (maskCanvas.height !== height) maskCanvas.height = height;
  const ctx = maskCanvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, width, height);

  const posRatio = splice.position / 100;
  const sizeRatio = splice.size / 100;
  const feather = Math.max(0, splice.feather);

  if (splice.invert) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'destination-out';
  }

  if (splice.shape === 'vertical') {
    const splitX = width * posRatio;
    const f = Math.max(1, feather);
    const grad = ctx.createLinearGradient(splitX - f / 2, 0, splitX + f / 2, 0);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else if (splice.shape === 'horizontal') {
    const splitY = height * posRatio;
    const f = Math.max(1, feather);
    const grad = ctx.createLinearGradient(0, splitY - f / 2, 0, splitY + f / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else if (splice.shape === 'diagonal') {
    const rad = (splice.angle * Math.PI) / 180;
    const diag = Math.hypot(width, height);
    const cx = width * posRatio;
    const cy = height * 0.5;
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    const f = Math.max(1, feather);
    const halfSpan = diag;

    const grad = ctx.createLinearGradient(
      cx - nx * halfSpan,
      cy - ny * halfSpan,
      cx + nx * halfSpan,
      cy + ny * halfSpan
    );
    const mid = 0.5;
    const fStop = Math.min(0.49, f / (2 * halfSpan));
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(Math.max(0, mid - fStop), 'rgba(255,255,255,1)');
    grad.addColorStop(Math.min(1, mid + fStop), 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else if (splice.shape === 'ribbon') {
    const rad = (splice.angle * Math.PI) / 180;
    const diag = Math.hypot(width, height);
    const cx = width * posRatio;
    const cy = height * (0.5 + (posRatio - 0.5) * 0.3);
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    const bandHalf = (Math.min(width, height) * sizeRatio) / 2;
    const f = Math.max(1, feather);
    const span = diag;

    const grad = ctx.createLinearGradient(cx - nx * span, cy - ny * span, cx + nx * span, cy + ny * span);
    const innerLow = Math.max(0.01, 0.5 - bandHalf / (2 * span));
    const innerHigh = Math.min(0.99, 0.5 + bandHalf / (2 * span));
    const featherDelta = Math.min(0.2, f / (2 * span));

    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(Math.max(0, innerLow - featherDelta), 'rgba(255,255,255,0)');
    grad.addColorStop(innerLow, 'rgba(255,255,255,1)');
    grad.addColorStop(innerHigh, 'rgba(255,255,255,1)');
    grad.addColorStop(Math.min(1, innerHigh + featherDelta), 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else if (splice.shape === 'radial') {
    const cx = width * posRatio;
    const cy = height * 0.5;
    const maxR = Math.max(width, height) * 0.65 * sizeRatio;
    const innerR = Math.max(0, maxR - feather);
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, Math.max(innerR + 1, maxR));
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else if (splice.shape === 'inset') {
    const insetW = width * sizeRatio;
    const insetH = height * sizeRatio;
    const x = (width - insetW) * posRatio;
    const y = (height - insetH) * 0.5;
    ctx.save();
    if (feather > 0) {
      ctx.filter = `blur(${Math.min(40, feather / 2)}px)`;
    }
    ctx.fillStyle = '#FFFFFF';
    traceRoundedRect(ctx, x, y, insetW, insetH, 16);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
  mctx.globalCompositeOperation = 'destination-in';
  mctx.drawImage(maskCanvas, 0, 0, width, height);
}

function buildFilterString(layer: EditorLayer): string {
  const { brightness, contrast, saturation, blur, grayscale, sepia } = layer.adjustments;
  const filterParts: string[] = [];
  if (brightness !== 100) filterParts.push(`brightness(${brightness}%)`);
  if (contrast !== 100) filterParts.push(`contrast(${contrast}%)`);
  if (saturation !== 100) filterParts.push(`saturate(${saturation}%)`);
  if (blur > 0) filterParts.push(`blur(${blur}px)`);
  if (grayscale > 0) filterParts.push(`grayscale(${grayscale}%)`);
  if (sepia > 0) filterParts.push(`sepia(${sepia}%)`);
  return filterParts.join(' ');
}

function getSplicedLayerBuffer(
  layer: EditorLayer,
  source: HTMLCanvasElement | HTMLImageElement,
  bufW: number,
  bufH: number,
  renderScale: number,
  smoothingQuality: ImageSmoothingQuality
): HTMLCanvasElement | null {
  const physW = Math.max(1, Math.round(bufW * renderScale));
  const physH = Math.max(1, Math.round(bufH * renderScale));
  const filterStr = buildFilterString(layer);
  const { top, right, bottom, left, cornerRadius } = layer.trim;
  const sp = layer.splice;
  const ck = layer.chromaKey;
  const signature = `${layer.src}|${layer.cutoutSrc ?? ''}|${physW}x${physH}|${renderScale}|${top},${right},${bottom},${left},${cornerRadius}|${filterStr}|${ck.mode},${ck.threshold},${ck.softness},${ck.keyColor ?? ''},${ck.spillSuppression ?? 80}|${sp.shape},${sp.position},${sp.size},${sp.angle},${sp.feather},${sp.invert}`;

  const cached = spliceLayerCache.get(layer.id);
  if (cached && cached.signature === signature) {
    return cached.canvas;
  }

  const layerBuf = cached?.canvas ?? document.createElement('canvas');
  if (layerBuf.width !== physW) layerBuf.width = physW;
  if (layerBuf.height !== physH) layerBuf.height = physH;

  const lctx = layerBuf.getContext('2d');
  if (!lctx) return null;

  lctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
  lctx.globalCompositeOperation = 'source-over';
  lctx.clearRect(0, 0, bufW, bufH);
  lctx.imageSmoothingEnabled = true;
  lctx.imageSmoothingQuality = smoothingQuality;

  const trimX = (left / 100) * bufW;
  const trimY = (top / 100) * bufH;
  const trimW = Math.max(2, bufW - trimX - (right / 100) * bufW);
  const trimH = Math.max(2, bufH - trimY - (bottom / 100) * bufH);

  lctx.save();
  if (top > 0 || right > 0 || bottom > 0 || left > 0 || cornerRadius > 0) {
    traceRoundedRect(lctx, trimX, trimY, trimW, trimH, cornerRadius);
    lctx.clip();
  }
  if (filterStr) {
    lctx.filter = filterStr;
  }
  lctx.drawImage(source, 0, 0, bufW, bufH);
  lctx.restore();

  applySpliceMask(lctx, bufW, bufH, layer.splice);
  spliceLayerCache.set(layer.id, { signature, canvas: layerBuf });
  return layerBuf;
}

function serializeUnderlayLayers(
  layers: EditorLayer[],
  width: number,
  height: number,
  renderScale: number,
  backdropKey: string
): string {
  const parts = [`${width}x${height}@${renderScale}:${backdropKey}`];
  for (const l of layers) {
    parts.push(
      `${l.id}|${l.src}|${l.cutoutSrc ?? ''}|${l.opacity}|${l.blendMode}|${l.scale}|${l.offsetX}|${l.offsetY}|${l.rotation}|${l.flipX}|${l.flipY}|${l.trim.top},${l.trim.right},${l.trim.bottom},${l.trim.left},${l.trim.cornerRadius}|${l.splice.shape},${l.splice.position},${l.splice.size},${l.splice.angle},${l.splice.feather},${l.splice.invert}|${l.chromaKey.mode},${l.chromaKey.threshold},${l.chromaKey.softness},${l.chromaKey.keyColor ?? ''},${l.chromaKey.spillSuppression ?? 80}|${l.adjustments.brightness},${l.adjustments.contrast},${l.adjustments.saturation},${l.adjustments.blur},${l.adjustments.grayscale},${l.adjustments.sepia}`
    );
  }
  return parts.join(';');
}

export function renderComposition(
  targetCanvas: HTMLCanvasElement,
  layers: EditorLayer[],
  imageMap: Map<string, HTMLImageElement>,
  settings: CanvasSettings,
  options: {
    selectedLayerId?: string | null;
    showGuides?: boolean;
    showGrid?: boolean;
    snapGuides?: { x: boolean; y: boolean };
    compareSplitPercent?: number | null; // When active, left side shows base layer only, right shows full composite
    renderScale?: number;
    interactive?: boolean;
    enableUnderlayCache?: boolean;
  } = {}
) {
  const { width, height } = settings;
  const backdropFill = resolveCanvasBackdropFill(settings);
  const backdropKey = backdropFill ?? 'transparent';
  const renderScale = Math.max(1, options.renderScale ?? 1);
  const backingWidth = Math.max(1, Math.round(width * renderScale));
  const backingHeight = Math.max(1, Math.round(height * renderScale));

  if (targetCanvas.width !== backingWidth) targetCanvas.width = backingWidth;
  if (targetCanvas.height !== backingHeight) targetCanvas.height = backingHeight;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  const visibleLayers = layers.filter((l) => l.visible && l.opacity > 0);
  const smoothingQuality: ImageSmoothingQuality =
    options.interactive && visibleLayers.length >= 6 ? 'medium' : 'high';

  const paintBackground = (destCtx: CanvasRenderingContext2D) => {
    destCtx.clearRect(0, 0, width, height);
    if (backdropFill) {
      destCtx.fillStyle = backdropFill;
      destCtx.fillRect(0, 0, width, height);
    }
  };

  ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = smoothingQuality;

  const drawLayerToContext = (destCtx: CanvasRenderingContext2D, layer: EditorLayer) => {
    const img = imageMap.get(layer.src);
    if (!img || !img.complete || img.naturalWidth === 0) return;

    const source = getKeyedSource(layer, img, imageMap);
    const rect = computeLayerDrawRect(layer, width, height, 'contain');
    const bufW = Math.max(1, Math.round(rect.drawWidth));
    const bufH = Math.max(1, Math.round(rect.drawHeight));

    destCtx.save();
    destCtx.globalAlpha = Math.max(0, Math.min(1, layer.opacity / 100));
    destCtx.globalCompositeOperation = layer.blendMode;
    destCtx.translate(rect.centerX, rect.centerY);
    destCtx.rotate((layer.rotation * Math.PI) / 180);
    destCtx.scale(layer.flipX ? -1 : 1, layer.flipY ? -1 : 1);

    if (layer.splice.shape === 'none') {
      // Zero-allocation fast path: draw directly onto destination context
      const { top, right, bottom, left, cornerRadius } = layer.trim;
      if (top > 0 || right > 0 || bottom > 0 || left > 0 || cornerRadius > 0) {
        const trimX = -bufW / 2 + (left / 100) * bufW;
        const trimY = -bufH / 2 + (top / 100) * bufH;
        const trimW = Math.max(2, bufW - (left / 100) * bufW - (right / 100) * bufW);
        const trimH = Math.max(2, bufH - (top / 100) * bufH - (bottom / 100) * bufH);
        traceRoundedRect(destCtx, trimX, trimY, trimW, trimH, cornerRadius);
        destCtx.clip();
      }
      const filterStr = buildFilterString(layer);
      if (filterStr) {
        destCtx.filter = filterStr;
      }
      destCtx.drawImage(source, -bufW / 2, -bufH / 2, bufW, bufH);
    } else {
      const layerBuf = getSplicedLayerBuffer(layer, source, bufW, bufH, renderScale, smoothingQuality);
      if (layerBuf) {
        destCtx.drawImage(layerBuf, -bufW / 2, -bufH / 2, bufW, bufH);
      }
    }
    destCtx.restore();
  };

  const compareSplit = options.compareSplitPercent;

  if (compareSplit !== null && compareSplit !== undefined && visibleLayers.length > 1) {
    paintBackground(ctx);
    const splitPx = Math.round((compareSplit / 100) * width);

    // Left: base layer only
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitPx, height);
    ctx.clip();
    drawLayerToContext(ctx, visibleLayers[0]);
    ctx.restore();

    // Right: full composite
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitPx, 0, width - splitPx, height);
    ctx.clip();
    for (const layer of visibleLayers) {
      drawLayerToContext(ctx, layer);
    }
    ctx.restore();
  } else if (options.enableUnderlayCache && visibleLayers.length >= 5) {
    const selIdx = options.selectedLayerId
      ? visibleLayers.findIndex((l) => l.id === options.selectedLayerId)
      : -1;
    const pivot = selIdx > 1 ? selIdx : visibleLayers.length - 1;
    const underlayLayers = visibleLayers.slice(0, pivot);
    const allUnderlayReady = underlayLayers.every((l) => {
      const im = imageMap.get(l.src);
      return Boolean(im && im.complete && im.naturalWidth > 0);
    });

    if (allUnderlayReady && underlayLayers.length >= 2) {
      const sig = serializeUnderlayLayers(underlayLayers, width, height, renderScale, backdropKey);
      if (!underlayCache) {
        underlayCache = { signature: '', canvas: document.createElement('canvas') };
      }
      const uCanvas = underlayCache.canvas;
      if (underlayCache.signature !== sig) {
        if (uCanvas.width !== backingWidth) uCanvas.width = backingWidth;
        if (uCanvas.height !== backingHeight) uCanvas.height = backingHeight;
        const uctx = uCanvas.getContext('2d');
        if (uctx) {
          uctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
          uctx.imageSmoothingEnabled = true;
          uctx.imageSmoothingQuality = smoothingQuality;
          paintBackground(uctx);
          for (const layer of underlayLayers) {
            drawLayerToContext(uctx, layer);
          }
          underlayCache.signature = sig;
        }
      }
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(uCanvas, 0, 0, width, height);
      for (let i = pivot; i < visibleLayers.length; i++) {
        drawLayerToContext(ctx, visibleLayers[i]);
      }
    } else {
      paintBackground(ctx);
      for (const layer of visibleLayers) {
        drawLayerToContext(ctx, layer);
      }
    }
  } else {
    paintBackground(ctx);
    for (const layer of visibleLayers) {
      drawLayerToContext(ctx, layer);
    }
  }

  // Rule-of-thirds composition grid overlay (non-destructive, never exported)
  if (options.showGrid) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(width / 3, 0);
    ctx.lineTo(width / 3, height);
    ctx.moveTo((width * 2) / 3, 0);
    ctx.lineTo((width * 2) / 3, height);
    ctx.moveTo(0, height / 3);
    ctx.lineTo(width, height / 3);
    ctx.moveTo(0, (height * 2) / 3);
    ctx.lineTo(width, (height * 2) / 3);
    ctx.stroke();

    // Subtle center crosshair
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.beginPath();
    ctx.moveTo(width / 2 - 14, height / 2);
    ctx.lineTo(width / 2 + 14, height / 2);
    ctx.moveTo(width / 2, height / 2 - 14);
    ctx.lineTo(width / 2, height / 2 + 14);
    ctx.stroke();
    ctx.restore();
  }

  // Live snap-to-center guidelines during drag
  if (options.snapGuides?.x || options.snapGuides?.y) {
    ctx.save();
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 1.5;
    if (options.snapGuides.x) {
      ctx.beginPath();
      ctx.moveTo(width / 2, 0);
      ctx.lineTo(width / 2, height);
      ctx.stroke();
    }
    if (options.snapGuides.y) {
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Selection bounding box & corner handles
  if (options.showGuides && options.selectedLayerId) {
    const selected = layers.find((l) => l.id === options.selectedLayerId && l.visible);
    if (selected) {
      const rect = computeLayerDrawRect(selected, width, height, 'contain');
      ctx.save();
      ctx.translate(rect.centerX, rect.centerY);
      ctx.rotate((selected.rotation * Math.PI) / 180);
      ctx.strokeStyle = '#EF4444';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(-rect.drawWidth / 2, -rect.drawHeight / 2, rect.drawWidth, rect.drawHeight);
      ctx.setLineDash([]);

      // Draw crisp corner resize handles
      const corners = [
        [-rect.drawWidth / 2, -rect.drawHeight / 2],
        [rect.drawWidth / 2, -rect.drawHeight / 2],
        [rect.drawWidth / 2, rect.drawHeight / 2],
        [-rect.drawWidth / 2, rect.drawHeight / 2],
      ];
      for (const [cx, cy] of corners) {
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#EF4444';
        ctx.lineWidth = 2;
        ctx.fillRect(cx - 5, cy - 5, 10, 10);
        ctx.strokeRect(cx - 5, cy - 5, 10, 10);
      }
      ctx.restore();
    }
  }
}

export async function renderExportBlob(
  layers: EditorLayer[],
  imageMap: Map<string, HTMLImageElement>,
  settings: CanvasSettings,
  options: { format: ExportFormat; quality: number; scaleMultiplier: number }
): Promise<Blob> {
  const exportCanvas = document.createElement('canvas');
  const outWidth = Math.max(1, Math.round(settings.width * options.scaleMultiplier));
  const outHeight = Math.max(1, Math.round(settings.height * options.scaleMultiplier));
  const needsSolidBg =
    (options.format === 'image/jpeg' || options.format === 'application/pdf') &&
    settings.background === 'transparent';

  const scaledSettings: CanvasSettings = {
    ...settings,
    width: outWidth,
    height: outHeight,
    background: needsSolidBg ? 'white' : settings.background,
  };

  // Scale offsets proportionally for high-DPI / 2K export
  const scaledLayers =
    options.scaleMultiplier === 1
      ? layers
      : layers.map((l) => ({
          ...l,
          offsetX: l.offsetX * options.scaleMultiplier,
          offsetY: l.offsetY * options.scaleMultiplier,
          trim: {
            ...l.trim,
            cornerRadius: l.trim.cornerRadius * options.scaleMultiplier,
          },
          splice: {
            ...l.splice,
            feather: l.splice.feather * options.scaleMultiplier,
          },
        }));

  renderComposition(exportCanvas, scaledLayers, imageMap, scaledSettings, {
    showGuides: false,
    showGrid: false,
    compareSplitPercent: null,
  });

  if (options.format === 'application/pdf') {
    const orientation = outWidth >= outHeight ? 'landscape' : 'portrait';
    const doc = new jsPDF({
      orientation,
      unit: 'px',
      format: [outWidth, outHeight],
      hotfixes: ['px_scaling'],
      compress: true,
    });
    const useLossless = options.quality >= 0.99;
    const imgType = useLossless ? 'PNG' : 'JPEG';
    const dataUrl = exportCanvas.toDataURL(useLossless ? 'image/png' : 'image/jpeg', options.quality);
    doc.addImage(dataUrl, imgType, 0, 0, outWidth, outHeight, undefined, 'SLOW');
    return doc.output('blob');
  }

  return new Promise((resolve, reject) => {
    exportCanvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode exported image.'));
          return;
        }
        resolve(blob);
      },
      options.format,
      options.quality
    );
  });
}

export function renderPreviewDataUrl(
  layers: EditorLayer[],
  imageMap: Map<string, HTMLImageElement>,
  settings: CanvasSettings,
  maxWidth = 640
): string {
  const scale = Math.min(1, maxWidth / settings.width);
  const w = Math.max(64, Math.round(settings.width * scale));
  const h = Math.max(64, Math.round(settings.height * scale));
  const canvas = document.createElement('canvas');
  const scaledLayers = layers.map((l) => ({
    ...l,
    offsetX: l.offsetX * scale,
    offsetY: l.offsetY * scale,
  }));
  renderComposition(
    canvas,
    scaledLayers,
    imageMap,
    { ...settings, width: w, height: h },
    { showGuides: false, compareSplitPercent: null }
  );
  return canvas.toDataURL('image/jpeg', 0.82);
}

export function clearChromaCacheForLayer(layerId: string) {
  keyedImageCache.delete(layerId);
  spliceLayerCache.delete(layerId);
}

export function pruneLayerCaches(activeLayerIds: Set<string>) {
  for (const id of keyedImageCache.keys()) {
    if (!activeLayerIds.has(id)) keyedImageCache.delete(id);
  }
  for (const id of spliceLayerCache.keys()) {
    if (!activeLayerIds.has(id)) spliceLayerCache.delete(id);
  }
  if (activeLayerIds.size === 0) {
    underlayCache = null;
  }
}
