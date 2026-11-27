import type {
  AISuggestionPayload,
  BlendMode,
  BlendModeOption,
  CanvasSettings,
  EditorLayer,
  KeyMode,
  SpliceShape,
} from '../types/editor';

export const BLEND_MODE_OPTIONS: BlendModeOption[] = [
  { value: 'source-over', label: 'Normal', hint: 'Standard opaque stacking', group: 'Standard' },
  { value: 'multiply', label: 'Multiply', hint: 'Drops white backdrops, deepens ink & shadows', group: 'Darken' },
  { value: 'darken', label: 'Darken', hint: 'Keeps the darker pixels of either layer', group: 'Darken' },
  { value: 'color-burn', label: 'Color Burn', hint: 'Rich contrast with deep saturated midtones', group: 'Darken' },
  { value: 'screen', label: 'Screen', hint: 'Drops black backdrops, adds light & glow', group: 'Lighten' },
  { value: 'lighten', label: 'Lighten', hint: 'Keeps the brighter pixels of either layer', group: 'Lighten' },
  { value: 'color-dodge', label: 'Color Dodge', hint: 'Brightens base highlights dramatically', group: 'Lighten' },
  { value: 'overlay', label: 'Overlay', hint: 'High-impact texture and tonal punch', group: 'Contrast' },
  { value: 'soft-light', label: 'Soft Light', hint: 'Subtle cinematic dodge & burn blend', group: 'Contrast' },
  { value: 'hard-light', label: 'Hard Light', hint: 'Strong directional lighting & graphic punch', group: 'Contrast' },
  { value: 'difference', label: 'Difference', hint: 'Inverts overlapping tones for graphic splice', group: 'Comparative' },
  { value: 'exclusion', label: 'Exclusion', hint: 'Softer negative inversion with muted grays', group: 'Comparative' },
  { value: 'hue', label: 'Hue', hint: 'Transfers color hue while preserving base shading', group: 'Component' },
  { value: 'saturation', label: 'Saturation', hint: 'Applies color intensity onto base texture', group: 'Component' },
  { value: 'color', label: 'Color', hint: 'Tints base layer with overlay hue & saturation', group: 'Component' },
  { value: 'luminosity', label: 'Luminosity', hint: 'Applies brightness detail over base colors', group: 'Component' },
];

export const VALID_BLEND_MODES = new Set<BlendMode>(BLEND_MODE_OPTIONS.map((opt) => opt.value));

export const VALID_SPLICE_SHAPES = new Set<SpliceShape>([
  'none',
  'vertical',
  'horizontal',
  'diagonal',
  'ribbon',
  'radial',
  'inset',
]);

export const VALID_KEY_MODES = new Set<KeyMode>(['none', 'white', 'black', 'green', 'blue', 'color', 'auto']);

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function createDefaultLayer(params: {
  id: string;
  name: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  sourceType?: 'image' | 'pdf';
  pdfPage?: number;
  blendMode?: BlendMode;
  opacity?: number;
  scale?: number;
}): EditorLayer {
  return {
    id: params.id,
    name: params.name,
    sourceType: params.sourceType ?? 'image',
    pdfPage: params.pdfPage,
    src: params.src,
    naturalWidth: Math.max(1, params.naturalWidth),
    naturalHeight: Math.max(1, params.naturalHeight),
    visible: true,
    locked: false,
    opacity: clamp(params.opacity ?? 100, 0, 100),
    blendMode: params.blendMode ?? 'source-over',
    scale: clamp(params.scale ?? 1, 0.05, 5),
    offsetX: 0,
    offsetY: 0,
    rotation: 0,
    flipX: false,
    flipY: false,
    splice: {
      shape: 'none',
      position: 50,
      size: 40,
      angle: 30,
      feather: 12,
      invert: false,
    },
    trim: {
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      cornerRadius: 0,
    },
    chromaKey: {
      mode: 'none',
      threshold: 42,
      softness: 18,
      keyColor: '#00B140',
      spillSuppression: 80,
    },
    adjustments: {
      brightness: 100,
      contrast: 100,
      saturation: 100,
      blur: 0,
      grayscale: 0,
      sepia: 0,
    },
  };
}

export interface DrawRect {
  drawWidth: number;
  drawHeight: number;
  centerX: number;
  centerY: number;
  baseScale: number;
}

export function computeLayerDrawRect(
  layer: Pick<EditorLayer, 'naturalWidth' | 'naturalHeight' | 'scale' | 'offsetX' | 'offsetY'>,
  canvasWidth: number,
  canvasHeight: number,
  fitMode: 'contain' | 'cover' = 'contain'
): DrawRect {
  const nw = Math.max(1, layer.naturalWidth);
  const nh = Math.max(1, layer.naturalHeight);
  const scaleX = canvasWidth / nw;
  const scaleY = canvasHeight / nh;
  const baseScale = fitMode === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const drawWidth = nw * baseScale * layer.scale;
  const drawHeight = nh * baseScale * layer.scale;
  const centerX = canvasWidth / 2 + layer.offsetX;
  const centerY = canvasHeight / 2 + layer.offsetY;
  return { drawWidth, drawHeight, centerX, centerY, baseScale };
}

export function hitTestLayer(
  layer: EditorLayer,
  pointX: number,
  pointY: number,
  canvasWidth: number,
  canvasHeight: number
): boolean {
  if (!layer.visible || layer.opacity <= 0) return false;
  const rect = computeLayerDrawRect(layer, canvasWidth, canvasHeight);
  const dx = pointX - rect.centerX;
  const dy = pointY - rect.centerY;
  const rad = (-layer.rotation * Math.PI) / 180;
  const localX = dx * Math.cos(rad) - dy * Math.sin(rad);
  const localY = dx * Math.sin(rad) + dy * Math.cos(rad);
  const halfW = rect.drawWidth / 2;
  const halfH = rect.drawHeight / 2;
  return localX >= -halfW && localX <= halfW && localY >= -halfH && localY <= halfH;
}

export function pickTopLayerAtPoint(
  layers: EditorLayer[],
  pointX: number,
  pointY: number,
  canvasWidth: number,
  canvasHeight: number
): EditorLayer | null {
  // layers[0] is bottom, layers[length-1] is top
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (!layer.locked && hitTestLayer(layer, pointX, pointY, canvasWidth, canvasHeight)) {
      return layer;
    }
  }
  return null;
}

export function moveLayerInStack(
  layers: EditorLayer[],
  layerId: string,
  direction: 'up' | 'down' | 'top' | 'bottom'
): EditorLayer[] {
  const index = layers.findIndex((l) => l.id === layerId);
  if (index === -1) return layers;

  const copy = [...layers];
  const [item] = copy.splice(index, 1);

  if (direction === 'up') {
    const nextIdx = Math.min(copy.length, index + 1);
    copy.splice(nextIdx, 0, item);
  } else if (direction === 'down') {
    const nextIdx = Math.max(0, index - 1);
    copy.splice(nextIdx, 0, item);
  } else if (direction === 'top') {
    copy.push(item);
  } else if (direction === 'bottom') {
    copy.unshift(item);
  }
  return copy;
}

export function moveLayerToPosition(
  layers: EditorLayer[],
  layerId: string,
  targetPosition: number
): EditorLayer[] {
  if (layers.length <= 1) return layers;
  const display = [...layers].reverse();
  const currentDisplayIdx = display.findIndex((l) => l.id === layerId);
  if (currentDisplayIdx === -1) return layers;

  const targetDisplayIdx = clamp(Math.round(targetPosition) - 1, 0, display.length - 1);
  if (currentDisplayIdx === targetDisplayIdx) return layers;

  const [item] = display.splice(currentDisplayIdx, 1);
  display.splice(targetDisplayIdx, 0, item);
  return display.reverse();
}

export function duplicateLayerInStack(
  layers: EditorLayer[],
  layerId: string,
  newId: string
): EditorLayer[] {
  const index = layers.findIndex((l) => l.id === layerId);
  if (index === -1) return layers;
  const source = layers[index];
  const clone: EditorLayer = {
    ...source,
    id: newId,
    name: `${source.name} Copy`,
    offsetX: source.offsetX + 24,
    offsetY: source.offsetY + 24,
    splice: { ...source.splice },
    trim: { ...source.trim },
    chromaKey: { ...source.chromaKey },
    adjustments: { ...source.adjustments },
  };
  const next = [...layers];
  next.splice(index + 1, 0, clone);
  return next;
}

export function applySpliceRecipe(
  layer: EditorLayer,
  recipe: 'double-exposure' | 'diagonal-splice' | 'watermark' | 'glass-ribbon' | 'key-white'
): EditorLayer {
  switch (recipe) {
    case 'double-exposure':
      return {
        ...layer,
        blendMode: 'screen',
        opacity: 78,
        splice: { ...layer.splice, shape: 'radial', position: 50, size: 78, feather: 90, invert: false },
        adjustments: { ...layer.adjustments, contrast: 125, saturation: 90 },
      };
    case 'diagonal-splice':
      return {
        ...layer,
        blendMode: 'source-over',
        opacity: 100,
        splice: { shape: 'diagonal', position: 52, size: 45, angle: 28, feather: 4, invert: false },
      };
    case 'watermark':
      return {
        ...layer,
        blendMode: 'multiply',
        opacity: 68,
        scale: 0.45,
        chromaKey: { mode: 'white', threshold: 40, softness: 20 },
        splice: { ...layer.splice, shape: 'none' },
      };
    case 'glass-ribbon':
      return {
        ...layer,
        blendMode: 'overlay',
        opacity: 92,
        splice: { shape: 'ribbon', position: 50, size: 36, angle: 0, feather: 18, invert: false },
        adjustments: { ...layer.adjustments, contrast: 118, saturation: 125 },
      };
    case 'key-white':
      return {
        ...layer,
        blendMode: 'source-over',
        opacity: 100,
        chromaKey: { mode: 'white', threshold: 45, softness: 22 },
      };
  }
}

export function sanitizeAISuggestion(raw: Partial<AISuggestionPayload>): AISuggestionPayload {
  const blendMode: BlendMode =
    raw.blendMode && VALID_BLEND_MODES.has(raw.blendMode) ? raw.blendMode : 'overlay';
  const spliceShape: SpliceShape =
    raw.spliceShape && VALID_SPLICE_SHAPES.has(raw.spliceShape) ? raw.spliceShape : 'none';
  const keyMode: KeyMode =
    raw.keyMode && VALID_KEY_MODES.has(raw.keyMode) ? raw.keyMode : 'none';

  return {
    blendMode,
    opacity: clamp(raw.opacity ?? 80, 0, 100),
    scale: raw.scale !== undefined ? clamp(raw.scale, 0.15, 2.5) : undefined,
    offsetX: raw.offsetX !== undefined ? clamp(raw.offsetX, -600, 600) : undefined,
    offsetY: raw.offsetY !== undefined ? clamp(raw.offsetY, -600, 600) : undefined,
    rotation: raw.rotation !== undefined ? clamp(raw.rotation, -180, 180) : undefined,
    spliceShape,
    splicePosition: raw.splicePosition !== undefined ? clamp(raw.splicePosition, 0, 100) : undefined,
    spliceSize: raw.spliceSize !== undefined ? clamp(raw.spliceSize, 5, 95) : undefined,
    spliceAngle: raw.spliceAngle !== undefined ? clamp(raw.spliceAngle, -180, 180) : undefined,
    spliceFeather: raw.spliceFeather !== undefined ? clamp(raw.spliceFeather, 0, 150) : undefined,
    spliceInvert: typeof raw.spliceInvert === 'boolean' ? raw.spliceInvert : undefined,
    keyMode,
    keyThreshold: raw.keyThreshold !== undefined ? clamp(raw.keyThreshold, 5, 160) : undefined,
    brightness: raw.brightness !== undefined ? clamp(raw.brightness, 40, 180) : undefined,
    contrast: raw.contrast !== undefined ? clamp(raw.contrast, 40, 180) : undefined,
    saturation: raw.saturation !== undefined ? clamp(raw.saturation, 0, 200) : undefined,
    rationale: typeof raw.rationale === 'string' && raw.rationale.trim()
      ? raw.rationale.trim()
      : 'Applied balanced blend mode and splice framing.',
  };
}

export function applyAISuggestionToLayer(layer: EditorLayer, raw: Partial<AISuggestionPayload>): EditorLayer {
  const s = sanitizeAISuggestion(raw);
  return {
    ...layer,
    blendMode: s.blendMode,
    opacity: s.opacity,
    scale: s.scale ?? layer.scale,
    offsetX: s.offsetX ?? layer.offsetX,
    offsetY: s.offsetY ?? layer.offsetY,
    rotation: s.rotation ?? layer.rotation,
    splice: {
      shape: s.spliceShape,
      position: s.splicePosition ?? layer.splice.position,
      size: s.spliceSize ?? layer.splice.size,
      angle: s.spliceAngle ?? layer.splice.angle,
      feather: s.spliceFeather ?? layer.splice.feather,
      invert: s.spliceInvert ?? layer.splice.invert,
    },
    chromaKey: {
      ...layer.chromaKey,
      mode: s.keyMode ?? layer.chromaKey.mode,
      threshold: s.keyThreshold ?? layer.chromaKey.threshold,
    },
    adjustments: {
      ...layer.adjustments,
      brightness: s.brightness ?? layer.adjustments.brightness,
      contrast: s.contrast ?? layer.adjustments.contrast,
      saturation: s.saturation ?? layer.adjustments.saturation,
    },
  };
}

export function getBlendModeLabel(mode: BlendMode): string {
  return BLEND_MODE_OPTIONS.find((m) => m.value === mode)?.label ?? 'Normal';
}

export interface Point2D {
  x: number;
  y: number;
}

export function computeTouchDistance(p1: Point2D, p2: Point2D): number {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

export function computeTouchMidpoint(p1: Point2D, p2: Point2D): Point2D {
  return {
    x: (p1.x + p2.x) / 2,
    y: (p1.y + p2.y) / 2,
  };
}

export function computePinchZoom(
  startZoom: number,
  startDistance: number,
  currentDistance: number,
  minZoom = 0.15,
  maxZoom = 3.0
): number {
  if (startDistance <= 1 || currentDistance <= 0) return clamp(startZoom, minZoom, maxZoom);
  const ratio = currentDistance / startDistance;
  const next = Number((startZoom * ratio).toFixed(3));
  return clamp(next, minZoom, maxZoom);
}

export function snapLayerOffsetToCenter(
  offsetX: number,
  offsetY: number,
  threshold = 8
): { offsetX: number; offsetY: number; snappedX: boolean; snappedY: boolean } {
  const snappedX = Math.abs(offsetX) <= threshold;
  const snappedY = Math.abs(offsetY) <= threshold;
  return {
    offsetX: snappedX ? 0 : Math.round(offsetX),
    offsetY: snappedY ? 0 : Math.round(offsetY),
    snappedX,
    snappedY,
  };
}

export type ExportFormat = 'image/png' | 'image/jpeg' | 'application/pdf';
export type ExportResolutionPreset = '1x' | '1.5x' | '2k';

export function computeExportDimensions(
  canvasWidth: number,
  canvasHeight: number,
  preset: ExportResolutionPreset
): { width: number; height: number; scaleMultiplier: number } {
  const w = Math.max(1, canvasWidth);
  const h = Math.max(1, canvasHeight);
  if (preset === '1x') {
    return { width: w, height: h, scaleMultiplier: 1 };
  }
  if (preset === '1.5x') {
    return {
      width: Math.round(w * 1.5),
      height: Math.round(h * 1.5),
      scaleMultiplier: 1.5,
    };
  }
  // '2k': target 2560px on the longest edge (at least 2x if already small, capped cleanly at 2560px long edge)
  const longEdge = Math.max(w, h);
  const mult = Math.max(1, 2560 / longEdge);
  return {
    width: Math.round(w * mult),
    height: Math.round(h * mult),
    scaleMultiplier: mult,
  };
}

export function computeAdaptivePdfScale(
  pageWidthPt: number,
  pageHeightPt: number,
  targetLongEdgePx = 3600,
  minScale = 4.0,
  maxScale = 7.0
): number {
  const longPt = Math.max(1, pageWidthPt, pageHeightPt);
  const ideal = targetLongEdgePx / longPt;
  return clamp(Number(ideal.toFixed(2)), minScale, maxScale);
}

export function computeCanvasRenderScale(
  canvasWidth: number,
  canvasHeight: number,
  zoom: number,
  devicePixelRatio = 1,
  maxBackingPx = 4096
): number {
  const dpr = clamp(devicePixelRatio || 1, 1, 3);
  const desired = clamp(zoom * dpr, 1.5, 4.0);
  const longEdge = Math.max(1, canvasWidth, canvasHeight);
  const maxSafe = maxBackingPx / longEdge;
  return Number(Math.max(1, Math.min(desired, maxSafe)).toFixed(3));
}

export function computeCanvasSizeForFirstAsset(
  assetWidth: number,
  assetHeight: number,
  targetLongEdge = 1440
): { width: number; height: number } {
  const w = Math.max(1, assetWidth);
  const h = Math.max(1, assetHeight);
  const ratio = w / h;
  if (w >= h) {
    return {
      width: targetLongEdge,
      height: Math.max(320, Math.round(targetLongEdge / ratio)),
    };
  }
  return {
    width: Math.max(320, Math.round(targetLongEdge * ratio)),
    height: targetLongEdge,
  };
}

export function colorDistanceRgb(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  // Weighted Euclidean distance aligned with human luminance sensitivity
  return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db);
}

export function estimateDominantBorderColor(
  samples: Array<{ r: number; g: number; b: number; a: number }>
): { r: number; g: number; b: number; spread: number; mostlyTransparent: boolean } {
  const opaque = samples.filter((s) => s.a >= 32);
  if (samples.length > 0 && opaque.length < samples.length * 0.25) {
    return { r: 255, g: 255, b: 255, spread: 0, mostlyTransparent: true };
  }
  const pool = opaque.length > 0 ? opaque : samples;
  if (pool.length === 0) {
    return { r: 255, g: 255, b: 255, spread: 0, mostlyTransparent: false };
  }

  const rs = pool.map((s) => s.r).sort((a, b) => a - b);
  const gs = pool.map((s) => s.g).sort((a, b) => a - b);
  const bs = pool.map((s) => s.b).sort((a, b) => a - b);
  const mid = Math.floor(pool.length / 2);
  const r = rs[mid];
  const g = gs[mid];
  const b = bs[mid];

  const dists = pool
    .map((s) => colorDistanceRgb(s.r, s.g, s.b, r, g, b))
    .sort((a, b) => a - b);
  // 75th percentile spread accounts for subtle studio lighting gradients without blowing threshold
  const spread = Math.min(28, Math.round(dists[Math.floor(dists.length * 0.75)] ?? 0));

  return { r, g, b, spread, mostlyTransparent: false };
}

export function normalizeMatteProbability(
  rawValue: number,
  minVal: number,
  maxVal: number
): number {
  if (!Number.isFinite(rawValue)) return 0;
  // Standard probability outputs from MODNet / ORMBG sit cleanly inside [0, 1].
  // Avoid stretching weak background noise (e.g. [0, 0.25]) up to 255.
  if (minVal >= -0.05 && maxVal <= 1.05) {
    return clamp(rawValue, 0, 1) * 255;
  }
  const range = maxVal - minVal;
  if (range <= 1e-6) return rawValue > 0 ? 255 : 0;
  return clamp((rawValue - minVal) / range, 0, 1) * 255;
}

export function shouldSwitchToTransparentBackdrop(
  layers: Array<Pick<EditorLayer, 'id' | 'visible'>>,
  targetLayerId: string,
  currentBackground: CanvasSettings['background']
): boolean {
  if (currentBackground !== 'obsidian') return false;
  const visibleOthers = layers.filter((l) => l.id !== targetLayerId && l.visible);
  return visibleOthers.length === 0;
}

export function refineMatteAlpha(alpha: number, lowCut = 16, highCut = 212): number {
  if (alpha <= lowCut) return 0;
  if (alpha >= highCut) return 255;
  const span = Math.max(1, highCut - lowCut);
  const t = (alpha - lowCut) / span;
  // Smoothstep S-curve eliminates semi-transparent interior haze while keeping soft anti-aliased borders
  const smooth = t * t * (3 - 2 * t);
  return Math.round(smooth * 255);
}

export function analyzeAlphaMaskCoverage(alphaBytes: Uint8ClampedArray | Uint8Array): {
  foregroundRatio: number;
  transparentRatio: number;
} {
  if (alphaBytes.length === 0) {
    return { foregroundRatio: 0, transparentRatio: 1 };
  }
  let fg = 0;
  let bg = 0;
  for (let i = 0; i < alphaBytes.length; i++) {
    const a = alphaBytes[i];
    if (a >= 128) fg++;
    else if (a <= 20) bg++;
  }
  return {
    foregroundRatio: fg / alphaBytes.length,
    transparentRatio: bg / alphaBytes.length,
  };
}

export function formatBgProgressMessage(stage: string, current: number, total: number): string {
  const ratio = total > 0 ? clamp(current / total, 0, 1) : 0;
  const pct = Math.round(ratio * 100);
  if (stage.startsWith('fetch:')) {
    return pct > 0 && pct < 100
      ? `Loading AI cutout model (${pct}%)...`
      : 'Loading AI cutout model...';
  }
  if (stage.startsWith('compute:inference')) {
    return 'Detecting subject & refining edges...';
  }
  if (stage.startsWith('compute:')) {
    return 'Finalizing transparent cutout...';
  }
  return 'Removing background...';
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function parseHexColor(hex?: string): RgbColor {
  if (!hex || typeof hex !== 'string') return { r: 0, g: 177, b: 64 };
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return { r: 0, g: 177, b: 64 };
}

export function normalizeHexColor(hex?: string, fallback = '#EF4444'): string {
  if (!hex || typeof hex !== 'string') return fallback;
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${(cleaned[0] + cleaned[0] + cleaned[1] + cleaned[1] + cleaned[2] + cleaned[2]).toUpperCase()}`;
  }
  return fallback;
}

export function hsvToHex(h: number, s: number, v: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const val = clamp(v, 0, 100) / 100;

  const c = val * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = val - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hue < 60) {
    r1 = c; g1 = x; b1 = 0;
  } else if (hue < 120) {
    r1 = x; g1 = c; b1 = 0;
  } else if (hue < 180) {
    r1 = 0; g1 = c; b1 = x;
  } else if (hue < 240) {
    r1 = 0; g1 = x; b1 = c;
  } else if (hue < 300) {
    r1 = x; g1 = 0; b1 = c;
  } else {
    r1 = c; g1 = 0; b1 = x;
  }

  const toHex = (n: number) =>
    Math.round(clamp((n + m) * 255, 0, 255))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();

  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`;
}

export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const { r, g, b } = parseHexColor(normalizeHexColor(hex));
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : (delta / max) * 100;
  const v = max * 100;
  return {
    h: Math.round(h) % 360,
    s: Math.round(s),
    v: Math.round(v),
  };
}

export function resolveCanvasBackdropFill(settings: CanvasSettings): string | null {
  switch (settings.background) {
    case 'transparent':
      return null;
    case 'obsidian':
      return '#0B0C0E';
    case 'white':
      return '#FFFFFF';
    case 'slate':
      return '#1E293B';
    case 'custom':
      return normalizeHexColor(settings.customBackgroundColor ?? '#EF4444');
    default:
      return '#0B0C0E';
  }
}

function rgbToYCbCr(r: number, g: number, b: number): { y: number; cb: number; cr: number } {
  return {
    y: 0.299 * r + 0.587 * g + 0.114 * b,
    cb: 128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
    cr: 128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
  };
}

export function keyPixelChroma(
  r: number,
  g: number,
  b: number,
  a: number,
  options: {
    mode: KeyMode;
    threshold: number;
    softness: number;
    keyColorRgb?: RgbColor;
    spillSuppression?: number;
  }
): { r: number; g: number; b: number; a: number } {
  const { mode, threshold, softness } = options;
  if (a === 0 || mode === 'none' || mode === 'auto') {
    return { r, g, b, a };
  }

  const soft = Math.max(1, softness);
  const spillWeight = clamp(options.spillSuppression ?? 80, 0, 100) / 100;

  if (mode === 'white' || mode === 'black') {
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chromaDiff = Math.max(r, g, b) - Math.min(r, g, b);
    const dist = mode === 'white' ? 255 - lum + chromaDiff * 0.45 : lum + chromaDiff * 0.35;
    if (dist <= threshold) {
      return { r: 0, g: 0, b: 0, a: 0 };
    }
    if (dist < threshold + soft) {
      const factor = (dist - threshold) / soft;
      return { r, g, b, a: Math.round(a * factor) };
    }
    return { r, g, b, a };
  }

  if (mode === 'green') {
    const maxRB = Math.max(r, b);
    const excess = g - maxRB;
    // Scale dark shadows down so deep charcoal borders aren't mistakenly keyed out
    const lumGuard = Math.min(1, g / 36);
    const effectiveExcess = excess * lumGuard;
    // Higher threshold removes more green (45 -> cutoff ~47; 90 -> cutoff ~17; 15 -> cutoff ~66)
    const cutoff = Math.max(8, 76 - threshold * 0.65);

    let outA = a;
    if (effectiveExcess >= cutoff) {
      return { r: 0, g: 0, b: 0, a: 0 };
    }
    if (effectiveExcess > cutoff - soft) {
      const t = (cutoff - effectiveExcess) / soft;
      const smooth = t * t * (3 - 2 * t);
      outA = Math.round(a * smooth);
    }

    let outG = g;
    if (spillWeight > 0 && excess > 0 && (outA < a || effectiveExcess >= cutoff - soft * 1.6)) {
      const edgeProximity =
        outA < a ? 1 : clamp(1 - (cutoff - effectiveExcess) / (soft * 1.6), 0, 1);
      outG = Math.round(g - excess * spillWeight * edgeProximity);
    }
    return { r, g: outG, b, a: outA };
  }

  if (mode === 'blue') {
    const maxRG = Math.max(r, g);
    const excess = b - maxRG;
    const lumGuard = Math.min(1, b / 36);
    const effectiveExcess = excess * lumGuard;
    const cutoff = Math.max(8, 76 - threshold * 0.65);

    let outA = a;
    if (effectiveExcess >= cutoff) {
      return { r: 0, g: 0, b: 0, a: 0 };
    }
    if (effectiveExcess > cutoff - soft) {
      const t = (cutoff - effectiveExcess) / soft;
      const smooth = t * t * (3 - 2 * t);
      outA = Math.round(a * smooth);
    }

    let outB = b;
    if (spillWeight > 0 && excess > 0 && (outA < a || effectiveExcess >= cutoff - soft * 1.6)) {
      const edgeProximity =
        outA < a ? 1 : clamp(1 - (cutoff - effectiveExcess) / (soft * 1.6), 0, 1);
      outB = Math.round(b - excess * spillWeight * edgeProximity);
    }
    return { r, g, b: outB, a: outA };
  }

  // Custom 'color' mode: YCbCr chroma + weighted luma distance
  const keyRgb = options.keyColorRgb ?? { r: 0, g: 177, b: 64 };
  const px = rgbToYCbCr(r, g, b);
  const ky = rgbToYCbCr(keyRgb.r, keyRgb.g, keyRgb.b);
  const chromaDist = Math.hypot(px.cb - ky.cb, px.cr - ky.cr);
  const dist = chromaDist + 0.25 * Math.abs(px.y - ky.y);
  const cutoffDist = threshold * 0.85;

  if (dist <= cutoffDist) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  let outA = a;
  let outR = r;
  let outG = g;
  let outB = b;

  if (dist < cutoffDist + soft) {
    const t = (dist - cutoffDist) / soft;
    const smooth = t * t * (3 - 2 * t);
    outA = Math.round(a * smooth);
    if (spillWeight > 0) {
      const neutral = Math.round(px.y);
      const despillAmt = (1 - smooth) * spillWeight * 0.65;
      outR = Math.round(r + (neutral - r) * despillAmt);
      outG = Math.round(g + (neutral - g) * despillAmt);
      outB = Math.round(b + (neutral - b) * despillAmt);
    }
  }

  return { r: outR, g: outG, b: outB, a: outA };
}

export function applyChromaKeyToRgba(
  data: Uint8ClampedArray,
  options: {
    mode: KeyMode;
    threshold: number;
    softness: number;
    keyColor?: string;
    spillSuppression?: number;
  }
): void {
  const { mode, threshold, softness } = options;
  if (mode === 'none' || mode === 'auto') return;

  const soft = Math.max(1, softness);
  const spillWeight = clamp(options.spillSuppression ?? 80, 0, 100) / 100;
  const cutoff = Math.max(8, 76 - threshold * 0.65);

  if (mode === 'white' || mode === 'black') {
    const isWhite = mode === 'white';
    const chromaFactor = isWhite ? 0.45 : 0.35;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const dist = (isWhite ? 255 - lum : lum) + (maxC - minC) * chromaFactor;
      if (dist <= threshold) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      } else if (dist < threshold + soft) {
        data[i + 3] = Math.round(a * ((dist - threshold) / soft));
      }
    }
    return;
  }

  if (mode === 'green' || mode === 'blue') {
    const isGreen = mode === 'green';
    const despillSpan = soft * 1.6;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a === 0) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const primary = isGreen ? g : b;
      const maxOther = isGreen ? (r > b ? r : b) : (r > g ? r : g);
      const excess = primary - maxOther;
      const lumGuard = primary < 36 ? primary / 36 : 1;
      const effectiveExcess = excess * lumGuard;

      if (effectiveExcess >= cutoff) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
        continue;
      }

      let outA = a;
      if (effectiveExcess > cutoff - soft) {
        const t = (cutoff - effectiveExcess) / soft;
        outA = Math.round(a * (t * t * (3 - 2 * t)));
        data[i + 3] = outA;
      }

      if (spillWeight > 0 && excess > 0 && (outA < a || effectiveExcess >= cutoff - despillSpan)) {
        let edgeProx = 1;
        if (outA >= a) {
          edgeProx = clamp(1 - (cutoff - effectiveExcess) / despillSpan, 0, 1);
        }
        const nextPrimary = Math.round(primary - excess * spillWeight * edgeProx);
        if (isGreen) data[i + 1] = nextPrimary;
        else data[i + 2] = nextPrimary;
      }
    }
    return;
  }

  // Custom 'color' mode
  const keyRgb = parseHexColor(options.keyColor);
  const ky = 0.299 * keyRgb.r + 0.587 * keyRgb.g + 0.114 * keyRgb.b;
  const kcb = 128 - 0.168736 * keyRgb.r - 0.331264 * keyRgb.g + 0.5 * keyRgb.b;
  const kcr = 128 + 0.5 * keyRgb.r - 0.418688 * keyRgb.g - 0.081312 * keyRgb.b;
  const cutoffDist = threshold * 0.85;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const chromaDist = Math.hypot(cb - kcb, cr - kcr);
    const dist = chromaDist + 0.25 * Math.abs(y - ky);

    if (dist <= cutoffDist) {
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    } else if (dist < cutoffDist + soft) {
      const t = (dist - cutoffDist) / soft;
      const smooth = t * t * (3 - 2 * t);
      data[i + 3] = Math.round(a * smooth);
      if (spillWeight > 0) {
        const neutral = Math.round(y);
        const despillAmt = (1 - smooth) * spillWeight * 0.65;
        data[i] = Math.round(r + (neutral - r) * despillAmt);
        data[i + 1] = Math.round(g + (neutral - g) * despillAmt);
        data[i + 2] = Math.round(b + (neutral - b) * despillAmt);
      }
    }
  }
}

export function detectChromaScreenBackdrop(
  samples: Array<{ r: number; g: number; b: number; a: number }>
): 'green' | 'blue' | 'none' {
  let opaqueCount = 0;
  let greenHits = 0;
  let blueHits = 0;

  for (const s of samples) {
    if (s.a < 128) continue;
    opaqueCount++;
    const maxRB = Math.max(s.r, s.b);
    if (s.g >= 80 && s.g - maxRB >= 46) {
      greenHits++;
      continue;
    }
    const maxRG = Math.max(s.r, s.g);
    if (s.b >= 80 && s.b - maxRG >= 46) {
      blueHits++;
    }
  }

  if (opaqueCount < 16) return 'none';
  const greenRatio = greenHits / opaqueCount;
  const blueRatio = blueHits / opaqueCount;

  // Require >= 22% vivid chroma screen pixels so outdoor foliage leaves aren't mistaken for green screen
  if (greenRatio >= 0.22 && greenRatio >= blueRatio * 1.5) {
    return 'green';
  }
  if (blueRatio >= 0.22 && blueRatio >= greenRatio * 1.5) {
    return 'blue';
  }
  return 'none';
}
