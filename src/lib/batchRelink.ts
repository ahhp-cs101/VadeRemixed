import type { TextbookMeta } from '../types/vade';

export interface SavedTextbookFolder {
  treeUri: string;
  folderName: string;
  savedAt: number;
}

export interface RelinkCandidateFile {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  uri?: string;
  writable?: boolean;
  file?: File;
}

export interface BatchRelinkMatch {
  bookId: string;
  bookTitle: string;
  candidate: RelinkCandidateFile;
  strategy: 'exact_name_and_size' | 'normalized_name' | 'exact_size_unique' | 'title_similarity';
}

export interface BatchRelinkPlan {
  matches: BatchRelinkMatch[];
  unmatchedBooks: Array<{ id: string; title: string; fileName: string }>;
}

const SAVED_TEXTBOOK_FOLDER_KEY = 'vade_textbook_folder_v1';

export function loadSavedTextbookFolder(): SavedTextbookFolder | null {
  try {
    const raw = localStorage.getItem(SAVED_TEXTBOOK_FOLDER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedTextbookFolder>;
    if (typeof parsed.treeUri === 'string' && parsed.treeUri.trim()) {
      return {
        treeUri: parsed.treeUri,
        folderName:
          typeof parsed.folderName === 'string' && parsed.folderName.trim()
            ? parsed.folderName
            : 'Textbooks Folder',
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSavedTextbookFolder(folder: SavedTextbookFolder | null): void {
  try {
    if (!folder) {
      localStorage.removeItem(SAVED_TEXTBOOK_FOLDER_KEY);
    } else {
      localStorage.setItem(SAVED_TEXTBOOK_FOLDER_KEY, JSON.stringify(folder));
    }
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

/**
 * Normalizes a PDF filename for resilient matching across devices/downloads
 * (e.g. ignores case, trailing "(1)" duplicate suffixes, underscores, and extension).
 */
export function normalizePdfFileName(rawName: string): string {
  return rawName
    .trim()
    .toLowerCase()
    .replace(/\.pdf$/i, '')
    .replace(/\s*\(\d+\)\s*$/g, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeClinicalName(raw: string): Set<string> {
  const STOP = new Set([
    'the',
    'and',
    'for',
    'of',
    'in',
    'to',
    'pdf',
    'edition',
    'ed',
    'book',
    'textbook',
    'medical',
    'clinical',
  ]);
  const tokens = normalizePdfFileName(raw)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
  return new Set(tokens);
}

function computeTokenContainment(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared++;
  }
  const minSize = Math.min(a.size, b.size);
  const unionSize = a.size + b.size - shared;
  // Blend containment & Jaccard so both short filenames and full titles match reliably
  return (shared / minSize) * 0.65 + (shared / unionSize) * 0.35;
}

/**
 * Deterministically matches missing library textbooks against discovered local PDF files
 * (from an Android SAF folder tree or Web folder/multi-file selection) in 4 ranked passes:
 * 1. Exact normalized filename + exact byte size
 * 2. Exact normalized filename (or raw lowercase filename)
 * 3. Unique exact byte size match (handles renamed PDFs!)
 * 4. High-confidence title/filename token overlap (>= 0.72)
 */
export function matchMissingBooksToDiscoveredPdfs(
  missingBooks: Pick<TextbookMeta, 'id' | 'title' | 'fileName' | 'fileSizeBytes'>[],
  candidates: RelinkCandidateFile[]
): BatchRelinkPlan {
  const remainingBooks = new Map(missingBooks.map((b) => [b.id, b]));
  const usedCandidateIds = new Set<string>();
  const matches: BatchRelinkMatch[] = [];

  const claim = (
    book: Pick<TextbookMeta, 'id' | 'title' | 'fileName' | 'fileSizeBytes'>,
    candidate: RelinkCandidateFile,
    strategy: BatchRelinkMatch['strategy']
  ) => {
    matches.push({
      bookId: book.id,
      bookTitle: book.title,
      candidate,
      strategy,
    });
    remainingBooks.delete(book.id);
    usedCandidateIds.add(candidate.id);
  };

  // Pass 1: Exact normalized filename AND exact file size
  for (const book of Array.from(remainingBooks.values())) {
    const targetNorm = normalizePdfFileName(book.fileName);
    if (!targetNorm || book.fileSizeBytes <= 0) continue;
    const hit = candidates.find(
      (c) =>
        !usedCandidateIds.has(c.id) &&
        normalizePdfFileName(c.fileName) === targetNorm &&
        c.fileSizeBytes === book.fileSizeBytes
    );
    if (hit) claim(book, hit, 'exact_name_and_size');
  }

  // Pass 2: Exact normalized filename (even if annotations slightly changed fileSizeBytes)
  for (const book of Array.from(remainingBooks.values())) {
    const targetNorm = normalizePdfFileName(book.fileName);
    if (!targetNorm) continue;
    const hits = candidates.filter(
      (c) => !usedCandidateIds.has(c.id) && normalizePdfFileName(c.fileName) === targetNorm
    );
    if (hits.length === 1) {
      claim(book, hits[0], 'normalized_name');
    } else if (hits.length > 1) {
      // Pick closest byte size when duplicate filenames exist in nested subfolders
      hits.sort(
        (a, b) =>
          Math.abs(a.fileSizeBytes - book.fileSizeBytes) -
          Math.abs(b.fileSizeBytes - book.fileSizeBytes)
      );
      claim(book, hits[0], 'normalized_name');
    }
  }

  // Pass 3: Unique exact file size (recovers textbooks that were renamed on disk)
  for (const book of Array.from(remainingBooks.values())) {
    if (book.fileSizeBytes <= 1024) continue;
    const sizeHits = candidates.filter(
      (c) => !usedCandidateIds.has(c.id) && c.fileSizeBytes === book.fileSizeBytes
    );
    if (sizeHits.length === 1) {
      claim(book, sizeHits[0], 'exact_size_unique');
    }
  }

  // Pass 4: Strong token overlap between book title/fileName and candidate fileName
  for (const book of Array.from(remainingBooks.values())) {
    const bookTokens = new Set([
      ...tokenizeClinicalName(book.title),
      ...tokenizeClinicalName(book.fileName),
    ]);
    if (bookTokens.size < 2) continue;

    let bestCandidate: RelinkCandidateFile | null = null;
    let bestScore = 0;

    for (const c of candidates) {
      if (usedCandidateIds.has(c.id)) continue;
      const candTokens = tokenizeClinicalName(c.fileName);
      if (candTokens.size < 2) continue;
      const score = computeTokenContainment(bookTokens, candTokens);
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = c;
      }
    }

    if (bestCandidate && bestScore >= 0.72) {
      claim(book, bestCandidate, 'title_similarity');
    }
  }

  const unmatchedBooks = Array.from(remainingBooks.values()).map((b) => ({
    id: b.id,
    title: b.title,
    fileName: b.fileName,
  }));

  return { matches, unmatchedBooks };
}
