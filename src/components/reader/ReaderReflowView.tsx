import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  AlignJustify,
  BookOpen,
  Copy,
  Eye,
  Layers,
  Library,
  Loader2,
  Minus,
  Plus,
  Square,
  StickyNote,
  Type,
  Underline as UnderlineIcon,
  Volume2,
  X,
  ZoomIn,
} from 'lucide-react';
import type {
  HighlightColor,
  PdfAnnotation,
  PdfRect,
  ReaderPaperMode,
  TopicSection,
} from '../../types/vade';
import { buildTopicBreakIndex } from '../../lib/topicBreaks';
import { findTopicForPage } from '../../lib/topicEngine';
import {
  extractTextForPositionedRects,
  matchSelectedTextToPdfRects,
  segmentRunsWithAnnotations,
  type PositionedPageInput,
  type ReflowBlock,
  type ReflowInlineSpan,
} from '../../lib/pdfReflowEngine';
import { extractPdfPageReflowContent } from '../../lib/pdfReaderEngine';
import { isNativeAndroid } from '../../lib/nativeSafBridge';
import { copyTextWithFallback } from '../../lib/clipboard';
import { getEinkHighlightStyle } from '../../lib/displayTheme';
import { computeGrabOffsetY } from '../../lib/pdfWordSelection';
import {
  computeReflowHandleAnchors,
  findWordBoundsAtOffset,
  mergeReflowClientRects,
  normalizeReflowSelectedText,
  REFLOW_CARET_PROBE_OFFSETS,
  type ReflowHighlightRect,
  type ReflowSelectionHandleAnchors,
} from '../../lib/reflowWordSelection';
import { HIGHLIGHT_STYLES, type ReaderTool } from './highlightPalette';
import {
  ReaderMediaLightbox,
  type ActiveReflowLightboxMedia,
} from './ReaderMediaLightbox';
import { ReaderTopicDivider } from './ReaderTopicDivider';
import {
  computeBionicSplit,
  resolveReadableWordRange,
  splitTextIntoWordTokens,
  type BionicReadingConfig,
  type WordPacerConfig,
} from '../../lib/bionicReading';
import type { PacerCursorStore } from '../../lib/pacerCursorStore';

const EMPTY_REFLOW_TOPICS: TopicSection[] = [];
const EMPTY_REFLOW_PAGE_ANNOTS: PdfAnnotation[] = [];
const EMPTY_REFLOW_WORDS: ReadonlyArray<{ text: string }> = [];

export interface ReflowCreateAnnotationInput {
  pageNumber: number;
  kind: 'highlight' | 'underline';
  color: HighlightColor;
  selectedText: string;
  rects: PdfRect[];
  openNoteEditor?: boolean;
}

interface ReaderReflowViewProps {
  pdfDoc: PDFDocumentProxy;
  bookId: string;
  bookTitle?: string;
  totalPages: number;
  currentPage: number;
  paperMode: ReaderPaperMode;
  topics?: TopicSection[];
  annotations: PdfAnnotation[];
  tool: ReaderTool;
  highlightColor: HighlightColor;
  bionicReading?: BionicReadingConfig;
  wordPacer?: WordPacerConfig;
  pacerActivePage?: number | null;
  pacerActiveWordIndex?: number | null;
  pacerFocusNonce?: number;
  pacerCursorStore?: PacerCursorStore;
  chromeVisible?: boolean;
  onSelectHighlightColor: (color: HighlightColor) => void;
  onVisiblePageChange: (pageNumber: number) => void;
  onToggleChrome: () => void;
  onOpenPageInLayout?: (pageNumber: number) => void;
  onCreateAnnotationFromReflow?: (input: ReflowCreateAnnotationInput) => void;
  onSelectAnnotation?: (ann: PdfAnnotation, options?: { autoEditNote?: boolean }) => void;
  onCreateCardFromText?: (pageNumber: number, selectedText: string) => void;
  onCompareAcrossBooks?: (selectedText: string) => void;
  onListenSelection?: (selectedText: string, pageNumber: number) => void;
  isSpeakingSelection?: boolean;
  onCopyPassage?: (text: string) => void;
  onSelectionActiveChange?: (active: boolean) => void;
  onTypographyChange?: (metrics: { fontSize: number; lineHeight: number }) => void;
  onPacerPageWordsChange?: (pageNumber: number, words: ReadonlyArray<{ text: string }>) => void;
  onPacerSelectWord?: (pageNumber: number, wordIndex: number) => void;
}

interface ReflowPageEntry {
  pageNumber: number;
  blocks: ReflowBlock[];
  hasScannedFallback: boolean;
  positioned?: PositionedPageInput;
  embeddedAnnotations?: PdfAnnotation[];
  loading?: boolean;
  error?: string;
}

type ReflowFontFamily = 'serif' | 'sans';
type ReflowLineSpacing = 'compact' | 'normal' | 'airy';

interface ReflowWordAnchor {
  node: Node;
  startOffset: number;
  endOffset: number;
  pageNumber: number;
  contextText?: string;
}

interface CustomReflowSelection {
  anchor: ReflowWordAnchor;
  focus: ReflowWordAnchor;
  pageNumber: number;
  text: string;
  contextText?: string;
  rects: ReflowHighlightRect[];
  handles: ReflowSelectionHandleAnchors;
  kind: 'highlight' | 'underline';
}

const REFLOW_FONT_SIZE_KEY = 'vade_reflow_font_size';
const REFLOW_FONT_FAMILY_KEY = 'vade_reflow_font_family';
const REFLOW_LINE_SPACING_KEY = 'vade_reflow_line_spacing';
const MAX_CACHED_REFLOW_PAGES = 28;
const REFLOW_LONG_PRESS_MS = 320;
const REFLOW_LONG_PRESS_MOVE_SLOP_PX = 10;
const REFLOW_DOUBLE_TAP_MS = 320;
const REFLOW_DOUBLE_TAP_RADIUS_PX = 44;

function getInlineAnnotationStyle(
  kind: PdfAnnotation['kind'],
  color: HighlightColor,
  paperMode: ReaderPaperMode
): React.CSSProperties {
  const spec = HIGHLIGHT_STYLES[color] ?? HIGHLIGHT_STYLES.amber;
  if (kind === 'underline') {
    const stroke =
      paperMode === 'eink-dark'
        ? '#FFFFFF'
        : paperMode === 'eink'
        ? '#000000'
        : paperMode === 'night'
        ? spec.nightStroke
        : spec.daylightStroke;
    return {
      backgroundColor: 'transparent',
      color: 'inherit',
      textDecorationLine: 'underline',
      textDecorationStyle: 'solid',
      textDecorationColor: stroke,
      textDecorationThickness: '2px',
      textUnderlineOffset: '3px',
      textDecorationSkipInk: 'auto',
    };
  }

  if (paperMode === 'eink-dark') {
    return {
      backgroundColor: '#262626',
      color: '#FFFFFF',
      borderBottom: '1.5px solid #FFFFFF',
      borderRadius: '2px',
      padding: '0 1px',
    };
  }
  if (paperMode === 'eink') {
    return {
      backgroundColor: '#E5E5E5',
      color: '#000000',
      borderBottom: '1.5px solid #000000',
      borderRadius: '2px',
      padding: '0 1px',
    };
  }
  if (paperMode === 'night') {
    return {
      backgroundColor: `${spec.nightFill}BF`,
      color: '#F4F7FA',
      borderRadius: '3px',
      padding: '0 1.5px',
    };
  }
  return {
    backgroundColor: `${spec.daylightFill}8C`,
    color: '#1A1F24',
    borderRadius: '3px',
    padding: '0 1.5px',
  };
}

interface ReflowPageWordTracker {
  pageNumber: number;
  words: Array<{ text: string }>;
}

function renderStyledLeaf(
  text: string,
  bold: boolean | undefined,
  italic: boolean | undefined,
  bionicReading: BionicReadingConfig | undefined,
  pacerEnabled: boolean,
  wordTracker: ReflowPageWordTracker | undefined
): React.ReactNode {
  const bionicEnabled = Boolean(bionicReading?.enabled);
  if (!bionicEnabled && !pacerEnabled) {
    if (bold && italic) return <strong className="font-semibold italic">{text}</strong>;
    if (bold) return <strong className="font-semibold">{text}</strong>;
    if (italic) return <em className="italic">{text}</em>;
    return text;
  }

  const tokens = splitTextIntoWordTokens(text);
  const strength = bionicReading?.strength ?? 'balanced';

  return tokens.map((tok, idx) => {
    if (tok.isSpace) {
      return <React.Fragment key={idx}>{tok.text}</React.Fragment>;
    }

    let wordIdx: number | undefined;
    if (pacerEnabled && wordTracker) {
      wordIdx = wordTracker.words.length;
      wordTracker.words.push({ text: tok.text });
    }

    let inner: React.ReactNode = tok.text;
    if (bionicEnabled && tok.isReadable) {
      const split = computeBionicSplit(tok.text, strength);
      if (split.isReadable && split.segments.length > 0) {
        inner = (
          <>
            {split.leading}
            {split.segments.map((seg, segIdx) => (
              <React.Fragment key={segIdx}>
                {seg.prefix && (
                  <strong className={bold ? 'font-extrabold' : 'font-bold'}>
                    {seg.prefix}
                  </strong>
                )}
                {seg.suffix && (
                  <span
                    className={`vade-bionic-suffix ${
                      bold ? 'font-normal' : ''
                    }`}
                  >
                    {seg.suffix}
                  </span>
                )}
                {seg.sep}
              </React.Fragment>
            ))}
            {split.trailing}
          </>
        );
      }
    } else if (bold) {
      inner = <strong className="font-semibold">{tok.text}</strong>;
    }

    return (
      <span
        key={idx}
        data-reflow-word="true"
        data-pacer-page={pacerEnabled && wordTracker ? wordTracker.pageNumber : undefined}
        data-pacer-word-idx={wordIdx}
        className={`${pacerEnabled ? 'vade-pacer-word cursor-pointer' : ''} ${
          italic ? 'italic' : ''
        }`.trim()}
      >
        {inner}
      </span>
    );
  });
}

function renderAnnotatedRuns(
  runs: ReflowInlineSpan[] | undefined,
  fallbackText: string,
  pageAnnotations: PdfAnnotation[],
  paperMode: ReaderPaperMode,
  onInspectAnnotation?: (ann: PdfAnnotation) => void,
  bionicReading?: BionicReadingConfig,
  pacerEnabled = false,
  wordTracker?: ReflowPageWordTracker
): React.ReactNode {
  const effectiveRuns: ReflowInlineSpan[] =
    runs && runs.length > 0 ? runs : [{ text: fallbackText }];
  const segments = segmentRunsWithAnnotations(effectiveRuns, pageAnnotations);
  const annotById = new Map(pageAnnotations.map((a) => [a.id, a]));

  return segments.map((seg, idx) => {
    const content = renderStyledLeaf(
      seg.text,
      seg.bold,
      seg.italic,
      bionicReading,
      pacerEnabled,
      wordTracker
    );
    if (!seg.annotation) {
      return <React.Fragment key={idx}>{content}</React.Fragment>;
    }
    const fullAnn = annotById.get(seg.annotation.id);
    const isUnderline = seg.annotation.kind === 'underline';
    const markStyle = getInlineAnnotationStyle(
      seg.annotation.kind,
      seg.annotation.color,
      paperMode
    );
    const labelPreview = (seg.annotation.selectedText ?? seg.text).slice(0, 60);

    const handleActivate = (e: React.MouseEvent | React.KeyboardEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
        return;
      }
      e.stopPropagation();
      if (fullAnn && onInspectAnnotation) {
        onInspectAnnotation(fullAnn);
      }
    };

    const commonProps = {
      role: 'button' as const,
      tabIndex: 0,
      'data-testid': 'reflow-annotation-mark',
      'data-annotation-id': seg.annotation.id,
      'data-annotation-kind': seg.annotation.kind,
      'data-annotation-color': seg.annotation.color,
      'aria-label': `Inspect ${seg.annotation.kind}: ${labelPreview}`,
      style: markStyle,
      className:
        'cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current',
      onClick: handleActivate,
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleActivate(e);
        }
      },
    };

    if (isUnderline) {
      return (
        <span key={idx} {...commonProps}>
          {content}
          {seg.showNoteIcon && (
            <StickyNote
              data-testid="reflow-annotation-note-icon"
              className="inline-block w-3 h-3 ml-1 -mt-0.5 align-baseline opacity-80"
              aria-hidden="true"
            />
          )}
        </span>
      );
    }

    return (
      <mark key={idx} {...commonProps}>
        {content}
        {seg.showNoteIcon && (
          <StickyNote
            data-testid="reflow-annotation-note-icon"
            className="inline-block w-3 h-3 ml-1 -mt-0.5 align-baseline opacity-80"
            aria-hidden="true"
          />
        )}
      </mark>
    );
  });
}

interface ReflowPageSectionProps {
  pageNumber: number;
  totalPages: number;
  entry: ReflowPageEntry | undefined;
  rawVadeAnnots: PdfAnnotation[];
  openingTopic: TopicSection | undefined;
  paperMode: ReaderPaperMode;
  mutedClass: string;
  isEinkLight: boolean;
  isEinkDark: boolean;
  isNight: boolean;
  bionicReading?: BionicReadingConfig;
  pacerEnabled: boolean;
  onSelectAnnotation?: (ann: PdfAnnotation, options?: { autoEditNote?: boolean }) => void;
  onOpenLightbox: (media: ActiveReflowLightboxMedia) => void;
  onRegisterNode: (pageNumber: number, el: HTMLElement | null) => void;
  onPageWordsComputed: (
    pageNumber: number,
    words: ReadonlyArray<{ text: string }>,
    isLoaded: boolean
  ) => void;
}

const ReflowPageSection: React.FC<ReflowPageSectionProps> = React.memo(
  ({
    pageNumber: p,
    totalPages,
    entry,
    rawVadeAnnots,
    openingTopic,
    paperMode,
    mutedClass,
    isEinkLight,
    isEinkDark,
    isNight,
    bionicReading,
    pacerEnabled,
    onSelectAnnotation,
    onOpenLightbox,
    onRegisterNode,
    onPageWordsComputed,
  }) => {
    const renderedContent = useMemo(() => {
      if (!entry || entry.error || entry.blocks.length === 0) {
        return { nodes: null, words: EMPTY_REFLOW_WORDS };
      }

      const hydratedVadeAnnots = entry.positioned
        ? rawVadeAnnots.map((ann) => {
            if (ann.selectedText?.trim() || ann.rects.length === 0) return ann;
            const text = extractTextForPositionedRects(entry.positioned!, ann.rects);
            return text ? { ...ann, selectedText: text } : ann;
          })
        : rawVadeAnnots;
      const pageAnnotations: PdfAnnotation[] = [
        ...(entry.embeddedAnnotations ?? []),
        ...hydratedVadeAnnots,
      ];
      const wordTracker: ReflowPageWordTracker | undefined = pacerEnabled
        ? { pageNumber: p, words: [] }
        : undefined;

      const nodes = entry.blocks.map((block) => {
        if (block.kind === 'heading') {
          const cls =
            block.headingLevel === 1
              ? 'text-[1.45em] font-semibold leading-snug pt-3 pb-1 tracking-tight break-words'
              : block.headingLevel === 2
              ? 'text-[1.22em] font-semibold leading-snug pt-2.5 break-words'
              : 'text-[1.06em] font-semibold leading-snug pt-1.5 break-words';
          return (
            <h3 key={block.id} data-reflow-block-text={block.text} className={cls}>
              {renderAnnotatedRuns(
                block.runs,
                block.text,
                pageAnnotations,
                paperMode,
                onSelectAnnotation,
                bionicReading,
                pacerEnabled,
                wordTracker
              )}
            </h3>
          );
        }

        if (block.kind === 'list-item') {
          return (
            <div key={block.id} data-reflow-block-text={block.text} className="pl-4 break-words">
              {renderAnnotatedRuns(
                block.runs,
                block.text,
                pageAnnotations,
                paperMode,
                onSelectAnnotation,
                bionicReading,
                pacerEnabled,
                wordTracker
              )}
            </div>
          );
        }

        if (block.kind === 'callout') {
          return (
            <aside
              key={block.id}
              data-reflow-block-text={block.text}
              className={`rounded-xl border p-3.5 text-[0.94em] break-words ${
                isEinkDark
                  ? 'border-white bg-black'
                  : isEinkLight
                  ? 'border-black bg-white'
                  : isNight
                  ? 'border-[#334150] bg-[#182029]'
                  : 'border-[#1E4D45]/25 bg-[#1E4D45]/[0.05]'
              }`}
            >
              {renderAnnotatedRuns(
                block.runs,
                block.text,
                pageAnnotations,
                paperMode,
                onSelectAnnotation,
                bionicReading,
                pacerEnabled,
                wordTracker
              )}
            </aside>
          );
        }

        if ((block.kind === 'figure' || block.kind === 'table') && block.figure) {
          const fig = block.figure;
          const isTable = block.kind === 'table';
          const visualLabel =
            fig.caption || (isTable ? `Table · Page ${p}` : `Figure · Page ${p}`);

          return (
            <figure
              key={block.id}
              data-testid={`reflow-visual-${block.id}`}
              data-visual-kind={block.kind}
              className={`my-4 rounded-xl border overflow-hidden transition-colors ${
                isEinkDark
                  ? 'border-white bg-black'
                  : isEinkLight
                  ? 'border-black bg-white'
                  : isNight
                  ? 'border-[#2B3540] bg-[#171D24] hover:border-[#4DA897]/60'
                  : 'border-slate-200 bg-white hover:border-[#1E4D45]/45'
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLightbox({
                    mode: 'crop',
                    pageNumber: p,
                    totalPages,
                    kind: isTable ? 'table' : 'figure',
                    title: visualLabel,
                    caption: fig.caption,
                    previewUrl: fig.dataUrl,
                    pdfRect: fig.pdfRect,
                  });
                }}
                aria-label={`Inspect ${visualLabel} in zoomable lightbox`}
                className="group block w-full text-left p-2.5 sm:p-3 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#1E4D45]"
              >
                <img
                  src={fig.dataUrl}
                  alt={visualLabel}
                  referrerPolicy="no-referrer"
                  loading="lazy"
                  className={`mx-auto max-w-full h-auto rounded-lg block ${
                    isEinkDark
                      ? 'vade-pdf-eink-dark-paper'
                      : isEinkLight
                      ? 'vade-pdf-eink-paper'
                      : isNight
                      ? 'vade-pdf-night-paper'
                      : ''
                  }`}
                />
                <figcaption
                  className={`mt-2.5 pt-2 border-t flex items-center justify-between gap-3 text-xs ${
                    isEinkDark
                      ? 'border-white/30 text-white'
                      : isEinkLight
                      ? 'border-black/20 text-black'
                      : isNight
                      ? 'border-[#252E38] text-slate-300'
                      : 'border-slate-100 text-slate-600'
                  }`}
                >
                  <span className="min-w-0 flex-1 break-words leading-snug">{visualLabel}</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium opacity-75 group-hover:opacity-100 whitespace-nowrap shrink-0">
                    <ZoomIn className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Zoom</span>
                  </span>
                </figcaption>
              </button>
            </figure>
          );
        }

        return (
          <p
            key={block.id}
            data-reflow-block-text={block.text}
            className="break-words hyphens-auto"
          >
            {renderAnnotatedRuns(
              block.runs,
              block.text,
              pageAnnotations,
              paperMode,
              onSelectAnnotation,
              bionicReading,
              pacerEnabled,
              wordTracker
            )}
          </p>
        );
      });

      return { nodes, words: wordTracker?.words ?? EMPTY_REFLOW_WORDS };
    }, [
      entry,
      rawVadeAnnots,
      paperMode,
      bionicReading,
      pacerEnabled,
      p,
      totalPages,
      isEinkDark,
      isEinkLight,
      isNight,
      onSelectAnnotation,
      onOpenLightbox,
    ]);

    useEffect(() => {
      onPageWordsComputed(p, renderedContent.words, Boolean(entry && !entry.loading));
    }, [p, renderedContent.words, entry, onPageWordsComputed]);

    return (
      <section
        ref={(el) => onRegisterNode(p, el)}
        data-reflow-page={p}
        data-testid={`reflow-page-${p}`}
        className="space-y-4 min-w-0"
      >
        {openingTopic && (
          <ReaderTopicDivider
            topic={openingTopic}
            paperMode={paperMode}
            variant="reflow"
            pageNumber={p}
          />
        )}
        {/* Subtle EPUB page folio divider + per-page Peek Original Page trigger */}
        <div
          data-reflow-folio="true"
          className={`flex items-center justify-between gap-3 pt-2.5 border-t ${mutedClass}`}
        >
          <div className="flex items-center gap-2 min-w-0 text-[11px] font-mono-num tracking-wide">
            <span className="whitespace-nowrap">
              Page {p} of {totalPages}
            </span>
            {entry?.hasScannedFallback && (
              <span className="truncate opacity-80">· Scanned page</span>
            )}
          </div>
          <button
            type="button"
            data-testid={`reflow-peek-page-${p}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenLightbox({
                mode: 'full-page',
                pageNumber: p,
                totalPages,
                kind: 'page',
                title: `Original Page ${p}`,
              });
            }}
            aria-label={`Peek original PDF page ${p}`}
            className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E4D45] ${
              isEinkDark
                ? 'border-white text-white hover:bg-white hover:text-black'
                : isEinkLight
                ? 'border-black text-black hover:bg-black hover:text-white'
                : isNight
                ? 'border-[#2B3540] text-slate-300 hover:bg-[#1A212A] hover:text-white'
                : 'border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Peek Page</span>
          </button>
        </div>

        {!entry ? (
          <div className="flex items-center gap-2 py-8 text-xs opacity-70">
            <Loader2 className="w-4 h-4 animate-spin" />
            Extracting text, tables &amp; figures for page {p}…
          </div>
        ) : entry.error ? (
          <div className="rounded-xl border border-current/25 p-4 text-xs opacity-80 break-words">
            Could not reflow page {p}: {entry.error}
          </div>
        ) : entry.blocks.length === 0 ? (
          <p className="text-xs italic opacity-65 py-4">
            No selectable text or figures detected on page {p}. Use Peek Page or switch back to Page View to inspect layout.
          </p>
        ) : (
          <div className="space-y-3.5 min-w-0">{renderedContent.nodes}</div>
        )}
      </section>
    );
  }
);

ReflowPageSection.displayName = 'ReflowPageSection';

/**
 * Responsive single-column EPUB-like Reading Mode (Text Reflow).
 * Dynamically extracts semantic paragraphs, headings, lists, callouts, and cropped
 * inline figures/tables from the active PDF window with full two-way annotation sync.
 */
export const ReaderReflowView: React.FC<ReaderReflowViewProps> = React.memo(({
  pdfDoc,
  bookId,
  bookTitle,
  totalPages,
  currentPage,
  paperMode,
  topics = EMPTY_REFLOW_TOPICS,
  annotations,
  tool,
  highlightColor,
  bionicReading,
  wordPacer,
  pacerActivePage = null,
  pacerActiveWordIndex = null,
  pacerFocusNonce = 0,
  pacerCursorStore,
  chromeVisible = true,
  onSelectHighlightColor,
  onVisiblePageChange,
  onToggleChrome,
  onOpenPageInLayout,
  onCreateAnnotationFromReflow,
  onSelectAnnotation,
  onCreateCardFromText,
  onCompareAcrossBooks,
  onListenSelection,
  isSpeakingSelection = false,
  onCopyPassage,
  onSelectionActiveChange,
  onTypographyChange,
  onPacerPageWordsChange,
  onPacerSelectWord,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const pageNodeRefs = useRef<Map<number, HTMLElement>>(new Map());
  const cacheRef = useRef<Map<number, ReflowPageEntry>>(new Map());
  const peekCacheRef = useRef<Map<number, string>>(new Map());
  const inflightRef = useRef<Set<number>>(new Set());
  const activeDocRef = useRef<PDFDocumentProxy>(pdfDoc);
  const lastProgrammaticPageRef = useRef<number>(currentPage);
  const selfReportedPagesRef = useRef<Set<number>>(new Set());
  const pendingScrollPageRef = useRef<number | null>(currentPage);
  const ignoreObserverUntilRef = useRef<number>(Date.now() + 450);
  const visibleRatiosRef = useRef<Map<number, number>>(new Map());
  const touchSelectionTimerRef = useRef<number | null>(null);
  const selectionChangeTimerRef = useRef<number | null>(null);
  const pageWordsMapRef = useRef<Map<number, ReadonlyArray<{ text: string }>>>(new Map());
  const lastReportedPageWordsRef = useRef<Map<number, string>>(new Map());
  const activeGlowNodesRef = useRef<HTMLElement[]>([]);
  const pacerActiveWordIndexRef = useRef<number | null>(pacerActiveWordIndex);
  pacerActiveWordIndexRef.current = pacerActiveWordIndex;

  // Native Android disables Chromium DOM selection in Reflow Mode to prevent dual-menu ActionMode conflicts
  const nativeAndroid = useMemo(() => isNativeAndroid(), []);

  // Custom word-snap selection state (teardrop handles + SVG highlight quads + 1-swipe Highlight/Underline)
  const [customSelection, setCustomSelection] = useState<CustomReflowSelection | null>(null);
  const customSelectionRef = useRef<CustomReflowSelection | null>(null);
  customSelectionRef.current = customSelection;
  const [isCustomDragging, setIsCustomDragging] = useState(false);
  const isCustomDraggingRef = useRef(false);
  const [activeReflowHandle, setActiveReflowHandle] = useState<'start' | 'end' | null>(null);
  const dragSessionCleanupRef = useRef<(() => void) | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
  } | null>(null);
  const lastTapRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const suppressNextClickUntilRef = useRef<number>(0);

  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem(REFLOW_FONT_SIZE_KEY));
      return Number.isFinite(n) && n >= 14 && n <= 26 ? n : 17;
    } catch {
      return 17;
    }
  });
  const [fontFamily, setFontFamily] = useState<ReflowFontFamily>(() => {
    try {
      return localStorage.getItem(REFLOW_FONT_FAMILY_KEY) === 'sans' ? 'sans' : 'serif';
    } catch {
      return 'serif';
    }
  });
  const [lineSpacing, setLineSpacing] = useState<ReflowLineSpacing>(() => {
    try {
      const v = localStorage.getItem(REFLOW_LINE_SPACING_KEY);
      return v === 'compact' || v === 'airy' ? v : 'normal';
    } catch {
      return 'normal';
    }
  });

  // Dynamic continuous window of pages rendered in the DOM (starts at currentPage to preserve exact reading position)
  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(() => ({
    start: Math.max(1, currentPage),
    end: Math.min(totalPages, currentPage + 3),
  }));
  const [cacheVersion, setCacheVersion] = useState(0);
  const [selectionPrompt, setSelectionPrompt] = useState<{
    pageNumber: number;
    text: string;
    contextText?: string;
  } | null>(null);
  const [activeLightboxMedia, setActiveLightboxMedia] = useState<ActiveReflowLightboxMedia | null>(
    null
  );

  useEffect(() => {
    onSelectionActiveChange?.(Boolean((selectionPrompt || customSelection) && tool === 'read'));
    return () => {
      onSelectionActiveChange?.(false);
    };
  }, [selectionPrompt, customSelection, tool, onSelectionActiveChange]);

  const handleCacheFullPagePeek = useCallback((pageNum: number, dataUrl: string) => {
    const map = peekCacheRef.current;
    map.delete(pageNum);
    map.set(pageNum, dataUrl);
    while (map.size > 4) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
      else break;
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(REFLOW_FONT_SIZE_KEY, String(fontSize));
      localStorage.setItem(REFLOW_FONT_FAMILY_KEY, fontFamily);
      localStorage.setItem(REFLOW_LINE_SPACING_KEY, lineSpacing);
    } catch {
      // Ignore storage quota issues
    }
  }, [fontSize, fontFamily, lineSpacing]);

  // Reset cache when pdfDoc changes & clean up touch timer on unmount
  useEffect(() => {
    activeDocRef.current = pdfDoc;
    cacheRef.current.clear();
    peekCacheRef.current.clear();
    inflightRef.current.clear();
    visibleRatiosRef.current.clear();
    selfReportedPagesRef.current.clear();
    setActiveLightboxMedia(null);
    setCacheVersion((v) => v + 1);
  }, [pdfDoc]);

  const cancelPendingReflowLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  const clearCustomSelection = useCallback(() => {
    cancelPendingReflowLongPress();
    dragSessionCleanupRef.current?.();
    dragSessionCleanupRef.current = null;
    isCustomDraggingRef.current = false;
    setIsCustomDragging(false);
    setActiveReflowHandle(null);
    customSelectionRef.current = null;
    setCustomSelection(null);
    setSelectionPrompt(null);
    window.getSelection()?.removeAllRanges();
  }, [cancelPendingReflowLongPress]);

  useEffect(() => {
    return () => {
      cancelPendingReflowLongPress();
      dragSessionCleanupRef.current?.();
      dragSessionCleanupRef.current = null;
      if (touchSelectionTimerRef.current !== null) {
        window.clearTimeout(touchSelectionTimerRef.current);
      }
      if (selectionChangeTimerRef.current !== null) {
        window.clearTimeout(selectionChangeTimerRef.current);
      }
    };
  }, [cancelPendingReflowLongPress]);

  const loadPage = useCallback(
    async (pageNum: number) => {
      if (pageNum < 1 || pageNum > totalPages) return;
      if (cacheRef.current.has(pageNum) || inflightRef.current.has(pageNum)) return;
      const targetDoc = pdfDoc;
      inflightRef.current.add(pageNum);
      try {
        const topicTitle = findTopicForPage(topics, pageNum)?.title;
        const res = await extractPdfPageReflowContent(targetDoc, pageNum, bookId, {
          bookTitle,
          topicTitle,
        });
        if (activeDocRef.current !== targetDoc) return;
        const cache = cacheRef.current;
        cache.set(pageNum, {
          pageNumber: pageNum,
          blocks: res.blocks,
          hasScannedFallback: res.hasScannedFallback,
          positioned: res.positioned,
          embeddedAnnotations: res.embeddedAnnotations,
        });
        // Bounded furthest-page eviction to keep Android/mobile WebView RAM low
        while (cache.size > MAX_CACHED_REFLOW_PAGES) {
          let victimKey: number | null = null;
          let maxDistance = 4;
          for (const key of cache.keys()) {
            const dist = Math.abs(key - currentPage);
            if (dist > maxDistance) {
              maxDistance = dist;
              victimKey = key;
            }
          }
          if (victimKey !== null) {
            cache.delete(victimKey);
          } else {
            break;
          }
        }
      } catch (err) {
        if (activeDocRef.current !== targetDoc) return;
        cacheRef.current.set(pageNum, {
          pageNumber: pageNum,
          blocks: [],
          hasScannedFallback: false,
          error: err instanceof Error ? err.message : 'Unable to extract page text',
        });
      } finally {
        if (activeDocRef.current === targetDoc) {
          inflightRef.current.delete(pageNum);
          setCacheVersion((v) => v + 1);
        }
      }
    },
    [pdfDoc, bookId, bookTitle, topics, totalPages, currentPage]
  );

  // Sync window when user jumps programmatically (TOC, scrubber, Next/Prev, Search)
  useEffect(() => {
    // Ignore echoes of pages we just reported from user scrolling
    if (
      pendingScrollPageRef.current !== currentPage &&
      selfReportedPagesRef.current.has(currentPage)
    ) {
      selfReportedPagesRef.current.delete(currentPage);
      lastProgrammaticPageRef.current = currentPage;
      return;
    }

    const insideWindow = currentPage >= windowRange.start && currentPage <= windowRange.end;
    if (!insideWindow) {
      selfReportedPagesRef.current.clear();
      pendingScrollPageRef.current = currentPage;
      ignoreObserverUntilRef.current = Date.now() + 450;
      setWindowRange({
        start: Math.max(1, currentPage),
        end: Math.min(totalPages, currentPage + 3),
      });
      return;
    }

    const shouldScroll =
      pendingScrollPageRef.current === currentPage ||
      lastProgrammaticPageRef.current !== currentPage;
    if (shouldScroll) {
      const node = pageNodeRefs.current.get(currentPage);
      if (node) {
        selfReportedPagesRef.current.clear();
        lastProgrammaticPageRef.current = currentPage;
        pendingScrollPageRef.current = null;
        ignoreObserverUntilRef.current = Date.now() + 550;
        const snap = pacerCursorStore?.getSnapshot();
        const activePacerPage = snap ? snap.activePage : pacerActivePage;
        const activeWordIdx = snap ? snap.wordIndex : pacerActiveWordIndexRef.current;
        const pacerWordRendered =
          Boolean(wordPacer?.enabled) &&
          activePacerPage === currentPage &&
          activeWordIdx !== null &&
          Boolean(node.querySelector(`[data-pacer-word-idx="${activeWordIdx}"]`));
        if (!pacerWordRendered) {
          node.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }
    }
  }, [currentPage, totalPages, windowRange.start, windowRange.end, wordPacer?.enabled, pacerActivePage, pacerCursorStore]);

  const topicBreaks = useMemo(
    () => buildTopicBreakIndex(topics, totalPages),
    [topics, totalPages]
  );

  const renderedPages = useMemo(() => {
    const list: number[] = [];
    for (let p = windowRange.start; p <= windowRange.end; p++) {
      list.push(p);
    }
    return list;
  }, [windowRange.start, windowRange.end]);

  // Trigger extraction for all pages in the current visible window
  useEffect(() => {
    for (const p of renderedPages) {
      void loadPage(p);
    }
  }, [renderedPages, loadPage]);

  // Observe visible page markers to sync currentPage + lazily grow window forward/backward
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;

    const ratios = visibleRatiosRef.current;
    const renderedSet = new Set(renderedPages);
    for (const key of Array.from(ratios.keys())) {
      if (!renderedSet.has(key)) ratios.delete(key);
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.reflowPage);
          if (!Number.isFinite(p)) continue;
          if (entry.isIntersecting && entry.intersectionRatio > 0) {
            ratios.set(p, entry.intersectionRatio);
          } else {
            ratios.delete(p);
          }
        }

        let bestPage: number | null = null;
        let bestRatio = 0;
        for (const [p, ratio] of ratios.entries()) {
          if (ratio > bestRatio || (ratio === bestRatio && (bestPage === null || p < bestPage))) {
            bestRatio = ratio;
            bestPage = p;
          }
        }
        if (bestPage !== null && Date.now() >= ignoreObserverUntilRef.current) {
          if (bestPage !== lastProgrammaticPageRef.current) {
            lastProgrammaticPageRef.current = bestPage;
            selfReportedPagesRef.current.add(bestPage);
            onVisiblePageChange(bestPage);
          }
          // Expand continuous stream seamlessly ahead (earlier pages load on explicit button tap to avoid scroll jump)
          if (bestPage >= windowRange.end - 1 && windowRange.end < totalPages) {
            setWindowRange((prev) => ({
              start: prev.start,
              end: Math.min(totalPages, prev.end + 3),
            }));
          }
        }
      },
      {
        root,
        threshold: [0.15, 0.4, 0.7],
        rootMargin: '-12% 0px -35% 0px',
      }
    );

    for (const p of renderedPages) {
      const node = pageNodeRefs.current.get(p);
      if (node) observer.observe(node);
    }

    return () => observer.disconnect();
  }, [renderedPages, totalPages, windowRange.start, windowRange.end, onVisiblePageChange]);

  // Commit a Reading Mode highlight/underline with recovered PDF user-space bounding rects
  const commitReflowAnnotation = useCallback(
    (
      pageNum: number,
      kind: 'highlight' | 'underline',
      color: HighlightColor,
      text: string,
      contextText?: string,
      openNoteEditor = false
    ) => {
      if (!onCreateAnnotationFromReflow) return;
      const entry = cacheRef.current.get(pageNum);
      const rects = entry?.positioned
        ? matchSelectedTextToPdfRects(entry.positioned, text, contextText)
        : [];
      onCreateAnnotationFromReflow({
        pageNumber: pageNum,
        kind,
        color,
        selectedText: text,
        rects,
        openNoteEditor,
      });
      clearCustomSelection();
    },
    [onCreateAnnotationFromReflow, clearCustomSelection]
  );

  // Hit-test a word inside Reflow text nodes using detached caret APIs (never triggers Android ActionMode)
  const hitTestReflowWordAtClientPoint = useCallback(
    (clientX: number, clientY: number): ReflowWordAnchor | null => {
      const container = scrollContainerRef.current;
      if (!container) return null;

      const doc = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
        caretPositionFromPoint?: (
          x: number,
          y: number
        ) => { offsetNode: Node; offset: number } | null;
      };

      for (const [dx, dy] of REFLOW_CARET_PROBE_OFFSETS) {
        const px = clientX + dx;
        const py = clientY + dy;
        let textNode: Text | null = null;
        let offset = 0;

        if (typeof doc.caretRangeFromPoint === 'function') {
          const r = doc.caretRangeFromPoint(px, py);
          if (r && r.startContainer.nodeType === Node.TEXT_NODE) {
            textNode = r.startContainer as Text;
            offset = r.startOffset;
          }
        } else if (typeof doc.caretPositionFromPoint === 'function') {
          const pos = doc.caretPositionFromPoint(px, py);
          if (pos && pos.offsetNode.nodeType === Node.TEXT_NODE) {
            textNode = pos.offsetNode as Text;
            offset = pos.offset;
          }
        }

        if (!textNode || !container.contains(textNode)) continue;
        const parentEl = textNode.parentElement;
        if (!parentEl) continue;
        if (
          parentEl.closest(
            'button, a, input, textarea, figure, [data-reflow-folio], [data-reflow-selection-handle]'
          )
        ) {
          continue;
        }

        const wordEl = parentEl.closest<HTMLElement>('[data-reflow-word="true"]');

        let walk: Node | null = parentEl;
        let detectedPage = currentPage;
        let foundPage = false;
        let contextText: string | undefined;
        while (walk && walk !== container) {
          if (walk instanceof HTMLElement) {
            if (!contextText && walk.dataset.reflowBlockText) {
              contextText = walk.dataset.reflowBlockText;
            }
            if (walk.dataset.reflowPage) {
              const p = Number(walk.dataset.reflowPage);
              if (Number.isFinite(p)) {
                detectedPage = p;
                foundPage = true;
              }
              break;
            }
          }
          walk = walk.parentNode;
        }
        if (!foundPage) continue;

        if (wordEl && wordEl.childNodes.length > 0 && wordEl.textContent?.trim()) {
          return {
            node: wordEl,
            startOffset: 0,
            endOffset: wordEl.childNodes.length,
            pageNumber: detectedPage,
            contextText,
          };
        }

        const bounds = findWordBoundsAtOffset(textNode.data, offset);
        if (!bounds) continue;

        return {
          node: textNode,
          startOffset: bounds.start,
          endOffset: bounds.end,
          pageNumber: detectedPage,
          contextText,
        };
      }

      return null;
    },
    [currentPage]
  );

  // Build wrapper-relative SVG highlight quads & handle anchors from two word anchors using a detached Range
  const computeCustomReflowSnapshot = useCallback(
    (
      anchor: ReflowWordAnchor,
      focus: ReflowWordAnchor,
      kind: 'highlight' | 'underline'
    ): CustomReflowSelection | null => {
      const wrapper = contentWrapperRef.current;
      if (!wrapper || !anchor.node.isConnected || !focus.node.isConnected) {
        return null;
      }

      try {
        const anchorRange = document.createRange();
        anchorRange.setStart(anchor.node, anchor.startOffset);
        anchorRange.setEnd(anchor.node, anchor.endOffset);

        const focusRange = document.createRange();
        focusRange.setStart(focus.node, focus.startOffset);
        focusRange.setEnd(focus.node, focus.endOffset);

        const cmp = anchorRange.compareBoundaryPoints(Range.START_TO_START, focusRange);
        const startWord = cmp <= 0 ? anchor : focus;
        const endWord = cmp <= 0 ? focus : anchor;

        const range = document.createRange();
        range.setStart(startWord.node, startWord.startOffset);
        range.setEnd(endWord.node, endWord.endOffset);

        const text = normalizeReflowSelectedText(range.toString());
        if (!text) return null;

        const wrapRect = wrapper.getBoundingClientRect();
        const rawRects: ReflowHighlightRect[] = Array.from(range.getClientRects()).map((r) => ({
          left: r.left - wrapRect.left,
          top: r.top - wrapRect.top,
          width: r.width,
          height: r.height,
        }));
        const rects = mergeReflowClientRects(rawRects);
        const handles = computeReflowHandleAnchors(rects);
        if (!handles || rects.length === 0) return null;

        return {
          anchor: startWord,
          focus: endWord,
          pageNumber: startWord.pageNumber,
          text,
          contextText: startWord.contextText ?? endWord.contextText,
          rects,
          handles,
          kind,
        };
      } catch {
        return null;
      }
    },
    []
  );

  // Recompute custom Reflow quads cleanly if typography changes while a selection is visible
  useEffect(() => {
    const active = customSelectionRef.current;
    if (!active) return;
    const raf = window.requestAnimationFrame(() => {
      const updated = computeCustomReflowSnapshot(active.anchor, active.focus, active.kind);
      if (updated) {
        setCustomSelection(updated);
      } else {
        clearCustomSelection();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fontSize, fontFamily, lineSpacing, computeCustomReflowSnapshot, clearCustomSelection]);

  // Non-passive touchmove scroll lock on Reflow scroll container while dragging handles, long-press-sliding, or 1-swiping
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const handleTouchMove = (e: TouchEvent) => {
      if (isCustomDraggingRef.current) {
        e.preventDefault();
      }
    };
    const handleScroll = () => {
      cancelPendingReflowLongPress();
    };
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('scroll', handleScroll);
    };
  }, [cancelPendingReflowLongPress]);

  // Shared 60fps rAF drag session for handle dragging, long-press-and-slide, and native 1-swipe marking
  const startReflowDragSession = useCallback(
    (params: {
      pointerId: number;
      fixedWord: ReflowWordAnchor;
      initialFocusWord: ReflowWordAnchor;
      kind: 'highlight' | 'underline';
      grabOffsetY: number;
      initialHandle: 'start' | 'end' | null;
      autoCommitOnRelease: boolean;
      captureEl?: Element | null;
    }) => {
      dragSessionCleanupRef.current?.();
      dragSessionCleanupRef.current = null;

      const {
        pointerId,
        fixedWord,
        kind,
        grabOffsetY,
        initialHandle,
        autoCommitOnRelease,
        captureEl,
      } = params;

      if (captureEl) {
        try {
          captureEl.setPointerCapture(pointerId);
        } catch {
          // Synthetic test pointer without active capture table
        }
      }

      let currentFocusWord = params.initialFocusWord;
      let latestSnapshot = computeCustomReflowSnapshot(fixedWord, currentFocusWord, kind);
      if (!latestSnapshot) return;

      isCustomDraggingRef.current = true;
      setIsCustomDragging(true);
      setActiveReflowHandle(initialHandle);
      setCustomSelection(latestSnapshot);
      if (!autoCommitOnRelease) {
        setSelectionPrompt({
          pageNumber: latestSnapshot.pageNumber,
          text: latestSnapshot.text,
          contextText: latestSnapshot.contextText,
        });
      }

      let latestClientX = 0;
      let latestClientY = 0;
      let hasMoved = false;
      let rafId: number | null = null;

      const flushFrame = () => {
        rafId = null;
        if (!hasMoved) return;
        const hit = hitTestReflowWordAtClientPoint(latestClientX, latestClientY + grabOffsetY);
        if (!hit) return;
        if (
          hit.node === currentFocusWord.node &&
          hit.startOffset === currentFocusWord.startOffset &&
          hit.endOffset === currentFocusWord.endOffset
        ) {
          return;
        }
        const nextSnap = computeCustomReflowSnapshot(fixedWord, hit, kind);
        if (!nextSnap) return;
        currentFocusWord = hit;
        latestSnapshot = nextSnap;
        setCustomSelection(nextSnap);
        if (initialHandle !== null) {
          const isBefore =
            nextSnap.anchor.node === hit.node && nextSnap.anchor.startOffset === hit.startOffset;
          setActiveReflowHandle(isBefore ? 'start' : 'end');
        }
      };

      const onWindowMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        ev.preventDefault();
        latestClientX = ev.clientX;
        latestClientY = ev.clientY;
        hasMoved = true;
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushFrame);
        }
      };

      const cleanupListeners = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowEnd);
        window.removeEventListener('pointercancel', onWindowEnd);
        if (captureEl) {
          try {
            if (captureEl.hasPointerCapture(pointerId)) {
              captureEl.releasePointerCapture(pointerId);
            }
          } catch {
            // ignore
          }
        }
      };

      const onWindowEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (hasMoved) {
          latestClientX = ev.clientX;
          latestClientY = ev.clientY;
          if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
          flushFrame();
        }
        cleanupListeners();
        dragSessionCleanupRef.current = null;
        isCustomDraggingRef.current = false;
        setIsCustomDragging(false);
        setActiveReflowHandle(null);
        suppressNextClickUntilRef.current = Date.now() + 450;

        if (autoCommitOnRelease && latestSnapshot) {
          commitReflowAnnotation(
            latestSnapshot.pageNumber,
            kind,
            highlightColor,
            latestSnapshot.text,
            latestSnapshot.contextText,
            false
          );
          return;
        }

        if (latestSnapshot) {
          setCustomSelection(latestSnapshot);
          setSelectionPrompt({
            pageNumber: latestSnapshot.pageNumber,
            text: latestSnapshot.text,
            contextText: latestSnapshot.contextText,
          });
        }
      };

      window.addEventListener('pointermove', onWindowMove, { passive: false });
      window.addEventListener('pointerup', onWindowEnd);
      window.addEventListener('pointercancel', onWindowEnd);
      dragSessionCleanupRef.current = cleanupListeners;
    },
    [
      commitReflowAnnotation,
      computeCustomReflowSnapshot,
      highlightColor,
      hitTestReflowWordAtClientPoint,
    ]
  );

  // Teardrop handle pointerdown in Reflow Mode
  const handleReflowTeardropPointerDown = useCallback(
    (handle: 'start' | 'end', e: React.PointerEvent<SVGGElement>) => {
      e.stopPropagation();
      e.preventDefault();
      const active = customSelectionRef.current;
      const wrapper = contentWrapperRef.current;
      if (!active || !wrapper) return;

      const wrapRect = wrapper.getBoundingClientRect();
      const handleAnchor = handle === 'start' ? active.handles.start : active.handles.end;
      const anchorClientY = wrapRect.top + (handleAnchor.yTop + handleAnchor.yBottom) * 0.5;
      const grabOffsetY = computeGrabOffsetY(anchorClientY, e.clientY, 44);

      const fixedWord = handle === 'start' ? active.focus : active.anchor;
      const movingWord = handle === 'start' ? active.anchor : active.focus;

      startReflowDragSession({
        pointerId: e.pointerId,
        fixedWord,
        initialFocusWord: movingWord,
        kind: 'highlight',
        grabOffsetY,
        initialHandle: handle,
        autoCommitOnRelease: false,
        captureEl: e.currentTarget,
      });
    },
    [startReflowDragSession]
  );

  // Reflow stream pointer handlers: instant double-tap, 320ms stationary long-press, and native 1-swipe Highlight/Underline
  const handleStreamPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          'button, a, input, textarea, figure, [data-reflow-folio], [data-reflow-selection-handle]'
        )
      ) {
        return;
      }

      // Native Android 1-swipe word-snap Highlight / Underline (replaces browser DOM drag selection)
      if ((tool === 'highlight' || tool === 'underline') && nativeAndroid && onCreateAnnotationFromReflow) {
        const word = hitTestReflowWordAtClientPoint(e.clientX, e.clientY);
        if (word) {
          e.preventDefault();
          startReflowDragSession({
            pointerId: e.pointerId,
            fixedWord: word,
            initialFocusWord: word,
            kind: tool,
            grabOffsetY: 0,
            initialHandle: null,
            autoCommitOnRelease: true,
          });
        }
        return;
      }

      if (tool !== 'read') return;

      const now = Date.now();
      const prevTap = lastTapRef.current;
      if (
        prevTap &&
        now - prevTap.at <= REFLOW_DOUBLE_TAP_MS &&
        Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) <= REFLOW_DOUBLE_TAP_RADIUS_PX
      ) {
        lastTapRef.current = null;
        cancelPendingReflowLongPress();
        const word = hitTestReflowWordAtClientPoint(e.clientX, e.clientY);
        if (word) {
          const snap = computeCustomReflowSnapshot(word, word, 'highlight');
          if (snap) {
            e.preventDefault();
            window.getSelection()?.removeAllRanges();
            setCustomSelection(snap);
            setSelectionPrompt({
              pageNumber: snap.pageNumber,
              text: snap.text,
              contextText: snap.contextText,
            });
            suppressNextClickUntilRef.current = Date.now() + 450;
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              try {
                navigator.vibrate(10);
              } catch {
                // ignore
              }
            }
            return;
          }
        }
      } else {
        lastTapRef.current = { x: e.clientX, y: e.clientY, at: now };
      }

      // Schedule 320ms stationary long-press word-snap trigger (supports both tap-hold-lift and hold-and-slide)
      cancelPendingReflowLongPress();
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      longPressOriginRef.current = { pointerId, clientX: startX, clientY: startY };
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        const origin = longPressOriginRef.current;
        longPressOriginRef.current = null;
        if (!origin || origin.pointerId !== pointerId) return;
        const word = hitTestReflowWordAtClientPoint(origin.clientX, origin.clientY);
        if (!word) return;
        window.getSelection()?.removeAllRanges();
        suppressNextClickUntilRef.current = Date.now() + 600;
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(12);
          } catch {
            // ignore
          }
        }
        startReflowDragSession({
          pointerId,
          fixedWord: word,
          initialFocusWord: word,
          kind: 'highlight',
          grabOffsetY: 0,
          initialHandle: 'end',
          autoCommitOnRelease: false,
        });
      }, REFLOW_LONG_PRESS_MS);
    },
    [
      cancelPendingReflowLongPress,
      computeCustomReflowSnapshot,
      hitTestReflowWordAtClientPoint,
      nativeAndroid,
      onCreateAnnotationFromReflow,
      startReflowDragSession,
      tool,
    ]
  );

  const handleStreamPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = longPressOriginRef.current;
      if (origin && origin.pointerId === e.pointerId) {
        if (
          Math.hypot(e.clientX - origin.clientX, e.clientY - origin.clientY) >
          REFLOW_LONG_PRESS_MOVE_SLOP_PX
        ) {
          cancelPendingReflowLongPress();
        }
      }
    },
    [cancelPendingReflowLongPress]
  );

  const handleStreamPointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (longPressOriginRef.current?.pointerId === e.pointerId) {
        cancelPendingReflowLongPress();
      }
    },
    [cancelPendingReflowLongPress]
  );

  // Extract selected text, owning page number, and surrounding block context inside Reflow stream (desktop fallback)
  const readActiveReflowSelection = useCallback((): {
    pageNumber: number;
    text: string;
    contextText?: string;
  } | null => {
    const container = scrollContainerRef.current;
    const sel = window.getSelection();
    if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      return null;
    }
    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) {
      return null;
    }
    const text = normalizeReflowSelectedText(sel.toString());
    if (text.length < 2) {
      return null;
    }

    let node: Node | null = range.startContainer;
    let detectedPage = currentPage;
    let contextText: string | undefined;
    while (node && node !== container) {
      if (node instanceof HTMLElement) {
        if (!contextText && node.dataset.reflowBlockText) {
          contextText = node.dataset.reflowBlockText;
        }
        if (node.dataset.reflowPage) {
          const p = Number(node.dataset.reflowPage);
          if (Number.isFinite(p)) detectedPage = p;
          break;
        }
      }
      node = node.parentNode;
    }

    return {
      pageNumber: detectedPage,
      text,
      contextText,
    };
  }, [currentPage]);

  // Handle desktop browser DOM selection completion (bypassed completely on native Android or when custom selection is active)
  const handleSelectionCheck = useCallback(() => {
    if (nativeAndroid || customSelectionRef.current) return;
    const draft = readActiveReflowSelection();
    if (!draft) {
      setSelectionPrompt(null);
      return;
    }

    if ((tool === 'highlight' || tool === 'underline') && onCreateAnnotationFromReflow) {
      commitReflowAnnotation(
        draft.pageNumber,
        tool,
        highlightColor,
        draft.text,
        draft.contextText,
        false
      );
      return;
    }

    setSelectionPrompt(draft);
  }, [
    nativeAndroid,
    readActiveReflowSelection,
    tool,
    highlightColor,
    onCreateAnnotationFromReflow,
    commitReflowAnnotation,
  ]);

  // Keep floating selection bar synced with desktop selection changes in Read mode (disabled on native Android)
  useEffect(() => {
    if (nativeAndroid) return;
    const onSelChange = () => {
      if (tool !== 'read' || customSelectionRef.current) return;
      if (selectionChangeTimerRef.current !== null) {
        window.clearTimeout(selectionChangeTimerRef.current);
      }
      selectionChangeTimerRef.current = window.setTimeout(() => {
        if (customSelectionRef.current) return;
        const draft = readActiveReflowSelection();
        setSelectionPrompt(draft);
      }, 160);
    };
    document.addEventListener('selectionchange', onSelChange);
    return () => {
      document.removeEventListener('selectionchange', onSelChange);
      if (selectionChangeTimerRef.current !== null) {
        window.clearTimeout(selectionChangeTimerRef.current);
      }
    };
  }, [nativeAndroid, tool, readActiveReflowSelection]);

  // Clear floating selection bar & custom handles when switching into an active marking tool
  useEffect(() => {
    if (tool !== 'read') {
      clearCustomSelection();
    }
  }, [tool, clearCustomSelection]);

  useEffect(() => {
    if (!selectionPrompt && !customSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearCustomSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectionPrompt, customSelection, clearCustomSelection]);

  const isEinkLight = paperMode === 'eink';
  const isEinkDark = paperMode === 'eink-dark';
  const isNight = paperMode === 'night';

  const surfaceClass = isEinkDark
    ? 'bg-black text-white'
    : isEinkLight
    ? 'bg-white text-black'
    : isNight
    ? 'bg-[#12161B] text-[#E6ECF2]'
    : 'bg-[#FBF9F5] text-[#1A1F24]';

  const mutedClass = isEinkDark
    ? 'text-white/75 border-white/35'
    : isEinkLight
    ? 'text-black/75 border-black/30'
    : isNight
    ? 'text-[#95A4B4] border-[#26303B]'
    : 'text-slate-500 border-slate-200';

  const toolbarBgClass = isEinkDark
    ? 'bg-black border-b border-white text-white'
    : isEinkLight
    ? 'bg-white border-b border-black text-black'
    : isNight
    ? 'bg-[#171C22]/95 border-b border-[#26303B] text-[#E6ECF2]'
    : 'bg-white/95 border-b border-slate-200 text-slate-800';

  const lineHeightValue =
    lineSpacing === 'compact' ? 1.48 : lineSpacing === 'airy' ? 1.88 : 1.68;

  useEffect(() => {
    onTypographyChange?.({ fontSize, lineHeight: lineHeightValue });
  }, [fontSize, lineHeightValue, onTypographyChange]);

  const cycleLineSpacing = () => {
    setLineSpacing((prev) =>
      prev === 'compact' ? 'normal' : prev === 'normal' ? 'airy' : 'compact'
    );
  };

  // Pre-group book annotations by page number for O(1) lookup per reflowed page
  const vadeAnnotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const ann of annotations) {
      if (ann.kind === 'ink') continue;
      const list = map.get(ann.pageNumber);
      if (list) list.push(ann);
      else map.set(ann.pageNumber, [ann]);
    }
    return map;
  }, [annotations]);

  const customHighlightVisual = useMemo(() => {
    const spec = HIGHLIGHT_STYLES[highlightColor] ?? HIGHLIGHT_STYLES.amber;
    const einkStyle = getEinkHighlightStyle(highlightColor, isEinkDark);
    const fill =
      isEinkLight || isEinkDark
        ? einkStyle.fill
        : isNight
        ? spec.nightFill
        : spec.daylightFill;
    const stroke = isEinkDark
      ? '#FFFFFF'
      : isEinkLight
      ? '#000000'
      : isNight
      ? spec.nightStroke
      : spec.daylightStroke;
    const accent = isEinkDark
      ? '#FFFFFF'
      : isEinkLight
      ? '#000000'
      : isNight
      ? '#5EEAD4'
      : '#1E4D45';
    const halo = isEinkDark ? '#000000' : '#FFFFFF';
    const opacity = isEinkLight || isEinkDark ? 0.36 : isNight ? 0.42 : 0.44;
    return { fill, stroke, accent, halo, opacity };
  }, [highlightColor, isEinkDark, isEinkLight, isNight]);

  // Force usage of cacheVersion so React re-renders when background extraction completes
  void cacheVersion;

  const pacerEnabled = Boolean(wordPacer?.enabled);
  const pacerEnabledRef = useRef<boolean>(pacerEnabled);
  pacerEnabledRef.current = pacerEnabled;
  const pacerChunkSize = wordPacer?.chunkSize ?? 1;
  const onPacerPageWordsChangeRef = useRef(onPacerPageWordsChange);
  onPacerPageWordsChangeRef.current = onPacerPageWordsChange;

  const handleRegisterPageNode = useCallback((pageNum: number, el: HTMLElement | null) => {
    if (el) pageNodeRefs.current.set(pageNum, el);
    else pageNodeRefs.current.delete(pageNum);
  }, []);

  const handlePageWordsComputed = useCallback(
    (pageNum: number, words: ReadonlyArray<{ text: string }>, isLoaded: boolean) => {
      if (!pacerEnabledRef.current) {
        pageWordsMapRef.current.delete(pageNum);
        return;
      }
      pageWordsMapRef.current.set(pageNum, words);
      if (!isLoaded || !onPacerPageWordsChangeRef.current) return;
      const sig = `${words.length}:${words[0]?.text ?? ''}:${words[words.length - 1]?.text ?? ''}`;
      if (lastReportedPageWordsRef.current.get(pageNum) !== sig) {
        lastReportedPageWordsRef.current.set(pageNum, sig);
        onPacerPageWordsChangeRef.current(pageNum, words);
      }
    },
    []
  );

  // Clear tracked page words cleanly if Word Glow pacer is disabled
  useEffect(() => {
    if (!pacerEnabled) {
      pageWordsMapRef.current.clear();
      lastReportedPageWordsRef.current.clear();
    }
  }, [pacerEnabled]);

  // Expand Reflow window proactively before Pacer crosses either page boundary
  useEffect(() => {
    if (!pacerEnabled || pacerActivePage == null) return;
    if (
      (pacerActivePage >= windowRange.end && windowRange.end < totalPages) ||
      (pacerActivePage <= windowRange.start && windowRange.start > 1)
    ) {
      setWindowRange((prev) => ({
        start:
          pacerActivePage <= prev.start && prev.start > 1
            ? Math.max(1, prev.start - 2)
            : prev.start,
        end:
          pacerActivePage >= prev.end && prev.end < totalPages
            ? Math.min(totalPages, prev.end + 2)
            : prev.end,
      }));
    }
  }, [pacerEnabled, pacerActivePage, windowRange.start, windowRange.end, totalPages]);

  const lastPacerFocusNonceRef = useRef<number>(pacerFocusNonce);
  const pendingPacerFocusRef = useRef<boolean>(false);

  // Imperatively highlight active Pacer word chunk with zero full-tree React re-renders + smooth viewport follow
  useEffect(() => {
    const applyGlowAndFollow = () => {
      const snap = pacerCursorStore?.getSnapshot();
      const activePage = snap ? snap.activePage : pacerActivePage;
      const activeWordIdx = snap ? snap.wordIndex : pacerActiveWordIndex;
      const curFocusNonce = snap ? snap.focusNonce : pacerFocusNonce;

      if (curFocusNonce !== lastPacerFocusNonceRef.current) {
        lastPacerFocusNonceRef.current = curFocusNonce;
        pendingPacerFocusRef.current = true;
      }

      for (const prevEl of activeGlowNodesRef.current) {
        prevEl.removeAttribute('data-pacer-active');
      }
      activeGlowNodesRef.current = [];

      if (!pacerEnabled || activePage == null || activeWordIdx == null) {
        return;
      }

      const pageEl = pageNodeRefs.current.get(activePage);
      if (!pageEl) return;

      const words = pageWordsMapRef.current.get(activePage) ?? [];
      const activeIndices = resolveReadableWordRange(words, activeWordIdx, pacerChunkSize);
      const nextNodes: HTMLElement[] = [];

      for (const idx of activeIndices) {
        const span = pageEl.querySelector<HTMLElement>(`[data-pacer-word-idx="${idx}"]`);
        if (span) {
          span.setAttribute('data-pacer-active', 'true');
          nextNodes.push(span);
        }
      }
      activeGlowNodesRef.current = nextNodes;

      const lead = nextNodes[0];
      const scroller = scrollContainerRef.current;
      if (lead && scroller) {
        const forceFocus = pendingPacerFocusRef.current;
        pendingPacerFocusRef.current = false;
        const wordRect = lead.getBoundingClientRect();
        const viewRect = scroller.getBoundingClientRect();
        const safeTop = viewRect.top + viewRect.height * (forceFocus ? 0.20 : 0.16);
        const safeBottom = viewRect.bottom - viewRect.height * (forceFocus ? 0.28 : 0.24);
        if (wordRect.top < safeTop || wordRect.bottom > safeBottom) {
          const delta = wordRect.top - (viewRect.top + viewRect.height * 0.35);
          const jumpDist = Math.abs(delta);
          ignoreObserverUntilRef.current = Date.now() + 650;
          scroller.scrollBy({
            top: delta,
            behavior: isEinkLight || isEinkDark || jumpDist > viewRect.height * 1.1 ? 'auto' : 'smooth',
          });
        }
      }
    };

    applyGlowAndFollow();
    if (!pacerCursorStore) return;
    return pacerCursorStore.subscribe(applyGlowAndFollow);
  }, [
    pacerEnabled,
    pacerActivePage,
    pacerActiveWordIndex,
    pacerChunkSize,
    pacerFocusNonce,
    pacerCursorStore,
    cacheVersion,
    renderedPages,
    isEinkLight,
    isEinkDark,
  ]);

  return (
    <div
      data-testid="pdf-reflow-view"
      data-paper-mode={paperMode}
      data-bionic-dim={bionicReading?.enabled && bionicReading.dimSuffix ? 'true' : 'false'}
      data-native-custom-selection={nativeAndroid ? 'true' : 'false'}
      className={`flex-1 flex flex-col min-h-0 min-w-0 w-full overflow-hidden ${surfaceClass}`}
    >
      {/* Compact EPUB Reading Mode typography bar */}
      <div
        className={`shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-2 text-xs ${toolbarBgClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <BookOpen className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="font-semibold whitespace-nowrap">Reading Mode</span>
          <span className="hidden sm:inline opacity-65 text-[11px] truncate">
            {tool === 'highlight'
              ? '· Highlight active'
              : tool === 'underline'
              ? '· Underline active'
              : '· Text Reflow'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="inline-flex items-center rounded-lg border border-current/25 overflow-hidden">
            <button
              type="button"
              data-testid="reflow-font-dec"
              onClick={() => setFontSize((s) => Math.max(14, s - 1))}
              aria-label="Decrease reading font size"
              className="min-h-[36px] min-w-[36px] px-2 flex items-center justify-center hover:bg-current/10"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 py-0.5 font-mono-num text-[11px] font-medium">
              {fontSize}px
            </span>
            <button
              type="button"
              data-testid="reflow-font-inc"
              onClick={() => setFontSize((s) => Math.min(26, s + 1))}
              aria-label="Increase reading font size"
              className="min-h-[36px] min-w-[36px] px-2 flex items-center justify-center hover:bg-current/10"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            data-testid="reflow-font-family-btn"
            onClick={() => setFontFamily((f) => (f === 'serif' ? 'sans' : 'serif'))}
            className="inline-flex items-center gap-1 min-h-[36px] rounded-lg border border-current/25 px-2.5 py-1 text-[11px] font-medium hover:bg-current/10 whitespace-nowrap"
            title="Switch font family"
          >
            <Type className="w-3 h-3" />
            {fontFamily === 'serif' ? 'Serif' : 'Sans'}
          </button>

          <button
            type="button"
            data-testid="reflow-spacing-btn"
            onClick={cycleLineSpacing}
            className="inline-flex items-center gap-1 min-h-[36px] rounded-lg border border-current/25 px-2.5 py-1 text-[11px] font-medium hover:bg-current/10 capitalize whitespace-nowrap"
            title="Cycle line spacing"
          >
            <AlignJustify className="w-3 h-3" />
            {lineSpacing}
          </button>
        </div>
      </div>

      {/* Floating Selection Annotation Bar (6 clinical colors · Underline · Note · Card · Copy; hides smoothly while dragging handles) */}
      {selectionPrompt &&
        tool === 'read' &&
        (onCreateAnnotationFromReflow || onCreateCardFromText) && (
          <div
            data-testid="reflow-selection-bar"
            data-dragging-hidden={isCustomDragging ? 'true' : 'false'}
            onClick={(e) => e.stopPropagation()}
            className={`fixed ${
              pacerEnabled
                ? chromeVisible
                  ? 'bottom-[calc(132px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                  : 'bottom-[calc(78px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : chromeVisible
                ? 'bottom-[calc(68px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'bottom-[calc(16px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
            } left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-16px)] flex flex-col gap-2 px-3 py-2.5 rounded-2xl border transition-[opacity,transform] duration-120 ease-out ${
              isCustomDragging ? 'opacity-0 translate-y-1.5 pointer-events-none' : 'opacity-100 translate-y-0'
            } ${
              isEinkDark
                ? 'bg-black text-white border-white'
                : isEinkLight
                ? 'bg-white text-black border-black'
                : 'bg-[#14191F]/96 dark:bg-[#1C242E]/96 text-white border-slate-700/90 shadow-2xl backdrop-blur-md'
            }`}
          >
            {/* Row 1: 1-Tap Highlight Color Swatches + Close */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {(Object.keys(HIGHLIGHT_STYLES) as HighlightColor[]).map((col) => (
                  <button
                    key={col}
                    type="button"
                    data-testid={`reflow-select-color-${col}`}
                    aria-label={`Highlight in ${HIGHLIGHT_STYLES[col].label}`}
                    onClick={() => {
                      onSelectHighlightColor(col);
                      commitReflowAnnotation(
                        selectionPrompt.pageNumber,
                        'highlight',
                        col,
                        selectionPrompt.text,
                        selectionPrompt.contextText,
                        false
                      );
                    }}
                    className={`w-7 h-7 rounded-full ${HIGHLIGHT_STYLES[col].swatch} transition-transform ${
                      highlightColor === col
                        ? isEinkLight
                          ? 'ring-2 ring-black ring-offset-2 ring-offset-white scale-105'
                          : isEinkDark
                          ? 'ring-2 ring-white ring-offset-2 ring-offset-black scale-105'
                          : 'ring-2 ring-white ring-offset-2 ring-offset-[#14191F] scale-105'
                        : 'opacity-85 hover:opacity-100 hover:scale-105'
                    }`}
                  />
                ))}
              </div>

              <button
                type="button"
                aria-label="Dismiss selection toolbar"
                onClick={clearCustomSelection}
                className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg shrink-0 ${
                  isEinkDark
                    ? 'text-white hover:bg-white/15'
                    : isEinkLight
                    ? 'text-black hover:bg-black/10'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Row 2: Underline · Note · Flashcard · Copy */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {onCreateAnnotationFromReflow && (
                <button
                  type="button"
                  data-testid="reflow-select-underline"
                  onClick={() =>
                    commitReflowAnnotation(
                      selectionPrompt.pageNumber,
                      'underline',
                      highlightColor,
                      selectionPrompt.text,
                      selectionPrompt.contextText,
                      false
                    )
                  }
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 ${
                    isEinkDark
                      ? 'border border-white text-white hover:bg-white hover:text-black'
                      : isEinkLight
                      ? 'border border-black text-black hover:bg-black hover:text-white'
                      : 'bg-white/12 hover:bg-white/20 text-white'
                  }`}
                >
                  <UnderlineIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Underline</span>
                </button>
              )}

              {onCreateAnnotationFromReflow && (
                <button
                  type="button"
                  data-testid="reflow-select-note"
                  onClick={() =>
                    commitReflowAnnotation(
                      selectionPrompt.pageNumber,
                      'highlight',
                      highlightColor,
                      selectionPrompt.text,
                      selectionPrompt.contextText,
                      true
                    )
                  }
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 ${
                    isEinkDark
                      ? 'border border-white text-white hover:bg-white hover:text-black'
                      : isEinkLight
                      ? 'border border-black text-black hover:bg-black hover:text-white'
                      : 'bg-white/12 hover:bg-white/20 text-white'
                  }`}
                >
                  <StickyNote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Note</span>
                </button>
              )}

              {onCreateCardFromText && (
                <button
                  type="button"
                  data-testid="reflow-select-card"
                  onClick={() => {
                    onCreateCardFromText(selectionPrompt.pageNumber, selectionPrompt.text);
                    clearCustomSelection();
                  }}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 ${
                    isEinkDark
                      ? 'bg-white text-black'
                      : isEinkLight
                      ? 'bg-black text-white'
                      : 'bg-[#4DA897] text-[#0B0E11] hover:opacity-90'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>+ Card</span>
                </button>
              )}

              {onCompareAcrossBooks && (
                <button
                  type="button"
                  data-testid="reflow-select-compare"
                  onClick={() => {
                    onCompareAcrossBooks(selectionPrompt.text);
                    clearCustomSelection();
                  }}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 ${
                    isEinkDark
                      ? 'border border-white text-white hover:bg-white hover:text-black'
                      : isEinkLight
                      ? 'border border-black text-black hover:bg-black hover:text-white'
                      : 'bg-white/12 hover:bg-white/20 text-white'
                  }`}
                >
                  <Library className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Compare</span>
                </button>
              )}

              {onListenSelection && (
                <button
                  type="button"
                  data-testid="reflow-select-listen"
                  aria-label={isSpeakingSelection ? 'Stop reading selection aloud' : 'Read selection aloud'}
                  aria-pressed={isSpeakingSelection}
                  onClick={() => onListenSelection(selectionPrompt.text, selectionPrompt.pageNumber)}
                  className={`inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 ${
                    isSpeakingSelection
                      ? isEinkDark
                        ? 'bg-white text-black'
                        : isEinkLight
                        ? 'bg-black text-white'
                        : 'bg-[#4DA897]/25 text-[#7CD0BF]'
                      : isEinkDark
                      ? 'border border-white text-white hover:bg-white hover:text-black'
                      : isEinkLight
                      ? 'border border-black text-black hover:bg-black hover:text-white'
                      : 'bg-white/12 hover:bg-white/20 text-white'
                  }`}
                >
                  {isSpeakingSelection ? (
                    <Square className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{isSpeakingSelection ? 'Stop' : 'Listen'}</span>
                </button>
              )}

              <button
                type="button"
                aria-label="Copy selected text"
                onClick={() => {
                  const textToCopy = selectionPrompt.text;
                  clearCustomSelection();
                  if (textToCopy) {
                    void copyTextWithFallback(textToCopy).then((copied) => {
                      if (copied) onCopyPassage?.(textToCopy);
                    });
                  }
                }}
                className={`inline-flex items-center justify-center min-h-[38px] min-w-[38px] rounded-xl shrink-0 ${
                  isEinkDark
                    ? 'border border-white text-white hover:bg-white hover:text-black'
                    : isEinkLight
                    ? 'border border-black text-black hover:bg-black hover:text-white'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

      {/* Continuous EPUB-like single-column scroll stream */}
      <div
        ref={scrollContainerRef}
        onPointerDown={handleStreamPointerDown}
        onPointerMove={handleStreamPointerMove}
        onPointerUp={handleStreamPointerEnd}
        onPointerCancel={handleStreamPointerEnd}
        onContextMenu={(e) => {
          if (nativeAndroid || customSelectionRef.current) {
            e.preventDefault();
          }
        }}
        onMouseUp={nativeAndroid ? undefined : handleSelectionCheck}
        onTouchEnd={
          nativeAndroid
            ? undefined
            : () => {
                if (customSelectionRef.current) return;
                if (touchSelectionTimerRef.current !== null) {
                  window.clearTimeout(touchSelectionTimerRef.current);
                }
                touchSelectionTimerRef.current = window.setTimeout(handleSelectionCheck, 140);
              }
        }
        onClick={(e) => {
          if (e.detail > 1) return;
          if (Date.now() < suppressNextClickUntilRef.current) return;
          const target = e.target as HTMLElement | null;
          if (
            target?.closest(
              'button, a, input, textarea, [data-reflow-selection-handle], [data-reflow-annot-id]'
            )
          ) {
            return;
          }
          if (customSelectionRef.current || selectionPrompt) {
            clearCustomSelection();
            return;
          }
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
          if (pacerEnabled && tool === 'read' && onPacerSelectWord) {
            const wordEl = target?.closest<HTMLElement>('[data-pacer-word-idx]');
            if (wordEl) {
              const pgAttr = Number(wordEl.dataset.pacerPage);
              const idxAttr = Number(wordEl.dataset.pacerWordIdx);
              if (Number.isFinite(pgAttr) && Number.isFinite(idxAttr)) {
                onPacerSelectWord(pgAttr, idxAttr);
                return;
              }
            }
          }
          onToggleChrome();
        }}
        className={`flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-8 py-6 ${
          nativeAndroid ? 'vade-reflow-native-custom select-none' : 'select-text'
        } ${isCustomDragging ? 'touch-none' : ''}`}
      >
        <div
          ref={contentWrapperRef}
          className={`relative mx-auto w-full max-w-[68ch] space-y-6 ${pacerEnabled ? 'pb-32' : 'pb-20'}`}
          style={{
            fontFamily:
              fontFamily === 'serif'
                ? 'Georgia, "Fraunces", Cambria, "Times New Roman", serif'
                : 'var(--font-sans)',
            fontSize: `${fontSize}px`,
            lineHeight: lineHeightValue,
          }}
        >
          {/* Custom Word-Snap Reflow Selection Quads + Teardrop Drag Handles (zero native ActionMode conflict) */}
          {customSelection && customSelection.rects.length > 0 && (
            <>
              <svg
                data-testid="reflow-custom-selection-overlay"
                aria-hidden="true"
                className="pointer-events-none select-none absolute inset-0 w-full h-full z-20 overflow-visible"
                style={{
                  mixBlendMode: isNight || isEinkDark ? 'screen' : 'multiply',
                }}
              >
                {customSelection.rects.map((rc, idx) =>
                  customSelection.kind === 'underline' ? (
                    <rect
                      key={idx}
                      data-testid="reflow-custom-selection-rect"
                      x={rc.left.toFixed(1)}
                      y={(rc.top + rc.height - 2.5).toFixed(1)}
                      width={Math.max(4, rc.width).toFixed(1)}
                      height="2.5"
                      rx="1"
                      fill={customHighlightVisual.stroke}
                      opacity="0.92"
                    />
                  ) : (
                    <rect
                      key={idx}
                      data-testid="reflow-custom-selection-rect"
                      x={rc.left.toFixed(1)}
                      y={rc.top.toFixed(1)}
                      width={Math.max(4, rc.width).toFixed(1)}
                      height={Math.max(8, rc.height).toFixed(1)}
                      rx="3"
                      fill={customHighlightVisual.fill}
                      opacity={customHighlightVisual.opacity}
                    />
                  )
                )}
              </svg>

              {tool === 'read' && (
                <svg
                  data-testid="reflow-custom-selection-handles"
                  className="pointer-events-none select-none absolute inset-0 w-full h-full z-30 overflow-visible"
                >
                  {/* Start Teardrop Handle */}
                  <g
                    data-testid="reflow-selection-handle-start"
                    data-reflow-selection-handle="start"
                    data-active={activeReflowHandle === 'start' ? 'true' : 'false'}
                    role="slider"
                    aria-label="Reflow selection start handle"
                    transform={`translate(${customSelection.handles.start.x.toFixed(1)}, ${customSelection.handles.start.yBottom.toFixed(1)})`}
                    className="pointer-events-auto touch-none cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => handleReflowTeardropPointerDown('start', e)}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <line
                      x1={0}
                      y1={(-Math.max(10, customSelection.handles.start.yBottom - customSelection.handles.start.yTop)).toFixed(1)}
                      x2={0}
                      y2={2}
                      stroke={customHighlightVisual.halo}
                      strokeWidth={4.2}
                      strokeLinecap="round"
                    />
                    <line
                      x1={0}
                      y1={(-Math.max(10, customSelection.handles.start.yBottom - customSelection.handles.start.yTop)).toFixed(1)}
                      x2={0}
                      y2={2}
                      stroke={customHighlightVisual.accent}
                      strokeWidth={2.4}
                      strokeLinecap="round"
                    />
                    <path
                      d="M 0 0 L 0 9.5 A 8.5 8.5 0 1 1 -9.35 5.68 Z"
                      fill={customHighlightVisual.accent}
                      stroke={customHighlightVisual.halo}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      transform={
                        activeReflowHandle === 'start'
                          ? 'translate(-5 10) scale(1.16) translate(5 -10)'
                          : undefined
                      }
                    />
                    <circle cx={-5} cy={10} r={24} fill="transparent" />
                  </g>

                  {/* End Teardrop Handle */}
                  <g
                    data-testid="reflow-selection-handle-end"
                    data-reflow-selection-handle="end"
                    data-active={activeReflowHandle === 'end' ? 'true' : 'false'}
                    role="slider"
                    aria-label="Reflow selection end handle"
                    transform={`translate(${customSelection.handles.end.x.toFixed(1)}, ${customSelection.handles.end.yBottom.toFixed(1)})`}
                    className="pointer-events-auto touch-none cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => handleReflowTeardropPointerDown('end', e)}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <line
                      x1={0}
                      y1={(-Math.max(10, customSelection.handles.end.yBottom - customSelection.handles.end.yTop)).toFixed(1)}
                      x2={0}
                      y2={2}
                      stroke={customHighlightVisual.halo}
                      strokeWidth={4.2}
                      strokeLinecap="round"
                    />
                    <line
                      x1={0}
                      y1={(-Math.max(10, customSelection.handles.end.yBottom - customSelection.handles.end.yTop)).toFixed(1)}
                      x2={0}
                      y2={2}
                      stroke={customHighlightVisual.accent}
                      strokeWidth={2.4}
                      strokeLinecap="round"
                    />
                    <path
                      d="M 0 0 L 0 9.5 A 8.5 8.5 0 1 0 9.35 5.68 Z"
                      fill={customHighlightVisual.accent}
                      stroke={customHighlightVisual.halo}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      transform={
                        activeReflowHandle === 'end'
                          ? 'translate(5 10) scale(1.16) translate(-5 -10)'
                          : undefined
                      }
                    />
                    <circle cx={5} cy={10} r={24} fill="transparent" />
                  </g>
                </svg>
              )}
            </>
          )}
          {windowRange.start > 1 && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setWindowRange((prev) => ({
                    start: Math.max(1, prev.start - 3),
                    end: prev.end,
                  }));
                }}
                className="rounded-xl border border-current/25 px-3.5 py-1.5 text-xs font-medium hover:bg-current/10"
              >
                Load earlier pages (p. {Math.max(1, windowRange.start - 3)}–{windowRange.start - 1})
              </button>
            </div>
          )}

          {renderedPages.map((p) => (
            <ReflowPageSection
              key={p}
              pageNumber={p}
              totalPages={totalPages}
              entry={cacheRef.current.get(p)}
              rawVadeAnnots={vadeAnnotationsByPage.get(p) ?? EMPTY_REFLOW_PAGE_ANNOTS}
              openingTopic={topicBreaks.topicByStartPage.get(p)}
              paperMode={paperMode}
              mutedClass={mutedClass}
              isEinkLight={isEinkLight}
              isEinkDark={isEinkDark}
              isNight={isNight}
              bionicReading={bionicReading}
              pacerEnabled={pacerEnabled}
              onSelectAnnotation={onSelectAnnotation}
              onOpenLightbox={setActiveLightboxMedia}
              onRegisterNode={handleRegisterPageNode}
              onPageWordsComputed={handlePageWordsComputed}
            />
          ))}

          {windowRange.end < totalPages && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                data-testid="reflow-load-more-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setWindowRange((prev) => ({
                    start: prev.start,
                    end: Math.min(totalPages, prev.end + 4),
                  }));
                }}
                className="rounded-xl border border-current/25 px-4 py-2 text-xs font-semibold hover:bg-current/10"
              >
                Continue to page {windowRange.end + 1}…
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Tap-to-Zoom Lightbox for Cropped Tables, Embedded Figures, and Original Page Peeks */}
      {activeLightboxMedia && (
        <ReaderMediaLightbox
          media={activeLightboxMedia}
          pdfDoc={pdfDoc}
          paperMode={paperMode}
          cachedFullPageUrl={
            activeLightboxMedia.mode === 'full-page'
              ? peekCacheRef.current.get(activeLightboxMedia.pageNumber)
              : undefined
          }
          onCacheFullPageUrl={handleCacheFullPagePeek}
          onClose={() => setActiveLightboxMedia(null)}
          onOpenInPageView={onOpenPageInLayout}
        />
      )}
    </div>
  );
});

ReaderReflowView.displayName = 'ReaderReflowView';
