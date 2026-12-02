import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRulerBounds,
  computeRulerWindowHeightPx,
  cycleRulerDimLevel,
  DEFAULT_READING_RULER_CONFIG,
  getRulerThemePalette,
  loadReadingRulerConfig,
  nudgeRulerCenterRatio,
  READING_RULER_STORAGE_KEY,
  sanitizeReadingRulerConfig,
  saveReadingRulerConfig,
} from './readingRuler';

describe('readingRuler', () => {
  it('calibrates 1 to 3 lines proportionally in Reflow mode from active typography', () => {
    const oneLine = computeRulerWindowHeightPx({
      lines: 1,
      reflowMode: true,
      zoom: 1,
      reflowMetrics: { fontSize: 18, lineHeight: 1.68 },
    });
    const twoLines = computeRulerWindowHeightPx({
      lines: 2,
      reflowMode: true,
      zoom: 1,
      reflowMetrics: { fontSize: 18, lineHeight: 1.68 },
    });
    const threeLines = computeRulerWindowHeightPx({
      lines: 3,
      reflowMode: true,
      zoom: 1,
      reflowMetrics: { fontSize: 18, lineHeight: 1.68 },
    });

    assert.equal(oneLine, Math.round(1 * 18 * 1.68 + 10));
    assert.equal(twoLines, Math.round(2 * 18 * 1.68 + 10));
    assert.equal(threeLines, Math.round(3 * 18 * 1.68 + 10));
    assert.ok(oneLine < twoLines && twoLines < threeLines);
  });

  it('scales PDF focus window height with zoom and clamps extremes safely', () => {
    const base1 = computeRulerWindowHeightPx({ lines: 1, reflowMode: false, zoom: 1.0 });
    const zoomed1 = computeRulerWindowHeightPx({ lines: 1, reflowMode: false, zoom: 1.6 });
    const huge3 = computeRulerWindowHeightPx({ lines: 3, reflowMode: false, zoom: 4.5 });
    const tiny1 = computeRulerWindowHeightPx({ lines: 1, reflowMode: false, zoom: 0.2 });

    assert.ok(zoomed1 > base1);
    assert.equal(huge3, 220);
    assert.ok(tiny1 >= 28);
  });

  it('clamps focus window strictly inside top and bottom safe chrome insets', () => {
    const topClamped = computeRulerBounds({
      viewportHeight: 800,
      centerYRatio: 0.01,
      windowHeight: 60,
      topInset: 64,
      bottomInset: 70,
    });
    assert.equal(topClamped.windowTop, 64);
    assert.equal(topClamped.windowBottom, 124);
    assert.equal(topClamped.handleSide, 'below');

    const bottomClamped = computeRulerBounds({
      viewportHeight: 800,
      centerYRatio: 0.99,
      windowHeight: 60,
      topInset: 64,
      bottomInset: 70,
    });
    assert.equal(bottomClamped.windowBottom, 730);
    assert.equal(bottomClamped.windowTop, 670);
    assert.equal(bottomClamped.handleSide, 'above');
  });

  it('nudges ruler vertically and stays within viewport bounds', () => {
    const down = nudgeRulerCenterRatio({
      currentRatio: 0.4,
      viewportHeight: 800,
      deltaPx: 40,
      windowHeight: 60,
      topInset: 50,
      bottomInset: 60,
    });
    assert.ok(Math.abs(down - 0.45) < 0.005);

    const clampedUp = nudgeRulerCenterRatio({
      currentRatio: 0.1,
      viewportHeight: 800,
      deltaPx: -300,
      windowHeight: 60,
      topInset: 60,
      bottomInset: 60,
    });
    const bounds = computeRulerBounds({
      viewportHeight: 800,
      centerYRatio: clampedUp,
      windowHeight: 60,
      topInset: 60,
      bottomInset: 60,
    });
    assert.equal(bounds.windowTop, 60);
  });

  it('cycles dim presets cleanly and returns 4-theme palettes including crisp E-Ink rails', () => {
    assert.equal(cycleRulerDimLevel('soft'), 'medium');
    assert.equal(cycleRulerDimLevel('medium'), 'deep');
    assert.equal(cycleRulerDimLevel('deep'), 'soft');

    const paper = getRulerThemePalette('paper', 'soft');
    const night = getRulerThemePalette('night', 'deep');
    const eink = getRulerThemePalette('eink', 'soft');
    const einkDark = getRulerThemePalette('eink-dark', 'medium');

    assert.equal(paper.isEink, false);
    assert.equal(night.isEink, false);
    assert.equal(eink.isEink, true);
    assert.equal(eink.guideLineColor, '#000000');
    assert.equal(eink.guideLineHeightPx, 1.5);
    assert.equal(einkDark.isEink, true);
    assert.equal(einkDark.guideLineColor, '#FFFFFF');
  });

  it('persists and sanitizes preferences safely across malformed storage entries', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    saveReadingRulerConfig(
      {
        enabled: true,
        lines: 3,
        dimLevel: 'deep',
        locked: true,
        centerYRatio: 0.55,
      },
      mockStorage
    );

    const loaded = loadReadingRulerConfig(mockStorage);
    assert.deepEqual(loaded, {
      enabled: true,
      lines: 3,
      dimLevel: 'deep',
      locked: true,
      centerYRatio: 0.55,
    });

    store.set(READING_RULER_STORAGE_KEY, '{corrupt json');
    assert.deepEqual(loadReadingRulerConfig(mockStorage), DEFAULT_READING_RULER_CONFIG);

    const sanitized = sanitizeReadingRulerConfig({
      enabled: true,
      lines: 99,
      dimLevel: 'extreme',
      locked: 'yes',
      centerYRatio: 2.5,
    });
    assert.equal(sanitized.enabled, true);
    assert.equal(sanitized.lines, DEFAULT_READING_RULER_CONFIG.lines);
    assert.equal(sanitized.dimLevel, DEFAULT_READING_RULER_CONFIG.dimLevel);
    assert.equal(sanitized.locked, false);
    assert.equal(sanitized.centerYRatio, 0.92);
  });
});
