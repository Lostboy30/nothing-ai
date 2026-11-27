import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { computeAdaptivePdfScale } from './compositorLogic';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface LoadedImageAsset {
  src: string;
  thumbSrc?: string;
  width: number;
  height: number;
  name: string;
  image?: HTMLImageElement;
}

export interface RenderedPdfPage {
  pageNumber: number;
  src: string;
  thumbSrc?: string;
  width: number;
  height: number;
}

export function createThumbnailDataUrl(
  source: HTMLImageElement | HTMLCanvasElement,
  maxDim = 96
): string {
  const srcW = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const srcH = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  const w = Math.max(1, srcW);
  const h = Math.max(1, srcH);
  const ratio = Math.min(1, maxDim / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * ratio));
  const outH = Math.max(1, Math.round(h * ratio));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';
  ctx.drawImage(source, 0, 0, outW, outH);
  return canvas.toDataURL('image/png');
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('blob:') && !src.startsWith('data:')) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode();
        }
      } catch {
        // decode() can reject on certain SVGs even when onload succeeded; safe to ignore
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error(`Failed to decode image source.`));
    img.src = src;
  });
}

function canvasToObjectUrl(canvas: HTMLCanvasElement, mimeType = 'image/png', quality = 0.92): Promise<string> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(URL.createObjectURL(blob));
        } else {
          resolve(canvas.toDataURL(mimeType, quality));
        }
      },
      mimeType,
      quality
    );
  });
}

export async function readImageFile(file: File): Promise<LoadedImageAsset> {
  const rawUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(rawUrl);
    const natW = img.naturalWidth || 1000;
    const natH = img.naturalHeight || 1000;
    const thumbSrc = createThumbnailDataUrl(img, 96);

    // Downscale ultra-massive camera photos (> 3200px) cleanly so importing 20+ photos never exhausts device RAM
    const maxImportDim = 3200;
    if (Math.max(natW, natH) > maxImportDim) {
      const ratio = maxImportDim / Math.max(natW, natH);
      const targetW = Math.max(1, Math.round(natW * ratio));
      const targetH = Math.max(1, Math.round(natH * ratio));
      const resizeCanvas = document.createElement('canvas');
      resizeCanvas.width = targetW;
      resizeCanvas.height = targetH;
      const rctx = resizeCanvas.getContext('2d');
      if (rctx) {
        rctx.imageSmoothingEnabled = true;
        rctx.imageSmoothingQuality = 'high';
        rctx.drawImage(img, 0, 0, targetW, targetH);
        const scaledUrl = await canvasToObjectUrl(resizeCanvas, 'image/webp', 0.94);
        URL.revokeObjectURL(rawUrl);
        const scaledImg = await loadImageElement(scaledUrl);
        return {
          src: scaledUrl,
          thumbSrc,
          width: targetW,
          height: targetH,
          name: file.name.replace(/\.[^/.]+$/, ''),
          image: scaledImg,
        };
      }
    }

    return {
      src: rawUrl,
      thumbSrc,
      width: natW,
      height: natH,
      name: file.name.replace(/\.[^/.]+$/, ''),
      image: img,
    };
  } catch (err) {
    URL.revokeObjectURL(rawUrl);
    throw err;
  }
}

export async function loadPdfDocument(file: File): Promise<pdfjsLib.PDFDocumentProxy> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  return loadingTask.promise;
}

export async function renderPdfPage(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  options: { scale?: number; targetLongEdgePx?: number; transparentBackground?: boolean } = {}
): Promise<RenderedPdfPage> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseVp = page.getViewport({ scale: 1 });
  const scale =
    options.scale ??
    computeAdaptivePdfScale(baseVp.width, baseVp.height, options.targetLongEdgePx ?? 3600);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for PDF rendering.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (!options.transparentBackground) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  } else {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    background: options.transparentBackground ? 'rgba(0,0,0,0)' : 'rgb(255,255,255)',
  }).promise;

  const src = await canvasToObjectUrl(canvas, 'image/png');
  const thumbSrc = createThumbnailDataUrl(canvas, 96);

  return {
    pageNumber,
    src,
    thumbSrc,
    width: canvas.width,
    height: canvas.height,
  };
}

export function createTextOverlayAsset(params: {
  text: string;
  color: string;
  fontSize?: number;
  fontWeight?: '500' | '700' | '800';
  badgeBackground?: string | null;
}): LoadedImageAsset {
  const text = params.text.trim() || 'NOTHING.AI';
  const fontSize = params.fontSize ?? 96;
  const weight = params.fontWeight ?? '700';
  const fontFamily = '"Plus Jakarta Sans", system-ui, sans-serif';

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  const lines = text.split('\n');
  const lineHeight = Math.round(fontSize * 1.2);

  let maxLineW = 200;
  if (mctx) {
    mctx.font = `${weight} ${fontSize}px ${fontFamily}`;
    for (const line of lines) {
      maxLineW = Math.max(maxLineW, Math.ceil(mctx.measureText(line).width));
    }
  }

  const padX = params.badgeBackground ? Math.round(fontSize * 0.55) : 32;
  const padY = params.badgeBackground ? Math.round(fontSize * 0.35) : 24;
  const width = Math.max(120, maxLineW + padX * 2);
  const height = Math.max(80, lines.length * lineHeight + padY * 2);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    if (params.badgeBackground) {
      const r = Math.min(28, height / 4);
      ctx.fillStyle = params.badgeBackground;
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.lineTo(width - r, 0);
      ctx.quadraticCurveTo(width, 0, width, r);
      ctx.lineTo(width, height - r);
      ctx.quadraticCurveTo(width, height, width - r, height);
      ctx.lineTo(r, height);
      ctx.quadraticCurveTo(0, height, 0, height - r);
      ctx.lineTo(0, r);
      ctx.quadraticCurveTo(0, 0, r, 0);
      ctx.closePath();
      ctx.fill();
    }

    ctx.font = `${weight} ${fontSize}px ${fontFamily}`;
    ctx.fillStyle = params.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const startY = height / 2 - ((lines.length - 1) * lineHeight) / 2;
    lines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, startY + idx * lineHeight);
    });
  }

  const src = canvas.toDataURL('image/png');
  return {
    src,
    thumbSrc: createThumbnailDataUrl(canvas, 96),
    width,
    height,
    name: text.split('\n')[0].slice(0, 24) || 'Text Overlay',
  };
}

