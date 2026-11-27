export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export type SpliceShape =
  | 'none'
  | 'vertical'
  | 'horizontal'
  | 'diagonal'
  | 'ribbon'
  | 'radial'
  | 'inset';

export type KeyMode = 'none' | 'white' | 'black' | 'green' | 'blue' | 'color' | 'auto';

export type LayerSourceType = 'image' | 'pdf';

export interface LayerAdjustments {
  brightness: number; // 0 - 200 (100 default)
  contrast: number;   // 0 - 200 (100 default)
  saturation: number; // 0 - 200 (100 default)
  blur: number;       // 0 - 30 px
  grayscale: number;  // 0 - 100 %
  sepia: number;      // 0 - 100 %
}

export interface LayerTrim {
  top: number;          // 0 - 45 %
  right: number;        // 0 - 45 %
  bottom: number;       // 0 - 45 %
  left: number;         // 0 - 45 %
  cornerRadius: number; // 0 - 250 px
}

export interface SpliceConfig {
  shape: SpliceShape;
  position: number; // 0 - 100 %
  size: number;     // 5 - 95 %
  angle: number;    // -180 to 180 deg
  feather: number;  // 0 - 150 px
  invert: boolean;
}

export interface ChromaKeyConfig {
  mode: KeyMode;
  threshold: number; // 5 - 160
  softness: number;  // 0 - 60
  keyColor?: string; // hex e.g. '#00B140' for custom chroma color mode
  spillSuppression?: number; // 0 - 100 despill strength for green/blue/color
}

export interface EditorLayer {
  id: string;
  name: string;
  sourceType: LayerSourceType;
  pdfPage?: number;
  src: string;
  thumbSrc?: string;
  cutoutSrc?: string;
  cutoutThumbSrc?: string;
  cutoutEngine?: 'portrait' | 'general';
  naturalWidth: number;
  naturalHeight: number;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0 - 100
  blendMode: BlendMode;
  scale: number; // relative to fit-scale (1.0 = fits inside canvas nicely)
  offsetX: number; // px from canvas center
  offsetY: number; // px from canvas center
  rotation: number; // degrees -180 to 180
  flipX: boolean;
  flipY: boolean;
  splice: SpliceConfig;
  trim: LayerTrim;
  chromaKey: ChromaKeyConfig;
  adjustments: LayerAdjustments;
}

export interface CanvasSettings {
  width: number;
  height: number;
  background: 'transparent' | 'obsidian' | 'white' | 'slate' | 'custom';
  customBackgroundColor?: string;
}

export interface AISuggestionPayload {
  blendMode: BlendMode;
  opacity: number;
  scale?: number;
  offsetX?: number;
  offsetY?: number;
  rotation?: number;
  spliceShape: SpliceShape;
  splicePosition?: number;
  spliceSize?: number;
  spliceAngle?: number;
  spliceFeather?: number;
  spliceInvert?: boolean;
  keyMode?: KeyMode;
  keyThreshold?: number;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  rationale: string;
}

export interface BlendModeOption {
  value: BlendMode;
  label: string;
  hint: string;
  group: 'Standard' | 'Darken' | 'Lighten' | 'Contrast' | 'Comparative' | 'Component';
}

export type InspectorTab = 'blend' | 'splice' | 'tone' | 'ai';
