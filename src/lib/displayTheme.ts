import type { DisplayTheme, HighlightColor, ReaderPaperMode } from '../types/vade';

export const THEME_STORAGE_KEY = 'vade_theme';

/**
 * Safely parse persisted theme preference with graceful fallback to OS dark mode.
 */
export function parseSavedDisplayTheme(
  raw: string | null | undefined,
  prefersDark: boolean
): DisplayTheme {
  if (raw === 'light' || raw === 'dark' || raw === 'eink' || raw === 'eink-dark') {
    return raw;
  }
  return prefersDark ? 'dark' : 'light';
}

/**
 * Helper to check if a DisplayTheme or ReaderPaperMode is any E-Ink mode (Light or Dark).
 */
export function isAnyEinkTheme(theme: DisplayTheme | ReaderPaperMode): boolean {
  return theme === 'eink' || theme === 'eink-dark';
}

/**
 * Computes HTML root classes so `.dark`, `.eink`, and `.eink-dark` behave deterministically.
 * Note: `eink-dark` intentionally activates BOTH `.dark` and `.eink-dark` so all dark:*
 * surface/text utilities apply universally without split-brain contrast, while `.eink-dark`
 * enforces pure #000000/#FFFFFF high-contrast styling and zero animations/shadows.
 */
export function getThemeHtmlClasses(theme: DisplayTheme): {
  dark: boolean;
  eink: boolean;
  einkDark: boolean;
} {
  return {
    dark: theme === 'dark' || theme === 'eink-dark',
    eink: theme === 'eink',
    einkDark: theme === 'eink-dark',
  };
}

/**
 * Browser / Android WebView status bar theme-color value for each display mode.
 */
export function getThemeMetaColor(theme: DisplayTheme): string {
  switch (theme) {
    case 'dark':
      return '#0B0E11';
    case 'eink':
      return '#FFFFFF';
    case 'eink-dark':
      return '#000000';
    case 'light':
    default:
      return '#1E4D45';
  }
}

/**
 * Resolves the custom Light / Dark app brand icon path for the active display mode.
 */
export function getAppIconSrc(theme: DisplayTheme): string {
  return theme === 'dark' || theme === 'eink-dark'
    ? '/vade-icon-dark.png'
    : '/vade-icon-light.png';
}

/**
 * Maps global DisplayTheme to the initial PDF reader paper surface.
 */
export function getDefaultReaderPaperMode(theme: DisplayTheme): ReaderPaperMode {
  if (theme === 'eink-dark') return 'eink-dark';
  if (theme === 'eink') return 'eink';
  if (theme === 'dark') return 'night';
  return 'paper';
}

/**
 * Distinct 16-level grayscale shading steps calibrated for Carta E-Ink displays.
 * - Light E-Ink uses `mix-blend-mode: multiply` over jet-black text on pure white paper.
 * - Dark E-Ink uses `mix-blend-mode: screen` over crisp white text on pure black paper.
 */
export function getEinkHighlightStyle(
  color: HighlightColor,
  darkEink = false
): {
  fill: string;
  stroke: string;
  opacity: number;
  swatchBg: string;
} {
  if (darkEink) {
    switch (color) {
      case 'amber':
        return { fill: '#4A4A4A', stroke: '#FFFFFF', opacity: 0.78, swatchBg: '#4A4A4A' };
      case 'sage':
        return { fill: '#3E3E3E', stroke: '#E5E5E5', opacity: 0.78, swatchBg: '#3E3E3E' };
      case 'slate':
        return { fill: '#575757', stroke: '#FFFFFF', opacity: 0.74, swatchBg: '#575757' };
      case 'rose':
        return { fill: '#636363', stroke: '#FFFFFF', opacity: 0.72, swatchBg: '#636363' };
      case 'violet':
        return { fill: '#4F4F4F', stroke: '#E5E5E5', opacity: 0.75, swatchBg: '#4F4F4F' };
      case 'peach':
      default:
        return { fill: '#444444', stroke: '#D4D4D4', opacity: 0.76, swatchBg: '#444444' };
    }
  }

  switch (color) {
    case 'amber':
      return { fill: '#D4D4D4', stroke: '#000000', opacity: 0.72, swatchBg: '#D4D4D4' };
    case 'sage':
      return { fill: '#C2C2C2', stroke: '#171717', opacity: 0.72, swatchBg: '#C2C2C2' };
    case 'slate':
      return { fill: '#B5B5B5', stroke: '#000000', opacity: 0.68, swatchBg: '#B5B5B5' };
    case 'rose':
      return { fill: '#A3A3A3', stroke: '#000000', opacity: 0.62, swatchBg: '#A3A3A3' };
    case 'violet':
      return { fill: '#BDBDBD', stroke: '#171717', opacity: 0.66, swatchBg: '#BDBDBD' };
    case 'peach':
    default:
      return { fill: '#CCCCCC', stroke: '#262626', opacity: 0.7, swatchBg: '#CCCCCC' };
  }
}

/**
 * Zero-swipe tap-zone hit-testing for Android E-Ink readers (Boox, Bigme, Supernote).
 * Left 22% turns to previous page, right 22% turns to next page, center toggles chrome.
 */
export function evaluateEinkTapZone(
  xFraction: number,
  enabled: boolean
): 'prev' | 'next' | 'center' {
  if (!enabled || !Number.isFinite(xFraction)) return 'center';
  if (xFraction <= 0.22) return 'prev';
  if (xFraction >= 0.78) return 'next';
  return 'center';
}

/**
 * Maps standard keyboard and Android E-Ink hardware page-turn buttons
 * (Volume Up/Down, PageUp/PageDown, Arrow keys, Space) to discrete page turns.
 */
export function mapHardwareKeyToPageAction(key: string): 'prev' | 'next' | null {
  switch (key) {
    case 'ArrowRight':
    case 'PageDown':
    case 'AudioVolumeDown':
    case 'VolumeDown':
    case ' ':
      return 'next';
    case 'ArrowLeft':
    case 'PageUp':
    case 'AudioVolumeUp':
    case 'VolumeUp':
      return 'prev';
    default:
      return null;
  }
}
