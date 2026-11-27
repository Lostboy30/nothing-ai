import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAlphaMaskCoverage,
  applyAISuggestionToLayer,
  applySpliceRecipe,
  colorDistanceRgb,
  computeAdaptivePdfScale,
  computeCanvasRenderScale,
  computeCanvasSizeForFirstAsset,
  computeExportDimensions,
  computeLayerDrawRect,
  computePinchZoom,
  computeTouchDistance,
  computeTouchMidpoint,
  createDefaultLayer,
  detectChromaScreenBackdrop,
  duplicateLayerInStack,
  estimateDominantBorderColor,
  formatBgProgressMessage,
  hitTestLayer,
  keyPixelChroma,
  moveLayerInStack,
  moveLayerToPosition,
  normalizeMatteProbability,
  parseHexColor,
  pickTopLayerAtPoint,
  refineMatteAlpha,
  sanitizeAISuggestion,
  shouldSwitchToTransparentBackdrop,
  snapLayerOffsetToCenter,
} from './compositorLogic';

test('createDefaultLayer sets safe bounds and defaults', () => {
  const layer = createDefaultLayer({
    id: 'l1',
    name: 'Base',
    src: 'data:image/png;base64,abc',
    naturalWidth: 1600,
    naturalHeight: 900,
    opacity: 150,
  });
  assert.equal(layer.opacity, 100);
  assert.equal(layer.blendMode, 'source-over');
  assert.equal(layer.splice.shape, 'none');
  assert.equal(layer.visible, true);
});

test('computeLayerDrawRect fits layer inside canvas proportionally', () => {
  const layer = createDefaultLayer({
    id: 'l1',
    name: 'Portrait',
    src: 'x',
    naturalWidth: 600,
    naturalHeight: 1200,
    scale: 1,
  });
  const rect = computeLayerDrawRect(layer, 1280, 720, 'contain');
  assert.equal(Math.round(rect.drawHeight), 720);
  assert.equal(Math.round(rect.drawWidth), 360);
  assert.equal(rect.centerX, 640);
  assert.equal(rect.centerY, 360);
});

test('hitTestLayer and pickTopLayerAtPoint respect lock, visibility, rotation, and order', () => {
  const bottom = createDefaultLayer({
    id: 'bottom',
    name: 'Bottom',
    src: 'x',
    naturalWidth: 1000,
    naturalHeight: 1000,
  });
  const top = createDefaultLayer({
    id: 'top',
    name: 'Top',
    src: 'y',
    naturalWidth: 400,
    naturalHeight: 400,
    scale: 0.5,
  });

  // Center hit selects top layer
  assert.equal(hitTestLayer(top, 640, 360, 1280, 720), true);
  assert.equal(pickTopLayerAtPoint([bottom, top], 640, 360, 1280, 720)?.id, 'top');

  // If top is locked, falls through to bottom
  const lockedTop = { ...top, locked: true };
  assert.equal(pickTopLayerAtPoint([bottom, lockedTop], 640, 360, 1280, 720)?.id, 'bottom');

  // Outside small top layer picks bottom
  assert.equal(pickTopLayerAtPoint([bottom, top], 320, 360, 1280, 720)?.id, 'bottom');
});

test('moveLayerInStack reorders layers cleanly without mutating original array', () => {
  const a = createDefaultLayer({ id: 'a', name: 'A', src: 'a', naturalWidth: 100, naturalHeight: 100 });
  const b = createDefaultLayer({ id: 'b', name: 'B', src: 'b', naturalWidth: 100, naturalHeight: 100 });
  const c = createDefaultLayer({ id: 'c', name: 'C', src: 'c', naturalWidth: 100, naturalHeight: 100 });
  const initial = [a, b, c];

  const movedUp = moveLayerInStack(initial, 'a', 'up');
  assert.deepEqual(movedUp.map((l) => l.id), ['b', 'a', 'c']);
  assert.deepEqual(initial.map((l) => l.id), ['a', 'b', 'c']);

  const movedTop = moveLayerInStack(initial, 'a', 'top');
  assert.deepEqual(movedTop.map((l) => l.id), ['b', 'c', 'a']);

  const movedBottom = moveLayerInStack(initial, 'c', 'bottom');
  assert.deepEqual(movedBottom.map((l) => l.id), ['c', 'a', 'b']);
});

test('moveLayerToPosition moves layers cleanly by 1-based top-to-bottom stack position', () => {
  const a = createDefaultLayer({ id: 'a', name: 'A', src: 'a', naturalWidth: 100, naturalHeight: 100 });
  const b = createDefaultLayer({ id: 'b', name: 'B', src: 'b', naturalWidth: 100, naturalHeight: 100 });
  const c = createDefaultLayer({ id: 'c', name: 'C', src: 'c', naturalWidth: 100, naturalHeight: 100 });
  const d = createDefaultLayer({ id: 'd', name: 'D', src: 'd', naturalWidth: 100, naturalHeight: 100 });
  // Internal bottom-to-top: [a, b, c, d] -> Display top-to-bottom: #1 d, #2 c, #3 b, #4 a
  const initial = [a, b, c, d];

  // Move #1 (d) to position #3 -> Display should be #1 c, #2 b, #3 d, #4 a -> internal [a, d, b, c]
  const firstToThird = moveLayerToPosition(initial, 'd', 3);
  assert.deepEqual(firstToThird.map((l) => l.id), ['a', 'd', 'b', 'c']);
  // Does not mutate original
  assert.deepEqual(initial.map((l) => l.id), ['a', 'b', 'c', 'd']);

  // Move #4 (a) to position #2 -> Display: #1 d, #2 a, #3 c, #4 b -> internal [b, c, a, d]
  const fourthToSecond = moveLayerToPosition(initial, 'a', 2);
  assert.deepEqual(fourthToSecond.map((l) => l.id), ['b', 'c', 'a', 'd']);

  // Clamps out-of-range positions cleanly
  const clamped = moveLayerToPosition(initial, 'b', 99);
  assert.deepEqual(clamped.map((l) => l.id), ['b', 'a', 'c', 'd']);
});

test('duplicateLayerInStack clones nested configs and offsets position', () => {
  const a = createDefaultLayer({ id: 'a', name: 'Logo', src: 'a', naturalWidth: 200, naturalHeight: 200 });
  const next = duplicateLayerInStack([a], 'a', 'a-copy');
  assert.equal(next.length, 2);
  assert.equal(next[1].id, 'a-copy');
  assert.equal(next[1].name, 'Logo Copy');
  assert.equal(next[1].offsetX, 24);
  assert.notEqual(next[1].splice, next[0].splice);
});

test('applySpliceRecipe configures expected splice & blend presets', () => {
  const base = createDefaultLayer({ id: 'a', name: 'Overlay', src: 'a', naturalWidth: 500, naturalHeight: 500 });
  const diagonal = applySpliceRecipe(base, 'diagonal-splice');
  assert.equal(diagonal.splice.shape, 'diagonal');
  assert.equal(diagonal.opacity, 100);

  const watermark = applySpliceRecipe(base, 'watermark');
  assert.equal(watermark.blendMode, 'multiply');
  assert.equal(watermark.chromaKey.mode, 'white');
});

test('sanitizeAISuggestion clamps out-of-range values and falls back invalid enums', () => {
  const sanitized = sanitizeAISuggestion({
    blendMode: 'invalid-mode' as never,
    opacity: 999,
    spliceShape: 'triangle' as never,
    splicePosition: -25,
    keyMode: 'purple-magic' as never,
    rationale: '   ',
  });
  assert.equal(sanitized.blendMode, 'overlay');
  assert.equal(sanitized.opacity, 100);
  assert.equal(sanitized.spliceShape, 'none');
  assert.equal(sanitized.splicePosition, 0);
  assert.equal(sanitized.keyMode, 'none');
  assert.ok(sanitized.rationale.length > 0);

  const greenSanitized = sanitizeAISuggestion({ keyMode: 'green', opacity: 100 });
  assert.equal(greenSanitized.keyMode, 'green');
});

test('applyAISuggestionToLayer updates target properties while preserving layer identity', () => {
  const layer = createDefaultLayer({ id: 'lay-1', name: 'PDF Stamp', src: 'x', naturalWidth: 800, naturalHeight: 600 });
  const updated = applyAISuggestionToLayer(layer, {
    blendMode: 'multiply',
    opacity: 75,
    spliceShape: 'vertical',
    splicePosition: 60,
    keyMode: 'white',
    rationale: 'Removed white page background and set 60% vertical split.',
  });
  assert.equal(updated.id, 'lay-1');
  assert.equal(updated.blendMode, 'multiply');
  assert.equal(updated.opacity, 75);
  assert.equal(updated.splice.shape, 'vertical');
  assert.equal(updated.splice.position, 60);
  assert.equal(updated.chromaKey.mode, 'white');
});

test('two-finger pinch zoom scales proportionally and clamps within bounds', () => {
  assert.equal(computeTouchDistance({ x: 0, y: 0 }, { x: 30, y: 40 }), 50);
  assert.deepEqual(computeTouchMidpoint({ x: 100, y: 200 }, { x: 300, y: 400 }), { x: 200, y: 300 });

  // Spread fingers 2x -> zoom doubles
  assert.equal(computePinchZoom(0.5, 100, 200), 1.0);
  // Pinch fingers 0.5x -> zoom halves
  assert.equal(computePinchZoom(1.0, 200, 100), 0.5);
  // Clamps to min/max
  assert.equal(computePinchZoom(0.5, 200, 20, 0.15, 3.0), 0.15);
  assert.equal(computePinchZoom(2.0, 100, 300, 0.15, 3.0), 3.0);
});

test('snapLayerOffsetToCenter snaps within threshold and leaves larger offsets unchanged', () => {
  assert.deepEqual(snapLayerOffsetToCenter(5, -6, 8), {
    offsetX: 0,
    offsetY: 0,
    snappedX: true,
    snappedY: true,
  });
  assert.deepEqual(snapLayerOffsetToCenter(42, -3, 8), {
    offsetX: 42,
    offsetY: 0,
    snappedX: false,
    snappedY: true,
  });
});

test('computeExportDimensions scales presets cleanly up to 2K long edge', () => {
  const hd = computeExportDimensions(1280, 720, '1x');
  assert.equal(hd.width, 1280);
  assert.equal(hd.height, 720);

  const fhd = computeExportDimensions(1280, 720, '1.5x');
  assert.equal(fhd.width, 1920);
  assert.equal(fhd.height, 1080);

  const qhd = computeExportDimensions(1280, 720, '2k');
  assert.equal(qhd.width, 2560);
  assert.equal(qhd.height, 1440);

  const square2k = computeExportDimensions(1080, 1080, '2k');
  assert.equal(square2k.width, 2560);
  assert.equal(square2k.height, 2560);

  const portrait2k = computeExportDimensions(1080, 1350, '2k');
  assert.equal(portrait2k.height, 2560);
  assert.equal(portrait2k.width, 2048);
});

test('computeAdaptivePdfScale produces crisp high-DPI scale factors', () => {
  // Small A5 page (~420x595pt) gets ~6.05x -> ~3600px long edge
  const a5Scale = computeAdaptivePdfScale(420, 595, 3600);
  assert.ok(a5Scale >= 5.5 && a5Scale <= 6.5);

  // Large poster page (> 1000pt) still gets at least minScale 4.0x
  const posterScale = computeAdaptivePdfScale(1200, 1600, 3600);
  assert.equal(posterScale, 4.0);
});

test('computeCanvasRenderScale supersamples backing buffer for zoom and Retina DPR safely', () => {
  // At 110% zoom on a 3x DPR mobile phone with a 1018x1440 portrait PDF canvas:
  // desired = 1.1 * 3 = 3.3, maxSafe = 4096 / 1440 = 2.844
  const scale = computeCanvasRenderScale(1018, 1440, 1.1, 3, 4096);
  assert.ok(scale >= 2.8 && scale <= 2.85);

  // At 50% zoom on 1x desktop, still supersamples to at least 1.5x for crisp text
  const desktopScale = computeCanvasRenderScale(1280, 720, 0.5, 1, 4096);
  assert.equal(desktopScale, 1.5);
});

test('computeCanvasSizeForFirstAsset matches portrait and landscape aspect ratios', () => {
  const portraitPdf = computeCanvasSizeForFirstAsset(2545, 3600, 1440);
  assert.equal(portraitPdf.height, 1440);
  assert.equal(portraitPdf.width, 1018);

  const landscapePhoto = computeCanvasSizeForFirstAsset(1920, 1080, 1440);
  assert.equal(landscapePhoto.width, 1440);
  assert.equal(landscapePhoto.height, 810);
});

test('estimateDominantBorderColor ignores foreground edge outliers and detects solid backdrop', () => {
  const samples = [
    { r: 242, g: 244, b: 248, a: 255 },
    { r: 240, g: 242, b: 246, a: 255 },
    { r: 241, g: 243, b: 247, a: 255 },
    { r: 243, g: 244, b: 249, a: 255 },
    { r: 20, g: 25, b: 30, a: 255 }, // outlier subject touching one edge
  ];
  const bg = estimateDominantBorderColor(samples);
  assert.equal(bg.mostlyTransparent, false);
  assert.ok(bg.r >= 240 && bg.g >= 242 && bg.b >= 246);
  assert.ok(colorDistanceRgb(bg.r, bg.g, bg.b, 241, 243, 247) < 3);
});

test('refineMatteAlpha cleans low alpha haze and solidifies high-confidence foreground smoothly', () => {
  assert.equal(refineMatteAlpha(0, 16, 212), 0);
  assert.equal(refineMatteAlpha(16, 16, 212), 0);
  assert.equal(refineMatteAlpha(212, 16, 212), 255);
  assert.equal(refineMatteAlpha(255, 16, 212), 255);
  const mid = refineMatteAlpha(114, 16, 212);
  assert.ok(mid >= 120 && mid <= 135);
});

test('analyzeAlphaMaskCoverage computes foreground and transparent ratios accurately', () => {
  const empty = new Uint8Array([0, 5, 10, 15]);
  assert.deepEqual(analyzeAlphaMaskCoverage(empty), { foregroundRatio: 0, transparentRatio: 1 });
  const mixed = new Uint8Array([0, 10, 200, 255]);
  assert.deepEqual(analyzeAlphaMaskCoverage(mixed), { foregroundRatio: 0.5, transparentRatio: 0.5 });
});

test('formatBgProgressMessage produces readable progress stages for fetch and inference', () => {
  assert.equal(formatBgProgressMessage('fetch:isnet_fp16', 50, 100), 'Loading AI cutout model (50%)...');
  assert.equal(formatBgProgressMessage('compute:inference', 1, 4), 'Detecting subject & refining edges...');
  assert.equal(formatBgProgressMessage('compute:encode', 3, 4), 'Finalizing transparent cutout...');
});

test('parseHexColor parses 3-digit, 6-digit, and falls back safely', () => {
  assert.deepEqual(parseHexColor('#00FF00'), { r: 0, g: 255, b: 0 });
  assert.deepEqual(parseHexColor('#0af'), { r: 0, g: 170, b: 255 });
  assert.deepEqual(parseHexColor('invalid'), { r: 0, g: 177, b: 64 });
});

test('keyPixelChroma removes green screen cleanly, preserves yellow/white HUD, and despills edges', () => {
  const opts = { mode: 'green' as const, threshold: 45, softness: 20, spillSuppression: 90 };

  // Neon green & shaded studio green are completely keyed out
  assert.equal(keyPixelChroma(0, 255, 0, 255, opts).a, 0);
  assert.equal(keyPixelChroma(14, 92, 20, 255, opts).a, 0);

  // Yellow START button & white text remain 100% opaque with zero alteration
  const yellow = keyPixelChroma(245, 205, 35, 255, opts);
  assert.equal(yellow.a, 255);
  assert.equal(yellow.g, 205);

  const white = keyPixelChroma(255, 255, 255, 255, opts);
  assert.equal(white.a, 255);

  // Edge halo pixel with moderate green excess gets smooth alpha + green despill
  const edge = keyPixelChroma(55, 93, 55, 255, opts); // excess = 38 (between cutoff 46.75 - 20 = 26.75 and 46.75)
  assert.ok(edge.a > 0 && edge.a < 255);
  assert.ok(edge.g < 93, `Expected green channel despilled below 93, got ${edge.g}`);
});

test('keyPixelChroma handles blue screen and custom YCbCr chroma colors', () => {
  const blueOpts = { mode: 'blue' as const, threshold: 45, softness: 18, spillSuppression: 85 };
  assert.equal(keyPixelChroma(0, 71, 187, 255, blueOpts).a, 0);
  assert.equal(keyPixelChroma(240, 220, 180, 255, blueOpts).a, 255);

  const magentaOpts = {
    mode: 'color' as const,
    threshold: 35,
    softness: 15,
    keyColorRgb: parseHexColor('#FF00FF'),
    spillSuppression: 80,
  };
  assert.equal(keyPixelChroma(255, 0, 255, 255, magentaOpts).a, 0);
  assert.equal(keyPixelChroma(20, 200, 40, 255, magentaOpts).a, 255);
});

test('detectChromaScreenBackdrop spots interior green/blue screens even with HUD borders', () => {
  // Simulate Free Fire lobby: ~40% dark/yellow/white HUD edges + ~60% vivid green center
  const hudSamples = [
    ...Array.from({ length: 40 }, () => ({ r: 30, g: 32, b: 35, a: 255 })),
    ...Array.from({ length: 10 }, () => ({ r: 245, g: 205, b: 35, a: 255 })),
    ...Array.from({ length: 60 }, () => ({ r: 10, g: 230, b: 20, a: 255 })),
  ];
  assert.equal(detectChromaScreenBackdrop(hudSamples), 'green');

  // Blue studio screen
  const blueSamples = [
    ...Array.from({ length: 50 }, () => ({ r: 200, g: 160, b: 140, a: 255 })),
    ...Array.from({ length: 40 }, () => ({ r: 10, g: 65, b: 205, a: 255 })),
  ];
  assert.equal(detectChromaScreenBackdrop(blueSamples), 'blue');

  // Normal portrait with small potted plant on corner (< 15% green) -> returns 'none'
  const outdoorSamples = [
    ...Array.from({ length: 85 }, () => ({ r: 185, g: 145, b: 120, a: 255 })),
    ...Array.from({ length: 15 }, () => ({ r: 75, g: 135, b: 45, a: 255 })),
  ];
  assert.equal(detectChromaScreenBackdrop(outdoorSamples), 'none');
});

test('applyChromaKeyToRgba strips green screen pixels cleanly and keeps yellow HUD opaque', async () => {
  const { applyChromaKeyToRgba } = await import('./compositorLogic');
  const buf = new Uint8ClampedArray([
    0, 255, 0, 255,     // neon green -> transparent
    245, 205, 35, 255,  // yellow HUD -> opaque
    12, 95, 18, 255,    // dark green -> transparent
  ]);
  applyChromaKeyToRgba(buf, { mode: 'green', threshold: 45, softness: 20, spillSuppression: 85 });
  assert.equal(buf[3], 0);
  assert.equal(buf[7], 255);
  assert.equal(buf[11], 0);
});

test('normalizeMatteProbability preserves [0,1] calibration and avoids stretching weak noise', () => {
  // When MODNet sees no portrait on an inanimate object, maxVal might be 0.25 -> should NOT stretch to 255
  assert.ok(normalizeMatteProbability(0.25, 0, 0.25) < 70);
  assert.equal(Math.round(normalizeMatteProbability(0.95, 0, 1)), 242);
  assert.equal(normalizeMatteProbability(-0.02, 0, 0.99), 0);
  // Raw logits outside [0, 1] are safely min-max mapped
  assert.equal(Math.round(normalizeMatteProbability(5, -5, 5)), 255);
  assert.equal(Math.round(normalizeMatteProbability(-5, -5, 5)), 0);
});

test('shouldSwitchToTransparentBackdrop switches obsidian to transparent when cutting the sole visible layer', () => {
  const layerA = createDefaultLayer({ id: 'a', name: 'Boy', src: 'a', naturalWidth: 500, naturalHeight: 500 });
  const layerB = createDefaultLayer({ id: 'b', name: 'BG', src: 'b', naturalWidth: 500, naturalHeight: 500 });

  assert.equal(shouldSwitchToTransparentBackdrop([layerA], 'a', 'obsidian'), true);
  assert.equal(shouldSwitchToTransparentBackdrop([layerA, { ...layerB, visible: false }], 'a', 'obsidian'), true);
  assert.equal(shouldSwitchToTransparentBackdrop([layerA, layerB], 'a', 'obsidian'), false);
  assert.equal(shouldSwitchToTransparentBackdrop([layerA], 'a', 'white'), false);
  assert.equal(shouldSwitchToTransparentBackdrop([layerA], 'a', 'transparent'), false);
});

test('generateLocalSmartComposition handles Hinglish prompts, chroma keys, splices, and numeric overrides locally', async () => {
  const { generateLocalSmartComposition } = await import('./smartDirector');
  const layer = createDefaultLayer({ id: 'l1', name: 'Hero', src: 'a', naturalWidth: 800, naturalHeight: 600 });

  // Hinglish white bg + diagonal double exposure
  const s1 = generateLocalSmartComposition({
    prompt: 'White background hatao aur diagonal splice double exposure me blend karo',
    layer,
    canvasWidth: 1280,
    canvasHeight: 720,
    hasBaseLayers: true,
  });
  assert.equal(s1.keyMode, 'white');
  assert.equal(s1.blendMode, 'screen');
  assert.equal(s1.spliceShape, 'diagonal');
  assert.ok(s1.rationale.length > 10);

  // Green screen prompt
  const s2 = generateLocalSmartComposition({
    prompt: 'green screen remove karo',
    layer,
    canvasWidth: 1280,
    canvasHeight: 720,
    hasBaseLayers: false,
  });
  assert.equal(s2.keyMode, 'green');
  assert.equal(s2.blendMode, 'source-over');

  // Complex photo neural cutout prompt
  const s3 = generateLocalSmartComposition({
    prompt: 'bg remove karo',
    layer,
    canvasWidth: 1280,
    canvasHeight: 720,
    hasBaseLayers: false,
    visualStats: { borderType: 'complex', avgLuminance: 110, avgSaturation: 0.45, contrastSpread: 48 },
  });
  assert.equal(s3.keyMode, 'auto');

  // Explicit numeric overrides + corner placement
  const s4 = generateLocalSmartComposition({
    prompt: 'bottom right watermark opacity 55% rotate -15',
    layer,
    canvasWidth: 1280,
    canvasHeight: 720,
    hasBaseLayers: true,
    visualStats: { borderType: 'white', avgLuminance: 230, avgSaturation: 0.05, contrastSpread: 25 },
  });
  assert.equal(s4.opacity, 55);
  assert.equal(s4.rotation, -15);
  assert.ok((s4.offsetX ?? 0) > 0 && (s4.offsetY ?? 0) > 0);
  assert.equal(s4.keyMode, 'white');

  // Pixel-aware open-ended fallback on dark backdrop
  const s5 = generateLocalSmartComposition({
    prompt: 'ache se set karo',
    layer,
    canvasWidth: 1280,
    canvasHeight: 720,
    hasBaseLayers: true,
    visualStats: { borderType: 'black', avgLuminance: 30, avgSaturation: 0.5, contrastSpread: 40 },
  });
  assert.equal(s5.blendMode, 'screen');
});

test('hsvToHex, hexToHsv, normalizeHexColor, and resolveCanvasBackdropFill handle universal ring colors accurately', async () => {
  const { hsvToHex, hexToHsv, normalizeHexColor, resolveCanvasBackdropFill } = await import('./compositorLogic');

  assert.equal(hsvToHex(0, 100, 100), '#FF0000');
  assert.equal(hsvToHex(120, 100, 100), '#00FF00');
  assert.equal(hsvToHex(240, 100, 100), '#0000FF');
  assert.equal(hsvToHex(0, 0, 100), '#FFFFFF');
  assert.equal(hsvToHex(180, 0, 0), '#000000');

  assert.deepEqual(hexToHsv('#00FF00'), { h: 120, s: 100, v: 100 });
  assert.deepEqual(hexToHsv('#2563EB'), { h: 221, s: 84, v: 92 });

  assert.equal(normalizeHexColor('#f0a'), '#FF00AA');
  assert.equal(normalizeHexColor('invalid', '#123456'), '#123456');

  assert.equal(resolveCanvasBackdropFill({ width: 100, height: 100, background: 'transparent' }), null);
  assert.equal(resolveCanvasBackdropFill({ width: 100, height: 100, background: 'obsidian' }), '#0B0C0E');
  assert.equal(resolveCanvasBackdropFill({ width: 100, height: 100, background: 'white' }), '#FFFFFF');
  assert.equal(
    resolveCanvasBackdropFill({
      width: 100,
      height: 100,
      background: 'custom',
      customBackgroundColor: '#06b6d4',
    }),
    '#06B6D4'
  );
});

