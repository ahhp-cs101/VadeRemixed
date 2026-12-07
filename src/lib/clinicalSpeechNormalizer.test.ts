import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPageSpeechChunks,
  normalizeClinicalTextForSpeech,
  resolveChunkWordIndexAtCharOffset,
  resolveChunkWordIndexAtProgress,
  sliceSpeechChunkFromWord,
} from './clinicalSpeechNormalizer.ts';

test('normalizeClinicalTextForSpeech expands arbitrary dosing ranges, ratios, schedules, and compound units', () => {
  const text =
    'Start norepinephrine at 0.5–1.5 mcg/kg/min IV, or epinephrine 1:10,000 bolus, then q36h check SpO2 >= 94% and PaO2/FiO2.';
  const spoken = normalizeClinicalTextForSpeech(text);

  assert.match(spoken, /0\.5 to 1\.5 micrograms per kilogram per minute intravenous/i);
  assert.match(spoken, /1 in 10,000/);
  assert.match(spoken, /every 36 hours/);
  assert.match(spoken, /S P O 2 greater than or equal to 94 percent/);
  assert.match(spoken, /P a O 2 to F i O 2 ratio/);
});

test('normalizeClinicalTextForSpeech guards Roman numeral IV stages vs intravenous IV and ambiguous prose words', () => {
  const stageText = 'Stage IV pressure ulcer or Grade IV shock treated with 10 mg IV q4h PRN.';
  const spoken = normalizeClinicalTextForSpeech(stageText);

  assert.match(spoken, /Stage four pressure ulcer/i);
  assert.match(spoken, /Grade four shock/i);
  assert.match(spoken, /10 milligrams intravenous every 4 hours as needed/i);

  const proseText = 'In the morning or as needed for pain, take 1 g PO.';
  const proseSpoken = normalizeClinicalTextForSpeech(proseText);
  assert.match(proseSpoken, /^In the morning or as needed for pain, take 1 gram by mouth\.$/);
});

test('normalizeClinicalTextForSpeech prioritizes user custom pronunciation overrides over defaults and handles unseen terms', () => {
  const spoken = normalizeClinicalTextForSpeech(
    'Order ROTEM and check MAC with dexmedetomidine 0.7 mcg/kg/hr.',
    {
      customRules: [
        {
          id: 'r1',
          pattern: 'ROTEM',
          spoken: 'row-tem viscoelastic assay',
          matchCase: true,
          wholeWord: true,
        },
        {
          id: 'r2',
          pattern: 'MAC',
          spoken: 'minimum alveolar concentration',
          matchCase: true,
          wholeWord: true,
        },
      ],
    }
  );

  assert.match(spoken, /row-tem viscoelastic assay/);
  assert.match(spoken, /minimum alveolar concentration/);
  assert.match(spoken, /dexmedetomidine/);
  assert.match(spoken, /0\.7 micrograms per kilogram per hour/);
});

test('normalizeClinicalTextForSpeech masks cloze blanks prior to reveal without leaking answers', () => {
  const rawCloze = 'Dantrolene initial dose is {{c1::2.5 mg/kg IV::dose}} for MH.';
  const hidden = normalizeClinicalTextForSpeech(rawCloze, { maskCloze: true });
  const revealed = normalizeClinicalTextForSpeech(rawCloze, { maskCloze: false });

  assert.ok(!hidden.includes('2.5'));
  assert.match(hidden, /blank \(dose\)/i);
  assert.match(hidden, /malignant hyperthermia/i);
  assert.match(revealed, /2\.5 milligrams per kilogram intravenous/i);
});

test('buildPageSpeechChunks skips margin chrome and maps spoken audio progress back to page word indices', () => {
  const tokens = [
    { text: 'Chapter', isBodyContent: false },
    { text: '12', isBodyContent: false },
    { text: 'Give', isBodyContent: true },
    { text: '0.5–1.0', isBodyContent: true },
    { text: 'mcg/kg/min.', isBodyContent: true },
    { text: 'Monitor', isBodyContent: true },
    { text: 'EtCO2.', isBodyContent: true },
  ];

  const chunks = buildPageSpeechChunks(14, tokens);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].startWordIndex, 2);
  assert.equal(chunks[0].endWordIndex, 4);
  assert.match(chunks[0].spokenText, /Give 0\.5 to 1\.0 micrograms per kilogram per minute\./);
  assert.equal(chunks[1].startWordIndex, 5);
  assert.match(chunks[1].spokenText, /Monitor end-tidal C O 2\./);

  // Midpoint of chunk 0 should stay anchored on weighted clinical words cleanly
  assert.equal(resolveChunkWordIndexAtProgress(chunks[0], 0.05), 2);
  assert.equal(resolveChunkWordIndexAtProgress(chunks[0], 0.85), 4);
});

test('buildPageSpeechChunks applies context-aware IV weights, charOffset mapping, and sliceSpeechChunkFromWord', () => {
  const tokens = [
    { text: 'Stage', isBodyContent: true },
    { text: 'IV', isBodyContent: true },
    { text: 'ulcer', isBodyContent: true },
    { text: 'needs', isBodyContent: true },
    { text: 'IV', isBodyContent: true },
    { text: 'fluids.', isBodyContent: true },
  ];

  const chunks = buildPageSpeechChunks(3, tokens);
  assert.equal(chunks.length, 1);
  const chunk = chunks[0];
  assert.equal(chunk.wordTexts?.length, 6);

  // First "IV" ("Stage IV") -> "four" (charWeight 5), second "IV" -> "intravenous" (charWeight 12)
  assert.equal(chunk.wordWeights[1].charWeight, 5);
  assert.equal(chunk.wordWeights[4].charWeight, 12);

  // Char offsets map accurately to display word indices
  const totalChars = chunk.spokenText.length;
  assert.equal(resolveChunkWordIndexAtCharOffset(chunk, 0, totalChars), 0);
  const ivPos = chunk.spokenText.indexOf('intravenous');
  assert.equal(resolveChunkWordIndexAtCharOffset(chunk, ivPos + 2, totalChars), 4);

  // Slicing mid-sentence for live speed/resume preserves original word indices
  const sliced = sliceSpeechChunkFromWord(chunk, 3);
  assert.ok(sliced);
  assert.equal(sliced.startWordIndex, 3);
  assert.equal(sliced.endWordIndex, 5);
  assert.equal(sliced.displayText, 'needs IV fluids.');
  assert.match(sliced.spokenText, /^needs intravenous fluids\.$/);
  assert.deepEqual(
    sliced.wordWeights.map((w) => w.wordIndex),
    [3, 4, 5]
  );
});

test('normalizeClinicalTextForSpeech handles Unicode microgram/m² unit boundaries and Na+/K+ ratios cleanly', () => {
  const text = 'Give 50 μg/kg IV, adjust chemo for 1.8 m², and check Na+/K+ pump.';
  const spoken = normalizeClinicalTextForSpeech(text);

  assert.match(spoken, /50 micrograms per kilogram intravenous/i);
  assert.match(spoken, /1\.8 square meters/i);
  assert.match(spoken, /sodium\/potassium pump/i);

  const standaloneMu = normalizeClinicalTextForSpeech('Dosed in μg only.');
  assert.match(standaloneMu, /Dosed in micrograms only\./);
});

