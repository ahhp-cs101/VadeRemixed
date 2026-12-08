/**
 * Lightweight, XSS-safe GitHub-Flavored Markdown (GFM) & Clinical Cloze Parser.
 *
 * Supports:
 * - GFM pipe tables with column alignment (`:---`, `:---:`, `---:`) and escaped/code pipes
 * - Headings (`#` .. `######`), paragraphs with line breaks, horizontal rules (`---`)
 * - Blockquotes (`> ...`), fenced code blocks (```), nested ordered/unordered/task lists
 * - Inline **bold**, *italic*, ***bold italic***, ~~strikethrough~~, ==highlight==, `code`, [links](url)
 * - Native Vade cloze syntax (`{{c1::answer}}` and `{{c1::answer::hint}}`) inside prose, lists, and table cells
 * - Clean plain-text & speech-friendly conversion (`markdownToPlainText`, `markdownToSpeechText`)
 */

export type TableAlignment = 'left' | 'center' | 'right' | null;

export type MarkdownInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: MarkdownInline[] }
  | { kind: 'em'; children: MarkdownInline[] }
  | { kind: 'strike'; children: MarkdownInline[] }
  | { kind: 'highlight'; children: MarkdownInline[] }
  | { kind: 'code'; code: string }
  | { kind: 'link'; label: MarkdownInline[]; href: string }
  | {
      kind: 'cloze';
      clozeIndex: number;
      children: MarkdownInline[];
      hint?: string;
      rawAnswer: string;
    };

export interface MarkdownListItem {
  checked: boolean | null;
  inlines: MarkdownInline[];
  children: MarkdownBlock[];
}

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: MarkdownInline[] }
  | { kind: 'paragraph'; lines: MarkdownInline[][] }
  | {
      kind: 'table';
      headers: MarkdownInline[][];
      alignments: TableAlignment[];
      rows: MarkdownInline[][][];
    }
  | { kind: 'list'; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { kind: 'blockquote'; blocks: MarkdownBlock[] }
  | { kind: 'code'; language?: string; code: string }
  | { kind: 'hr' };

export const MARKDOWN_TABLE_TEMPLATE = [
  '| Parameter | Finding / Dose | Clinical Pearl |',
  '| :--- | :--- | :--- |',
  '| Agent |  |  |',
].join('\n');

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isSafeMarkdownHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed, 'https://vade.local');
    if (trimmed.indexOf(':') === -1) return true;
    return SAFE_URL_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

function unescapeMarkdownChar(ch: string): string {
  return ch;
}

/**
 * Parses inline Markdown + `{{c1::...}}` cloze deletions without emitting raw HTML.
 */
export function parseMarkdownInlines(input: string, depth = 0): MarkdownInline[] {
  if (!input) return [];
  if (depth > 8) return [{ kind: 'text', text: input }];

  const out: MarkdownInline[] = [];
  let textBuf = '';
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      out.push({ kind: 'text', text: textBuf });
      textBuf = '';
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // 1. Backslash escape for punctuation
    if (ch === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!|~=>]/.test(input[i + 1])) {
      textBuf += unescapeMarkdownChar(input[i + 1]);
      i += 2;
      continue;
    }

    // 2. Cloze syntax: {{c1::answer}} or {{c1::answer::hint}}
    if (ch === '{' && input[i + 1] === '{') {
      const clozeMatch = input.slice(i).match(/^\{\{c(\d+)::([\s\S]+?)\}\}/i);
      if (clozeMatch) {
        const fullMatch = clozeMatch[0];
        const clozeIndex = Math.max(1, Number(clozeMatch[1]) || 1);
        const body = clozeMatch[2];
        const hintSplitIdx = body.indexOf('::');
        const rawAnswer = (hintSplitIdx >= 0 ? body.slice(0, hintSplitIdx) : body).trim();
        const hint = hintSplitIdx >= 0 ? body.slice(hintSplitIdx + 2).trim() || undefined : undefined;
        flushText();
        out.push({
          kind: 'cloze',
          clozeIndex,
          children: parseMarkdownInlines(rawAnswer, depth + 1),
          hint,
          rawAnswer,
        });
        i += fullMatch.length;
        continue;
      }
    }

    // 3. Inline code span (`...` or ``...``)
    if (ch === '`') {
      let ticks = 1;
      while (input[i + ticks] === '`') ticks += 1;
      const fence = '`'.repeat(ticks);
      const closeIdx = input.indexOf(fence, i + ticks);
      if (closeIdx !== -1) {
        let code = input.slice(i + ticks, closeIdx);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        flushText();
        out.push({ kind: 'code', code });
        i = closeIdx + ticks;
        continue;
      }
    }

    // 4. Markdown links: [label](url)
    if (ch === '[') {
      const closeBracket = findMatchingBracket(input, i);
      if (closeBracket !== -1 && input[closeBracket + 1] === '(') {
        const closeParen = findMatchingParen(input, closeBracket + 1);
        if (closeParen !== -1) {
          const labelRaw = input.slice(i + 1, closeBracket);
          const hrefRaw = input.slice(closeBracket + 2, closeParen).trim();
          const href = hrefRaw.replace(/^<([\s\S]+)>$/, '$1').split(/\s+/)[0] ?? '';
          if (labelRaw.length > 0 && isSafeMarkdownHref(href)) {
            flushText();
            out.push({
              kind: 'link',
              label: parseMarkdownInlines(labelRaw, depth + 1),
              href,
            });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 5. Bold+Italic (*** or ___)
    if (
      (input.startsWith('***', i) || input.startsWith('___', i)) &&
      input[i + 3] &&
      !/\s/.test(input[i + 3])
    ) {
      const marker = input.slice(i, i + 3);
      const closeIdx = findClosingDelim(input, marker, i + 3);
      if (closeIdx !== -1) {
        const inner = input.slice(i + 3, closeIdx);
        flushText();
        out.push({
          kind: 'strong',
          children: [{ kind: 'em', children: parseMarkdownInlines(inner, depth + 1) }],
        });
        i = closeIdx + 3;
        continue;
      }
    }

    // 6. Bold (** or __)
    if (
      (input.startsWith('**', i) || input.startsWith('__', i)) &&
      input[i + 2] &&
      !/\s/.test(input[i + 2])
    ) {
      const marker = input.slice(i, i + 2);
      const closeIdx = findClosingDelim(input, marker, i + 2);
      if (closeIdx !== -1) {
        const inner = input.slice(i + 2, closeIdx);
        flushText();
        out.push({
          kind: 'strong',
          children: parseMarkdownInlines(inner, depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 7. Strikethrough (~~text~~)
    if (input.startsWith('~~', i) && input[i + 2] && !/\s/.test(input[i + 2])) {
      const closeIdx = findClosingDelim(input, '~~', i + 2);
      if (closeIdx !== -1) {
        const inner = input.slice(i + 2, closeIdx);
        flushText();
        out.push({
          kind: 'strike',
          children: parseMarkdownInlines(inner, depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 8. Highlight (==text==)
    if (input.startsWith('==', i) && input[i + 2] && !/\s/.test(input[i + 2])) {
      const closeIdx = findClosingDelim(input, '==', i + 2);
      if (closeIdx !== -1) {
        const inner = input.slice(i + 2, closeIdx);
        flushText();
        out.push({
          kind: 'highlight',
          children: parseMarkdownInlines(inner, depth + 1),
        });
        i = closeIdx + 2;
        continue;
      }
    }

    // 9. Italic (* or _, guarding against intra-word snake_case underscores like anti_Xa)
    if (ch === '*' || ch === '_') {
      const prevChar = i > 0 ? input[i - 1] : '';
      const nextChar = input[i + 1] ?? '';
      const validOpening =
        nextChar.length > 0 &&
        !/\s/.test(nextChar) &&
        (ch === '*' || !/[A-Za-z0-9]/.test(prevChar));
      if (validOpening) {
        const closeIdx = findClosingSingleDelim(input, ch, i + 1);
        if (closeIdx !== -1) {
          const inner = input.slice(i + 1, closeIdx);
          flushText();
          out.push({
            kind: 'em',
            children: parseMarkdownInlines(inner, depth + 1),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    textBuf += ch;
    i += 1;
  }

  flushText();
  return out;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '[') depth += 1;
    else if (text[i] === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\') {
      i += 1;
      continue;
    }
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findClosingDelim(text: string, delim: string, startIdx: number): number {
  let idx = startIdx;
  while (idx < text.length) {
    if (text[idx] === '\\') {
      idx += 2;
      continue;
    }
    if (text[idx] === '`') {
      const endTick = text.indexOf('`', idx + 1);
      if (endTick !== -1) {
        idx = endTick + 1;
        continue;
      }
    }
    if (text.startsWith(delim, idx) && idx > startIdx && !/\s/.test(text[idx - 1])) {
      return idx;
    }
    idx += 1;
  }
  return -1;
}

function findClosingSingleDelim(text: string, delim: '*' | '_', startIdx: number): number {
  let idx = startIdx;
  while (idx < text.length) {
    if (text[idx] === '\\') {
      idx += 2;
      continue;
    }
    if (text[idx] === '`') {
      const endTick = text.indexOf('`', idx + 1);
      if (endTick !== -1) {
        idx = endTick + 1;
        continue;
      }
    }
    if (text[idx] === delim) {
      // Ignore doubled delimiter (**) unless part of ***
      if (text[idx + 1] === delim) {
        idx += 2;
        continue;
      }
      const prev = text[idx - 1] ?? '';
      const next = text[idx + 1] ?? '';
      const validClosing =
        idx > startIdx &&
        !/\s/.test(prev) &&
        (delim === '*' || !/[A-Za-z0-9]/.test(next));
      if (validClosing) return idx;
    }
    idx += 1;
  }
  return -1;
}

/**
 * Splits a Markdown table row into cell strings while respecting escaped pipes (`\|`),
 * inline code spans (`` `a | b` ``), and cloze syntax (`{{c1::a | b}}`).
 */
export function splitTableRowCells(rawLine: string): string[] {
  let line = rawLine.trim();
  if (line.startsWith('|')) line = line.slice(1);
  if (line.endsWith('|') && !line.endsWith('\\|')) {
    line = line.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;
  let clozeDepth = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '\\' && i + 1 < line.length) {
      if (line[i + 1] === '|') {
        current += '|';
        i += 1;
        continue;
      }
      current += ch + line[i + 1];
      i += 1;
      continue;
    }

    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }

    if (!inCode && line.startsWith('{{', i)) {
      clozeDepth += 1;
      current += '{{';
      i += 1;
      continue;
    }

    if (!inCode && clozeDepth > 0 && line.startsWith('}}', i)) {
      clozeDepth -= 1;
      current += '}}';
      i += 1;
      continue;
    }

    if (!inCode && clozeDepth === 0 && ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  cells.push(current.trim());
  return cells;
}

export function parseTableSeparatorRow(
  rawLine: string,
  expectedColumns?: number
): TableAlignment[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return null;
  if (!trimmed.includes('|') && (expectedColumns ?? 0) !== 1) return null;

  const cells = splitTableRowCells(trimmed);
  if (cells.length === 0) return null;
  if (typeof expectedColumns === 'number' && cells.length !== expectedColumns) {
    return null;
  }

  const alignments: TableAlignment[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    // Require at least 2 hyphens unless wrapped by explicit pipes in a 2+ column table
    const hyphenCount = cell.replace(/:/g, '').length;
    if (hyphenCount < 2 && cells.length < 2) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) alignments.push('center');
    else if (left) alignments.push('left');
    else if (right) alignments.push('right');
    else alignments.push(null);
  }
  return alignments;
}

function isHorizontalRuleLine(line: string): boolean {
  return /^\s*(?:(?:-{3,})|(?:\*{3,})|(?:_{3,}))\s*$/.test(line.replace(/[ \t]+/g, ''));
}

function matchHeadingLine(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const m = line.match(/^\s{0,3}(#{1,6})(?:\s+|$)(.*)$/);
  if (!m) return null;
  const level = Math.min(6, Math.max(1, m[1].length)) as 1 | 2 | 3 | 4 | 5 | 6;
  const text = m[2].replace(/\s+#+\s*$/, '').trim();
  return { level, text };
}

function matchCodeFenceLine(line: string): { fence: string; language?: string } | null {
  const m = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)\s*$/);
  if (!m) return null;
  return { fence: m[1], language: m[2] || undefined };
}

interface ListMarkerMatch {
  indent: number;
  ordered: boolean;
  start: number;
  checked: boolean | null;
  text: string;
}

function matchListMarker(line: string): ListMarkerMatch | null {
  const expanded = line.replace(/\t/g, '  ');
  const ul = expanded.match(/^(\s*)([-*+])\s+(.*)$/);
  if (ul) {
    const rest = ul[3];
    const task = rest.match(/^\[([ xX])\]\s+(.*)$/);
    return {
      indent: ul[1].length,
      ordered: false,
      start: 1,
      checked: task ? task[1].toLowerCase() === 'x' : null,
      text: task ? task[2] : rest,
    };
  }
  const ol = expanded.match(/^(\s*)(\d{1,4})([.)])\s+(.*)$/);
  if (ol) {
    const rest = ol[4];
    const task = rest.match(/^\[([ xX])\]\s+(.*)$/);
    return {
      indent: ol[1].length,
      ordered: true,
      start: Number(ol[2]) || 1,
      checked: task ? task[1].toLowerCase() === 'x' : null,
      text: task ? task[2] : rest,
    };
  }
  return null;
}

function startsTableAt(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const headerLine = lines[index];
  const sepLine = lines[index + 1];
  if (!headerLine.includes('|')) return false;
  const headerCells = splitTableRowCells(headerLine);
  if (headerCells.length === 0) return false;
  return parseTableSeparatorRow(sepLine, headerCells.length) !== null;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (!line.trim()) return true;
  if (matchCodeFenceLine(line)) return true;
  if (matchHeadingLine(line)) return true;
  if (isHorizontalRuleLine(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (matchListMarker(line)) return true;
  if (startsTableAt(lines, index)) return true;
  return false;
}

function parseListBlock(
  lines: string[],
  startIndex: number
): { block: MarkdownBlock; nextIndex: number } {
  const first = matchListMarker(lines[startIndex])!;
  const ordered = first.ordered;
  const baseIndent = first.indent;
  const items: MarkdownListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim()) {
      // Allow single blank line only if next non-blank line continues same list level
      let lookahead = i + 1;
      while (lookahead < lines.length && !lines[lookahead].trim()) lookahead += 1;
      const nextMarker = lookahead < lines.length ? matchListMarker(lines[lookahead]) : null;
      if (nextMarker && nextMarker.indent >= baseIndent) {
        i += 1;
        continue;
      }
      break;
    }

    const marker = matchListMarker(raw);
    if (!marker) {
      // Continuation line of previous list item if indented
      const expandedIndent = raw.replace(/\t/g, '  ').match(/^(\s*)/)?.[1].length ?? 0;
      if (items.length > 0 && expandedIndent > baseIndent && !isBlockStarter(lines, i)) {
        const last = items[items.length - 1];
        last.inlines = [
          ...last.inlines,
          { kind: 'text', text: ' ' },
          ...parseMarkdownInlines(raw.trim()),
        ];
        i += 1;
        continue;
      }
      break;
    }

    if (marker.indent < baseIndent) break;

    if (marker.indent > baseIndent && items.length > 0) {
      const nested = parseListBlock(lines, i);
      items[items.length - 1].children.push(nested.block);
      i = nested.nextIndex;
      continue;
    }

    if (marker.ordered !== ordered) break;

    items.push({
      checked: marker.checked,
      inlines: parseMarkdownInlines(marker.text),
      children: [],
    });
    i += 1;
  }

  return {
    block: { kind: 'list', ordered, start: first.start, items },
    nextIndex: i,
  };
}

/**
 * Parses Markdown text (including GFM tables, lists, blockquotes, code blocks, and inline styling)
 * into a structured block AST.
 */
export function parseClinicalMarkdown(input: string): MarkdownBlock[] {
  if (!input || !input.trim()) return [];
  const normalized = input.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fence = matchCodeFenceLine(line);
    if (fence) {
      const fenceChar = fence.fence[0];
      const fenceLen = fence.fence.length;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const closeMatch = lines[i].match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({
        kind: 'code',
        language: fence.language,
        code: codeLines.join('\n'),
      });
      continue;
    }

    // 2. GFM Table
    if (startsTableAt(lines, i)) {
      const rawHeaders = splitTableRowCells(lines[i]);
      const alignments = parseTableSeparatorRow(lines[i + 1], rawHeaders.length)!;
      const headers = rawHeaders.map((cell) => parseMarkdownInlines(cell));
      const rows: MarkdownInline[][][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i];
        if (!rowLine.trim() || !rowLine.includes('|')) break;
        if (
          matchCodeFenceLine(rowLine) ||
          matchHeadingLine(rowLine) ||
          isHorizontalRuleLine(rowLine) ||
          /^\s{0,3}>\s?/.test(rowLine)
        ) {
          break;
        }
        const rawCells = splitTableRowCells(rowLine);
        const normalizedCells: MarkdownInline[][] = [];
        for (let c = 0; c < rawHeaders.length; c++) {
          normalizedCells.push(parseMarkdownInlines(rawCells[c] ?? ''));
        }
        rows.push(normalizedCells);
        i += 1;
      }
      blocks.push({
        kind: 'table',
        headers,
        alignments,
        rows,
      });
      continue;
    }

    // 3. Heading
    const heading = matchHeadingLine(line);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading.level,
        inlines: parseMarkdownInlines(heading.text),
      });
      i += 1;
      continue;
    }

    // 4. Horizontal rule
    if (isHorizontalRuleLine(line)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // 5. Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qLine = lines[i];
        if (!qLine.trim()) break;
        const stripped = qLine.replace(/^\s{0,3}>\s?/, '');
        if (/^\s{0,3}>\s?/.test(qLine) || !isBlockStarter(lines, i)) {
          quoteLines.push(stripped);
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({
        kind: 'blockquote',
        blocks: parseClinicalMarkdown(quoteLines.join('\n')),
      });
      continue;
    }

    // 6. Ordered / Unordered / Task List
    if (matchListMarker(line)) {
      const parsed = parseListBlock(lines, i);
      blocks.push(parsed.block);
      i = parsed.nextIndex;
      continue;
    }

    // 7. Paragraph (preserves explicit single newlines cleanly)
    const paraLines: MarkdownInline[][] = [];
    while (i < lines.length) {
      const pLine = lines[i];
      if (!pLine.trim()) break;
      if (paraLines.length > 0 && isBlockStarter(lines, i)) break;
      paraLines.push(parseMarkdownInlines(pLine.trimEnd()));
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paraLines });
    }
  }

  return blocks;
}

function inlinesToPlainText(
  inlines: ReadonlyArray<MarkdownInline>,
  preserveCloze: boolean
): string {
  return inlines
    .map((node) => {
      switch (node.kind) {
        case 'text':
          return node.text;
        case 'code':
          return node.code;
        case 'strong':
        case 'em':
        case 'strike':
        case 'highlight':
          return inlinesToPlainText(node.children, preserveCloze);
        case 'link':
          return inlinesToPlainText(node.label, preserveCloze);
        case 'cloze': {
          const inner = inlinesToPlainText(node.children, false);
          if (!preserveCloze) return inner;
          return node.hint
            ? `{{c${node.clozeIndex}::${inner}::${node.hint}}}`
            : `{{c${node.clozeIndex}::${inner}}}`;
        }
      }
    })
    .join('');
}

function blocksToPlainText(
  blocks: ReadonlyArray<MarkdownBlock>,
  options: { preserveCloze: boolean; forSpeech: boolean }
): string {
  const parts: string[] = [];

  for (const block of blocks) {
    switch (block.kind) {
      case 'heading': {
        const text = inlinesToPlainText(block.inlines, options.preserveCloze).trim();
        if (text) parts.push(options.forSpeech ? `${text}.` : text);
        break;
      }
      case 'paragraph': {
        const joined = block.lines
          .map((l) => inlinesToPlainText(l, options.preserveCloze).trim())
          .filter(Boolean)
          .join(' ');
        if (joined) parts.push(joined);
        break;
      }
      case 'blockquote': {
        const inner = blocksToPlainText(block.blocks, options).trim();
        if (inner) parts.push(inner);
        break;
      }
      case 'list': {
        const listLines = block.items
          .map((item) => {
            const itemText = inlinesToPlainText(item.inlines, options.preserveCloze).trim();
            const childText =
              item.children.length > 0
                ? blocksToPlainText(item.children, options).trim()
                : '';
            const combined = [itemText, childText].filter(Boolean).join(options.forSpeech ? ', ' : ' · ');
            if (!combined) return '';
            return options.forSpeech && !/[.!?]$/.test(combined) ? `${combined}.` : combined;
          })
          .filter(Boolean);
        if (listLines.length > 0) parts.push(listLines.join(' '));
        break;
      }
      case 'table': {
        const headerLabels = block.headers.map((h) =>
          inlinesToPlainText(h, options.preserveCloze).trim()
        );
        if (block.rows.length === 0) {
          const hText = headerLabels.filter(Boolean).join(', ');
          if (hText) parts.push(hText);
        } else {
          const rowText = block.rows
            .map((row) => {
              const cellPairs = row
                .map((cell, idx) => {
                  const val = inlinesToPlainText(cell, options.preserveCloze).trim();
                  if (!val) return '';
                  const hdr = headerLabels[idx];
                  if (options.forSpeech && hdr) {
                    return `${hdr}: ${val}`;
                  }
                  return val;
                })
                .filter(Boolean);
              if (cellPairs.length === 0) return '';
              const line = cellPairs.join(', ');
              return options.forSpeech && !/[.!?]$/.test(line) ? `${line}.` : line;
            })
            .filter(Boolean);
          if (rowText.length > 0) parts.push(rowText.join(' '));
        }
        break;
      }
      case 'code': {
        if (block.code.trim()) {
          parts.push(block.code.trim());
        }
        break;
      }
      case 'hr':
        break;
    }
  }

  return parts.join(options.forSpeech ? ' ' : '\n').replace(/[ \t]+/g, ' ').trim();
}

/**
 * Strips Markdown formatting and GFM table pipes into clean human-readable plain text
 * (suitable for search snippets, aria-labels, and duplicate detection).
 */
export function markdownToPlainText(
  input: string,
  options?: { preserveCloze?: boolean; forSpeech?: boolean }
): string {
  if (!input || !input.trim()) return '';
  const blocks = parseClinicalMarkdown(input);
  if (blocks.length === 0) return input.trim();
  return blocksToPlainText(blocks, {
    preserveCloze: options?.preserveCloze ?? false,
    forSpeech: options?.forSpeech ?? false,
  });
}

/**
 * Prepares Markdown + table content for TTS speech synthesis while preserving `{{c1::...}}`
 * cloze markers so `speakClinicalPassage` can still mask/reveal blanks naturally.
 */
export function markdownToSpeechText(input: string): string {
  return markdownToPlainText(input, { preserveCloze: true, forSpeech: true });
}
