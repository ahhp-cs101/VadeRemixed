import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateEinkTapZone,
  getAppIconSrc,
  getDefaultReaderPaperMode,
  getEinkHighlightStyle,
  getThemeHtmlClasses,
  getThemeMetaColor,
  isAnyEinkTheme,
  mapHardwareKeyToPageAction,
  parseSavedDisplayTheme,
} from './displayTheme';
import type { HighlightColor } from '../types/vade';

test('parseSavedDisplayTheme restores light, dark, eink, and eink-dark and falls back cleanly', () => {
  assert.equal(parseSavedDisplayTheme('eink', true), 'eink');
  assert.equal(parseSavedDisplayTheme('eink-dark', false), 'eink-dark');
  assert.equal(parseSavedDisplayTheme('light', true), 'light');
  assert.equal(parseSavedDisplayTheme('dark', false), 'dark');
  assert.equal(parseSavedDisplayTheme(null, true), 'dark');
  assert.equal(parseSavedDisplayTheme(null, false), 'light');
  assert.equal(parseSavedDisplayTheme('unknown-theme', false), 'light');
});

test('getThemeHtmlClasses maps light, dark, eink, and eink-dark deterministically', () => {
  assert.deepEqual(getThemeHtmlClasses('light'), { dark: false, eink: false, einkDark: false });
  assert.deepEqual(getThemeHtmlClasses('dark'), { dark: true, eink: false, einkDark: false });
  assert.deepEqual(getThemeHtmlClasses('eink'), { dark: false, eink: true, einkDark: false });
  assert.deepEqual(getThemeHtmlClasses('eink-dark'), { dark: true, eink: false, einkDark: true });
  assert.equal(isAnyEinkTheme('eink'), true);
  assert.equal(isAnyEinkTheme('eink-dark'), true);
  assert.equal(isAnyEinkTheme('dark'), false);
  assert.equal(getThemeMetaColor('eink'), '#FFFFFF');
  assert.equal(getThemeMetaColor('eink-dark'), '#000000');
  assert.equal(getDefaultReaderPaperMode('eink'), 'eink');
  assert.equal(getDefaultReaderPaperMode('eink-dark'), 'eink-dark');
  assert.equal(getDefaultReaderPaperMode('dark'), 'night');
  assert.equal(getDefaultReaderPaperMode('light'), 'paper');
  assert.equal(getAppIconSrc('light'), '/vade-icon-light.png');
  assert.equal(getAppIconSrc('dark'), '/vade-icon-dark.png');
  assert.equal(getAppIconSrc('eink'), '/vade-icon-light.png');
  assert.equal(getAppIconSrc('eink-dark'), '/vade-icon-dark.png');
});

test('getEinkHighlightStyle provides crisp monochrome grayscale steps for light and dark E-Ink', () => {
  const colors: HighlightColor[] = ['amber', 'sage', 'slate', 'rose', 'violet', 'peach'];
  for (const col of colors) {
    const lightStyle = getEinkHighlightStyle(col, false);
    assert.match(lightStyle.fill, /^#[0-9A-F]{6}$/);
    assert.match(lightStyle.stroke, /^#[0-9A-F]{6}$/);
    assert.equal(lightStyle.fill.slice(1, 3), lightStyle.fill.slice(3, 5));
    assert.equal(lightStyle.fill.slice(3, 5), lightStyle.fill.slice(5, 7));
    assert.ok(lightStyle.opacity >= 0.55 && lightStyle.opacity <= 0.8);

    const darkStyle = getEinkHighlightStyle(col, true);
    assert.match(darkStyle.fill, /^#[0-9A-F]{6}$/);
    assert.match(darkStyle.stroke, /^#[0-9A-F]{6}$/);
    assert.equal(darkStyle.fill.slice(1, 3), darkStyle.fill.slice(3, 5));
    assert.equal(darkStyle.fill.slice(3, 5), darkStyle.fill.slice(5, 7));
    assert.ok(darkStyle.opacity >= 0.7 && darkStyle.opacity <= 0.85);
  }
});

test('evaluateEinkTapZone maps left/right margins to page turns and center to chrome toggle', () => {
  assert.equal(evaluateEinkTapZone(0.1, true), 'prev');
  assert.equal(evaluateEinkTapZone(0.22, true), 'prev');
  assert.equal(evaluateEinkTapZone(0.5, true), 'center');
  assert.equal(evaluateEinkTapZone(0.78, true), 'next');
  assert.equal(evaluateEinkTapZone(0.95, true), 'next');
  // When disabled, all taps fall back to center
  assert.equal(evaluateEinkTapZone(0.05, false), 'center');
  assert.equal(evaluateEinkTapZone(0.95, false), 'center');
});

test('mapHardwareKeyToPageAction supports E-Ink hardware volume and page keys', () => {
  assert.equal(mapHardwareKeyToPageAction('PageDown'), 'next');
  assert.equal(mapHardwareKeyToPageAction('AudioVolumeDown'), 'next');
  assert.equal(mapHardwareKeyToPageAction('ArrowRight'), 'next');
  assert.equal(mapHardwareKeyToPageAction(' '), 'next');
  assert.equal(mapHardwareKeyToPageAction('PageUp'), 'prev');
  assert.equal(mapHardwareKeyToPageAction('AudioVolumeUp'), 'prev');
  assert.equal(mapHardwareKeyToPageAction('ArrowLeft'), 'prev');
  assert.equal(mapHardwareKeyToPageAction('Enter'), null);
});
