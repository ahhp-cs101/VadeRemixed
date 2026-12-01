export type ActiveTab = 'today' | 'library' | 'notebook' | 'review';

export type DisplayTheme = 'light' | 'dark' | 'eink' | 'eink-dark';

export type ReaderPaperMode = 'paper' | 'night' | 'eink' | 'eink-dark';

export type ReaderScrollMode = 'horizontal' | 'vertical';

export interface JobAlertItem {
  id: string;
  title: string;
  severity: 'error' | 'warning';
  summary: string;
  details: string[];
  retryLabel?: string;
  onRetry?: () => void;
}

export type LengthPreference = 'any' | 'short' | 'standard' | 'deep';

export type ReadingGranularity = 'passage' | 'subsection' | 'topic';

export type ConfidenceLevel = 'shaky' | 'solid' | 'mastered';

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export type HighlightColor = 'amber' | 'sage' | 'slate' | 'rose' | 'violet' | 'peach';

export type DetectionMethod =
  | 'outline'
  | 'typography'
  | 'scanned_fallback'
  | 'deep_scan'
  | 'ai_detected';

export interface AiGroundingSource {
  title: string;
  uri: string;
}

export interface TopicSubSection {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  yFraction: number;
  estimatedMinutes: number;
}

export interface FocusedPassage {
  id: string;
  heading: string;
  excerpt: string;
  pearls: string[];
  focusQuestion?: string;
  pageNumber: number;
  yFraction: number;
  score: number;
  clinicalTerms: string[];
  wordCount: number;
}

export interface MedicalReferenceContext {
  summary?: string;
  matchedConcepts: string[];
  sources: AiGroundingSource[];
  fetchedAt: number;
  queryUsed?: string;
}

export interface BookBibliographicInfo {
  overview: string;
  edition?: string;
  editionContext?: string;
  clinicalScope: string;
  authors?: string[];
  publisher?: string;
  publishYear?: number;
  isbn?: string;
  userEdited?: boolean;
  suggestedRotationTags: string[];
  sources: AiGroundingSource[];
  fetchedAt: number;
}

export interface EmbeddedPdfMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
  detectedIsbn?: string;
  detectedYear?: number;
  titleLooksSuspicious?: boolean;
  cleanedFileName: string;
}

export interface TextbookAiProfile {
  overview: string;
  editionContext?: string;
  clinicalScope: string;
  suggestedRotationTags: string[];
  sources: AiGroundingSource[];
  fetchedAt: number;
}

export interface TopicAiBrief {
  summary: string;
  clinicalPearls: string[];
  focusQuestion?: string;
  sources: AiGroundingSource[];
  fetchedAt: number;
}

export type BookArchetype =
  | 'encyclopedic_reference'
  | 'disease_textbook'
  | 'procedure_manual'
  | 'case_qa'
  | 'drug_monograph'
  | 'pocket_handbook'
  | 'error_pearls'
  | 'crisis_manual';

export interface BookStructuralProfile {
  archetype: BookArchetype;
  source: 'auto' | 'manual';
  confidence: 'high' | 'medium' | 'low';
  /** Concise plain-language detection signals (e.g., "Short 1–3p entries", "High bullet density") */
  signals: string[];
  /** Estimated median words per content page (used to normalize mega-PDFs & EPUB conversions) */
  medianWordsPerPage?: number;
  /** Cached median active topic page span (used for per-book relative length presets) */
  medianTopicPages?: number;
  detectedAt: number;
}

export type QuarantineReason =
  | 'front_matter_title'
  | 'front_matter_toc'
  | 'front_matter_low_prose'
  | 'back_matter_references'
  | 'back_matter_index'
  | 'back_matter_title'
  | 'divider_or_wrapper'
  | 'user_excluded';

export interface RotationFocusState {
  activeTag: string | null;
  examName?: string;
  examDateIso?: string; // YYYY-MM-DD
}

export type AutoBackupFrequency = 'session' | 'daily' | 'weekly';

export interface AutoBackupSettings {
  enabled: boolean;
  frequency: AutoBackupFrequency;
  folderUri?: string;
  folderName?: string;
  lastAutoBackupAt?: number;
  lastAutoBackupError?: string;
  lastAutoBackupErrorAt?: number;
}

export interface TopicSection {
  id: string;
  bookId: string;
  title: string;
  chapterTitle?: string;
  /** Full ancestor chapter hierarchy from the PDF outline so generic headings keep context. */
  contextBreadcrumb?: string[];
  startPage: number; // 1-based PDF page index
  endPage: number;   // 1-based inclusive
  pageCount: number;
  depth: number;
  excluded: boolean;
  quarantineReason?: QuarantineReason;
  status: 'unread' | 'completed';
  confidence?: ConfidenceLevel;
  lastReadAt?: number;
  nextDueAt?: number;
  readCount: number;
  rotationTags?: string[];
  /** Locally extracted opening prose from the PDF page (offline fallback). */
  localExcerpt?: string;
  /** Locally discovered internal subsections within a chapter/topic (cached offline). */
  subSections?: TopicSubSection[];
  /** Locally scored high-yield clinical passages with exact pageNumber and yFraction (cached offline). */
  passages?: FocusedPassage[];
  /** Cached free public medical reference context (NLM Clinical Tables + Wikipedia REST). */
  medicalContext?: MedicalReferenceContext;
  /** Deterministic on-device clinical information density score (0..100). */
  clinicalDensityScore?: number;
  /** Plain-language rationale from on-device Aimed Pick. */
  aimedPickReason?: string;
  /** Legacy cached clinical brief preserved for backwards compatibility with older backups. */
  aiBrief?: TopicAiBrief;
  /** Legacy cached priority score preserved for backwards compatibility. */
  aiPriorityScore?: number;
  /** Legacy cached pick reason preserved for backwards compatibility. */
  aiPickReason?: string;
}

export type BookBookmarkCategory = 'dosing' | 'crisis' | 'table' | 'general';

export interface BookBookmark {
  id: string;
  pageNumber: number;
  label: string;
  category: BookBookmarkCategory;
  createdAt: number;
}

export interface TextbookMeta {
  id: string;
  title: string;
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
  addedAt: number;
  lastOpenedAt?: number;
  lastViewedPage?: number;
  isStarterBook?: boolean;
  detectionMethod: DetectionMethod;
  coreStartPage: number;
  coreEndPage: number;
  topics: TopicSection[];
  unsavedAnnotationCount: number;
  lastPdfSavedAt?: number;
  visitedPages?: number[];
  /** Quick Bookmarks & Pinned Clinical Protocols (e.g. dosing tables, crisis checklists) */
  bookmarks?: BookBookmark[];
  /** Count of pages persisted in the offline IndexedDB full-book text search index */
  indexedPageCount?: number;
  nativeSafUri?: string;
  nativeSafWritable?: boolean;
  rotationTags?: string[];
  /** Persistently cached bibliographic info (Open Library + local metadata analysis). */
  bookInfo?: BookBibliographicInfo;
  /** Detected or manually overridden structural archetype driving chunking, extraction & recall. */
  structuralProfile?: BookStructuralProfile;
  /** Legacy cached textbook profile preserved for backwards compatibility with older backups. */
  aiProfile?: TextbookAiProfile;
}

/**
 * Coordinates stored in unscaled PDF user-space points (origin bottom-left),
 * so highlights, underlines, and freehand ink align accurately at any zoom/DPI
 * and serialize directly to ISO 32000 PDF /Highlight, /Underline, and /Ink dictionaries.
 */
export interface PdfRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PdfInkPoint {
  x: number; // PDF user-space X (points, origin bottom-left)
  y: number; // PDF user-space Y (points, origin bottom-left)
  p?: number; // Optional stylus pressure (0..1)
}

export interface ImageOcclusionMask {
  id: string;
  x: number; // Normalized 0..1 from image left
  y: number; // Normalized 0..1 from image top
  width: number; // Normalized 0..1
  height: number; // Normalized 0..1
  label?: string;
}

export interface PdfAnnotation {
  id: string;
  bookId: string;
  pageNumber: number; // 1-based
  kind: 'highlight' | 'underline' | 'ink' | 'note';
  color: HighlightColor;
  rects: PdfRect[];
  strokes?: PdfInkPoint[][];
  strokeWidth?: number; // PDF user-space points (default 2.0)
  selectedText?: string;
  noteText?: string;
  createdAt: number;
  updatedAt?: number;
  syncedToPdf: boolean;
  source: 'vade' | 'imported_pdf';
}

export interface StudyCard {
  id: string;
  bookId: string;
  bookTitle: string;
  topicId: string;
  topicTitle: string;
  pageNumber: number;
  front: string;
  back: string;
  /** Optimized binary WebP image ID stored in the dedicated IndexedDB `card_images` store. */
  imageBlobId?: string;
  /** Legacy Base64 PNG data URL kept optional for backwards compatibility with older cards. */
  imageDataUrl?: string;
  /** Interactive image occlusion masks (normalized 0..1) placed over labels/steps on the diagram. */
  occlusionMasks?: ImageOcclusionMask[];
  /** When created in "1 Card per Mask" mode, highlights which specific mask is the primary target. */
  activeOcclusionMaskId?: string;
  createdAt: number;
  // FSRS-inspired lightweight spaced repetition fields
  stabilityDays: number;
  difficulty: number; // 1..10
  reps: number;
  lapses: number;
  dueAt: number;
  lastReviewedAt?: number;
}

export interface ReadingSessionLog {
  id: string;
  bookId: string;
  bookTitle: string;
  topicId: string;
  topicTitle: string;
  pageRange: string;
  completedAt: number;
  confidence: ConfidenceLevel;
  cardsCaptured: number;
}

export interface RawOutlineNode {
  title: string;
  pageNumber: number; // 1-based resolved PDF page
  children: RawOutlineNode[];
}

export interface PageTextSample {
  pageNumber: number; // 1-based
  text: string;
  wordCount: number;
}

export interface HeadingCandidate {
  title: string;
  pageNumber: number;
  fontSizeRatio: number;
}
