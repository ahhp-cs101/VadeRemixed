import type { HighlightColor, PdfAnnotation, TextbookMeta } from '../types/vade';
import { findTopicForPage } from './topicEngine';

export type NotebookGroupBy = 'book' | 'chapter' | 'color';
export type NotebookKindFilter = 'all' | 'highlight' | 'underline' | 'note';

export interface HighlightSemanticMeta {
  color: HighlightColor;
  label: string;
  shortLabel: string;
  obsidianTag: string;
  swatchHex: string;
}

export const HIGHLIGHT_SEMANTIC_META: Record<HighlightColor, HighlightSemanticMeta> = {
  amber: {
    color: 'amber',
    label: 'Core Clinical Concepts',
    shortLabel: 'Core Concept',
    obsidianTag: '#core-concept',
    swatchHex: '#EBC454',
  },
  rose: {
    color: 'rose',
    label: 'Red Flags & Critical Doses',
    shortLabel: 'Red Flag / Dose',
    obsidianTag: '#red-flag',
    swatchHex: '#E57A8D',
  },
  sage: {
    color: 'sage',
    label: 'Physiology & Mechanisms',
    shortLabel: 'Physiology',
    obsidianTag: '#physiology',
    swatchHex: '#63B89A',
  },
  slate: {
    color: 'slate',
    label: 'Guidelines & Thresholds',
    shortLabel: 'Guideline',
    obsidianTag: '#guideline',
    swatchHex: '#73A6D9',
  },
  violet: {
    color: 'violet',
    label: 'Pharmacology & Drugs',
    shortLabel: 'Pharmacology',
    obsidianTag: '#pharmacology',
    swatchHex: '#A688E3',
  },
  peach: {
    color: 'peach',
    label: 'Bedside Pearls & Tips',
    shortLabel: 'Bedside Pearl',
    obsidianTag: '#bedside-pearl',
    swatchHex: '#F09D67',
  },
};

export interface NotebookEntry {
  annotation: PdfAnnotation;
  bookId: string;
  bookTitle: string;
  chapterTitle: string;
  topicId?: string;
  pageNumber: number;
  excerpt: string;
  noteText: string;
  colorMeta: HighlightSemanticMeta;
}

export interface NotebookGroup {
  id: string;
  title: string;
  subtitle?: string;
  entries: NotebookEntry[];
}

export interface NotebookQueryParams {
  annotations: PdfAnnotation[];
  books: TextbookMeta[];
  bookId?: string | 'all';
  color?: HighlightColor | 'all';
  kind?: NotebookKindFilter;
  query?: string;
  groupBy?: NotebookGroupBy;
}

export function filterAndGroupNotebookEntries(params: NotebookQueryParams): {
  entries: NotebookEntry[];
  groups: NotebookGroup[];
} {
  const {
    annotations,
    books,
    bookId = 'all',
    color = 'all',
    kind = 'all',
    query = '',
    groupBy = 'book',
  } = params;

  const bookMap = new Map<string, TextbookMeta>();
  for (const b of books) {
    bookMap.set(b.id, b);
  }

  const normalizedQuery = query.trim().toLowerCase();

  const entries: NotebookEntry[] = [];
  for (const ann of annotations) {
    // Notebook focuses on textual clinical pearls (highlights, underlines, sticky notes)
    if (ann.kind === 'ink') continue;
    if (bookId !== 'all' && ann.bookId !== bookId) continue;
    if (color !== 'all' && ann.color !== color) continue;
    if (kind !== 'all' && ann.kind !== kind) continue;

    const book = bookMap.get(ann.bookId);
    const bookTitle =
      book?.title ?? (ann.bookId === 'manual' ? 'Personal Clinical Notes' : 'Imported Textbook');
    const topic = book ? findTopicForPage(book.topics, ann.pageNumber) : null;
    const chapterTitle =
      topic?.title ?? (ann.bookId === 'manual' ? 'Clinical Note' : `Page ${ann.pageNumber}`);
    const excerpt = (ann.selectedText ?? '').trim();
    const noteText = (ann.noteText ?? '').trim();

    if (normalizedQuery) {
      const haystack = `${bookTitle} ${chapterTitle} ${excerpt} ${noteText} ${HIGHLIGHT_SEMANTIC_META[ann.color].label}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) continue;
    }

    entries.push({
      annotation: ann,
      bookId: ann.bookId,
      bookTitle,
      chapterTitle,
      topicId: topic?.id,
      pageNumber: ann.pageNumber,
      excerpt,
      noteText,
      colorMeta: HIGHLIGHT_SEMANTIC_META[ann.color] ?? HIGHLIGHT_SEMANTIC_META.amber,
    });
  }

  // Sort deterministically: page order inside books, newest first across same page
  entries.sort((a, b) => {
    if (a.bookTitle !== b.bookTitle) return a.bookTitle.localeCompare(b.bookTitle);
    if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
    return b.annotation.createdAt - a.annotation.createdAt;
  });

  const groupMap = new Map<string, NotebookGroup>();
  for (const entry of entries) {
    let key: string;
    let title: string;
    let subtitle: string | undefined;

    if (groupBy === 'color') {
      key = `color:${entry.colorMeta.color}`;
      title = entry.colorMeta.label;
      subtitle = entry.colorMeta.obsidianTag;
    } else if (groupBy === 'chapter') {
      key = `chapter:${entry.bookId}:${entry.chapterTitle}`;
      title = entry.chapterTitle;
      subtitle = entry.bookTitle;
    } else {
      key = `book:${entry.bookId}`;
      title = entry.bookTitle;
    }

    const existing = groupMap.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      groupMap.set(key, { id: key, title, subtitle, entries: [entry] });
    }
  }

  return {
    entries,
    groups: Array.from(groupMap.values()),
  };
}

/**
 * Generates clean Obsidian / Logseq compatible Markdown with YAML frontmatter,
 * semantic tags, blockquote excerpts, and page citations.
 */
export function exportNotebookToMarkdown(
  groups: NotebookGroup[],
  options?: {
    exportedAtMs?: number;
    filterSummary?: string;
  }
): string {
  const exportedDate = new Date(options?.exportedAtMs ?? Date.now()).toISOString().slice(0, 10);
  const totalCount = groups.reduce((sum, g) => sum + g.entries.length, 0);

  const lines: string[] = [
    '---',
    'source: Vade Clinical Reader',
    `exported: ${exportedDate}`,
    `highlights: ${totalCount}`,
    'tags:',
    '  - vade',
    '  - clinical-notes',
    '---',
    '',
    '# Vade Clinical Pearls & Highlight Notebook',
    '',
  ];

  if (options?.filterSummary) {
    lines.push(`> Filter: ${options.filterSummary} · Exported ${exportedDate}`, '');
  }

  if (totalCount === 0) {
    lines.push('_No highlights or notes match the current filter._', '');
    return lines.join('\n');
  }

  for (const group of groups) {
    lines.push(`## ${group.title}`);
    if (group.subtitle) {
      lines.push(`_${group.subtitle}_`);
    }
    lines.push('');

    for (const entry of group.entries) {
      const kindTag =
        entry.annotation.kind === 'underline'
          ? 'Underline'
          : entry.annotation.kind === 'note'
          ? 'Note'
          : 'Highlight';
      const metaLine = `- **${entry.chapterTitle}** · \`p. ${entry.pageNumber}\` · ${kindTag} · ${entry.colorMeta.obsidianTag}`;
      lines.push(metaLine);
      if (entry.excerpt) {
        lines.push(`  > ${entry.excerpt.replace(/\r?\n/g, '\n  > ')}`);
      }
      if (entry.noteText) {
        const normalizedNote = entry.noteText.replace(/\r\n?/g, '\n').trim();
        if (normalizedNote.includes('\n')) {
          lines.push('  - **Clinical note:**', '');
          for (const noteLine of normalizedNote.split('\n')) {
            lines.push(noteLine.length > 0 ? `    ${noteLine}` : '');
          }
        } else {
          lines.push(`  - **Clinical note:** ${normalizedNote}`);
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}
