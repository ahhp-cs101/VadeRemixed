import type {
  AiGroundingSource,
  BookArchetype,
  BookBibliographicInfo,
  EmbeddedPdfMetadata,
  TextbookMeta,
} from '../types/vade';
import { PRESET_ROTATION_TAGS, normalizeRotationTag } from './rotationFocus';
import { inferRotationTagsFromMetadata } from './publicMedicalApi';
import { sanitizeExternalLinkUrl } from './pdfInternalLinks';
import {
  getArchetypePolicy,
  resolveBookArchetype,
} from './bookArchetypeEngine';

export interface BookMetadataDraft {
  title: string;
  authorsText: string;
  edition: string;
  publisher: string;
  publishYearText: string;
  isbn: string;
  overview: string;
  clinicalScope: string;
  rotationTags: string[];
  sources: AiGroundingSource[];
  archetype?: BookArchetype;
}

export interface OnlineBookCandidate {
  id: string;
  source: 'Open Library' | 'Crossref';
  sourceUrl?: string;
  title: string;
  authors: string[];
  edition?: string;
  publisher?: string;
  publishYear?: number;
  isbn?: string;
  overview: string;
  subjects: string[];
  suggestedRotationTags: string[];
}

const SUSPICIOUS_TITLE_PATTERNS: RegExp[] = [
  /^untitled\b/i,
  /^document\s*\d*$/i,
  /^microsoft\s+word\b/i,
  /^powerpoint\b/i,
  /^adobe\s+(acrobat|indesign|photoshop)\b/i,
  /^layout\s*\d*$/i,
  /^slide\s*\d*$/i,
  /^page\s*\d*$/i,
  /^book\s*\d*$/i,
  /^cover\s*\d*$/i,
  /^scan(?:ned)?[\s_-]*\d*$/i,
  /^img[\s_-]*\d+$/i,
  /\.(pdf|docx?|pptx?|indd|qxd|tex|rtf|epub|ps|eps)$/i,
  /^(?:c:|d:|\/users\/|\/var\/|\\\\)/i,
  /^[\d\s._-]+$/,
  /^[a-f0-9]{16,}$/i,
  /^97[89][-\s\d]{10,}$/,
  /^isbn[\s:-]*[\dxX-]+$/i,
  /^[a-z0-9]{1,3}$/i,
];

/**
 * Turns a raw PDF filename into a readable textbook title candidate.
 */
export function cleanTextbookFileName(fileName: string): string {
  const base = fileName
    .replace(/\.pdf$/i, '')
    .replace(/\s*\((?:z-lib\.org|libgen(?:\.[a-z]+)?|pdfdrive|annas-archive[^)]*)\)\s*/gi, ' ')
    .replace(/\s*\[(?:z-lib\.org|libgen[^\]]*|pdfdrive)\]\s*/gi, ' ')
    .replace(/[_]+/g, ' ')
    .replace(/\s+-\s+/g, ' — ')
    .replace(/(?<=\w)-(?=\w)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base || 'Untitled Textbook';
}

/**
 * Detects garbled, software-generated, or generic embedded PDF /Info titles
 * (e.g., "Microsoft Word - chap1.docx", "Untitled", "9780323596046", "Layout 1").
 */
export function isSuspiciousEmbeddedTitle(
  rawTitle: string | undefined,
  fileName?: string
): boolean {
  if (!rawTitle) return true;
  const trimmed = rawTitle.trim();
  if (trimmed.length < 3) return true;

  for (const pattern of SUSPICIOUS_TITLE_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }

  // Mostly punctuation/digits or excessive underscores (typical export temp filenames)
  const letters = (trimmed.match(/[a-zA-Z]/g) ?? []).length;
  if (letters < 3 || letters / trimmed.length < 0.35) return true;

  const underscoreCount = (trimmed.match(/_/g) ?? []).length;
  if (underscoreCount >= 3 && !trimmed.includes(' ')) return true;

  // Identical to raw filename with extension
  if (fileName && trimmed.toLowerCase() === fileName.trim().toLowerCase()) {
    return true;
  }

  return false;
}

/**
 * Chooses the cleanest starting title when importing a PDF:
 * prefers the embedded PDF title only when it passes quality heuristics,
 * otherwise falls back to the cleaned filename.
 */
export function chooseBestInitialTitle(
  embeddedTitle: string | undefined,
  fileName: string
): { title: string; usedFilenameFallback: boolean; titleLooksSuspicious: boolean } {
  const cleanedFile = cleanTextbookFileName(fileName);
  const suspicious = isSuspiciousEmbeddedTitle(embeddedTitle, fileName);
  if (embeddedTitle && embeddedTitle.trim() && !suspicious) {
    return {
      title: embeddedTitle.trim(),
      usedFilenameFallback: false,
      titleLooksSuspicious: false,
    };
  }
  return {
    title: cleanedFile,
    usedFilenameFallback: true,
    titleLooksSuspicious: Boolean(embeddedTitle && embeddedTitle.trim()),
  };
}

/**
 * Extracts a realistic 4-digit publication/copyright year from opening PDF pages.
 */
export function extractCopyrightYearFromText(text: string): number | undefined {
  if (!text) return undefined;
  const maxYear = new Date().getFullYear() + 1;

  // Prefer explicit copyright / published / edition cues
  const contextual = text.match(
    /(?:copyright|©|\(c\)|published(?:\s+in)?|first\s+published|edition[^.\n]{0,24})\D{0,18}((?:19[5-9]|20[0-3])\d)\b/i
  );
  if (contextual) {
    const y = Number(contextual[1]);
    if (y >= 1950 && y <= maxYear) return y;
  }

  return undefined;
}

/**
 * Extracts an edition label such as "10th ed." from a title or copyright text.
 */
export function extractEditionFromText(text: string): string | undefined {
  if (!text) return undefined;
  const match = text.match(/\b(\d{1,2}(?:st|nd|rd|th))\s+ed(?:ition|\.)?\b/i);
  if (match) {
    return `${match[1].toLowerCase()} ed.`;
  }
  return undefined;
}

export function normalizeIsbnInput(raw: string): string | undefined {
  const cleaned = raw.replace(/[^0-9xX]/g, '').toUpperCase();
  if (cleaned.length === 13 && /^97[89]\d{10}$/.test(cleaned)) {
    return cleaned;
  }
  if (cleaned.length === 10 && /^\d{9}[\dX]$/.test(cleaned)) {
    return cleaned;
  }
  return undefined;
}

export function parseAuthorsInput(raw: string): string[] {
  if (!raw.trim()) return [];
  const parts = raw
    .split(/[;\n]|,\s+(?=[A-Z])|,\s*(?=[^,]{2,})|\s+&\s+|\s+and\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const author of parts) {
    const key = author.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(author);
    }
  }
  return out.slice(0, 12);
}

export function formatAuthorsInput(authors?: string[]): string {
  if (!authors || authors.length === 0) return '';
  return authors.join(', ');
}

export function formatBookEditionContext(fields: {
  authors?: string[];
  edition?: string;
  publisher?: string;
  publishYear?: number;
  isbn?: string;
}): string | undefined {
  const authors = fields.authors?.filter(Boolean) ?? [];
  const authorSummary =
    authors.length > 2
      ? `${authors[0]}, ${authors[1]} et al.`
      : authors.length > 0
      ? authors.join(', ')
      : null;

  const bits = [
    authorSummary,
    fields.edition?.trim() || null,
    fields.publisher?.trim() || null,
    fields.publishYear ? String(fields.publishYear) : null,
  ].filter((x): x is string => Boolean(x));

  if (bits.length > 0) {
    return bits.join(' · ');
  }
  if (fields.isbn?.trim()) {
    return `ISBN ${fields.isbn.trim()}`;
  }
  return undefined;
}

/**
 * Formats a concise, unboxed bibliographic line for Library cards and Today's Read.
 */
export function formatTextbookByline(book: TextbookMeta): string | null {
  const info = book.bookInfo;
  if (!info) return null;
  const line = formatBookEditionContext({
    authors: info.authors,
    edition: info.edition,
    publisher: info.publisher,
    publishYear: info.publishYear,
  });
  return line || null;
}

export function buildInitialBookDraft(
  book: TextbookMeta,
  embedded?: EmbeddedPdfMetadata
): BookMetadataDraft {
  const info = book.bookInfo;
  const legacyProfile = book.aiProfile;

  const initialAuthors =
    info?.authors && info.authors.length > 0
      ? info.authors
      : embedded?.author
      ? parseAuthorsInput(embedded.author)
      : [];

  const initialEdition =
    info?.edition ||
    extractEditionFromText(book.title) ||
    extractEditionFromText(embedded?.title ?? '') ||
    '';

  const initialYear = info?.publishYear ?? embedded?.detectedYear;
  const initialIsbn = info?.isbn ?? embedded?.detectedIsbn ?? '';
  const rawOverview =
    info?.overview ||
    legacyProfile?.overview ||
    embedded?.subject?.trim() ||
    '';
  const initialOverview = /^\d+\s+active\s+sections\s+across\s+\d+\s+pages\.?$/i.test(
    rawOverview.trim()
  )
    ? ''
    : rawOverview;
  const initialScope =
    info?.clinicalScope ||
    legacyProfile?.clinicalScope ||
    book.rotationTags?.[0] ||
    '';

  return {
    title: book.title,
    authorsText: formatAuthorsInput(initialAuthors),
    edition: initialEdition,
    publisher: info?.publisher ?? '',
    publishYearText: initialYear ? String(initialYear) : '',
    isbn: initialIsbn,
    overview: initialOverview,
    clinicalScope: initialScope,
    rotationTags: [...(book.rotationTags ?? [])],
    sources: [...(info?.sources ?? legacyProfile?.sources ?? [])],
    archetype: resolveBookArchetype(book),
  };
}

export function applyBookDraftToMeta(
  book: TextbookMeta,
  draft: BookMetadataDraft,
  now = Date.now()
): TextbookMeta {
  const cleanTitle = draft.title.trim() || cleanTextbookFileName(book.fileName);
  const authors = parseAuthorsInput(draft.authorsText);
  const edition = draft.edition.trim() || undefined;
  const publisher = draft.publisher.trim() || undefined;

  const yearParsed = Number(draft.publishYearText.trim());
  const maxYear = new Date(now).getFullYear() + 2;
  const publishYear =
    Number.isInteger(yearParsed) && yearParsed >= 1900 && yearParsed <= maxYear
      ? yearParsed
      : undefined;

  const rawIsbn = draft.isbn.trim();
  const isbn = normalizeIsbnInput(rawIsbn) || (rawIsbn || undefined);

  const normalizedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const tag of draft.rotationTags) {
    const clean = normalizeRotationTag(tag);
    if (clean && !seenTags.has(clean.toLowerCase())) {
      seenTags.add(clean.toLowerCase());
      normalizedTags.push(clean);
    }
  }

  const overview = draft.overview.trim();
  const clinicalScope =
    draft.clinicalScope.trim() ||
    normalizedTags[0] ||
    book.bookInfo?.clinicalScope ||
    'Clinical Medical Reference';

  const editionContext = formatBookEditionContext({
    authors,
    edition,
    publisher,
    publishYear,
    isbn,
  });

  const hasAnyBibliographicField = Boolean(
    authors.length > 0 ||
      edition ||
      publisher ||
      publishYear ||
      isbn ||
      overview ||
      book.bookInfo
  );

  const nextBookInfo: BookBibliographicInfo | undefined = hasAnyBibliographicField
    ? {
        overview:
          overview ||
          book.bookInfo?.overview ||
          `${book.topics.filter((t) => !t.excluded).length} active sections across ${book.totalPages} pages.`,
        edition,
        editionContext,
        clinicalScope,
        authors: authors.length > 0 ? authors : undefined,
        publisher,
        publishYear,
        isbn,
        userEdited: true,
        suggestedRotationTags:
          normalizedTags.length > 0
            ? normalizedTags
            : book.bookInfo?.suggestedRotationTags ?? [],
        sources: draft.sources,
        fetchedAt: now,
      }
    : undefined;

  const currentArchetype = resolveBookArchetype(book);
  const archetypeChanged = Boolean(draft.archetype && draft.archetype !== currentArchetype);
  const nextStructuralProfile = draft.archetype
    ? archetypeChanged
      ? {
          archetype: draft.archetype,
          source: 'manual' as const,
          confidence: 'high' as const,
          signals: [`Manually set to ${getArchetypePolicy(draft.archetype).label}`],
          medianWordsPerPage: book.structuralProfile?.medianWordsPerPage,
          medianTopicPages: book.structuralProfile?.medianTopicPages,
          detectedAt: now,
        }
      : book.structuralProfile
    : book.structuralProfile;

  return {
    ...book,
    title: cleanTitle,
    rotationTags: normalizedTags.length > 0 ? normalizedTags : undefined,
    bookInfo: nextBookInfo,
    ...(nextStructuralProfile ? { structuralProfile: nextStructuralProfile } : {}),
    // Clear cached passages if the user changed book archetype so Today's Read re-extracts with new parser rules
    ...(archetypeChanged
      ? { topics: book.topics.map((t) => ({ ...t, passages: undefined })) }
      : {}),
  };
}

interface OpenLibraryDocRaw {
  key?: string;
  title?: string;
  subtitle?: string;
  author_name?: string[];
  first_publish_year?: number;
  publish_year?: number[];
  publisher?: string[];
  subject?: string[];
  isbn?: string[];
  edition_count?: number;
}

export function parseOpenLibraryDocs(
  docs: OpenLibraryDocRaw[],
  preferredIsbn?: string
): OnlineBookCandidate[] {
  const candidates: OnlineBookCandidate[] = [];
  const seen = new Set<string>();

  for (const doc of docs) {
    if (!doc.title || !doc.title.trim()) continue;
    const fullTitle = doc.subtitle
      ? `${doc.title.trim()}: ${doc.subtitle.trim()}`
      : doc.title.trim();
    const authors = Array.isArray(doc.author_name)
      ? doc.author_name.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 5)
      : [];
    const publishYear =
      typeof doc.first_publish_year === 'number'
        ? doc.first_publish_year
        : Array.isArray(doc.publish_year) && doc.publish_year.length > 0
        ? Math.max(...doc.publish_year.filter((y) => typeof y === 'number'))
        : undefined;
    const publisher = Array.isArray(doc.publisher)
      ? doc.publisher.find((p) => typeof p === 'string' && p.trim().length > 0)
      : undefined;
    const subjects = Array.isArray(doc.subject)
      ? doc.subject.filter((s): s is string => typeof s === 'string').slice(0, 8)
      : [];
    const isbn =
      preferredIsbn ||
      (Array.isArray(doc.isbn)
        ? doc.isbn.find((code) => /^97[89]\d{10}$/.test(code.replace(/\D/g, ''))) || doc.isbn[0]
        : undefined);

    const dedupeKey = `${fullTitle.toLowerCase()}::${authors[0]?.toLowerCase() ?? ''}::${publishYear ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const edition =
      extractEditionFromText(fullTitle) ||
      (doc.edition_count && doc.edition_count > 1 ? `${doc.edition_count} editions` : undefined);

    const suggestedRotationTags = inferRotationTagsFromMetadata(
      `${fullTitle} ${subjects.join(' ')}`,
      PRESET_ROTATION_TAGS
    );

    const overview = [
      `${fullTitle}${authors.length > 0 ? ` by ${authors.slice(0, 2).join(' & ')}` : ''}.`,
      subjects.length > 0 ? `Covers ${subjects.slice(0, 4).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 320);

    const safeOpenLibraryUrl =
      typeof doc.key === 'string' && doc.key.startsWith('/')
        ? sanitizeExternalLinkUrl(`https://openlibrary.org${doc.key}`) ?? undefined
        : undefined;

    candidates.push({
      id: `ol_${doc.key || candidates.length}`,
      source: 'Open Library',
      sourceUrl: safeOpenLibraryUrl,
      title: fullTitle,
      authors,
      edition,
      publisher,
      publishYear,
      isbn,
      overview,
      subjects,
      suggestedRotationTags,
    });

    if (candidates.length >= 3) break;
  }

  return candidates;
}

interface CrossrefWorkRaw {
  DOI?: string;
  URL?: string;
  title?: string[];
  subtitle?: string[];
  author?: Array<{ given?: string; family?: string; name?: string }>;
  editor?: Array<{ given?: string; family?: string; name?: string }>;
  publisher?: string;
  'edition-number'?: string;
  ISBN?: string[];
  subject?: string[];
  issued?: { 'date-parts'?: number[][] };
  published?: { 'date-parts'?: number[][] };
}

export function parseCrossrefItems(
  items: CrossrefWorkRaw[],
  preferredIsbn?: string
): OnlineBookCandidate[] {
  const candidates: OnlineBookCandidate[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const rawTitle = item.title?.[0]?.trim();
    if (!rawTitle) continue;
    const subtitle = item.subtitle?.[0]?.trim();
    const fullTitle = subtitle ? `${rawTitle}: ${subtitle}` : rawTitle;

    const people = [...(item.author ?? []), ...(item.editor ?? [])];
    const authors = people
      .map((p) => {
        if (p.name) return p.name.trim();
        return [p.given, p.family].filter(Boolean).join(' ').trim();
      })
      .filter((name) => name.length > 0)
      .slice(0, 5);

    const publishYear =
      item.issued?.['date-parts']?.[0]?.[0] ?? item.published?.['date-parts']?.[0]?.[0];

    const editionNum = item['edition-number']?.trim();
    const edition = editionNum
      ? /^\d+$/.test(editionNum)
        ? `${editionNum}${
            editionNum.endsWith('1') && editionNum !== '11'
              ? 'st'
              : editionNum.endsWith('2') && editionNum !== '12'
              ? 'nd'
              : editionNum.endsWith('3') && editionNum !== '13'
              ? 'rd'
              : 'th'
          } ed.`
        : editionNum
      : extractEditionFromText(fullTitle);

    const publisher = item.publisher?.trim() || undefined;
    const subjects = Array.isArray(item.subject) ? item.subject.slice(0, 8) : [];
    const isbn =
      preferredIsbn ||
      (Array.isArray(item.ISBN)
        ? item.ISBN.find((code) => /^97[89]\d{10}$/.test(code.replace(/\D/g, ''))) || item.ISBN[0]
        : undefined);

    const dedupeKey = `${fullTitle.toLowerCase()}::${authors[0]?.toLowerCase() ?? ''}::${publishYear ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const suggestedRotationTags = inferRotationTagsFromMetadata(
      `${fullTitle} ${subjects.join(' ')}`,
      PRESET_ROTATION_TAGS
    );

    const overview = [
      `${fullTitle}${authors.length > 0 ? ` by ${authors.slice(0, 2).join(' & ')}` : ''}.`,
      publisher ? `Published by ${publisher}${publishYear ? ` (${publishYear})` : ''}.` : '',
      subjects.length > 0 ? `Covers ${subjects.slice(0, 4).join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 320);

    const safeCrossrefUrl =
      sanitizeExternalLinkUrl(item.URL) ??
      (item.DOI ? `https://doi.org/${encodeURIComponent(item.DOI)}` : undefined);

    candidates.push({
      id: `cr_${item.DOI || candidates.length}`,
      source: 'Crossref',
      sourceUrl: safeCrossrefUrl,
      title: fullTitle,
      authors,
      edition,
      publisher,
      publishYear: typeof publishYear === 'number' && publishYear >= 1900 ? publishYear : undefined,
      isbn,
      overview,
      subjects,
      suggestedRotationTags,
    });

    if (candidates.length >= 3) break;
  }

  return candidates;
}

async function fetchJsonWithAbort<T>(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<T | null> {
  if (externalSignal?.aborted) return null;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Looks up up to 3 authoritative textbook matches via free, keyless Open Library
 * Search API, falling back to Crossref Works API for ISBNs & medical monographs.
 */
export async function searchOnlineBookCandidates(
  params: {
    title?: string;
    author?: string;
    isbn?: string;
    isOnline: boolean;
  },
  signal?: AbortSignal
): Promise<OnlineBookCandidate[]> {
  if (!params.isOnline) return [];

  const cleanIsbn = params.isbn ? normalizeIsbnInput(params.isbn) : undefined;
  const cleanTitle = (params.title ?? '')
    .replace(/\b\d+(?:st|nd|rd|th)\s+ed(?:ition|\.)?\b/gi, '')
    .replace(/,?\s*2-?volume\s+set/gi, '')
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanAuthor = (params.author ?? '').split(/[;,]/)[0]?.trim() ?? '';

  if (!cleanIsbn && cleanTitle.length < 2) return [];

  // 1. Open Library Search API
  const olQuery = cleanIsbn
    ? `isbn=${encodeURIComponent(cleanIsbn)}`
    : cleanAuthor
    ? `title=${encodeURIComponent(cleanTitle)}&author=${encodeURIComponent(cleanAuthor)}`
    : `q=${encodeURIComponent(cleanTitle)}`;
  const olUrl = `https://openlibrary.org/search.json?${olQuery}&limit=6&fields=key,title,subtitle,author_name,first_publish_year,publish_year,publisher,subject,isbn,edition_count`;

  const olData = await fetchJsonWithAbort<{ docs?: OpenLibraryDocRaw[] }>(olUrl, 7000, signal);
  const olCandidates = parseOpenLibraryDocs(olData?.docs ?? [], cleanIsbn);

  if (olCandidates.length >= 2 || signal?.aborted) {
    return olCandidates.slice(0, 3);
  }

  // 2. Crossref Works API fallback (especially strong for medical textbooks & ISBNs)
  const crUrl = cleanIsbn
    ? `https://api.crossref.org/works?filter=isbn:${encodeURIComponent(cleanIsbn)}&rows=5`
    : `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(
        [cleanTitle, cleanAuthor].filter(Boolean).join(' ')
      )}&filter=type:book,type:monograph,type:reference-book,type:edited-book&rows=5`;

  const crData = await fetchJsonWithAbort<{ message?: { items?: CrossrefWorkRaw[] } }>(
    crUrl,
    7000,
    signal
  );
  const crCandidates = parseCrossrefItems(crData?.message?.items ?? [], cleanIsbn);

  // Merge Open Library + Crossref without duplicate titles
  const combined: OnlineBookCandidate[] = [...olCandidates];
  const seenTitles = new Set(combined.map((c) => c.title.toLowerCase()));
  for (const item of crCandidates) {
    if (!seenTitles.has(item.title.toLowerCase())) {
      seenTitles.add(item.title.toLowerCase());
      combined.push(item);
    }
    if (combined.length >= 3) break;
  }

  return combined;
}
