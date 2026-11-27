/**
 * Nothing.Ai Client-Side Smart Compositing Director
 * Developer & Creator: LOST DEVELOPER
 * Runs 100% in-browser / WebView / APK with zero external AI API keys.
 */
import type { AISuggestionPayload, BlendMode, EditorLayer, KeyMode, SpliceShape } from '../types/editor';
import {
  clamp,
  detectChromaScreenBackdrop,
  estimateDominantBorderColor,
  sanitizeAISuggestion,
} from './compositorLogic';

export interface LayerVisualStats {
  borderType: 'white' | 'black' | 'green' | 'blue' | 'complex';
  avgLuminance: number; // 0 - 255
  avgSaturation: number; // 0 - 1
  contrastSpread: number; // 0 - 128
}

export function analyzeLayerVisualStats(img?: HTMLImageElement | null): LayerVisualStats {
  const fallback: LayerVisualStats = {
    borderType: 'complex',
    avgLuminance: 128,
    avgSaturation: 0.4,
    contrastSpread: 50,
  };

  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return fallback;
  }

  try {
    const size = 48;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return fallback;

    ctx.drawImage(img, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);

    const allSamples: Array<{ r: number; g: number; b: number; a: number }> = [];
    const borderSamples: Array<{ r: number; g: number; b: number; a: number }> = [];
    let lumSum = 0;
    let lumSqSum = 0;
    let satSum = 0;
    let opaqueCount = 0;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        const sample = { r, g, b, a };
        allSamples.push(sample);

        if (x <= 2 || x >= size - 3 || y <= 2 || y >= size - 3) {
          borderSamples.push(sample);
        }

        if (a > 20) {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
          lumSum += lum;
          lumSqSum += lum * lum;
          satSum += sat;
          opaqueCount++;
        }
      }
    }

    const avgLuminance = opaqueCount > 0 ? lumSum / opaqueCount : 128;
    const variance = opaqueCount > 0 ? Math.max(0, lumSqSum / opaqueCount - avgLuminance * avgLuminance) : 2500;
    const contrastSpread = Math.sqrt(variance);
    const avgSaturation = opaqueCount > 0 ? satSum / opaqueCount : 0.4;

    const chromaScreen = detectChromaScreenBackdrop(allSamples);
    if (chromaScreen === 'green' || chromaScreen === 'blue') {
      return { borderType: chromaScreen, avgLuminance, avgSaturation, contrastSpread };
    }

    const borderEst = estimateDominantBorderColor(borderSamples);
    let borderType: LayerVisualStats['borderType'] = 'complex';
    if (!borderEst.mostlyTransparent && borderEst.spread <= 38) {
      const bLum = 0.299 * borderEst.r + 0.587 * borderEst.g + 0.114 * borderEst.b;
      const bMax = Math.max(borderEst.r, borderEst.g, borderEst.b);
      const bMin = Math.min(borderEst.r, borderEst.g, borderEst.b);
      const bSat = bMax > 0 ? (bMax - bMin) / bMax : 0;
      if (bLum >= 225 && bSat <= 0.16) {
        borderType = 'white';
      } else if (bLum <= 34 && bSat <= 0.35) {
        borderType = 'black';
      }
    }

    return { borderType, avgLuminance, avgSaturation, contrastSpread };
  } catch {
    return fallback;
  }
}

function extractNumberAfter(text: string, regex: RegExp): number | undefined {
  const match = regex.exec(text);
  if (!match) return undefined;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : undefined;
}

export function generateLocalSmartComposition(params: {
  prompt: string;
  layer: EditorLayer;
  canvasWidth: number;
  canvasHeight: number;
  hasBaseLayers: boolean;
  visualStats?: LayerVisualStats;
}): AISuggestionPayload {
  const rawPrompt = params.prompt.trim();
  const q = rawPrompt.toLowerCase();
  const stats = params.visualStats ?? {
    borderType: 'complex',
    avgLuminance: 128,
    avgSaturation: 0.4,
    contrastSpread: 50,
  };

  let blendMode: BlendMode = params.layer.blendMode;
  let opacity = params.layer.opacity;
  let scale: number | undefined;
  let offsetX: number | undefined;
  let offsetY: number | undefined;
  let rotation: number | undefined;
  let spliceShape: SpliceShape = params.layer.splice.shape;
  let splicePosition: number | undefined;
  let spliceSize: number | undefined;
  let spliceAngle: number | undefined;
  let spliceFeather: number | undefined;
  let spliceInvert: boolean | undefined;
  let keyMode: KeyMode = params.layer.chromaKey.mode;
  let keyThreshold: number | undefined;
  let brightness: number | undefined;
  let contrast: number | undefined;
  let saturation: number | undefined;

  const actions: string[] = [];

  const wantsReset = /\b(reset|normal|original|default|clear)\b/.test(q);
  if (wantsReset) {
    blendMode = 'source-over';
    opacity = 100;
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    rotation = 0;
    spliceShape = 'none';
    spliceFeather = 0;
    spliceInvert = false;
    keyMode = 'none';
    brightness = 100;
    contrast = 100;
    saturation = 100;
    actions.push('reset layer to clean defaults');
  }

  // 1. Background Removal / Chroma Key intent (English + Hindi + Hinglish)
  const mentionsWhiteBg =
    /\b(white|safed|paper|scan|document|pdf)\b/.test(q) &&
    /\b(bg|background|backdrop|hata|remove|drop|key|cut|clean|nikal|transparent)\b/.test(q);
  const mentionsBlackBg =
    /\b(black|kala|dark)\b/.test(q) &&
    /\b(bg|background|backdrop|hata|remove|drop|key|cut|clean|nikal|transparent)\b/.test(q);
  const mentionsGreenScreen = /\b(green\s*screen|green\s*bg|hara|chroma\s*green|key\s*green)\b/.test(q);
  const mentionsBlueScreen = /\b(blue\s*screen|blue\s*bg|neela|chroma\s*blue|key\s*blue)\b/.test(q);
  const mentionsGeneralBgRemove =
    /\b(remove\s*(the\s*)?(bg|background)|bg\s*remove|background\s*(remove|hata|nikal|cut)|cutout|cut\s*out|isolate\s*subject|subject\s*nikal|transparent\s*bg)\b/.test(
      q
    );

  if (mentionsGreenScreen) {
    keyMode = 'green';
    keyThreshold = 48;
    blendMode = 'source-over';
    opacity = 100;
    actions.push('applied Green Screen chroma key');
  } else if (mentionsBlueScreen) {
    keyMode = 'blue';
    keyThreshold = 48;
    blendMode = 'source-over';
    opacity = 100;
    actions.push('applied Blue Screen chroma key');
  } else if (mentionsWhiteBg) {
    keyMode = 'white';
    keyThreshold = 44;
    actions.push('keyed out white backdrop');
  } else if (mentionsBlackBg) {
    keyMode = 'black';
    keyThreshold = 42;
    actions.push('keyed out dark/black backdrop');
  } else if (mentionsGeneralBgRemove) {
    if (stats.borderType === 'green' || stats.borderType === 'blue') {
      keyMode = stats.borderType;
      keyThreshold = 46;
      actions.push(`auto-detected ${stats.borderType} screen and applied chroma key`);
    } else if (stats.borderType === 'white') {
      keyMode = 'white';
      keyThreshold = 44;
      actions.push('detected clean white backdrop and removed it');
    } else {
      keyMode = 'auto';
      blendMode = 'source-over';
      opacity = 100;
      actions.push('triggered on-device AI subject cutout');
    }
  }

  // 2. Blend modes & visual styles
  if (/\b(double\s*exposure|double\s*exp)\b/.test(q)) {
    blendMode = 'screen';
    opacity = 78;
    if (spliceShape === 'none') {
      spliceShape = 'radial';
      splicePosition = 50;
      spliceSize = 78;
      spliceFeather = 85;
    }
    contrast = 122;
    saturation = 92;
    actions.push('styled as Screen Double Exposure with soft feathering');
  } else if (/\b(watermark|stamp|logo\s*stamp|badge)\b/.test(q)) {
    blendMode = stats.borderType === 'black' ? 'screen' : 'multiply';
    opacity = 72;
    scale = 0.4;
    offsetX = Math.round(params.canvasWidth * 0.28);
    offsetY = Math.round(params.canvasHeight * 0.3);
    if (stats.borderType === 'white') {
      keyMode = 'white';
      keyThreshold = 40;
    } else if (stats.borderType === 'black') {
      keyMode = 'black';
      keyThreshold = 38;
    }
    actions.push('positioned as subtle corner stamp/watermark');
  } else if (
    /\b(screen\s*blend|glow|neon|light\s*leak|fire|smoke|spark|dreamy|ghost)\b/.test(q) ||
    (!mentionsGreenScreen && !mentionsBlueScreen && !/\bsplit\s*screen\b/.test(q) && /\bscreen\b/.test(q))
  ) {
    blendMode = 'screen';
    opacity = /\b(subtle|ghost|halka|light)\b/.test(q) ? 62 : 85;
    actions.push('applied luminous Screen blend');
  } else if (/\b(multiply|ink|shadow|darken\s*blend)\b/.test(q)) {
    blendMode = 'multiply';
    opacity = 88;
    actions.push('applied Multiply blend');
  } else if (/\b(soft\s*light|soft\s*blend|smooth\s*blend|natural)\b/.test(q)) {
    blendMode = 'soft-light';
    opacity = 82;
    actions.push('applied Soft Light blend');
  } else if (/\b(hard\s*light|intense)\b/.test(q)) {
    blendMode = 'hard-light';
    opacity = 85;
    actions.push('applied Hard Light blend');
  } else if (/\b(overlay|cinematic|dramatic|punchy)\b/.test(q)) {
    blendMode = 'overlay';
    opacity = 86;
    contrast = 118;
    actions.push('applied cinematic Overlay blend');
  } else if (/\b(difference|exclusion|glitch|cyber|trippy|invert\s*color)\b/.test(q)) {
    blendMode = /\bexclusion\b/.test(q) ? 'exclusion' : 'difference';
    opacity = 90;
    actions.push(`applied ${blendMode} stylized blend`);
  } else if (/\bcolor\s*dodge\b/.test(q)) {
    blendMode = 'color-dodge';
    opacity = 82;
    actions.push('applied Color Dodge highlight blend');
  } else if (/\bcolor\s*burn\b/.test(q)) {
    blendMode = 'color-burn';
    opacity = 82;
    actions.push('applied Color Burn deep contrast blend');
  } else if (/\blighten\b/.test(q)) {
    blendMode = 'lighten';
    opacity = 88;
    actions.push('applied Lighten blend');
  } else if (/\bdarken\b/.test(q)) {
    blendMode = 'darken';
    opacity = 88;
    actions.push('applied Darken blend');
  } else if (/\bluminosity\b/.test(q)) {
    blendMode = 'luminosity';
    opacity = 90;
    actions.push('applied Luminosity blend');
  }

  // 3. Splice shapes & masks
  if (/\b(diagonal|tircha|slant|magazine|angled)\b/.test(q)) {
    spliceShape = 'diagonal';
    splicePosition = 52;
    spliceAngle = 28;
    spliceFeather = /\b(soft|smooth|feather|fade)\b/.test(q) ? 36 : 4;
    actions.push('cut with diagonal splice mask');
  } else if (/\b(ribbon|strip|band|patti|bar)\b/.test(q)) {
    spliceShape = 'ribbon';
    splicePosition = 50;
    spliceSize = 36;
    spliceAngle = 0;
    spliceFeather = /\b(soft|smooth|feather)\b/.test(q) ? 28 : 10;
    actions.push('framed with center ribbon splice');
  } else if (/\b(spotlight|radial|circle|round|gol|vignette|portal)\b/.test(q)) {
    spliceShape = 'radial';
    splicePosition = 50;
    spliceSize = 68;
    spliceFeather = /\b(sharp|crisp|hard)\b/.test(q) ? 4 : 58;
    actions.push('masked with circular spotlight');
  } else if (/\b(inset|frame|window|card|box\s*cut)\b/.test(q)) {
    spliceShape = 'inset';
    splicePosition = 50;
    spliceSize = 68;
    spliceFeather = /\b(soft|smooth|feather)\b/.test(q) ? 24 : 4;
    actions.push('applied inset frame cutout');
  } else if (/\b(vertical|v-split|split\s*screen|left\s*half|right\s*half|side\s*by\s*side)\b/.test(q)) {
    spliceShape = 'vertical';
    splicePosition = 50;
    spliceFeather = /\b(soft|smooth|feather|fade)\b/.test(q) ? 42 : 4;
    if (/\bright\s*half\b/.test(q)) spliceInvert = true;
    if (/\bleft\s*half\b/.test(q)) spliceInvert = false;
    actions.push('applied vertical split screen');
  } else if (/\b(horizontal|h-split|top\s*half|bottom\s*half|upar\s*aadha|niche\s*aadha)\b/.test(q)) {
    spliceShape = 'horizontal';
    splicePosition = 50;
    spliceFeather = /\b(soft|smooth|feather|fade)\b/.test(q) ? 42 : 4;
    if (/\b(bottom\s*half|niche\s*aadha)\b/.test(q)) spliceInvert = true;
    if (/\b(top\s*half|upar\s*aadha)\b/.test(q)) spliceInvert = false;
    actions.push('applied horizontal split');
  } else if (/\b(no\s*splice|full\s*frame|remove\s*splice|full\s*image)\b/.test(q)) {
    spliceShape = 'none';
    spliceFeather = 0;
    actions.push('cleared splice mask to full frame');
  }

  if (/\b(invert\s*mask|invert\s*cut|ulta|flip\s*mask|reverse\s*cut)\b/.test(q)) {
    spliceInvert = !params.layer.splice.invert;
    actions.push('inverted splice mask');
  }

  if (/\b(soft\s*edge|feather|fade\s*edge|smooth\s*edge|halka\s*fade)\b/.test(q) && spliceFeather === undefined) {
    spliceFeather = 64;
    if (spliceShape === 'none') {
      spliceShape = 'radial';
      spliceSize = 84;
    }
    actions.push('softened edges with smooth feathering');
  } else if (/\b(sharp\s*edge|crisp\s*cut|hard\s*edge)\b/.test(q)) {
    spliceFeather = 0;
    actions.push('sharpened cut edges');
  }

  // 4. Placement, Scale, Rotation, & Numeric overrides
  const halfW = Math.round(params.canvasWidth * 0.26);
  const halfH = Math.round(params.canvasHeight * 0.26);
  if (/\btop\s*left\b/.test(q)) {
    offsetX = -halfW;
    offsetY = -halfH;
    actions.push('placed at top-left');
  } else if (/\btop\s*right\b/.test(q)) {
    offsetX = halfW;
    offsetY = -halfH;
    actions.push('placed at top-right');
  } else if (/\bbottom\s*left\b/.test(q)) {
    offsetX = -halfW;
    offsetY = halfH;
    actions.push('placed at bottom-left');
  } else if (/\bbottom\s*right\b/.test(q)) {
    offsetX = halfW;
    offsetY = halfH;
    actions.push('placed at bottom-right');
  } else if (/\b(center|beech|middle)\b/.test(q)) {
    offsetX = 0;
    offsetY = 0;
    actions.push('centered on canvas');
  }

  if (/\b(smaller|chota|small|tiny|mini)\b/.test(q) && scale === undefined) {
    scale = clamp(params.layer.scale * 0.65, 0.25, 0.85);
    actions.push('scaled down');
  } else if (/\b(bigger|bada|large|zoom\s*in|full\s*size|fill)\b/.test(q) && scale === undefined) {
    scale = clamp(Math.max(params.layer.scale * 1.25, 1.2), 1.0, 2.2);
    actions.push('scaled up');
  }

  const explicitOpacity =
    extractNumberAfter(q, /opacity\s*(?:to|=|:)?\s*(\d{1,3})\s*%?/) ??
    extractNumberAfter(q, /(\d{1,3})\s*%\s*opacity/);
  if (explicitOpacity !== undefined) {
    opacity = clamp(explicitOpacity, 0, 100);
    actions.push(`set opacity to ${opacity}%`);
  } else if (/\b(transparent|faint|subtle|halka)\b/.test(q) && !mentionsGeneralBgRemove && !mentionsWhiteBg && !mentionsBlackBg) {
    opacity = 55;
    actions.push('lowered opacity for subtle overlay');
  }

  const explicitRotate = extractNumberAfter(q, /(?:rotate|tilt|angle|ghumao)\s*(?:by|to|=|:)?\s*(-?\d{1,3})/);
  if (explicitRotate !== undefined) {
    rotation = clamp(explicitRotate, -180, 180);
    actions.push(`rotated ${rotation}°`);
  } else if (/\b(tilt|slant\s*layer)\b/.test(q)) {
    rotation = -10;
    actions.push('added subtle -10° tilt');
  }

  const explicitScale = extractNumberAfter(q, /(?:scale|size|zoom)\s*(?:to|=|:)?\s*(\d{2,3})\s*%?/);
  if (explicitScale !== undefined) {
    scale = clamp(explicitScale / 100, 0.15, 2.5);
    actions.push(`set scale to ${Math.round(scale * 100)}%`);
  }

  const explicitFeather = extractNumberAfter(q, /feather\s*(?:to|=|:)?\s*(\d{1,3})/);
  if (explicitFeather !== undefined) {
    spliceFeather = clamp(explicitFeather, 0, 150);
  }

  const explicitSplit = extractNumberAfter(q, /(?:split|position|cut)\s*(?:at|to|=|:)?\s*(\d{1,2})\s*%?/);
  if (explicitSplit !== undefined) {
    splicePosition = clamp(explicitSplit, 5, 95);
  }

  // 5. Tone & Color Grading
  if (/\b(bright|brighter|lighter|chamkila|ujala)\b/.test(q)) {
    brightness = 124;
    actions.push('boosted brightness');
  } else if (/\b(moody|darker|dim|andhera)\b/.test(q)) {
    brightness = 82;
    contrast = 118;
    actions.push('applied moody low-key tone');
  }

  if (/\b(high\s*contrast|contrast|pop|crisp|punch)\b/.test(q)) {
    contrast = 128;
    actions.push('boosted contrast');
  }

  if (/\b(b&w|bw|black\s*and\s*white|monochrome|grayscale|noir)\b/.test(q)) {
    saturation = 0;
    contrast = contrast ?? 124;
    actions.push('converted to crisp monochrome');
  } else if (/\b(vibrant|vivid|colorful|saturate|rich\s*color)\b/.test(q)) {
    saturation = 142;
    actions.push('boosted color vibrancy');
  } else if (/\b(vintage|retro|muted|fade|film)\b/.test(q)) {
    saturation = 72;
    contrast = 112;
    brightness = 104;
    actions.push('applied muted vintage film tone');
  }

  // 6. Pixel-Aware Auto Fallback when prompt is open-ended ("blend", "ache se set karo", "enhance", etc.)
  if (actions.length === 0) {
    if (stats.borderType === 'green' || stats.borderType === 'blue') {
      keyMode = stats.borderType;
      keyThreshold = 46;
      blendMode = 'source-over';
      opacity = 100;
      actions.push(`auto-detected ${stats.borderType} screen and cleanly keyed backdrop`);
    } else if (stats.borderType === 'white' && params.hasBaseLayers) {
      blendMode = 'multiply';
      keyMode = 'white';
      keyThreshold = 40;
      opacity = 92;
      actions.push('detected white backdrop and blended smoothly over lower layers');
    } else if (stats.borderType === 'black' && params.hasBaseLayers) {
      blendMode = 'screen';
      opacity = 88;
      contrast = 115;
      actions.push('detected dark backdrop and applied luminous Screen blend');
    } else if (params.hasBaseLayers) {
      blendMode = stats.avgLuminance > 145 ? 'multiply' : 'soft-light';
      opacity = 82;
      spliceShape = 'radial';
      splicePosition = 50;
      spliceSize = 84;
      spliceFeather = 68;
      contrast = stats.contrastSpread < 42 ? 120 : 110;
      actions.push(`auto-balanced ${blendMode} blend with feathered edges to integrate with base layers`);
    } else {
      blendMode = 'source-over';
      opacity = 100;
      brightness = stats.avgLuminance < 90 ? 116 : stats.avgLuminance > 190 ? 94 : 104;
      contrast = stats.contrastSpread < 45 ? 122 : 112;
      saturation = stats.avgSaturation < 0.25 ? 120 : 108;
      actions.push('auto-enhanced exposure, contrast, and color balance for this layer');
    }
  }

  const summaryText = actions.join(', ');
  const rationale = `${summaryText.charAt(0).toUpperCase()}${summaryText.slice(1)}.`;

  return sanitizeAISuggestion({
    blendMode,
    opacity,
    scale,
    offsetX,
    offsetY,
    rotation,
    spliceShape,
    splicePosition,
    spliceSize,
    spliceAngle,
    spliceFeather,
    spliceInvert,
    keyMode,
    keyThreshold,
    brightness,
    contrast,
    saturation,
    rationale,
  });
}
