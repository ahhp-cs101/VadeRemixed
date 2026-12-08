import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSpeechPitch,
  clampSpeechRate,
  mergeCustomPronunciationLists,
  sanitizeSpeechPreferences,
  stepSpeechPitch,
  stepSpeechRate,
} from './speechPreferences.ts';
import {
  mergeVadeBackup,
  parseAndValidateVadeBackup,
  serializeLightweightSyncPackage,
  serializeVadeBackup,
  streamSerializeVadeBackupToSink,
  type VadeWorkspaceSnapshot,
} from './backupRestore.ts';

test('speechPreferences clamps rates & pitch, steps cleanly, and deduplicates merged custom pronunciation rules', () => {
  assert.equal(clampSpeechRate(0.2), 0.75);
  assert.equal(clampSpeechRate(3.4), 2.0);
  assert.equal(stepSpeechRate(1.0), 1.25);
  assert.equal(stepSpeechRate(2.0), 0.75);

  assert.equal(clampSpeechPitch(0.1), 0.7);
  assert.equal(clampSpeechPitch(2.8), 1.5);
  assert.equal(stepSpeechPitch(1.0), 1.1);
  assert.equal(stepSpeechPitch(1.4), 0.8);

  const sanitized = sanitizeSpeechPreferences({
    engineMode: 'offline-only', // legacy key safely ignored
    neuralVoice: 'Kore', // legacy key safely ignored
    voiceId: 'en-gb-x-gbb-local',
    androidEnginePackage: 'com.google.android.tts',
    rate: 1.5,
    pitch: 1.25,
    dockMode: 'speech',
    customPronunciations: [
      { id: '1', pattern: 'ROTEM', spoken: 'row-tem', matchCase: true, wholeWord: true },
      { id: '2', pattern: '  ', spoken: 'empty' },
    ],
  });
  assert.equal(sanitized.voiceId, 'en-gb-x-gbb-local');
  assert.equal(sanitized.androidEnginePackage, 'com.google.android.tts');
  assert.equal(sanitized.rate, 1.5);
  assert.equal(sanitized.pitch, 1.25);
  assert.equal(sanitized.dockMode, 'speech');
  assert.equal(sanitized.customPronunciations.length, 1);

  const sanitizedEmpty = sanitizeSpeechPreferences({
    voiceId: '   ',
    androidEnginePackage: '',
    pitch: Number.NaN,
  });
  assert.equal(sanitizedEmpty.voiceId, null);
  assert.equal(sanitizedEmpty.androidEnginePackage, null);
  assert.equal(sanitizedEmpty.pitch, 1.0);

  const merged = mergeCustomPronunciationLists(
    [{ id: 'old', pattern: 'ROTEM', spoken: 'old', matchCase: true, wholeWord: true }],
    [
      { id: 'new', pattern: 'ROTEM', spoken: 'row-tem new', matchCase: true, wholeWord: true },
      { id: 't2', pattern: 'TEG', spoken: 'tegg', matchCase: true, wholeWord: true },
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].spoken, 'row-tem new');
});

test('backup serialization, streaming serialization, and merge preserve speechCustomRules', async () => {
  const snapshot: VadeWorkspaceSnapshot = {
    books: [],
    annotations: [],
    cards: [],
    logs: [],
    speechCustomRules: [
      { id: 'r1', pattern: 'ROTEM', spoken: 'row-tem', matchCase: true, wholeWord: true },
    ],
  };

  const json = serializeVadeBackup(snapshot, 1_700_000_000_000);
  const parsed = parseAndValidateVadeBackup(json);
  assert.equal(parsed.speechCustomRules?.length, 1);
  assert.equal(parsed.speechCustomRules?.[0].pattern, 'ROTEM');

  const merged = mergeVadeBackup(
    snapshot,
    {
      books: [],
      annotations: [],
      cards: [],
      logs: [],
      speechCustomRules: [
        { id: 'r2', pattern: 'POCUS', spoken: 'poh-kus', matchCase: true, wholeWord: true },
      ],
    },
    'merge'
  );
  assert.equal(merged.speechCustomRules?.length, 2);

  const chunks: Uint8Array[] = [];
  await streamSerializeVadeBackupToSink(snapshot, (chunk) => {
    chunks.push(chunk.slice());
  });
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    combined.set(c, pos);
    pos += c.byteLength;
  }
  const streamedParsed = parseAndValidateVadeBackup(new TextDecoder().decode(combined));
  assert.equal(streamedParsed.speechCustomRules?.[0].spoken, 'row-tem');

  const syncJson = serializeLightweightSyncPackage(snapshot, 1_700_000_000_001);
  const syncParsed = parseAndValidateVadeBackup(syncJson);
  assert.equal(syncParsed.speechCustomRules?.length, 1);
  assert.equal(syncParsed.speechCustomRules?.[0].pattern, 'ROTEM');
});
