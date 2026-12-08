import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSafeMarkdownHref,
  markdownToPlainText,
  markdownToSpeechText,
  parseClinicalMarkdown,
  parseMarkdownInlines,
  parseTableSeparatorRow,
  splitTableRowCells,
} from './clinicalMarkdown';

describe('clinicalMarkdown parser & table engine', () => {
  it('parses GFM pipe tables with alignments, escaped pipes, and code spans', () => {
    const md = [
      '| Agent | Dose (mg/kg) | Target |',
      '| :--- | :---: | ---: |',
      '| **Propofol** | `1.5–2.5` | Induction \\| TIVA |',
      '| Ketamine | 1–2 | `NMDA | analgesia` |',
    ].join('\n');

    const blocks = parseClinicalMarkdown(md);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].kind, 'table');
    const table = blocks[0];
    if (table.kind !== 'table') return;

    assert.deepEqual(table.alignments, ['left', 'center', 'right']);
    assert.equal(table.headers.length, 3);
    assert.equal(table.rows.length, 2);
    assert.equal(table.rows[0][0][0]?.kind, 'strong');
    assert.equal(table.rows[0][1][0]?.kind, 'code');
    assert.deepEqual(table.rows[0][2], [{ kind: 'text', text: 'Induction | TIVA' }]);
    assert.deepEqual(table.rows[1][2], [{ kind: 'code', code: 'NMDA | analgesia' }]);
  });

  it('parses cloze deletions nested inside Markdown tables and inline formatting', () => {
    const md = [
      '| Drug | Bolus Dose |',
      '| --- | --- |',
      '| Dantrolene | **{{c1::2.5 mg/kg::initial}}** |',
    ].join('\n');

    const blocks = parseClinicalMarkdown(md);
    assert.equal(blocks.length, 1);
    const table = blocks[0];
    assert.equal(table.kind, 'table');
    if (table.kind !== 'table') return;

    const cell = table.rows[0][1];
    assert.equal(cell[0]?.kind, 'strong');
    if (cell[0]?.kind === 'strong') {
      const cloze = cell[0].children[0];
      assert.equal(cloze?.kind, 'cloze');
      if (cloze?.kind === 'cloze') {
        assert.equal(cloze.clozeIndex, 1);
        assert.equal(cloze.rawAnswer, '2.5 mg/kg');
        assert.equal(cloze.hint, 'initial');
      }
    }
  });

  it('parses headings, blockquotes, fenced code, task lists, nested lists, and inline styles', () => {
    const md = [
      '## Airway Checklist',
      '',
      '> Verify **waveform capnography** immediately.',
      '',
      '- [x] Preoxygenate with `100%` FiO2',
      '- [ ] Prepare ==backup video laryngoscope==',
      '  1. Check blade light',
      '  2. Confirm ~~expired~~ intact cuff',
      '',
      '```txt',
      'ETCO2 > 35 mmHg',
      '```',
      '',
      '---',
      '',
      'See [ASRA Guide](https://asra.com) and anti_Xa levels.',
    ].join('\n');

    const blocks = parseClinicalMarkdown(md);
    assert.equal(blocks[0]?.kind, 'heading');
    assert.equal(blocks[1]?.kind, 'blockquote');
    assert.equal(blocks[2]?.kind, 'list');
    assert.equal(blocks[3]?.kind, 'code');
    assert.equal(blocks[4]?.kind, 'hr');
    assert.equal(blocks[5]?.kind, 'paragraph');

    if (blocks[2]?.kind === 'list') {
      assert.equal(blocks[2].items[0]?.checked, true);
      assert.equal(blocks[2].items[1]?.checked, false);
      assert.equal(blocks[2].items[1]?.children[0]?.kind, 'list');
    }

    // Snake_case underscores inside identifiers must stay literal text (not italic)
    const inlineNodes = parseMarkdownInlines('anti_Xa and *italic*');
    assert.equal(inlineNodes[0]?.kind, 'text');
    assert.equal(inlineNodes[1]?.kind, 'em');
  });

  it('blocks unsafe javascript: and data: links while allowing http/https/mailto', () => {
    assert.equal(isSafeMarkdownHref('https://example.org/guideline'), true);
    assert.equal(isSafeMarkdownHref('http://localhost:3000'), true);
    assert.equal(isSafeMarkdownHref('mailto:team@example.org'), true);
    assert.equal(isSafeMarkdownHref('javascript:alert(1)'), false);
    assert.equal(isSafeMarkdownHref('data:text/html,<script>'), false);

    const parsedUnsafe = parseMarkdownInlines('[click](javascript:alert(1))');
    assert.equal(parsedUnsafe.some((n) => n.kind === 'link'), false);
  });

  it('converts Markdown tables cleanly for search and TTS speech while preserving cloze tokens', () => {
    const md = [
      '### Electrolyte Targets',
      '',
      '| Ion | Target |',
      '| :--- | :--- |',
      '| Potassium | **{{c1::4.0–4.5 mEq/L}}** |',
    ].join('\n');

    const plain = markdownToPlainText(md);
    assert.equal(plain.includes('|'), false);
    assert.equal(plain.includes('---'), false);
    assert.match(plain, /Electrolyte Targets/);
    assert.match(plain, /Potassium/);
    assert.match(plain, /4\.0–4\.5 mEq\/L/);

    const speech = markdownToSpeechText(md);
    assert.equal(speech.includes('|'), false);
    assert.match(speech, /Ion: Potassium, Target: \{\{c1::4\.0–4\.5 mEq\/L\}\}\./);
  });

  it('validates table row splitting and separator detection boundaries', () => {
    assert.deepEqual(splitTableRowCells('| Col A | Col B |'), ['Col A', 'Col B']);
    assert.deepEqual(parseTableSeparatorRow('| :--- | ---: |', 2), ['left', 'right']);
    assert.equal(parseTableSeparatorRow('| :--- |', 2), null);
    assert.equal(parseTableSeparatorRow('normal -- prose dash', 1), null);
  });
});
