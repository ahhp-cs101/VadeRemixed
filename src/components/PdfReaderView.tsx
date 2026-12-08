import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  Minimize2,
  SkipForward,
  Undo2,
  X,
} from 'lucide-react';
import type {
  BookBookmarkCategory,
  ConfidenceLevel,
  DisplayTheme,
  HighlightColor,
  ImageOcclusionMask,
  JobAlertItem,
  PdfAnnotation,
  PdfInkPoint,
  PdfRect,
  ReaderPaperMode,
  ReaderScrollMode,
  StudyCard,
  TextbookMeta,
  TopicSection,
} from '../types/vade';
import {
  evaluateEinkTapZone,
  getDefaultReaderPaperMode,
  mapHardwareKeyToPageAction,
} from '../lib/displayTheme';
import {
  pdfTopYToFraction,
  popJumpHistory,
  pushJumpHistory,
  resolveNamedAction,
  type PdfInternalLink,
  type PdfJumpHistoryEntry,
} from '../lib/pdfInternalLinks';
import {
  getPdfBlob,
  saveCardImageBlob,
  savePdfBlob,
} from '../lib/vadeStorage';
import {
  isNativeAndroid,
  readFullPdfBytesFromNativeSaf,
  type ReaderOrientationMode,
  setNativePdfReaderActive,
  setNativeSystemBarsVisible,
  setReaderOrientation,
  writePdfBytesInPlaceToNativeSaf,
} from '../lib/nativeSafBridge';
import { copyTextWithFallback } from '../lib/clipboard';
import {
  computeBookProgress,
  findTopicForPage,
} from '../lib/topicEngine';
import { buildTopicBreakIndex } from '../lib/topicBreaks';
import { useBackHandler } from '../lib/backNavigation';
import {
  clampPdfZoom,
  computeFocalScrollPosition,
  computePinchZoom,
  formatZoomPercent,
  MAX_PDF_ZOOM,
  stepPdfZoom,
} from '../lib/pdfZoom';
import { evaluatePageSwipe } from '../lib/pdfSwipe';
import { extractCanonicalPositionedTextItems } from '../lib/pdfCoordinateTransform';
import {
  extractTextForPdfRects,
  type PositionedPdfTextItem,
} from '../lib/pdfTextExtract';
import {
  buildPageWordSpatialIndex,
  hitTestWordAtPdfPoint,
  type PageWordSpatialIndex,
} from '../lib/pdfWordSelection';
import {
  computeInkStrokeBounds,
  normalizeHighlightRects,
  shouldAcceptAnnotationPointer,
  simplifyInkStroke,
} from '../lib/annotationGeometry';
import {
  EMPTY_ANNOTATION_HISTORY,
  describeAnnotationHistoryStep,
  popRedoAnnotationAction,
  popUndoAnnotationAction,
  pushAnnotationAction,
  type AnnotationHistoryAction,
  type AnnotationHistoryState,
} from '../lib/annotationHistory';
import {
  buildOcclusionStudyCards,
  type OcclusionCardMode,
} from '../lib/imageOcclusion';
import { canvasToWebpBlob } from '../lib/cardImageCodec';
import {
  buildStraightLineHighlightBox,
  type ColumnSnapState,
  computeColumnSnapTarget,
  findHitInkStrokeAnnotation,
} from '../lib/pdfSmartViewport';
import type { IndexedPageTextEntry } from '../lib/searchIndexEngine';
import {
  canUseTwoPageSpread,
  stepSpreadPage,
} from '../lib/readerSpread';
import {
  addOrUpdateBookmark,
  applyBookmarksToBook,
  findBookmarkForPage,
  removeBookmark,
} from '../lib/readerBookmarks';
import { usePdfDocumentLifecycle } from '../hooks/usePdfDocumentLifecycle';
import { nowPerfMs } from '../lib/pageFlipPerf';
import type { OpenReaderTab } from '../lib/pdfDocumentPool';
import { HIGHLIGHT_STYLES, type ReaderTool } from './reader/highlightPalette';
import { ReaderTopBar } from './reader/ReaderTopBar';
import { ReaderAnnotationLayer } from './reader/ReaderAnnotationLayer';
import {
  ReaderSelectionOverlay,
  type ReaderSelectionOverlayHandle,
} from './reader/ReaderSelectionOverlay';
import { ReaderSelectionActionBar } from './reader/ReaderSelectionActionBar';
import { ReaderAnnotationInspector } from './reader/ReaderAnnotationInspector';
import { ReaderBookmarksDrawer } from './reader/ReaderBookmarksDrawer';
import { ReaderSpreadSecondaryPage } from './reader/ReaderSpreadSecondaryPage';
import { ReaderBottomDock } from './reader/ReaderBottomDock';
import { ReaderToolsSheet } from './reader/ReaderToolsSheet';
import { ReaderReflowView } from './reader/ReaderReflowView';
import { ReaderVerticalScrollView } from './reader/ReaderVerticalScrollView';
import { ReaderTopicDivider } from './reader/ReaderTopicDivider';
import { ReaderCrossLookupDrawer } from './reader/ReaderCrossLookupDrawer';
import { ReaderFocusRuler } from './reader/ReaderFocusRuler';
import { ReaderPdfBionicOverlay } from './reader/ReaderPdfBionicOverlay';
import { ReaderPdfWordGlowOverlay } from './reader/ReaderPdfWordGlowOverlay';
import { ReaderWordPacerDock } from './reader/ReaderWordPacerDock';
import { ReaderSpeechRuleModal } from './reader/ReaderSpeechRuleModal';
import {
  ReaderCardComposerModal,
  ReaderCompleteSectionModal,
  ReaderSavePdfModal,
  ReaderTocPanel,
  type ReaderSnipDraft,
} from './reader/ReaderOverlays';
import {
  DEFAULT_READING_RULER_CONFIG,
  loadReadingRulerConfig,
  saveReadingRulerConfig,
  type ReadingRulerConfig,
  type ReflowTypographyMetrics,
} from '../lib/readingRuler';
import {
  clampPacerWpm,
  computePacerChunkDwellMs,
  findFirstReadableWordIndex,
  findLastReadableChunkStartIndex,
  findNextReadableWordIndex,
  loadBionicConfig,
  loadWordPacerConfig,
  resolveReadableWordRange,
  saveBionicConfig,
  saveWordPacerConfig,
  type BionicReadingConfig,
  type BionicStrength,
  type PacerChunkSize,
  type WordPacerConfig,
} from '../lib/bionicReading';
import { createPacerCursorStore } from '../lib/pacerCursorStore';
import type { ReaderHandedness } from '../lib/ergonomicsPreferences';
import {
  loadSpeechPreferences,
  saveSpeechPreferences,
  stepSpeechRate,
  type SpeechPreferences,
  type WordGlowDockMode,
} from '../lib/speechPreferences';
import {
  buildPageSpeechChunks,
  type SpeechSentenceChunk,
} from '../lib/clinicalSpeechNormalizer';
import {
  openAndroidTtsSettings,
  speakClinicalPassage,
  startHybridSpeechSession,
  stopAllActiveVadeSpeech,
  type SpeechEngineSource,
  type SpeechPlaybackStatus,
  type SpeechSessionHandle,
  type SpeechUnavailableInfo,
} from '../lib/hybridSpeechEngine';
import { extractPdfPageReflowContent } from '../lib/pdfReaderEngine';
import { extractReflowPageWordTokens } from '../lib/pdfReflowEngine';

export interface CrossBookReturnEntry {
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  topicId?: string;
  reflowMode?: boolean;
}

interface ReaderTabSnapshot {
  bookId: string;
  pageNumber: number;
  scrollTop?: number;
  zoom?: number;
  topicId?: string;
  reflowMode?: boolean;
}

interface PdfReaderViewProps {
  book: TextbookMeta;
  initialPage: number;
  initialReflowMode?: boolean;
  initialScrollTop?: number;
  initialZoom?: number;
  activeTopicId?: string;
  targetYFraction?: number;
  targetPassageLabel?: string;
  annotations: PdfAnnotation[];
  topicCards: StudyCard[];
  allBooks?: TextbookMeta[];
  allAnnotations?: PdfAnnotation[];
  allCards?: StudyCard[];
  indexedPagesByBook?: Record<string, IndexedPageTextEntry[]>;
  openTabs?: OpenReaderTab[];
  crossBookReturnEntry?: CrossBookReturnEntry | null;
  displayTheme: DisplayTheme;
  readerHandedness?: ReaderHandedness;
  onChangeDisplayTheme: (theme: DisplayTheme) => void;
  onBack: () => void;
  onSwitchTab?: (targetBookId: string, outgoingSnapshot?: ReaderTabSnapshot) => void;
  onAddTab?: (targetBookId: string, outgoingSnapshot?: ReaderTabSnapshot) => void;
  onCloseTab?: (bookIdToClose: string) => void;
  onPageChange: (page: number, visitedPagesBatch?: number[]) => void;
  onAddAnnotation: (ann: PdfAnnotation) => void;
  onUpdateAnnotation: (ann: PdfAnnotation) => void;
  onDeleteAnnotation: (id: string) => void;
  onMarkAnnotationsSynced: (bookId: string, updatedFileSizeBytes?: number) => void;
  onUpdateBook: (updated: TextbookMeta) => void;
  onRelinkPdf?: (bookId: string) => void;
  onAddCard: (card: Omit<StudyCard, 'id' | 'createdAt' | 'stabilityDays' | 'difficulty' | 'reps' | 'lapses' | 'dueAt'>) => void;
  onAddCards: (cards: Omit<StudyCard, 'id' | 'createdAt' | 'stabilityDays' | 'difficulty' | 'reps' | 'lapses' | 'dueAt'>[]) => void;
  onCompleteTopic: (bookId: string, topicId: string, confidence: ConfidenceLevel, cardsCount: number) => void;
  onToggleTopicComplete?: (bookId: string, topicId: string) => 'completed' | 'unread' | null;
  onMarkTopicUnread?: (bookId: string, topicId: string) => void;
  onExcludeTopic: (bookId: string, topicId: string) => void;
  onOpenGlobalSearch: () => void;
  speechPreferences?: SpeechPreferences;
  onChangeSpeechPreferences?: (
    next: SpeechPreferences | ((prev: SpeechPreferences) => SpeechPreferences)
  ) => void;
  onCrossBookJump?: (
    target: { bookId: string; pageNumber: number; topicId?: string },
    origin: CrossBookReturnEntry
  ) => void;
  onReturnToOriginBook?: () => void;
  onRequestLoadIndexedPages?: () => void;
  onOpenIndexSettings?: () => void;
  onPassivePageIndexed?: (bookId: string, pageNumber: number) => void;
  onJobError?: (alert: JobAlertItem) => void;
}

type SnipDraft = ReaderSnipDraft;

export const PdfReaderView: React.FC<PdfReaderViewProps> = ({
  book,
  initialPage,
  initialReflowMode = false,
  initialScrollTop,
  initialZoom,
  activeTopicId,
  targetYFraction,
  targetPassageLabel,
  annotations,
  topicCards,
  allBooks,
  allAnnotations,
  allCards,
  indexedPagesByBook,
  openTabs,
  crossBookReturnEntry,
  displayTheme,
  readerHandedness = 'right',
  onChangeDisplayTheme,
  onBack,
  onSwitchTab,
  onAddTab,
  onCloseTab,
  onPageChange,
  onAddAnnotation,
  onUpdateAnnotation,
  onDeleteAnnotation,
  onMarkAnnotationsSynced,
  onUpdateBook,
  onRelinkPdf,
  onAddCard,
  onAddCards,
  onCompleteTopic,
  onToggleTopicComplete,
  onMarkTopicUnread,
  onExcludeTopic,
  onOpenGlobalSearch,
  speechPreferences: speechPrefsProp,
  onChangeSpeechPreferences,
  onCrossBookJump,
  onReturnToOriginBook,
  onRequestLoadIndexedPages,
  onOpenIndexSettings,
  onPassivePageIndexed,
  onJobError,
}) => {
  const [pageNumber, setPageNumber] = useState<number>(initialPage);
  const [zoom, setZoom] = useState<number>(() =>
    typeof initialZoom === 'number' && Number.isFinite(initialZoom)
      ? clampPdfZoom(initialZoom)
      : 1.0
  );
  const [paperMode, setPaperMode] = useState<ReaderPaperMode>(() =>
    getDefaultReaderPaperMode(displayTheme)
  );
  const [reflowMode, setReflowMode] = useState<boolean>(initialReflowMode);
  const reflowModeRef = useRef<boolean>(reflowMode);
  reflowModeRef.current = reflowMode;
  const [showCrossLookupDrawer, setShowCrossLookupDrawer] = useState<boolean>(false);
  const [crossLookupInitialQuery, setCrossLookupInitialQuery] = useState<string>('');
  const [scrollMode, setScrollMode] = useState<ReaderScrollMode>(() => {
    try {
      return localStorage.getItem('vade_reader_scroll_mode') === 'horizontal'
        ? 'horizontal'
        : 'vertical';
    } catch {
      return 'vertical';
    }
  });
  const [pageFlipAnim, setPageFlipAnim] = useState<{
    dir: 'next' | 'prev';
    nonce: number;
  } | null>(null);
  const [einkTapZones, setEinkTapZones] = useState<boolean>(true);
  const [einkRefreshing, setEinkRefreshing] = useState<boolean>(false);
  const [tool, setTool] = useState<ReaderTool>('read');
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('amber');
  const [straightLineHighlight, setStraightLineHighlight] = useState<boolean>(false);
  const [penSubTool, setPenSubTool] = useState<'draw' | 'erase'>('draw');
  const [penStrokeWidth, setPenStrokeWidth] = useState<number>(2.6);
  const [palmRejection, setPalmRejection] = useState<boolean>(false);
  const [stylusDetected, setStylusDetected] = useState<boolean>(false);
  const [annotHistory, setAnnotHistory] = useState<AnnotationHistoryState>(
    EMPTY_ANNOTATION_HISTORY
  );
  const annotHistoryRef = useRef<AnnotationHistoryState>(annotHistory);
  annotHistoryRef.current = annotHistory;

  // Automatic Margin Crop & 2-Column Smart Snap Zoom
  const [autoCropMargins, setAutoCropMargins] = useState<boolean>(false);
  const [columnSnap, setColumnSnap] = useState<ColumnSnapState>('full');

  // Reading Ruler / Focus Mask (works across PDF Scroll, Page Flip, and Text Reflow)
  const [readingRuler, setReadingRuler] = useState<ReadingRulerConfig>(() =>
    loadReadingRulerConfig()
  );
  const [reflowTypography, setReflowTypography] = useState<ReflowTypographyMetrics>({
    fontSize: 17,
    lineHeight: 1.68,
  });
  const updateReadingRuler = useCallback(
    (updater: (prev: ReadingRulerConfig) => ReadingRulerConfig) => {
      setReadingRuler((prev) => {
        const next = updater(prev);
        saveReadingRulerConfig(next);
        return next;
      });
    },
    []
  );

  // Bionic Reading (Reflow Mode) & Word-by-Word Glow Pacer (Reflow + All PDF Views)
  const [bionicReading, setBionicReading] = useState<BionicReadingConfig>(() =>
    loadBionicConfig()
  );
  const updateBionicReading = useCallback(
    (updater: (prev: BionicReadingConfig) => BionicReadingConfig) => {
      setBionicReading((prev) => {
        const next = updater(prev);
        saveBionicConfig(next);
        return next;
      });
    },
    []
  );

  const [wordPacer, setWordPacer] = useState<WordPacerConfig>(() =>
    loadWordPacerConfig()
  );
  const updateWordPacer = useCallback(
    (updater: (prev: WordPacerConfig) => WordPacerConfig) => {
      setWordPacer((prev) => {
        const next = updater(prev);
        saveWordPacerConfig(next);
        return next;
      });
    },
    []
  );
  const [pacerIsPlaying, setPacerIsPlaying] = useState<boolean>(false);
  const pacerIsPlayingRef = useRef<boolean>(pacerIsPlaying);
  pacerIsPlayingRef.current = pacerIsPlaying;
  const [pacerActivePage, setPacerActivePage] = useState<number>(initialPage);
  const pacerActivePageRef = useRef<number>(pacerActivePage);
  pacerActivePageRef.current = pacerActivePage;
  const pacerCursorStore = useMemo(() => createPacerCursorStore(initialPage), []);
  const pacerPageWordsRef = useRef<Map<number, ReadonlyArray<{ text: string }>>>(new Map());
  const pacerPendingTargetRef = useRef<{ page: number; edge: 'first' | 'last' } | null>(null);
  const [pacerWordsVersion, setPacerWordsVersion] = useState<number>(0);
  const lastHorizontalFocusNonceRef = useRef<number>(0);

  const syncPacerCursor = useCallback(
    (page: number, wordIndex: number | null, bumpFocus = false) => {
      if (page !== pacerActivePageRef.current) {
        pacerActivePageRef.current = page;
        setPacerActivePage(page);
      }
      pacerCursorStore.setCursor(page, wordIndex, bumpFocus);
    },
    [pacerCursorStore]
  );

  // Smart Medical Speech state (synced with Workspace Preferences when provided)
  const [localSpeechPrefs, setLocalSpeechPrefs] = useState<SpeechPreferences>(() =>
    speechPrefsProp ?? loadSpeechPreferences()
  );
  const effectiveSpeechPrefs = speechPrefsProp ?? localSpeechPrefs;
  const speechPrefsRef = useRef<SpeechPreferences>(effectiveSpeechPrefs);
  speechPrefsRef.current = effectiveSpeechPrefs;

  const updateSpeechPrefs = useCallback(
    (updater: SpeechPreferences | ((prev: SpeechPreferences) => SpeechPreferences)) => {
      if (onChangeSpeechPreferences) {
        onChangeSpeechPreferences(updater);
        return;
      }
      setLocalSpeechPrefs((prev) => {
        const nextRaw = typeof updater === 'function' ? updater(prev) : updater;
        return saveSpeechPreferences(nextRaw);
      });
    },
    [onChangeSpeechPreferences]
  );

  const [speechStatus, setSpeechStatus] = useState<SpeechPlaybackStatus>('idle');
  const speechStatusRef = useRef<SpeechPlaybackStatus>(speechStatus);
  speechStatusRef.current = speechStatus;
  const effectiveWordPacerChunkSize: PacerChunkSize =
    effectiveSpeechPrefs.dockMode === 'speech' || speechStatus !== 'idle'
      ? 1
      : wordPacer.chunkSize;
  const effectiveSurfaceWordPacer = useMemo<WordPacerConfig>(
    () =>
      effectiveWordPacerChunkSize === wordPacer.chunkSize
        ? wordPacer
        : { ...wordPacer, chunkSize: effectiveWordPacerChunkSize },
    [wordPacer, effectiveWordPacerChunkSize]
  );
  const [speechActiveSource, setSpeechActiveSource] = useState<SpeechEngineSource | null>(null);
  const [isSpeakingSelection, setIsSpeakingSelection] = useState<boolean>(false);
  const [showSpeechRuleModal, setShowSpeechRuleModal] = useState<boolean>(false);
  const [speechRuleInitialTerm, setSpeechRuleInitialTerm] = useState<string>('');
  const speechSessionRef = useRef<SpeechSessionHandle | null>(null);
  const speechSessionChunksRef = useRef<SpeechSentenceChunk[]>([]);
  const speechSessionChunkIdxRef = useRef<number>(0);
  const speechSessionPageRef = useRef<number>(initialPage);
  const speechRunNonceRef = useRef<number>(0);
  const selectionSpeechSessionRef = useRef<SpeechSessionHandle | null>(null);
  const speechFallbackNotifiedRef = useRef<boolean>(false);

  const selectionSpeechNonceRef = useRef<number>(0);
  const lastAppliedSpeechNotationRef = useRef<{
    expandClinicalNotation: boolean;
    customJson: string;
  }>({
    expandClinicalNotation: effectiveSpeechPrefs.expandClinicalNotation,
    customJson: JSON.stringify(effectiveSpeechPrefs.customPronunciations),
  });

  const stopDockSpeech = useCallback(() => {
    speechRunNonceRef.current += 1;
    if (speechSessionRef.current) {
      speechSessionRef.current.stop();
      speechSessionRef.current = null;
    }
    speechSessionChunksRef.current = [];
    speechSessionChunkIdxRef.current = 0;
    setSpeechStatus('idle');
    setSpeechActiveSource(null);
  }, []);

  const stopSelectionSpeech = useCallback(() => {
    selectionSpeechNonceRef.current += 1;
    if (selectionSpeechSessionRef.current) {
      selectionSpeechSessionRef.current.stop();
      selectionSpeechSessionRef.current = null;
    }
    setIsSpeakingSelection(false);
  }, []);

  useEffect(() => {
    return () => {
      speechRunNonceRef.current += 1;
      selectionSpeechNonceRef.current += 1;
      stopAllActiveVadeSpeech();
      speechSessionRef.current = null;
      selectionSpeechSessionRef.current = null;
    };
  }, [book.id]);

  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const erasedIdsInDragRef = useRef<Set<string>>(new Set());

  const isEinkLight = paperMode === 'eink';
  const isEinkDark = paperMode === 'eink-dark';
  const isEinkReader = isEinkLight || isEinkDark;
  const nightPaper = paperMode === 'night';

  useEffect(() => {
    try {
      localStorage.setItem('vade_reader_scroll_mode', scrollMode);
    } catch {
      // Ignore storage quota errors
    }
  }, [scrollMode]);

  // Keep reader paper synced when global DisplayTheme changes (e.g. toggling E-Ink / E-Ink Dark)
  useEffect(() => {
    setPaperMode(getDefaultReaderPaperMode(displayTheme));
  }, [displayTheme]);

  const openCrossLookup = useCallback(
    (seedQuery = '') => {
      setShowOverflowMenu(false);
      setCrossLookupInitialQuery(seedQuery.trim().slice(0, 120));
      setShowCrossLookupDrawer(true);
      onRequestLoadIndexedPages?.();
    },
    [onRequestLoadIndexedPages]
  );

  const handleSelectPaperMode = useCallback(
    (nextMode: ReaderPaperMode) => {
      setPaperMode(nextMode);
      if (nextMode === 'eink') {
        onChangeDisplayTheme('eink');
      } else if (nextMode === 'eink-dark') {
        onChangeDisplayTheme('eink-dark');
      } else if (displayTheme === 'eink' || displayTheme === 'eink-dark') {
        onChangeDisplayTheme(nextMode === 'night' ? 'dark' : 'light');
      }
    },
    [displayTheme, onChangeDisplayTheme]
  );

  const triggerEinkFullRefresh = useCallback(() => {
    setEinkRefreshing(true);
    window.setTimeout(() => {
      setEinkRefreshing(false);
    }, 160);
  }, []);

  const [jumpHistory, setJumpHistory] = useState<PdfJumpHistoryEntry[]>([]);
  const jumpHistoryRef = useRef<PdfJumpHistoryEntry[]>([]);
  jumpHistoryRef.current = jumpHistory;
  const [activeLinkLanding, setActiveLinkLanding] = useState<{
    pageNumber: number;
    destTopPdfY?: number;
    yFraction?: number;
    label: string;
    nonce: number;
  } | null>(null);
  const activeLinkLandingRef = useRef<{
    pageNumber: number;
    destTopPdfY?: number;
    yFraction?: number;
    label: string;
    nonce: number;
  } | null>(null);
  activeLinkLandingRef.current = activeLinkLanding;
  const [markerDismissed, setMarkerDismissed] = useState(false);

  // Direct-DOM 60fps pinch-to-zoom feedback ref (commits to crisp render on lift without per-frame React re-renders)
  const pinchBadgeRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const pendingScrollRestoreRef = useRef<{ scrollLeft: number; scrollTop: number } | null>(null);
  const lastAutoScrolledKeyRef = useRef<string | null>(null);

  // Drag state for Highlight Box, Underline Box, or Diagram Snip
  const [dragBox, setDragBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const dragOverlayRef = useRef<HTMLDivElement>(null);
  const [isActiveAnnotationStroke, setIsActiveAnnotationStroke] = useState(false);

  // Freehand Pen / Stylus active ink stroke state
  const [liveInkStroke, setLiveInkStroke] = useState<PdfInkPoint[] | null>(null);
  const liveInkStrokeRef = useRef<PdfInkPoint[] | null>(null);
  const autoInkPointerIdRef = useRef<number | null>(null);
  const lastStylusSeenAtRef = useRef<number>(0);

  // Read Mode 320ms stationary long-press word-snap trigger (alongside instant double-tap)
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  // Native Android bypasses fragile Chromium DOM selection / system ActionMode in favor of custom word-snap handles
  const nativeAndroid = useMemo(() => isNativeAndroid(), []);

  // Text selection popover state
  const [selectionDraft, setSelectionDraft] = useState<{
    text: string;
    rects: PdfRect[];
    pageNumber?: number;
    anchorRect?: DOMRect;
  } | null>(null);
  const selectionDraftRef = useRef(selectionDraft);
  selectionDraftRef.current = selectionDraft;
  const [selectionClearNonce, setSelectionClearNonce] = useState(0);

  // 60fps imperative direct-DOM custom selection + 1-swipe word-snap highlight overlay
  const selectionOverlayRef = useRef<ReaderSelectionOverlayHandle | null>(null);
  const [isSelectionDragging, setIsSelectionDragging] = useState(false);
  const spatialIndexCacheRef = useRef<{
    itemsRef: PositionedPdfTextItem[];
    pdfWidth: number;
    pdfHeight: number;
    bookTitle?: string;
    topicTitle?: string;
    index: PageWordSpatialIndex;
  } | null>(null);
  const activeSwipeHighlightPointerRef = useRef<number | null>(null);
  const suppressNextTapUntilRef = useRef<number>(0);

  const cancelPendingLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  const clearTextSelection = useCallback(() => {
    cancelPendingLongPress();
    activeSwipeHighlightPointerRef.current = null;
    selectionOverlayRef.current?.clear();
    setSelectionClearNonce((n) => n + 1);
    setIsSelectionDragging(false);
    setSelectionDraft(null);
    window.getSelection()?.removeAllRanges();
  }, [cancelPendingLongPress]);

  useEffect(() => {
    return () => {
      cancelPendingLongPress();
    };
  }, [cancelPendingLongPress]);

  const handleSelectionDraggingChange = useCallback((dragging: boolean) => {
    setIsSelectionDragging(dragging);
    if (!dragging) {
      suppressNextTapUntilRef.current = Date.now() + 450;
    }
  }, []);

  const bookTitleRef = useRef<string>(book.title);
  bookTitleRef.current = book.title;
  const bookTopicsRef = useRef<TopicSection[]>(book.topics);
  bookTopicsRef.current = book.topics;

  const getPageSpatialIndex = useCallback((): PageWordSpatialIndex => {
    const vp = pageViewportRef.current;
    const pdfWidth = vp?.pdfWidth ?? 612;
    const pdfHeight = vp?.pdfHeight ?? 792;
    const bookTitle = bookTitleRef.current;
    const topicTitle = findTopicForPage(
      bookTopicsRef.current,
      pageNumberRef.current,
      activeTopicId
    )?.title;
    const items = pageTextItemsRef.current;
    const cached = spatialIndexCacheRef.current;
    if (
      cached &&
      cached.itemsRef === items &&
      cached.pdfWidth === pdfWidth &&
      cached.pdfHeight === pdfHeight &&
      cached.bookTitle === bookTitle &&
      cached.topicTitle === topicTitle
    ) {
      return cached.index;
    }
    const index = buildPageWordSpatialIndex(items, pdfWidth, {
      pdfHeight,
      bookTitle,
      topicTitle,
    });
    spatialIndexCacheRef.current = {
      itemsRef: items,
      pdfWidth,
      pdfHeight,
      bookTitle,
      topicTitle,
      index,
    };
    return index;
  }, [activeTopicId]);

  // Drawers & Modals
  const [showToc, setShowToc] = useState(false);
  const [showBookmarksDrawer, setShowBookmarksDrawer] = useState(false);
  const [twoPageSpread, setTwoPageSpread] = useState(false);
  const [showCardModal, setShowCardModal] = useState(false);
  const [cardFront, setCardFront] = useState('');
  const [cardBack, setCardBack] = useState('');
  const [snipDraft, setSnipDraft] = useState<SnipDraft | null>(null);
  const [occlusionMasks, setOcclusionMasks] = useState<ImageOcclusionMask[]>([]);
  const [occlusionCardMode, setOcclusionCardMode] = useState<OcclusionCardMode>('all_in_one');
  const [cardSaving, setCardSaving] = useState(false);
  const [cardError, setCardError] = useState('');

  const [showCompleteSheet, setShowCompleteSheet] = useState(false);
  const [selectedConfidence, setSelectedConfidence] = useState<ConfidenceLevel>('solid');
  const [quickPearlFront, setQuickPearlFront] = useState('');
  const [quickPearlBack, setQuickPearlBack] = useState('');
  const [completeError, setCompleteError] = useState('');

  const [showSaveSheet, setShowSaveSheet] = useState(false);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    id: number;
    text: string;
    canUndo?: boolean;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const [activeAnnotNoteId, setActiveAnnotNoteId] = useState<string | null>(null);
  const activeAnnotNoteIdRef = useRef<string | null>(activeAnnotNoteId);
  activeAnnotNoteIdRef.current = activeAnnotNoteId;
  const [autoEditAnnotNote, setAutoEditAnnotNote] = useState(false);
  const [reflowSelectedAnnot, setReflowSelectedAnnot] = useState<PdfAnnotation | null>(null);
  const [reflowSelectionActive, setReflowSelectionActive] = useState(false);
  const reflowSelectionActiveRef = useRef<boolean>(reflowSelectionActive);
  reflowSelectionActiveRef.current = reflowSelectionActive;
  const [secondaryEmbeddedAnnots, setSecondaryEmbeddedAnnots] = useState<PdfAnnotation[]>([]);

  // Immersive mode & auto-hide chrome, orientation toggle, and topic boundary hint
  const [chromeVisible, setChromeVisible] = useState(true);
  const [measuredTopBarHeight, setMeasuredTopBarHeight] = useState<number | null>(null);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const immersiveModeRef = useRef<boolean>(immersiveMode);
  immersiveModeRef.current = immersiveMode;
  const [chromeActivityNonce, setChromeActivityNonce] = useState(0);
  const [orientationMode, setOrientationMode] = useState<ReaderOrientationMode>('auto');
  const [isLandscapeViewport, setIsLandscapeViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > window.innerHeight : false
  );
  const [viewportHeight, setViewportHeight] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 900
  );
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 680
  );
  const [swipeHint, setSwipeHint] = useState<{
    direction: 'next' | 'prev';
    targetPage: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const readerStageRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const verticalScrollTopRef = useRef<number>(initialScrollTop ?? 0);
  const pageContainerRef = useRef<HTMLDivElement>(null);
  const pageTextItemsRef = useRef<PositionedPdfTextItem[]>([]);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const prevPageRef = useRef<number>(initialPage);
  const pageNumberRef = useRef<number>(pageNumber);
  pageNumberRef.current = pageNumber;
  const pageFlipRequestedAtRef = useRef<number>(nowPerfMs());
  const pendingVisitedPagesRef = useRef<Set<number>>(new Set());
  const lastFlushedPageRef = useRef<number>(initialPage);
  const lastSyncedBookIdRef = useRef<string>(book.id);
  const persistTimerRef = useRef<number | null>(null);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const toolRef = useRef<ReaderTool>(tool);
  toolRef.current = tool;
  const palmRejectionRef = useRef<boolean>(palmRejection);
  palmRejectionRef.current = palmRejection;
  const lastScrollTopRef = useRef<number>(0);
  const ignoreScrollHideUntilRef = useRef<number>(0);
  const lastPinchEndAtRef = useRef<number>(0);
  const lastSwipeFlipAtRef = useRef<number>(0);

  const flushPendingPagePersistence = useCallback(() => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const currentPg = pageNumberRef.current;
    const pendingSet = pendingVisitedPagesRef.current;
    if (pendingSet.size === 0 && currentPg === lastFlushedPageRef.current) {
      return;
    }
    const batch = Array.from(pendingSet);
    pendingSet.clear();
    lastFlushedPageRef.current = currentPg;
    onPageChangeRef.current(currentPg, batch);
  }, []);

  const handleExitReader = useCallback(() => {
    flushPendingPagePersistence();
    onBack();
  }, [flushPendingPagePersistence, onBack]);

  const snipPreviewUrlRef = useRef<string | null>(null);
  snipPreviewUrlRef.current = snipDraft?.previewUrl ?? null;

  useEffect(() => {
    return () => {
      if (snipPreviewUrlRef.current) {
        URL.revokeObjectURL(snipPreviewUrlRef.current);
      }
    };
  }, []);

  const clearSnipDraft = useCallback(() => {
    setSnipDraft((prev) => {
      if (prev?.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
    setOcclusionMasks([]);
    setOcclusionCardMode('all_in_one');
  }, []);

  const currentTopic: TopicSection | undefined = useMemo(
    () => findTopicForPage(book.topics, pageNumber, activeTopicId),
    [book.topics, pageNumber, activeTopicId]
  );

  const unsavedVadeAnnots = useMemo(
    () => annotations.filter((a) => a.source === 'vade' && !a.syncedToPdf),
    [annotations]
  );

  const canSpread = canUseTwoPageSpread(containerWidth, viewportHeight);
  const effectiveTwoPageSpread =
    twoPageSpread &&
    canSpread &&
    tool === 'read' &&
    columnSnap === 'full' &&
    !reflowMode &&
    scrollMode === 'horizontal';
  const effectiveTwoPageSpreadRef = useRef<boolean>(effectiveTwoPageSpread);
  effectiveTwoPageSpreadRef.current = effectiveTwoPageSpread;

  const {
    pdfDoc,
    totalPages,
    spreadPair,
    primaryDisplayPage,
    loadError,
    pageViewport,
    embeddedPageAnnots,
    pageLinks,
    headingMarkerFrac,
    setHeadingMarkerFrac,
    marginCrop,
    setMarginCrop,
    lastRenderCacheHit,
    cachedPagesList,
    showDocSearch,
    setShowDocSearch,
    docSearchQuery,
    setDocSearchQuery,
    docSearchMatches,
    docSearchIdx,
    docSearchScanning,
    docSearchInputRef,
    activeDocSearchMatch,
    pageDocSearchMatches,
    secondaryDocSearchMatches,
    searchMatchesByPage,
    handleStepDocSearchMatch,
    textItemsVersion,
    textHydratedPage,
    bitmapVersion,
  } = usePdfDocumentLifecycle({
    book,
    initialPage,
    pageNumber,
    setPageNumber,
    pageNumberRef,
    pageFlipRequestedAtRef,
    effectiveTwoPageSpread,
    zoom,
    containerWidth,
    currentTopic,
    autoCropMargins,
    columnSnap,
    targetYFraction,
    isEinkReader,
    reflowMode,
    scrollMode,
    canvasRef,
    textLayerRef,
    scrollContainerRef,
    pageTextItemsRef,
    pendingScrollRestoreRef,
    lastScrollTopRef,
    ignoreScrollHideUntilRef,
    lastAutoScrolledKeyRef,
    activeLinkLandingRef,
    setActiveLinkLanding,
    eagerTextHydration: wordPacer.enabled || bionicReading.enabled,
    onPassivePageIndexed,
  });

  const displayPageViewport = useMemo(() => {
    if (!pageViewport) return null;
    const targetWidth =
      spreadPair.isSpreadActive && spreadPair.rightPage !== null
        ? Math.max(260, Math.min(Math.floor((containerWidth - 40) / 2), 680))
        : Math.max(260, Math.min(containerWidth - 24, 1020));
    const fitScale = Math.max(0.5, targetWidth / Math.max(1, pageViewport.pdfWidth));
    const effectiveScale = fitScale * zoom;
    return {
      width: pageViewport.pdfWidth * effectiveScale,
      height: pageViewport.pdfHeight * effectiveScale,
      pdfWidth: pageViewport.pdfWidth,
      pdfHeight: pageViewport.pdfHeight,
      scale: effectiveScale,
    };
  }, [pageViewport, spreadPair.isSpreadActive, spreadPair.rightPage, containerWidth, zoom]);

  const totalPagesRef = useRef<number>(totalPages);
  totalPagesRef.current = totalPages;
  const spreadPairRef = useRef(spreadPair);
  spreadPairRef.current = spreadPair;
  const pageViewportRef = useRef(displayPageViewport ?? pageViewport);
  pageViewportRef.current = displayPageViewport ?? pageViewport;

  const topicBreaks = useMemo(
    () => buildTopicBreakIndex(book.topics, totalPages),
    [book.topics, totalPages]
  );

  // Clear active custom selection whenever tool, reflow mode, or scroll mode changes
  useEffect(() => {
    clearTextSelection();
  }, [tool, reflowMode, scrollMode, clearTextSelection]);

  const pageVadeAnnots = useMemo(
    () => annotations.filter((a) => a.pageNumber === primaryDisplayPage),
    [annotations, primaryDisplayPage]
  );

  const visiblePageAnnots = useMemo(
    () => [...embeddedPageAnnots, ...pageVadeAnnots],
    [embeddedPageAnnots, pageVadeAnnots]
  );

  // Only compute full 2,600+ topic progress breakdown when the TOC drawer is open
  const bookProgress = useMemo(
    () =>
      showToc
        ? computeBookProgress(book)
        : { completedCount: 0, totalTopics: 0, overallPercent: 0 },
    [book, showToc]
  );

  const bookBookmarks = book.bookmarks ?? [];
  const isCurrentPageBookmarked = useMemo(
    () => Boolean(findBookmarkForPage(bookBookmarks, pageNumber)),
    [bookBookmarks, pageNumber]
  );

  const hasPinnedOverlay =
    tool !== 'read' ||
    showDocSearch ||
    showBookmarksDrawer ||
    showOverflowMenu ||
    showToc ||
    showCardModal ||
    showCompleteSheet ||
    showSaveSheet ||
    Boolean(loadError);

  const effectiveChromeVisible = immersiveMode
    ? showDocSearch || Boolean(loadError)
    : chromeVisible || hasPinnedOverlay;
  const isVisualLandscape =
    orientationMode === 'landscape' || (orientationMode === 'auto' && isLandscapeViewport);

  const keepChromeAwake = useCallback(() => {
    if (immersiveModeRef.current) return;
    setChromeVisible(true);
    setChromeActivityNonce((n) => n + 1);
  }, []);

  const flashNotice = useCallback(
    (
      msg: string,
      opts?: { canUndo?: boolean; actionLabel?: string; onAction?: () => void }
    ) => {
      const id = Date.now() + Math.random();
      setStatusNotice({
        id,
        text: msg,
        canUndo: opts?.canUndo,
        actionLabel: opts?.actionLabel,
        onAction: opts?.onAction,
      });
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(
        () => {
          setStatusNotice((prev) => (prev?.id === id ? null : prev));
        },
        opts?.actionLabel ? 6500 : opts?.canUndo ? 4200 : 3400
      );
    },
    []
  );

  const applyAnnotationHistoryMutation = useCallback(
    (action: AnnotationHistoryAction, direction: 'undo' | 'redo') => {
      if (action.type === 'add') {
        if (direction === 'undo') {
          onDeleteAnnotation(action.ann.id);
          setActiveAnnotNoteId((prev) => (prev === action.ann.id ? null : prev));
          setReflowSelectedAnnot((prev) => (prev?.id === action.ann.id ? null : prev));
        } else {
          onAddAnnotation(action.ann);
        }
      } else if (action.type === 'delete') {
        if (direction === 'undo') {
          onAddAnnotation(action.ann);
        } else {
          onDeleteAnnotation(action.ann.id);
          setActiveAnnotNoteId((prev) => (prev === action.ann.id ? null : prev));
          setReflowSelectedAnnot((prev) => (prev?.id === action.ann.id ? null : prev));
        }
      } else {
        const targetAnn = direction === 'undo' ? action.before : action.after;
        onUpdateAnnotation(targetAnn);
        setReflowSelectedAnnot((prev) => (prev?.id === targetAnn.id ? targetAnn : prev));
      }
      flashNotice(describeAnnotationHistoryStep(action, direction));
    },
    [onAddAnnotation, onDeleteAnnotation, onUpdateAnnotation, flashNotice]
  );

  const handleUndoAnnotation = useCallback(() => {
    const { action, next } = popUndoAnnotationAction(annotHistoryRef.current);
    if (!action) return;
    annotHistoryRef.current = next;
    setAnnotHistory(next);
    applyAnnotationHistoryMutation(action, 'undo');
  }, [applyAnnotationHistoryMutation]);

  const handleRedoAnnotation = useCallback(() => {
    const { action, next } = popRedoAnnotationAction(annotHistoryRef.current);
    if (!action) return;
    annotHistoryRef.current = next;
    setAnnotHistory(next);
    applyAnnotationHistoryMutation(action, 'redo');
  }, [applyAnnotationHistoryMutation]);

  const undoAnnotRef = useRef(handleUndoAnnotation);
  undoAnnotRef.current = handleUndoAnnotation;
  const redoAnnotRef = useRef(handleRedoAnnotation);
  redoAnnotRef.current = handleRedoAnnotation;

  const handleToggleChrome = useCallback(() => {
    if (immersiveModeRef.current) return;
    if (Date.now() < suppressNextTapUntilRef.current) return;
    if (activeAnnotNoteIdRef.current) {
      setActiveAnnotNoteId(null);
      setAutoEditAnnotNote(false);
      setReflowSelectedAnnot(null);
      return;
    }
    if (selectionDraftRef.current || reflowSelectionActiveRef.current) {
      clearTextSelection();
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      return;
    }
    setChromeVisible((visible) => {
      const next = !visible;
      if (next) {
        setChromeActivityNonce((n) => n + 1);
      }
      return next;
    });
  }, [clearTextSelection]);

  const handleToggleOrientation = useCallback(() => {
    const nextMode: ReaderOrientationMode = isVisualLandscape ? 'portrait' : 'landscape';
    setOrientationMode(nextMode);
    setShowOverflowMenu(false);
    keepChromeAwake();
    void setReaderOrientation(nextMode);
    flashNotice(
      nextMode === 'landscape' ? 'Landscape reading mode' : 'Portrait reading mode'
    );
  }, [isVisualLandscape, keepChromeAwake, flashNotice]);

  const handleJumpBack = useCallback(() => {
    const { entry, nextStack } = popJumpHistory(jumpHistoryRef.current);
    if (!entry) return;
    setJumpHistory(nextStack);
    setActiveLinkLanding(null);
    activeLinkLandingRef.current = null;
    pendingScrollRestoreRef.current = {
      scrollLeft: entry.scrollLeft,
      scrollTop: entry.scrollTop,
    };
    keepChromeAwake();
    if (entry.pageNumber === pageNumberRef.current && scrollContainerRef.current) {
      const targetScroll = pendingScrollRestoreRef.current;
      pendingScrollRestoreRef.current = null;
      ignoreScrollHideUntilRef.current = Date.now() + 600;
      scrollContainerRef.current.scrollTo({
        top: targetScroll.scrollTop,
        left: targetScroll.scrollLeft,
        behavior: isEinkReader ? 'auto' : 'smooth',
      });
    } else {
      setPageNumber(entry.pageNumber);
    }
    flashNotice(`Returned to p. ${entry.pageNumber}`);
  }, [flashNotice, isEinkReader, keepChromeAwake]);

  const handleActivatePdfLink = useCallback(
    (link: PdfInternalLink) => {
      const currentPg = pageNumberRef.current;
      const maxPages = totalPagesRef.current;
      const container = scrollContainerRef.current;
      const originEntry: PdfJumpHistoryEntry = {
        pageNumber: currentPg,
        scrollTop: container?.scrollTop ?? 0,
        scrollLeft: container?.scrollLeft ?? 0,
        fromLabel: currentTopic?.title,
      };

      if (link.kind === 'named_action' && link.namedAction) {
        const resolved = resolveNamedAction(link.namedAction, currentPg, maxPages);
        if (!resolved) return;
        if (resolved.type === 'back') {
          if (jumpHistoryRef.current.length > 0) {
            handleJumpBack();
          }
          return;
        }
        if (resolved.pageNumber !== currentPg) {
          if (link.namedAction === 'FirstPage' || link.namedAction === 'LastPage') {
            setJumpHistory((prev) => pushJumpHistory(prev, originEntry));
          }
          setActiveLinkLanding(null);
          activeLinkLandingRef.current = null;
          setPageNumber(resolved.pageNumber);
          keepChromeAwake();
        }
        return;
      }

      if (link.kind === 'internal' && typeof link.targetPage === 'number') {
        const target = Math.max(1, Math.min(maxPages, link.targetPage));
        setJumpHistory((prev) => pushJumpHistory(prev, originEntry));
        setMarkerDismissed(false);
        keepChromeAwake();

        const hasExplicitY =
          typeof link.destTopPdfY === 'number' || typeof link.targetYFraction === 'number';
        const landing = hasExplicitY
          ? {
              pageNumber: target,
              destTopPdfY: link.destTopPdfY,
              yFraction: link.targetYFraction,
              label: `Linked destination · p. ${target}`,
              nonce: Date.now(),
            }
          : null;

        setActiveLinkLanding(landing);
        activeLinkLandingRef.current = landing;

        if (target === currentPg) {
          if (landing && pageViewport && container) {
            const frac =
              pdfTopYToFraction(landing.destTopPdfY, pageViewport.pdfHeight) ??
              landing.yFraction ??
              0;
            setHeadingMarkerFrac(frac);
            ignoreScrollHideUntilRef.current = Date.now() + 750;
            container.scrollTo({
              top: Math.max(0, frac * pageViewport.height - 36),
              behavior: isEinkReader ? 'auto' : 'smooth',
            });
          }
          flashNotice(`Jumped within p. ${target}`);
        } else {
          if (!landing) {
            pendingScrollRestoreRef.current = { scrollLeft: 0, scrollTop: 0 };
          }
          setPageNumber(target);
          flashNotice(`Jumped to p. ${target} (from p. ${currentPg})`);
        }
      }
    },
    [
      currentTopic?.title,
      flashNotice,
      handleJumpBack,
      isEinkReader,
      keepChromeAwake,
      pageViewport,
      setHeadingMarkerFrac,
    ]
  );

  const pageFlipContainerRef = useRef<HTMLDivElement>(null);

  // Replay CSS page-flip transition on the existing wrapper without remounting the <canvas> subtree
  useEffect(() => {
    const el = pageFlipContainerRef.current;
    if (!el) return;
    el.classList.remove('vade-page-flip-next', 'vade-page-flip-prev');
    if (isEinkReader || !pageFlipAnim) return;
    // Force a single style flush so consecutive flips in the same direction replay smoothly
    void el.offsetWidth;
    el.classList.add(pageFlipAnim.dir === 'next' ? 'vade-page-flip-next' : 'vade-page-flip-prev');
  }, [pageFlipAnim, isEinkReader]);

  // Android back gesture priority: base exits reader, top layer dismisses menus/modals/tools/reflow/link-history first
  useBackHandler(() => {
    handleExitReader();
    return true;
  }, true);

  useBackHandler(
    () => {
      if (showOverflowMenu) {
        setShowOverflowMenu(false);
        return true;
      }
      if (showDocSearch) {
        setShowDocSearch(false);
        return true;
      }
      if (showSaveSheet) {
        setShowSaveSheet(false);
        return true;
      }
      if (showCompleteSheet) {
        setShowCompleteSheet(false);
        return true;
      }
      if (showCardModal) {
        setShowCardModal(false);
        clearSnipDraft();
        return true;
      }
      if (showBookmarksDrawer) {
        setShowBookmarksDrawer(false);
        return true;
      }
      if (showToc) {
        setShowToc(false);
        return true;
      }
      if (activeAnnotNoteId) {
        setActiveAnnotNoteId(null);
        return true;
      }
      if (selectionDraft || selectionOverlayRef.current?.isActive()) {
        clearTextSelection();
        return true;
      }
      if (tool !== 'read') {
        setTool('read');
        return true;
      }
      if (reflowMode) {
        setReflowMode(false);
        return true;
      }
      if (immersiveModeRef.current) {
        setImmersiveMode(false);
        setChromeVisible(true);
        setChromeActivityNonce((n) => n + 1);
        return true;
      }
      if (jumpHistoryRef.current.length > 0) {
        handleJumpBack();
        return true;
      }
      return false;
    },
    true,
    { dismissOnEscape: true }
  );

  // Sync native Android system bars & native text-selection ActionMode context menu
  useEffect(() => {
    void setNativeSystemBarsVisible(effectiveChromeVisible);
  }, [effectiveChromeVisible]);

  useEffect(() => {
    // Native Android Page View and Reflow Mode use Vade's custom word-snap handles directly,
    // so keep native WebView ActionMode injection disabled to avoid polluting <input>/<textarea> menus.
    void setNativePdfReaderActive(false);
    return () => {
      void setNativePdfReaderActive(false);
      void setNativeSystemBarsVisible(true);
      void setReaderOrientation('auto');
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Flush buffered page persistence on unmount, tab backgrounding, or pagehide
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingPagePersistence();
      }
    };
    const handlePageHide = () => {
      flushPendingPagePersistence();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      flushPendingPagePersistence();
    };
  }, [flushPendingPagePersistence]);

  // Reset link jump history, session annotation history & ephemeral pacer state when switching books
  useEffect(() => {
    setJumpHistory([]);
    setActiveLinkLanding(null);
    activeLinkLandingRef.current = null;
    setAnnotHistory(EMPTY_ANNOTATION_HISTORY);
    annotHistoryRef.current = EMPTY_ANNOTATION_HISTORY;
    setPacerIsPlaying(false);
    pacerPageWordsRef.current.clear();
    pacerPendingTargetRef.current = { page: initialPage, edge: 'first' };
    syncPacerCursor(initialPage, null);
    setPacerWordsVersion((v) => v + 1);
  }, [book.id, syncPacerCursor]);

  // Synchronously clear stale page word maps BEFORE child surfaces mount when switching
  // reading surface (Reflow / Vertical / Horizontal), never wiping child maps when toggling pacer.
  const readingSurfaceKey = reflowMode ? 'reflow' : scrollMode;
  const prevReadingSurfaceKeyRef = useRef<string>(readingSurfaceKey);
  if (prevReadingSurfaceKeyRef.current !== readingSurfaceKey) {
    prevReadingSurfaceKeyRef.current = readingSurfaceKey;
    pacerPageWordsRef.current.clear();
    if (wordPacer.enabled) {
      pacerPendingTargetRef.current = { page: pageNumberRef.current, edge: 'first' };
    }
  }

  useEffect(() => {
    setPacerWordsVersion((v) => v + 1);
    if (!wordPacer.enabled) return;
    const anchorPage = pageNumberRef.current;
    const existing = pacerPageWordsRef.current.get(anchorPage);
    if (existing) {
      pacerPendingTargetRef.current = null;
      syncPacerCursor(anchorPage, findFirstReadableWordIndex(existing));
    } else {
      pacerPendingTargetRef.current = { page: anchorPage, edge: 'first' };
      syncPacerCursor(anchorPage, null);
    }
  }, [readingSurfaceKey, wordPacer.enabled, syncPacerCursor]);

  // Re-anchor Word Glow onto the newly visible page when manually scrolling or flipping while paused
  useEffect(() => {
    if (!wordPacer.enabled || pacerIsPlaying || speechStatus !== 'idle') return;
    const isVisible =
      !reflowMode && scrollMode !== 'vertical'
        ? effectiveTwoPageSpread && spreadPair.rightPage !== null
          ? pacerActivePage === spreadPair.leftPage || pacerActivePage === spreadPair.rightPage
          : pacerActivePage === primaryDisplayPage
        : pacerActivePage === pageNumber;
    if (isVisible) return;

    const anchorPage =
      !reflowMode && scrollMode !== 'vertical' ? primaryDisplayPage : pageNumber;
    const existing = pacerPageWordsRef.current.get(anchorPage);
    if (existing) {
      pacerPendingTargetRef.current = null;
      syncPacerCursor(anchorPage, findFirstReadableWordIndex(existing));
    } else {
      pacerPendingTargetRef.current = { page: anchorPage, edge: 'first' };
      syncPacerCursor(anchorPage, null);
    }
  }, [
    wordPacer.enabled,
    pacerIsPlaying,
    speechStatus,
    pacerActivePage,
    pageNumber,
    primaryDisplayPage,
    effectiveTwoPageSpread,
    spreadPair.leftPage,
    spreadPair.rightPage,
    reflowMode,
    scrollMode,
    syncPacerCursor,
  ]);

  // Pause auto-pace timer cleanly while overlays, editors, search, or drawing tools are active
  useEffect(() => {
    if (
      pacerIsPlaying &&
      (tool !== 'read' ||
        showDocSearch ||
        showToc ||
        showBookmarksDrawer ||
        showCrossLookupDrawer ||
        showCardModal ||
        showCompleteSheet ||
        showSaveSheet ||
        Boolean(loadError))
    ) {
      setPacerIsPlaying(false);
    }
  }, [
    pacerIsPlaying,
    tool,
    showDocSearch,
    showToc,
    showBookmarksDrawer,
    showCrossLookupDrawer,
    showCardModal,
    showCompleteSheet,
    showSaveSheet,
    loadError,
  ]);

  const handlePacerPageWordsChange = useCallback(
    (pg: number, words: ReadonlyArray<{ text: string }>) => {
      const prev = pacerPageWordsRef.current.get(pg);
      if (prev === words) return;
      pacerPageWordsRef.current.set(pg, words);
      setPacerWordsVersion((v) => v + 1);
    },
    []
  );

  // Horizontal Page Flip primary page indexed words for Bionic Reading & Word Glow Pacer
  const primaryPageWords = useMemo(() => {
    void textItemsVersion;
    void book.title;
    void currentTopic?.title;
    if (
      (!wordPacer.enabled && !bionicReading.enabled) ||
      reflowMode ||
      scrollMode === 'vertical' ||
      !displayPageViewport ||
      textHydratedPage !== primaryDisplayPage
    ) {
      return [];
    }
    const items = pageTextItemsRef.current;
    if (items.length === 0) return [];
    return getPageSpatialIndex().words;
  }, [
    textItemsVersion,
    textHydratedPage,
    wordPacer.enabled,
    bionicReading.enabled,
    reflowMode,
    scrollMode,
    displayPageViewport,
    primaryDisplayPage,
    book.title,
    currentTopic?.title,
    getPageSpatialIndex,
  ]);

  useEffect(() => {
    if (
      (!wordPacer.enabled && !bionicReading.enabled) ||
      reflowMode ||
      scrollMode === 'vertical' ||
      !displayPageViewport ||
      textHydratedPage !== primaryDisplayPage
    ) {
      return;
    }
    handlePacerPageWordsChange(primaryDisplayPage, primaryPageWords);
  }, [
    wordPacer.enabled,
    bionicReading.enabled,
    reflowMode,
    scrollMode,
    displayPageViewport,
    textHydratedPage,
    primaryDisplayPage,
    primaryPageWords,
    handlePacerPageWordsChange,
  ]);

  // Keep zoomed Horizontal Page Flip (or 2-Page Spread) viewport centered comfortably on active Pacer word
  useEffect(() => {
    if (!wordPacer.enabled || reflowMode || scrollMode === 'vertical' || !displayPageViewport) {
      return;
    }

    const syncHorizontalWordVisible = () => {
      const snap = pacerCursorStore.getSnapshot();
      if (snap.wordIndex === null) return;

      const isPrimary = snap.activePage === primaryDisplayPage;
      const isSecondary =
        effectiveTwoPageSpread &&
        spreadPair.rightPage !== null &&
        snap.activePage === spreadPair.rightPage;
      if (!isPrimary && !isSecondary) return;

      const words = isPrimary
        ? primaryPageWords
        : pacerPageWordsRef.current.get(snap.activePage) ?? [];
      if (words.length === 0) return;

      const w = words[snap.wordIndex] as
        | { text: string; x1?: number; y1?: number; x2?: number; y2?: number }
        | undefined;
      const container = scrollContainerRef.current;
      const pageEl = isPrimary
        ? pageContainerRef.current
        : container?.querySelector<HTMLElement>('[data-testid="pdf-spread-secondary-page"]') ?? null;

      if (
        !w ||
        typeof w.x1 !== 'number' ||
        typeof w.y1 !== 'number' ||
        typeof w.x2 !== 'number' ||
        typeof w.y2 !== 'number' ||
        !container ||
        !pageEl
      ) {
        return;
      }

      const forceCenter = snap.focusNonce !== lastHorizontalFocusNonceRef.current;
      lastHorizontalFocusNonceRef.current = snap.focusNonce;

      const containerRect = container.getBoundingClientRect();
      const pageRect = pageEl.getBoundingClientRect();
      if (containerRect.height <= 0 || pageRect.width <= 0) return;

      const scale = isPrimary
        ? displayPageViewport.scale
        : pageRect.width / Math.max(1, displayPageViewport.pdfWidth);
      const pdfHeight = pageRect.height / Math.max(0.01, scale);

      const clientTop = pageRect.top + (pdfHeight - w.y2) * scale;
      const clientBottom = pageRect.top + (pdfHeight - w.y1) * scale;
      const safeTop = containerRect.top + containerRect.height * (forceCenter ? 0.20 : 0.16);
      const safeBottom = containerRect.bottom - containerRect.height * (forceCenter ? 0.28 : 0.24);

      let deltaTop = 0;
      if (clientTop < safeTop) {
        deltaTop = clientTop - (containerRect.top + containerRect.height * 0.34);
      } else if (clientBottom > safeBottom) {
        deltaTop =
          forceCenter
            ? clientTop - (containerRect.top + containerRect.height * 0.34)
            : clientBottom - (containerRect.bottom - containerRect.height * 0.34);
      }

      const clientLeft = pageRect.left + w.x1 * scale;
      const clientRight = pageRect.left + w.x2 * scale;
      let deltaLeft = 0;
      if (clientLeft < containerRect.left + 16) {
        deltaLeft = clientLeft - (containerRect.left + 32);
      } else if (clientRight > containerRect.right - 16) {
        deltaLeft = clientRight - (containerRect.right - 32);
      }

      if (Math.abs(deltaTop) >= 6 || Math.abs(deltaLeft) >= 6) {
        ignoreScrollHideUntilRef.current = Date.now() + 550;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + deltaTop),
          left: Math.max(0, container.scrollLeft + deltaLeft),
          behavior: isEinkReader ? 'auto' : 'smooth',
        });
      }
    };

    syncHorizontalWordVisible();
    return pacerCursorStore.subscribe(syncHorizontalWordVisible);
  }, [
    wordPacer.enabled,
    reflowMode,
    scrollMode,
    displayPageViewport,
    effectiveTwoPageSpread,
    spreadPair.rightPage,
    primaryDisplayPage,
    pacerWordsVersion,
    primaryPageWords,
    isEinkReader,
    pacerCursorStore,
  ]);

  // Resolve pending edge / initial word when a page's words hydrate
  useEffect(() => {
    if (!wordPacer.enabled) return;
    const resolveForActivePage = () => {
      if (speechStatusRef.current !== 'idle') return;
      const activePage = pacerActivePageRef.current;
      const words = pacerPageWordsRef.current.get(activePage);
      if (!words) return;

      const curWordIndex = pacerCursorStore.getSnapshot().wordIndex;

      if (pacerPendingTargetRef.current?.page === activePage) {
        const edge = pacerPendingTargetRef.current.edge;
        pacerPendingTargetRef.current = null;
        const resolved =
          edge === 'last'
            ? findLastReadableChunkStartIndex(words, wordPacer.chunkSize)
            : findFirstReadableWordIndex(words);
        syncPacerCursor(activePage, resolved);
        if (resolved === null && pacerIsPlayingRef.current) {
          setPacerIsPlaying(false);
        }
        return;
      }

      if (words.length === 0) {
        if (curWordIndex !== null) {
          pacerCursorStore.setWordIndex(null);
        }
        if (pacerIsPlayingRef.current) {
          setPacerIsPlaying(false);
        }
        return;
      }

      if (curWordIndex === null || curWordIndex >= words.length) {
        const first = findFirstReadableWordIndex(words);
        if (first !== null) {
          syncPacerCursor(activePage, first);
        }
      }
    };

    resolveForActivePage();
    return pacerCursorStore.subscribe(resolveForActivePage);
  }, [
    wordPacer.enabled,
    wordPacer.chunkSize,
    pacerActivePage,
    pacerWordsVersion,
    pacerIsPlaying,
    pacerCursorStore,
    syncPacerCursor,
  ]);

  const extractReadableWordsForPage = useCallback(
    async (targetPg: number): Promise<ReadonlyArray<{ text: string }>> => {
      const cached = pacerPageWordsRef.current.get(targetPg);
      if (cached) return cached;
      if (!pdfDoc) return [];
      const pageTopicTitle = findTopicForPage(bookTopicsRef.current, targetPg, activeTopicId)?.title;
      if (reflowModeRef.current) {
        try {
          const reflow = await extractPdfPageReflowContent(pdfDoc, targetPg, book.id, {
            bookTitle: bookTitleRef.current,
            topicTitle: pageTopicTitle,
            renderVisualCrops: false,
          });
          const latestCached = pacerPageWordsRef.current.get(targetPg);
          if (latestCached) return latestCached;
          const words = extractReflowPageWordTokens(reflow.blocks);
          pacerPageWordsRef.current.set(targetPg, words);
          setPacerWordsVersion((v) => v + 1);
          return words;
        } catch {
          return [];
        }
      }
      let pdfPage: PDFPageProxy | null = null;
      try {
        pdfPage = await pdfDoc.getPage(targetPg);
        const baseVp = pdfPage.getViewport({ scale: 1 });
        const tc = await pdfPage.getTextContent();
        const positioned = extractCanonicalPositionedTextItems(baseVp, tc.items);
        const spatial = buildPageWordSpatialIndex(positioned, baseVp.width, {
          pdfHeight: baseVp.height,
          bookTitle: bookTitleRef.current,
          topicTitle: pageTopicTitle,
        });
        const latestCached = pacerPageWordsRef.current.get(targetPg);
        if (latestCached) return latestCached;
        pacerPageWordsRef.current.set(targetPg, spatial.words);
        setPacerWordsVersion((v) => v + 1);
        return spatial.words;
      } catch {
        return [];
      } finally {
        pdfPage?.cleanup();
      }
    },
    [pdfDoc, book.id, activeTopicId]
  );

  const startSpeechFromPage = useCallback(
    async (
      requestedPage: number,
      targetWordIndex = 0,
      preferLastChunk = false
    ) => {
      const runNonce = ++speechRunNonceRef.current;
      stopSelectionSpeech();
      setPacerIsPlaying(false);
      if (speechSessionRef.current) {
        speechSessionRef.current.stop();
        speechSessionRef.current = null;
      }

      const maxPages = Math.max(1, totalPagesRef.current);
      let scanPg = Math.max(1, Math.min(maxPages, requestedPage));
      const prefs = speechPrefsRef.current;
      let resolvedWords: ReadonlyArray<{ text: string }> = [];

      // Resolve readable body words, auto-skipping scanned image pages when auto-advance is on
      while (scanPg >= 1 && scanPg <= maxPages) {
        if (speechRunNonceRef.current !== runNonce) return;
        const words = await extractReadableWordsForPage(scanPg);
        if (speechRunNonceRef.current !== runNonce) return;
        if (findFirstReadableWordIndex(words) !== null) {
          resolvedWords = words;
          break;
        }
        if (!prefs.autoAdvancePages || scanPg >= maxPages) {
          setSpeechStatus('idle');
          flashNotice(
            scanPg >= maxPages
              ? 'Reached end of book'
              : `No selectable text on page ${scanPg}`
          );
          return;
        }
        scanPg += 1;
      }

      if (scanPg !== requestedPage) {
        flashNotice(`Skipped scanned page → p. ${scanPg}`);
      }

      const chunks = buildPageSpeechChunks(scanPg, resolvedWords, {
        expandClinicalNotation: prefs.expandClinicalNotation,
        customRules: prefs.customPronunciations,
      });

      if (chunks.length === 0) {
        setSpeechStatus('idle');
        flashNotice(`No readable text on page ${scanPg}`);
        return;
      }

      let startChunkIdx = 0;
      if (preferLastChunk) {
        startChunkIdx = chunks.length - 1;
      } else if (targetWordIndex > 0) {
        const matchedIdx = chunks.findIndex((c) => c.endWordIndex >= targetWordIndex);
        startChunkIdx = matchedIdx >= 0 ? matchedIdx : 0;
      }

      if (scanPg !== pageNumberRef.current) {
        setPageNumber(scanPg);
      }
      pacerPendingTargetRef.current = null;
      const startWord = chunks[startChunkIdx].startWordIndex;
      syncPacerCursor(scanPg, startWord, true);

      speechSessionPageRef.current = scanPg;
      speechSessionChunksRef.current = chunks;
      speechSessionChunkIdxRef.current = startChunkIdx;
      speechFallbackNotifiedRef.current = false;

      const pageTopic = findTopicForPage(bookTopicsRef.current, scanPg, activeTopicId)?.title;
      const session = startHybridSpeechSession({
        chunks,
        startChunkIndex: startChunkIdx,
        prefs,
        mediaContext: {
          title: bookTitleRef.current || book.title,
          subtitle: pageTopic ? `${pageTopic} · p. ${scanPg}` : `Page ${scanPg} of ${maxPages}`,
        },
        callbacks: {
          onStatusChange: (snap) => {
            if (speechRunNonceRef.current !== runNonce) return;
            setSpeechStatus(snap.status);
            setSpeechActiveSource(snap.source);
            speechSessionChunkIdxRef.current = snap.chunkIndex;
            if (snap.fallbackNotice && !speechFallbackNotifiedRef.current) {
              speechFallbackNotifiedRef.current = true;
              flashNotice(snap.fallbackNotice);
            }
          },
          onWordChange: (chunkPg, wordIdx) => {
            if (speechRunNonceRef.current !== runNonce) return;
            syncPacerCursor(chunkPg, wordIdx, false);
          },
          onChunkStart: (chunk) => {
            if (speechRunNonceRef.current !== runNonce) return;
            speechSessionChunkIdxRef.current = chunk.chunkIndex;
          },
          onSpeechUnavailable: (info: SpeechUnavailableInfo) => {
            if (speechRunNonceRef.current !== runNonce) return;
            speechSessionRef.current = null;
            setSpeechStatus('idle');
            setSpeechActiveSource(null);
            flashNotice(
              info.message,
              info.platform === 'android'
                ? {
                    actionLabel: 'TTS Settings',
                    onAction: () => {
                      void openAndroidTtsSettings();
                    },
                  }
                : undefined
            );
          },
          onSequenceComplete: () => {
            if (speechRunNonceRef.current !== runNonce) return;
            speechSessionRef.current = null;
            if (speechPrefsRef.current.autoAdvancePages && scanPg < maxPages) {
              void startSpeechFromPage(scanPg + 1, 0, false);
            } else {
              setSpeechStatus('idle');
              if (scanPg >= maxPages) {
                flashNotice('Finished reading book aloud');
              }
            }
          },
          onRequestPrevTrack: () => {
            if (scanPg > 1) {
              void startSpeechFromPage(scanPg - 1, 0, true);
            }
          },
          onRequestNextTrack: () => {
            if (scanPg < maxPages) {
              void startSpeechFromPage(scanPg + 1, 0, false);
            }
          },
        },
      });

      if (speechRunNonceRef.current !== runNonce) {
        session.stop();
        return;
      }
      speechSessionRef.current = session;
    },
    [
      activeTopicId,
      book.title,
      extractReadableWordsForPage,
      flashNotice,
      stopSelectionSpeech,
      syncPacerCursor,
    ]
  );

  const handleToggleSpeechPlay = useCallback(() => {
    if (!wordPacer.enabled) return;
    if (speechStatus === 'playing' || speechStatus === 'loading') {
      speechSessionRef.current?.pause();
      return;
    }
    if (speechStatus === 'paused' && speechSessionRef.current) {
      speechSessionRef.current.resume();
      return;
    }
    const snap = pacerCursorStore.getSnapshot();
    const anchorPg = Math.max(1, Math.min(totalPagesRef.current, snap.activePage || pageNumberRef.current));
    void startSpeechFromPage(anchorPg, snap.wordIndex ?? 0, false);
  }, [wordPacer.enabled, speechStatus, pacerCursorStore, startSpeechFromPage]);

  const handleSpeechStepSentence = useCallback(
    (direction: 1 | -1) => {
      if (!wordPacer.enabled) return;
      const chunks = speechSessionChunksRef.current;
      const curChunkIdx = speechSessionChunkIdxRef.current;
      if (speechSessionRef.current && chunks.length > 0) {
        const targetIdx = curChunkIdx + direction;
        if (targetIdx >= 0 && targetIdx < chunks.length) {
          speechSessionRef.current.jumpToChunk(targetIdx);
          return;
        }
        const curPg = speechSessionPageRef.current;
        if (direction === 1 && curPg < totalPagesRef.current) {
          void startSpeechFromPage(curPg + 1, 0, false);
          return;
        }
        if (direction === -1 && curPg > 1) {
          void startSpeechFromPage(curPg - 1, 0, true);
          return;
        }
        flashNotice(direction === 1 ? 'Reached end of book' : 'At start of book');
        return;
      }

      // If idle, start reading from adjacent page or current cursor
      const snap = pacerCursorStore.getSnapshot();
      const curPg = snap.activePage || pageNumberRef.current;
      if (direction === -1 && curPg > 1) {
        void startSpeechFromPage(curPg - 1, 0, true);
      } else if (direction === 1 && curPg < totalPagesRef.current) {
        void startSpeechFromPage(curPg + 1, 0, false);
      } else {
        void startSpeechFromPage(curPg, snap.wordIndex ?? 0, false);
      }
    },
    [wordPacer.enabled, flashNotice, pacerCursorStore, startSpeechFromPage]
  );

  const handleChangeDockMode = useCallback(
    (nextMode: WordGlowDockMode) => {
      if (nextMode === 'speech') {
        setPacerIsPlaying(false);
      } else {
        stopDockSpeech();
      }
      updateSpeechPrefs((prev) => ({ ...prev, dockMode: nextMode }));
    },
    [stopDockSpeech, updateSpeechPrefs]
  );

  const handleListenSelection = useCallback(
    (text: string, pgNumber: number) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      if (isSpeakingSelection) {
        stopSelectionSpeech();
        return;
      }
      setPacerIsPlaying(false);
      stopDockSpeech();
      const selNonce = ++selectionSpeechNonceRef.current;
      setIsSpeakingSelection(true);
      selectionSpeechSessionRef.current = speakClinicalPassage({
        text: cleaned,
        pageNumber: pgNumber,
        prefs: speechPrefsRef.current,
        mediaContext: {
          title: bookTitleRef.current || book.title,
          subtitle: `Selected passage · p. ${pgNumber}`,
        },
        onSpeechUnavailable: (info: SpeechUnavailableInfo) => {
          if (selectionSpeechNonceRef.current !== selNonce) return;
          selectionSpeechSessionRef.current = null;
          setIsSpeakingSelection(false);
          flashNotice(
            info.message,
            info.platform === 'android'
              ? {
                  actionLabel: 'TTS Settings',
                  onAction: () => {
                    void openAndroidTtsSettings();
                  },
                }
              : undefined
          );
        },
        onComplete: () => {
          if (selectionSpeechNonceRef.current !== selNonce) return;
          selectionSpeechSessionRef.current = null;
          setIsSpeakingSelection(false);
        },
      });
    },
    [book.title, flashNotice, isSpeakingSelection, stopDockSpeech, stopSelectionSpeech]
  );

  // Live-update active speech sessions and rebuild page chunks cleanly when notation/custom dictionary changes
  useEffect(() => {
    const curCustomJson = JSON.stringify(effectiveSpeechPrefs.customPronunciations);
    const notationChanged =
      lastAppliedSpeechNotationRef.current.expandClinicalNotation !==
        effectiveSpeechPrefs.expandClinicalNotation ||
      lastAppliedSpeechNotationRef.current.customJson !== curCustomJson;
    lastAppliedSpeechNotationRef.current = {
      expandClinicalNotation: effectiveSpeechPrefs.expandClinicalNotation,
      customJson: curCustomJson,
    };

    if (
      notationChanged &&
      speechSessionRef.current &&
      (speechStatusRef.current === 'playing' || speechStatusRef.current === 'loading')
    ) {
      const snap = pacerCursorStore.getSnapshot();
      const curPg = speechSessionPageRef.current || snap.activePage || pageNumberRef.current;
      void startSpeechFromPage(curPg, snap.wordIndex ?? 0, false);
    } else {
      speechSessionRef.current?.updatePreferences(effectiveSpeechPrefs);
    }
    selectionSpeechSessionRef.current?.updatePreferences(effectiveSpeechPrefs);
  }, [effectiveSpeechPrefs, pacerCursorStore, startSpeechFromPage]);

  const handleOpenSpeechRuleComposer = useCallback(
    (explicitTerm?: string) => {
      let seed = (explicitTerm ?? '').replace(/\s+/g, ' ').trim();
      if (!seed) {
        const snap = pacerCursorStore.getSnapshot();
        const words = pacerPageWordsRef.current.get(snap.activePage);
        if (words && snap.wordIndex !== null && words[snap.wordIndex]) {
          seed = words[snap.wordIndex].text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        }
      }
      setSpeechRuleInitialTerm(seed.slice(0, 80));
      setShowSpeechRuleModal(true);
      keepChromeAwake();
    },
    [keepChromeAwake, pacerCursorStore]
  );

  const handleSaveSpeechRule = useCallback(
    (rule: Omit<import('../lib/speechPreferences').CustomPronunciationRule, 'id'>) => {
      const id = `pron_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      updateSpeechPrefs((prev) => ({
        ...prev,
        customPronunciations: [
          { id, ...rule },
          ...prev.customPronunciations.filter(
            (r) =>
              !(
                (rule.matchCase ? r.pattern : r.pattern.toLowerCase()) ===
                  (rule.matchCase ? rule.pattern : rule.pattern.toLowerCase()) &&
                r.wholeWord === rule.wholeWord
              )
          ),
        ],
      }));
      flashNotice(`Saved reading rule: ${rule.pattern}`);
    },
    [flashNotice, updateSpeechPrefs]
  );

  const handleDeleteSpeechRule = useCallback(
    (ruleId: string) => {
      updateSpeechPrefs((prev) => ({
        ...prev,
        customPronunciations: prev.customPronunciations.filter((r) => r.id !== ruleId),
      }));
    },
    [updateSpeechPrefs]
  );

  const handlePacerSelectWord = useCallback(
    (targetPage: number, wordIndex: number) => {
      pacerPendingTargetRef.current = null;
      const words = pacerPageWordsRef.current.get(targetPage);
      let resolvedIdx = wordIndex;
      if (words && words.length > 0) {
        const range = resolveReadableWordRange(words, wordIndex, 1);
        resolvedIdx = range[0] ?? wordIndex;
      }
      syncPacerCursor(targetPage, resolvedIdx);
      if (targetPage !== pageNumberRef.current) {
        setPageNumber(targetPage);
      }
      if (
        speechPrefsRef.current.dockMode === 'speech' &&
        (speechSessionRef.current !== null || speechStatus === 'playing' || speechStatus === 'loading' || speechStatus === 'paused')
      ) {
        void startSpeechFromPage(targetPage, resolvedIdx, false);
      }
    },
    [syncPacerCursor, speechStatus, startSpeechFromPage]
  );

  const stepPacer = useCallback(
    (direction: 1 | -1) => {
      if (!wordPacer.enabled) return;
      const maxPages = Math.max(1, totalPagesRef.current);
      const snap = pacerCursorStore.getSnapshot();
      const curPage = Math.max(1, Math.min(maxPages, snap.activePage));
      const curWordIndex = snap.wordIndex;
      const words = pacerPageWordsRef.current.get(curPage) ?? [];

      const nextIdx =
        words.length > 0
          ? curWordIndex !== null
            ? findNextReadableWordIndex(
                words,
                curWordIndex,
                direction,
                wordPacer.chunkSize
              )
            : direction === 1
            ? findFirstReadableWordIndex(words)
            : findLastReadableChunkStartIndex(words, wordPacer.chunkSize)
          : null;

      if (nextIdx !== null) {
        const visibleInView = effectiveTwoPageSpreadRef.current
          ? curPage === spreadPairRef.current.leftPage ||
            curPage === spreadPairRef.current.rightPage
          : curPage === pageNumberRef.current;
        if (!visibleInView) {
          setPageNumber(curPage);
        }
        pacerCursorStore.setCursor(curPage, nextIdx, !pacerIsPlayingRef.current);
        return;
      }

      if (direction === 1) {
        if (curPage >= maxPages) {
          setPacerIsPlaying(false);
          flashNotice('Reached end of book');
          return;
        }
        const nextPage = curPage + 1;
        const nextWords = pacerPageWordsRef.current.get(nextPage);
        if (nextPage !== pageNumberRef.current) {
          setPageNumber(nextPage);
        }
        if (nextWords) {
          const firstIdx = findFirstReadableWordIndex(nextWords);
          syncPacerCursor(nextPage, firstIdx);
          if (firstIdx === null) {
            setPacerIsPlaying(false);
          }
        } else {
          pacerPendingTargetRef.current = { page: nextPage, edge: 'first' };
          syncPacerCursor(nextPage, null);
        }
      } else {
        if (curPage <= 1) {
          setPacerIsPlaying(false);
          flashNotice('At start of book');
          return;
        }
        const prevPage = curPage - 1;
        const prevWords = pacerPageWordsRef.current.get(prevPage);
        if (prevPage !== pageNumberRef.current) {
          setPageNumber(prevPage);
        }
        if (prevWords) {
          const lastIdx = findLastReadableChunkStartIndex(prevWords, wordPacer.chunkSize);
          syncPacerCursor(prevPage, lastIdx);
          if (lastIdx === null) {
            setPacerIsPlaying(false);
          }
        } else {
          pacerPendingTargetRef.current = { page: prevPage, edge: 'last' };
          syncPacerCursor(prevPage, null);
        }
      }
    },
    [wordPacer.enabled, wordPacer.chunkSize, flashNotice, pacerCursorStore, syncPacerCursor]
  );

  const handleToggleWordPacer = useCallback(() => {
    setShowOverflowMenu(false);
    setWordPacer((prev) => {
      const enabling = !prev.enabled;
      const next: WordPacerConfig = { ...prev, enabled: enabling };
      saveWordPacerConfig(next);
      if (enabling) {
        const startPage = pageNumberRef.current;
        if (toolRef.current !== 'read') setTool('read');
        setPacerIsPlaying(false);
        const existing = pacerPageWordsRef.current.get(startPage);
        if (existing) {
          pacerPendingTargetRef.current = null;
          syncPacerCursor(startPage, findFirstReadableWordIndex(existing));
        } else {
          pacerPendingTargetRef.current = { page: startPage, edge: 'first' };
          syncPacerCursor(startPage, null);
        }
      } else {
        setPacerIsPlaying(false);
        stopDockSpeech();
        pacerPendingTargetRef.current = null;
        pacerCursorStore.setWordIndex(null);
      }
      return next;
    });
    keepChromeAwake();
  }, [keepChromeAwake, pacerCursorStore, stopDockSpeech, syncPacerCursor]);

  const handleTogglePacerPlay = useCallback(() => {
    if (!wordPacer.enabled) return;
    if (pacerIsPlayingRef.current) {
      setPacerIsPlaying(false);
      return;
    }

    const snap = pacerCursorStore.getSnapshot();
    const targetPage = Math.max(1, Math.min(totalPagesRef.current, snap.activePage));
    const curWordIndex = snap.wordIndex;
    const visibleInView = effectiveTwoPageSpreadRef.current
      ? targetPage === spreadPairRef.current.leftPage ||
        targetPage === spreadPairRef.current.rightPage
      : targetPage === pageNumberRef.current;

    if (!visibleInView) {
      setPageNumber(targetPage);
    }

    const words = pacerPageWordsRef.current.get(targetPage);
    if (!words) {
      if (curWordIndex === null) {
        pacerPendingTargetRef.current = { page: targetPage, edge: 'first' };
      }
      pacerCursorStore.bumpFocus();
      setPacerIsPlaying(true);
      return;
    }
    if (words.length === 0) {
      pacerCursorStore.bumpFocus();
      if (targetPage < totalPagesRef.current) {
        setPacerIsPlaying(true);
        stepPacer(1);
        return;
      }
      flashNotice('No selectable text on this page');
      return;
    }
    if (curWordIndex === null) {
      const first = findFirstReadableWordIndex(words);
      if (first === null) {
        flashNotice('No selectable text on this page');
        return;
      }
      syncPacerCursor(targetPage, first, true);
    } else {
      pacerCursorStore.bumpFocus();
    }
    setPacerIsPlaying(true);
  }, [wordPacer.enabled, stepPacer, flashNotice, pacerCursorStore, syncPacerCursor]);

  const handleCloseWordPacer = useCallback(() => {
    setPacerIsPlaying(false);
    stopDockSpeech();
    pacerCursorStore.setWordIndex(null);
    pacerPendingTargetRef.current = null;
    updateWordPacer((prev) => ({ ...prev, enabled: false }));
  }, [updateWordPacer, pacerCursorStore, stopDockSpeech]);

  const skipScanTokenRef = useRef<number>(0);
  const handleSkipToNextReadablePage = useCallback(async () => {
    if (!wordPacer.enabled && !bionicReading.enabled) return;
    const maxPages = Math.max(1, totalPagesRef.current);
    const anchorPage = wordPacer.enabled ? pacerActivePageRef.current : pageNumberRef.current;
    const startFrom = Math.max(1, Math.min(maxPages, anchorPage + 1));
    if (startFrom > maxPages) {
      flashNotice('Reached end of book');
      return;
    }
    const token = ++skipScanTokenRef.current;
    let foundPage: number | null = null;

    if (pdfDoc) {
      for (let p = startFrom; p <= maxPages; p++) {
        if (skipScanTokenRef.current !== token) return;
        const cachedWords = pacerPageWordsRef.current.get(p);
        if (cachedWords) {
          if (findFirstReadableWordIndex(cachedWords) !== null) {
            foundPage = p;
            break;
          }
          continue;
        }
        let pdfPage: PDFPageProxy | null = null;
        try {
          pdfPage = await pdfDoc.getPage(p);
          if (skipScanTokenRef.current !== token) return;
          const baseVp = pdfPage.getViewport({ scale: 1 });
          const tc = await pdfPage.getTextContent();
          if (skipScanTokenRef.current !== token) return;
          const positioned = extractCanonicalPositionedTextItems(baseVp, tc.items);
          const pageTopicTitle = findTopicForPage(bookTopicsRef.current, p, activeTopicId)?.title;
          const spatial = buildPageWordSpatialIndex(positioned, baseVp.width, {
            pdfHeight: baseVp.height,
            bookTitle: bookTitleRef.current,
            topicTitle: pageTopicTitle,
          });
          const hasReadable = findFirstReadableWordIndex(spatial.words) !== null;
          if (hasReadable) {
            foundPage = p;
            break;
          }
        } catch {
          // Ignore unreadable page and keep scanning
        } finally {
          pdfPage?.cleanup();
        }
      }
    } else {
      foundPage = startFrom;
    }

    if (skipScanTokenRef.current !== token) return;
    if (foundPage === null) {
      flashNotice('No further pages with selectable text');
      return;
    }

    if (wordPacer.enabled) {
      const existing = pacerPageWordsRef.current.get(foundPage);
      if (existing) {
        pacerPendingTargetRef.current = null;
        syncPacerCursor(foundPage, findFirstReadableWordIndex(existing), true);
      } else {
        pacerPendingTargetRef.current = { page: foundPage, edge: 'first' };
        syncPacerCursor(foundPage, null, true);
      }
    }
    if (foundPage !== pageNumberRef.current) {
      setPageNumber(foundPage);
    }
    flashNotice(`Skipped to p. ${foundPage} with selectable text`);
  }, [wordPacer.enabled, bionicReading.enabled, pdfDoc, flashNotice, syncPacerCursor]);

  const stepPacerRef = useRef(stepPacer);
  stepPacerRef.current = stepPacer;
  const togglePacerPlayRef = useRef(handleTogglePacerPlay);
  togglePacerPlayRef.current = handleTogglePacerPlay;
  const toggleSpeechPlayRef = useRef(handleToggleSpeechPlay);
  toggleSpeechPlayRef.current = handleToggleSpeechPlay;
  const stepSpeechSentenceRef = useRef(handleSpeechStepSentence);
  stepSpeechSentenceRef.current = handleSpeechStepSentence;

  // Auto-pace WPM timer advancing active word chunk by chunk (subscribes without parent re-renders)
  useEffect(() => {
    if (!wordPacer.enabled || !pacerIsPlaying) return;
    let timer: number | null = null;

    const scheduleNext = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const snap = pacerCursorStore.getSnapshot();
      if (snap.wordIndex === null) return;
      const words = pacerPageWordsRef.current.get(snap.activePage);
      if (!words || words.length === 0) return;

      const activeIndices = resolveReadableWordRange(
        words,
        snap.wordIndex,
        wordPacer.chunkSize
      );
      if (activeIndices.length === 0) return;

      const activeTexts = activeIndices.map((idx) => words[idx]?.text ?? '');
      const dwellMs = computePacerChunkDwellMs(
        activeTexts,
        wordPacer.wpm,
        wordPacer.punctuationPauses
      );

      timer = window.setTimeout(() => {
        timer = null;
        stepPacerRef.current(1);
      }, dwellMs);
    };

    scheduleNext();
    const unsubscribe = pacerCursorStore.subscribe(scheduleNext);
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    wordPacer.enabled,
    wordPacer.wpm,
    wordPacer.chunkSize,
    wordPacer.punctuationPauses,
    pacerIsPlaying,
    pacerWordsVersion,
    pacerCursorStore,
  ]);

  const pacerActivePageWords = useMemo(() => {
    void pacerWordsVersion;
    return pacerPageWordsRef.current.get(pacerActivePage);
  }, [pacerActivePage, pacerWordsVersion]);

  const pacerHasScannedNoWords =
    wordPacer.enabled &&
    Array.isArray(pacerActivePageWords) &&
    findFirstReadableWordIndex(pacerActivePageWords) === null;

  const bionicHasScannedNoWords = useMemo(() => {
    void pacerWordsVersion;
    if (!bionicReading.enabled || wordPacer.enabled) return false;
    if (!reflowMode && scrollMode !== 'vertical' && effectiveTwoPageSpread && spreadPair.rightPage !== null) {
      const leftWords = pacerPageWordsRef.current.get(spreadPair.leftPage);
      const rightWords = pacerPageWordsRef.current.get(spreadPair.rightPage);
      return (
        Array.isArray(leftWords) &&
        findFirstReadableWordIndex(leftWords) === null &&
        Array.isArray(rightWords) &&
        findFirstReadableWordIndex(rightWords) === null
      );
    }
    const targetPg = !reflowMode && scrollMode !== 'vertical' ? primaryDisplayPage : pageNumber;
    const words = pacerPageWordsRef.current.get(targetPg);
    return Array.isArray(words) && findFirstReadableWordIndex(words) === null;
  }, [
    bionicReading.enabled,
    wordPacer.enabled,
    reflowMode,
    scrollMode,
    effectiveTwoPageSpread,
    spreadPair.leftPage,
    spreadPair.rightPage,
    primaryDisplayPage,
    pageNumber,
    pacerWordsVersion,
  ]);

  // Sync pageNumber when parent jumps to a specific location (e.g. from Global Search),
  // ignoring echoes caused by our own debounced persistence flush
  useEffect(() => {
    const bookChanged = lastSyncedBookIdRef.current !== book.id;
    lastSyncedBookIdRef.current = book.id;
    if (!bookChanged && initialPage === lastFlushedPageRef.current) {
      return;
    }
    lastFlushedPageRef.current = initialPage;
    pendingVisitedPagesRef.current.clear();
    pageFlipRequestedAtRef.current = nowPerfMs();
    setPageNumber(initialPage);
  }, [initialPage, book.id]);

  // Auto-hide reader bars after calm inactivity while reading
  useEffect(() => {
    if (!chromeVisible || hasPinnedOverlay) return;
    const timer = window.setTimeout(() => {
      setChromeVisible(false);
    }, 3800);
    return () => window.clearTimeout(timer);
  }, [chromeVisible, hasPinnedOverlay, chromeActivityNonce]);

  // Close overflow menu when tapping outside it
  useEffect(() => {
    if (!showOverflowMenu) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        overflowMenuRef.current?.contains(target) ||
        overflowTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setShowOverflowMenu(false);
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [showOverflowMenu]);

  // Track viewport orientation & scroll container width so PDF page auto-refits on rotate
  useEffect(() => {
    const updateOrientation = () => {
      setIsLandscapeViewport(window.innerWidth > window.innerHeight);
      setViewportHeight(window.innerHeight);
    };
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);

    const el = readerStageRef.current ?? scrollContainerRef.current;
    let resizeTimer: number | null = null;
    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        const w = Math.round(entries[0]?.contentRect.width ?? el.clientWidth);
        if (w <= 0) return;
        if (resizeTimer) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          setContainerWidth((prev) => (Math.abs(prev - w) >= 8 ? w : prev));
        }, 100);
      });
      ro.observe(el);
    }

    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
      if (resizeTimer) window.clearTimeout(resizeTimer);
      ro?.disconnect();
    };
  }, [reflowMode, scrollMode, loadError]);

  // Document open/destroy, active page rendering, pre-render cache, and in-doc search are managed by usePdfDocumentLifecycle.

  const handleToggleAutoCrop = useCallback(() => {
    setAutoCropMargins((prev) => {
      const next = !prev;
      if (next) {
        // Apply a crisp initial 1.18x margin-trim boost (auto-refined per page)
        if (zoomRef.current < 1.15) {
          zoomRef.current = 1.18;
          setZoom(1.18);
        }
        flashNotice('Auto-Crop Margins ON — wide margins trimmed');
      } else {
        setMarginCrop(null);
        if (columnSnap === 'full' && Math.abs(zoomRef.current - 1.18) < 0.05) {
          zoomRef.current = 1.0;
          setZoom(1.0);
        }
        flashNotice('Auto-Crop Margins OFF');
      }
      return next;
    });
  }, [columnSnap, flashNotice]);

  const handleColumnSnap = useCallback(
    (tapXRatio: number) => {
      const result = computeColumnSnapTarget({
        tapXRatio,
        currentlySnapped: columnSnap,
        autoCropWidthRatio: marginCrop?.effectiveWidthRatio ?? 1,
        maxZoom: MAX_PDF_ZOOM,
      });
      setColumnSnap(result.column);
      const nextZoom = clampPdfZoom(result.targetZoom);
      zoomRef.current = nextZoom;
      setZoom(nextZoom);

      const container = scrollContainerRef.current;
      if (container) {
        const estMaxLeft = Math.max(0, container.clientWidth * (nextZoom - 1));
        const targetLeft =
          result.column === 'full'
            ? 0
            : Math.round(estMaxLeft * result.scrollLeftFraction);
        pendingScrollRestoreRef.current = {
          scrollLeft: targetLeft,
          scrollTop: container.scrollTop,
        };
      }
      flashNotice(
        result.column === 'full'
          ? 'Full page width (100%)'
          : result.column === 'left'
          ? `Left column snap (${formatZoomPercent(nextZoom)})`
          : `Right column snap (${formatZoomPercent(nextZoom)})`
      );
    },
    [columnSnap, marginCrop?.effectiveWidthRatio, flashNotice]
  );

  // Buffer visited pages locally and flush to workspace/IndexedDB only after 1,350 ms settle
  useEffect(() => {
    const prevPage = prevPageRef.current;
    prevPageRef.current = pageNumber;

    // Only clear text selection if a selection/handle is actually active (avoids extra re-render per flip)
    if (selectionDraftRef.current || selectionOverlayRef.current?.isActive()) {
      clearTextSelection();
    }
    setActiveAnnotNoteId((prev) => (prev !== null ? null : prev));
    setMarkerDismissed((prev) => (prev ? false : prev));

    if (prevPage !== pageNumber) {
      pendingVisitedPagesRef.current.add(pageNumber);
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current);
      }
      persistTimerRef.current = window.setTimeout(() => {
        flushPendingPagePersistence();
      }, 1350);

      if (!reflowMode && scrollMode === 'horizontal' && !isEinkReader) {
        setPageFlipAnim({
          dir: pageNumber > prevPage ? 'next' : 'prev',
          nonce: Date.now(),
        });
      }
      if (scrollContainerRef.current && scrollMode === 'horizontal' && !reflowMode) {
        ignoreScrollHideUntilRef.current = Date.now() + 450;
        scrollContainerRef.current.scrollTop = 0;
        scrollContainerRef.current.scrollLeft = 0;
        lastScrollTopRef.current = 0;
      }
    }
  }, [
    pageNumber,
    reflowMode,
    scrollMode,
    isEinkReader,
    clearTextSelection,
    flushPendingPagePersistence,
  ]);

  const applyZoomKeepingFocalPoint = useCallback(
    (nextZoomRaw: number, focalX?: number, focalY?: number) => {
      const prevZoom = zoomRef.current;
      const nextZoom = clampPdfZoom(nextZoomRaw);
      if (nextZoom === prevZoom) return;
      const container = scrollContainerRef.current;
      if (container) {
        const fx = focalX ?? container.clientWidth / 2;
        const fy = focalY ?? container.clientHeight / 2;
        pendingScrollRestoreRef.current = computeFocalScrollPosition({
          scrollLeft: container.scrollLeft,
          scrollTop: container.scrollTop,
          focalX: fx,
          focalY: fy,
          previousZoom: prevZoom,
          nextZoom,
        });
      }
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
    },
    []
  );

  // Pre-paint scroll & transform reset in Horizontal Page Flip mode so zooming never
  // snaps back to the previous scale or flickers before the crisp render finishes.
  useLayoutEffect(() => {
    if (reflowMode || scrollMode === 'vertical') return;
    const pageEl = pageContainerRef.current;
    if (pageEl) {
      pageEl.style.transform = '';
      pageEl.style.transformOrigin = '';
      pageEl.style.willChange = '';
    }
    if (pinchBadgeRef.current) {
      pinchBadgeRef.current.style.opacity = '0';
    }
    const pending = pendingScrollRestoreRef.current;
    const container = scrollContainerRef.current;
    if (pending && container) {
      pendingScrollRestoreRef.current = null;
      ignoreScrollHideUntilRef.current = Date.now() + 600;
      container.scrollLeft = pending.scrollLeft;
      container.scrollTop = pending.scrollTop;
      lastScrollTopRef.current = pending.scrollTop;
    }
  }, [zoom, containerWidth, spreadPair.isSpreadActive, reflowMode, scrollMode]);

  const handleSaveBookmark = useCallback(
    (input: { pageNumber: number; label: string; category: BookBookmarkCategory }) => {
      const nextBookmarks = addOrUpdateBookmark(book.bookmarks, input);
      onUpdateBook(applyBookmarksToBook(book, nextBookmarks));
      flashNotice(`Pinned "${input.label}" (p. ${input.pageNumber})`);
    },
    [book, onUpdateBook, flashNotice]
  );

  const handleDeleteBookmark = useCallback(
    (bookmarkId: string) => {
      const nextBookmarks = removeBookmark(book.bookmarks, bookmarkId);
      onUpdateBook(applyBookmarksToBook(book, nextBookmarks));
      flashNotice('Removed pinned bookmark');
    },
    [book, onUpdateBook, flashNotice]
  );

  const handleToggleTwoPageSpread = useCallback(() => {
    setTwoPageSpread((prev) => {
      const next = !prev;
      if (next) {
        setTool('read');
        setColumnSnap('full');
        setZoom(1.0);
        zoomRef.current = 1.0;
        flashNotice('2-Page Landscape Spread ON');
      } else {
        flashNotice('Single-Page View ON');
      }
      return next;
    });
    setShowOverflowMenu(false);
    keepChromeAwake();
  }, [flashNotice, keepChromeAwake]);

  const handleToggleReflowMode = useCallback(() => {
    setReflowMode((prev) => {
      const next = !prev;
      if (next) {
        setTool((cur) => (cur === 'pen' || cur === 'snip' ? 'read' : cur));
        setTwoPageSpread(false);
        flashNotice('Reading Mode ON — semantic text, inline figures & annotations');
      } else {
        flashNotice('Returned to PDF Page Layout');
      }
      return next;
    });
    setShowOverflowMenu(false);
    keepChromeAwake();
  }, [flashNotice, keepChromeAwake]);

  const handleChangeScrollMode = useCallback(
    (nextMode: ReaderScrollMode) => {
      setScrollMode(nextMode);
      if (nextMode === 'vertical') {
        setTwoPageSpread(false);
        setTool((cur) => (cur === 'pen' || cur === 'snip' ? 'read' : cur));
        flashNotice('Continuous Vertical Scroll ON');
      } else {
        flashNotice('Horizontal Page Flip ON');
      }
      setShowOverflowMenu(false);
      keepChromeAwake();
    },
    [flashNotice, keepChromeAwake]
  );

  const handleSelectReadingMode = useCallback(
    (mode: 'vertical' | 'horizontal' | 'reflow') => {
      if (mode === 'reflow') {
        if (!reflowMode) {
          handleToggleReflowMode();
        } else {
          setShowOverflowMenu(false);
        }
        return;
      }
      if (reflowMode) {
        setReflowMode(false);
      }
      handleChangeScrollMode(mode);
    },
    [reflowMode, handleToggleReflowMode, handleChangeScrollMode]
  );

  const handleVerticalScrollTopChange = useCallback((top: number) => {
    verticalScrollTopRef.current = top;
  }, []);

  const handleVerticalScrollChromeIntent = useCallback(
    (intent: 'hide' | 'show') => {
      if (intent === 'hide' && !hasPinnedOverlay) {
        setChromeVisible(false);
      }
    },
    [hasPinnedOverlay]
  );

  const buildCurrentTabSnapshot = useCallback((): ReaderTabSnapshot => {
    return {
      bookId: book.id,
      pageNumber: pageNumberRef.current,
      scrollTop:
        scrollMode === 'vertical'
          ? verticalScrollTopRef.current
          : scrollContainerRef.current?.scrollTop ?? 0,
      zoom: zoomRef.current,
      topicId: currentTopic?.id ?? activeTopicId,
      reflowMode,
    };
  }, [book.id, scrollMode, currentTopic?.id, activeTopicId, reflowMode]);

  const handleSwitchVolumeTab = useCallback(
    (targetBookId: string) => {
      if (!onSwitchTab || targetBookId === book.id) return;
      flushPendingPagePersistence();
      onSwitchTab(targetBookId, buildCurrentTabSnapshot());
    },
    [book.id, onSwitchTab, flushPendingPagePersistence, buildCurrentTabSnapshot]
  );

  const handleAddVolumeTab = useCallback(
    (targetBookId: string) => {
      if (!onAddTab) return;
      flushPendingPagePersistence();
      onAddTab(targetBookId, buildCurrentTabSnapshot());
    },
    [onAddTab, flushPendingPagePersistence, buildCurrentTabSnapshot]
  );

  const handleStepPage = useCallback((delta: -1 | 1) => {
    pageFlipRequestedAtRef.current = nowPerfMs();
    setPageNumber((p) =>
      stepSpreadPage(p, delta, totalPagesRef.current, effectiveTwoPageSpreadRef.current)
    );
  }, []);

  // Two-finger pinch-to-zoom + Single-finger horizontal swipe-to-flip pages + Ctrl/Cmd+Wheel
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    let pinchRafId: number | null = null;
    let wheelCommitTimer: number | null = null;
    let wheelAccumZoom: number | null = null;
    let wheelFocalX = 0;
    let wheelFocalY = 0;

    let activePinch: {
      initialZoom: number;
      initialDistance: number;
      focalX: number;
      focalY: number;
      originX: number;
      originY: number;
      latestZoom: number;
      latestScale: number;
    } | null = null;

    let activeSwipe: {
      startX: number;
      startY: number;
      startTime: number;
      startScrollLeft: number;
    } | null = null;

    const getTouchDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const applyPagePinchTransform = (
      scale: number,
      originX: number,
      originY: number,
      liveZoom: number
    ) => {
      const pageEl = pageContainerRef.current;
      if (pageEl) {
        pageEl.style.transformOrigin = `${originX}px ${originY}px`;
        pageEl.style.willChange = 'transform';
        pageEl.style.transform = `translate3d(0, 0, 0) scale(${scale})`;
      }
      const badge = pinchBadgeRef.current;
      if (badge) {
        badge.textContent = formatZoomPercent(liveZoom);
        badge.style.opacity = '1';
      }
    };

    const clearPagePinchTransform = () => {
      if (pinchRafId !== null) {
        window.cancelAnimationFrame(pinchRafId);
        pinchRafId = null;
      }
      const pageEl = pageContainerRef.current;
      if (pageEl) {
        pageEl.style.transform = '';
        pageEl.style.transformOrigin = '';
        pageEl.style.willChange = '';
      }
      if (pinchBadgeRef.current) {
        pinchBadgeRef.current.style.opacity = '0';
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (
        selectionOverlayRef.current?.isDragging() ||
        activePointerIdRef.current !== null ||
        autoInkPointerIdRef.current !== null
      ) {
        cancelPendingLongPress();
        activeSwipe = null;
        return;
      }

      if (e.touches.length >= 2) {
        cancelPendingLongPress();
      }

      if (e.touches.length === 2) {
        activeSwipe = null;
        setSwipeHint(null);
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = getTouchDistance(t1, t2);
        if (dist < 10) return;

        const containerRect = container.getBoundingClientRect();
        const midClientX = (t1.clientX + t2.clientX) / 2;
        const midClientY = (t1.clientY + t2.clientY) / 2;
        const focalX = midClientX - containerRect.left;
        const focalY = midClientY - containerRect.top;

        const pageEl = pageContainerRef.current;
        const pageRect = pageEl?.getBoundingClientRect();
        const originX = pageRect ? midClientX - pageRect.left : focalX;
        const originY = pageRect ? midClientY - pageRect.top : focalY;

        activePinch = {
          initialZoom: zoomRef.current,
          initialDistance: dist,
          focalX,
          focalY,
          originX,
          originY,
          latestZoom: zoomRef.current,
          latestScale: 1,
        };
        return;
      }

      if (e.touches.length === 1 && toolRef.current === 'read') {
        const target = e.target as HTMLElement | null;
        if (
          target?.closest(
            'button, a, input, textarea, [role="dialog"], [role="menu"], [data-selection-handle]'
          )
        ) {
          activeSwipe = null;
          return;
        }
        if (selectionOverlayRef.current?.isActive()) {
          activeSwipe = null;
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          activeSwipe = null;
          return;
        }
        const t = e.touches[0];
        activeSwipe = {
          startX: t.clientX,
          startY: t.clientY,
          startTime: Date.now(),
          startScrollLeft: container.scrollLeft,
        };
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      // CRITICAL Android WebView fix: block native scroll/fling gesture hijack (pointercancel)
      // during custom handle drags, 1-swipe marking, active annotation strokes, or Stylus Auto-Ink
      if (
        selectionOverlayRef.current?.isDragging() ||
        activePointerIdRef.current !== null ||
        autoInkPointerIdRef.current !== null
      ) {
        e.preventDefault();
        activeSwipe = null;
        setSwipeHint(null);
        return;
      }

      if (activePinch && e.touches.length === 2) {
        e.preventDefault();
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const { targetZoom, previewScale } = computePinchZoom(
          activePinch.initialZoom,
          activePinch.initialDistance,
          dist
        );
        activePinch.latestZoom = targetZoom;
        activePinch.latestScale = previewScale;

        if (pinchRafId === null) {
          pinchRafId = window.requestAnimationFrame(() => {
            pinchRafId = null;
            if (!activePinch) return;
            applyPagePinchTransform(
              activePinch.latestScale,
              activePinch.originX,
              activePinch.originY,
              activePinch.latestZoom
            );
          });
        }
        return;
      }

      if (activeSwipe && e.touches.length === 1 && toolRef.current === 'read') {
        if (selectionOverlayRef.current?.isActive()) {
          activeSwipe = null;
          setSwipeHint(null);
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          activeSwipe = null;
          setSwipeHint(null);
          return;
        }
        const t = e.touches[0];
        const dx = t.clientX - activeSwipe.startX;
        const dy = t.clientY - activeSwipe.startY;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        if (absX > 26 && absX > absY * 1.4) {
          const dir = dx < 0 ? 'next' : 'prev';
          const curPage = pageNumberRef.current;
          const maxPage = totalPagesRef.current;
          const canGo = dir === 'next' ? curPage < maxPage : curPage > 1;
          const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
          const atEdge =
            zoomRef.current <= 1.02 ||
            maxScrollLeft <= 6 ||
            (dir === 'next' && activeSwipe.startScrollLeft >= maxScrollLeft - 6) ||
            (dir === 'prev' && activeSwipe.startScrollLeft <= 6);

          if (canGo && atEdge) {
            setSwipeHint({
              direction: dir,
              targetPage: dir === 'next' ? curPage + 1 : curPage - 1,
            });
          } else {
            setSwipeHint(null);
          }
        } else {
          setSwipeHint(null);
        }
      }
    };

    const finishPinch = () => {
      if (!activePinch) return;
      const finished = activePinch;
      activePinch = null;
      lastPinchEndAtRef.current = Date.now();
      const clampedNext = clampPdfZoom(finished.latestZoom);
      if (Math.abs(clampedNext - zoomRef.current) >= 0.02) {
        applyZoomKeepingFocalPoint(clampedNext, finished.focalX, finished.focalY);
      } else {
        clearPagePinchTransform();
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (activePinch && e.touches.length < 2) {
        finishPinch();
        activeSwipe = null;
        setSwipeHint(null);
        return;
      }

      if (activeSwipe && e.touches.length === 0 && e.changedTouches.length > 0) {
        const swipe = activeSwipe;
        activeSwipe = null;
        setSwipeHint(null);

        if (
          selectionOverlayRef.current?.isDragging() ||
          selectionOverlayRef.current?.isActive()
        ) {
          return;
        }
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          return;
        }

        const t = e.changedTouches[0];
        const decision = evaluatePageSwipe({
          deltaX: t.clientX - swipe.startX,
          deltaY: t.clientY - swipe.startY,
          durationMs: Date.now() - swipe.startTime,
          zoom: zoomRef.current,
          scrollLeft: swipe.startScrollLeft,
          scrollWidth: container.scrollWidth,
          clientWidth: container.clientWidth,
        });

        if (decision === 'next' && pageNumberRef.current < totalPagesRef.current) {
          lastSwipeFlipAtRef.current = Date.now();
          setPageNumber((p) =>
            stepSpreadPage(p, 1, totalPagesRef.current, effectiveTwoPageSpreadRef.current)
          );
        } else if (decision === 'prev' && pageNumberRef.current > 1) {
          lastSwipeFlipAtRef.current = Date.now();
          setPageNumber((p) =>
            stepSpreadPage(p, -1, totalPagesRef.current, effectiveTwoPageSpreadRef.current)
          );
        }
      }
    };

    const handleTouchCancel = () => {
      finishPinch();
      activeSwipe = null;
      setSwipeHint(null);
    };

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const containerRect = container.getBoundingClientRect();
      const pageRect = pageContainerRef.current?.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * 0.004);
      const baseZoom = wheelAccumZoom ?? zoomRef.current;
      const nextZoom = clampPdfZoom(baseZoom * factor);
      wheelAccumZoom = nextZoom;

      wheelFocalX = e.clientX - containerRect.left;
      wheelFocalY = e.clientY - containerRect.top;
      const originX = pageRect ? e.clientX - pageRect.left : wheelFocalX;
      const originY = pageRect ? e.clientY - pageRect.top : wheelFocalY;
      const previewScale = nextZoom / Math.max(0.1, zoomRef.current);

      applyPagePinchTransform(previewScale, originX, originY, nextZoom);

      if (wheelCommitTimer !== null) {
        window.clearTimeout(wheelCommitTimer);
      }
      wheelCommitTimer = window.setTimeout(() => {
        wheelCommitTimer = null;
        const committed = wheelAccumZoom;
        wheelAccumZoom = null;
        if (committed !== null && Math.abs(committed - zoomRef.current) >= 0.02) {
          applyZoomKeepingFocalPoint(committed, wheelFocalX, wheelFocalY);
        } else {
          clearPagePinchTransform();
        }
      }, 110);
    };

    const handleContainerScroll = () => {
      cancelPendingLongPress();
    };

    container.addEventListener('touchstart', handleTouchStart, { passive: true });
    container.addEventListener('touchmove', handleTouchMove, { passive: false });
    container.addEventListener('touchend', handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    container.addEventListener('wheel', handleWheel, { passive: false });
    container.addEventListener('scroll', handleContainerScroll, { passive: true });

    return () => {
      if (wheelCommitTimer !== null) window.clearTimeout(wheelCommitTimer);
      clearPagePinchTransform();
      container.removeEventListener('touchstart', handleTouchStart);
      container.removeEventListener('touchmove', handleTouchMove);
      container.removeEventListener('touchend', handleTouchEnd);
      container.removeEventListener('touchcancel', handleTouchCancel);
      container.removeEventListener('wheel', handleWheel);
      container.removeEventListener('scroll', handleContainerScroll);
    };
  }, [applyZoomKeepingFocalPoint, cancelPendingLongPress, reflowMode, scrollMode, loadError]);

  // Non-passive touch protection on the active annotation drag overlay so finger/stylus strokes
  // never get hijacked or cancelled by Android WebView touch-pan scroll recognition.
  useEffect(() => {
    const overlay = dragOverlayRef.current;
    if (!overlay || tool === 'read') return;

    const isStylusTouch = (list: TouchList): boolean => {
      for (let i = 0; i < list.length; i++) {
        const t = list[i] as Touch & { touchType?: string };
        if (t.touchType === 'stylus') return true;
      }
      return false;
    };

    const onOverlayTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (!palmRejectionRef.current || isStylusTouch(e.touches)) {
        e.preventDefault();
      }
    };

    const onOverlayTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      if (
        !palmRejectionRef.current ||
        activePointerIdRef.current !== null ||
        selectionOverlayRef.current?.isDragging() ||
        isStylusTouch(e.touches)
      ) {
        e.preventDefault();
      }
    };

    overlay.addEventListener('touchstart', onOverlayTouchStart, { passive: false });
    overlay.addEventListener('touchmove', onOverlayTouchMove, { passive: false });
    return () => {
      overlay.removeEventListener('touchstart', onOverlayTouchStart);
      overlay.removeEventListener('touchmove', onOverlayTouchMove);
    };
  }, [tool, reflowMode, scrollMode, loadError]);

  // Non-passive stylus touchstart guard on the page surface for Read Mode Stylus Auto-Ink
  useEffect(() => {
    const pageEl = pageContainerRef.current;
    if (!pageEl || tool !== 'read') return;
    const onSurfaceTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0] as Touch & { touchType?: string };
      if (t.touchType === 'stylus') {
        e.preventDefault();
      }
    };
    pageEl.addEventListener('touchstart', onSurfaceTouchStart, { passive: false });
    return () => {
      pageEl.removeEventListener('touchstart', onSurfaceTouchStart);
    };
  }, [tool, reflowMode, scrollMode, loadError]);

  // Keyboard shortcuts (Ctrl/Cmd+F search, + / - / 0 for zoom, ArrowLeft / ArrowRight for page turns)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setShowDocSearch(true);
        keepChromeAwake();
        window.setTimeout(() => docSearchInputRef.current?.focus(), 40);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (!showCardModal && !showCompleteSheet && !showSaveSheet) {
          e.preventDefault();
          if (e.shiftKey) {
            redoAnnotRef.current();
          } else {
            undoAnnotRef.current();
          }
          return;
        }
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'y') {
        if (!showCardModal && !showCompleteSheet && !showSaveSheet) {
          e.preventDefault();
          redoAnnotRef.current();
          return;
        }
      }
      if (e.altKey && e.key === 'ArrowLeft' && jumpHistoryRef.current.length > 0) {
        e.preventDefault();
        handleJumpBack();
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        applyZoomKeepingFocalPoint(stepPdfZoom(zoomRef.current, 'in'));
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        applyZoomKeepingFocalPoint(stepPdfZoom(zoomRef.current, 'out'));
      } else if (e.key === '0') {
        e.preventDefault();
        setColumnSnap('full');
        applyZoomKeepingFocalPoint(1.0);
      } else if (!showCardModal && !showCompleteSheet && !showSaveSheet) {
        if (wordPacer.enabled && !showDocSearch) {
          const inVoiceMode = speechPrefsRef.current.dockMode === 'speech';
          if (
            e.key === ' ' &&
            !(target?.tagName === 'BUTTON' || target?.tagName === 'A' || target?.tagName === 'SELECT')
          ) {
            e.preventDefault();
            if (inVoiceMode) {
              toggleSpeechPlayRef.current();
            } else {
              togglePacerPlayRef.current();
            }
            return;
          }
          if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.shiftKey) {
            e.preventDefault();
            if (inVoiceMode) {
              stepSpeechSentenceRef.current(e.key === 'ArrowRight' ? 1 : -1);
            } else {
              stepPacerRef.current(e.key === 'ArrowRight' ? 1 : -1);
            }
            return;
          }
        }
        const pageAction = mapHardwareKeyToPageAction(e.key);
        if (pageAction === 'next') {
          e.preventDefault();
          setPageNumber((p) =>
            stepSpreadPage(p, 1, totalPagesRef.current, effectiveTwoPageSpreadRef.current)
          );
        } else if (pageAction === 'prev') {
          e.preventDefault();
          setPageNumber((p) =>
            stepSpreadPage(p, -1, totalPagesRef.current, effectiveTwoPageSpreadRef.current)
          );
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [applyZoomKeepingFocalPoint, handleJumpBack, keepChromeAwake, showCardModal, showCompleteSheet, showSaveSheet, wordPacer.enabled, showDocSearch]);

  const resolveAnnotationText = useCallback((ann: PdfAnnotation): string => {
    const direct = ann.selectedText?.trim() || ann.noteText?.trim();
    if (direct) return direct;
    return extractTextForPdfRects(pageTextItemsRef.current, ann.rects);
  }, []);

  const openCardModalFromHighlight = useCallback(
    (highlightedText: string, pageNum: number) => {
      const cleaned = highlightedText.trim();
      const cueLabel = currentTopic?.title ?? book.title;
      setCardFront(cleaned ? `Key takeaway from ${cueLabel} (p. ${pageNum}):` : '');
      setCardBack(cleaned);
      clearSnipDraft();
      setCardError('');
      setShowCardModal(true);
    },
    [currentTopic?.title, book.title, clearSnipDraft]
  );

  // Extract live selection bounds inside the PDF text layer (supports Android selection handles)
  const readCurrentSelectionDraft = useCallback((): {
    text: string;
    rects: PdfRect[];
    anchorRect?: DOMRect;
  } | null => {
    if (toolRef.current !== 'read' || !pageViewport || !pageContainerRef.current) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

    const range = sel.getRangeAt(0);
    if (
      textLayerRef.current &&
      !textLayerRef.current.contains(range.commonAncestorContainer) &&
      !pageContainerRef.current.contains(range.commonAncestorContainer)
    ) {
      return null;
    }

    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2) return null;

    const containerRect = pageContainerRef.current.getBoundingClientRect();
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 2 && r.height > 2
    );

    const rawPdfRects: PdfRect[] = clientRects.map((r) => {
      const lx1 = r.left - containerRect.left;
      const lx2 = r.right - containerRect.left;
      const ly1 = r.top - containerRect.top;
      const ly2 = r.bottom - containerRect.top;
      return {
        x1: Math.max(0, lx1 / pageViewport.scale),
        x2: Math.min(pageViewport.pdfWidth, lx2 / pageViewport.scale),
        y1: Math.max(0, pageViewport.pdfHeight - ly2 / pageViewport.scale),
        y2: Math.min(pageViewport.pdfHeight, pageViewport.pdfHeight - ly1 / pageViewport.scale),
      };
    });

    const normalized = normalizeHighlightRects(rawPdfRects);
    if (normalized.length === 0) return null;
    return { text, rects: normalized, anchorRect: range.getBoundingClientRect() };
  }, [pageViewport]);

  const handleTextSelectionCheck = useCallback(() => {
    if (nativeAndroid || selectionOverlayRef.current?.isActive()) return;
    setSelectionDraft(readCurrentSelectionDraft());
  }, [nativeAndroid, readCurrentSelectionDraft]);

  // Continuous selectionchange listener on non-Android desktop browsers (Android uses custom word-snap handles)
  useEffect(() => {
    if (nativeAndroid || tool !== 'read' || !pageViewport || reflowMode || scrollMode === 'vertical') {
      return;
    }
    let timer: number | null = null;
    const onSelectionChange = () => {
      if (selectionOverlayRef.current?.isActive()) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (selectionOverlayRef.current?.isActive()) return;
        setSelectionDraft(readCurrentSelectionDraft());
      }, 110);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      if (timer) window.clearTimeout(timer);
    };
  }, [nativeAndroid, tool, pageViewport, reflowMode, scrollMode, readCurrentSelectionDraft]);

  const commitTextSelectionAnnotation = useCallback(
    (
      kind: 'highlight' | 'underline',
      alsoOpenCard: boolean,
      overrideColor?: HighlightColor,
      noteText?: string
    ) => {
      const draft = selectionDraft ?? (nativeAndroid ? null : readCurrentSelectionDraft());
      if (!draft) return;
      const targetPage =
        'pageNumber' in draft && typeof draft.pageNumber === 'number'
          ? draft.pageNumber
          : primaryDisplayPage;
      const chosenColor = overrideColor ?? highlightColor;
      const cleanedNote = noteText?.trim() || undefined;
      const newAnn: PdfAnnotation = {
        id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        pageNumber: targetPage,
        kind,
        color: chosenColor,
        rects: normalizeHighlightRects(draft.rects),
        selectedText: draft.text,
        noteText: cleanedNote,
        createdAt: Date.now(),
        syncedToPdf: false,
        source: 'vade',
      };
      onAddAnnotation(newAnn);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'add', ann: newAnn }));
      clearTextSelection();
      flashNotice(
        cleanedNote
          ? `Saved highlight + note on p. ${targetPage}`
          : kind === 'underline'
          ? `Underline saved offline on p. ${targetPage} — tap Save PDF to embed`
          : `Highlight saved offline on p. ${targetPage} — tap Save PDF to embed`,
        { canUndo: true }
      );

      if (alsoOpenCard) {
        openCardModalFromHighlight(draft.text, targetPage);
      }
    },
    [
      selectionDraft,
      nativeAndroid,
      readCurrentSelectionDraft,
      highlightColor,
      book.id,
      primaryDisplayPage,
      onAddAnnotation,
      clearTextSelection,
      flashNotice,
      openCardModalFromHighlight,
    ]
  );

  const handleSwipeAnnotationCommit = useCallback(
    (
      kind: 'highlight' | 'underline',
      draft: { text: string; rects: PdfRect[]; pageNumber?: number }
    ) => {
      const normalizedRects = normalizeHighlightRects(draft.rects);
      if (normalizedRects.length === 0) return;
      const targetPage = draft.pageNumber ?? primaryDisplayPage;
      const newAnn: PdfAnnotation = {
        id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        pageNumber: targetPage,
        kind,
        color: highlightColor,
        rects: normalizedRects,
        selectedText: draft.text || undefined,
        createdAt: Date.now(),
        syncedToPdf: false,
        source: 'vade',
      };
      onAddAnnotation(newAnn);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'add', ann: newAnn }));
      flashNotice(
        kind === 'underline'
          ? `Underline saved on p. ${targetPage} with captured text`
          : `Highlight saved on p. ${targetPage} with captured text`,
        { canUndo: true }
      );
    },
    [book.id, primaryDisplayPage, highlightColor, onAddAnnotation, flashNotice]
  );

  const handleExternalPageSelectionCommit = useCallback(
    (
      draft: {
        text: string;
        rects: PdfRect[];
        pageNumber: number;
        anchorRect?: DOMRect;
      } | null
    ) => {
      if (draft) {
        selectionOverlayRef.current?.clear();
        setSelectionDraft(draft);
      } else {
        setSelectionDraft(null);
      }
    },
    []
  );

  // Bind Android native floating ActionMode context menu callbacks ("Highlight" / "Make Card")
  useEffect(() => {
    const win = window as unknown as {
      __vadeContextAction?: (action: 'highlight' | 'highlight_card') => void;
    };
    win.__vadeContextAction = (action) => {
      commitTextSelectionAnnotation('highlight', action === 'highlight_card');
    };
    return () => {
      delete win.__vadeContextAction;
    };
  }, [commitTextSelectionAnnotation]);

  // Pointer coordinate helpers (CSS px & PDF user-space points)
  const getRelativePoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = pageContainerRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)),
    };
  };

  const toPdfInkPoint = useCallback(
    (pt: { x: number; y: number }, pressure?: number): PdfInkPoint | null => {
      if (!pageViewport) return null;
      return {
        x: Math.max(0, Math.min(pageViewport.pdfWidth, pt.x / pageViewport.scale)),
        y: Math.max(
          0,
          Math.min(pageViewport.pdfHeight, pageViewport.pdfHeight - pt.y / pageViewport.scale)
        ),
        p: typeof pressure === 'number' && pressure > 0 ? Number(pressure.toFixed(3)) : undefined,
      };
    },
    [pageViewport]
  );

  const commitInkStroke = useCallback(
    (rawStroke: PdfInkPoint[]) => {
      if (rawStroke.length < 2) return;
      const simplified = simplifyInkStroke(rawStroke, 1.2);
      const bounds = computeInkStrokeBounds([simplified], Math.max(2, penStrokeWidth));
      if (!bounds) return;

      // Average stylus pressure gently modulates saved stroke width
      const pressures = simplified
        .map((pt) => pt.p)
        .filter((p): p is number => typeof p === 'number' && p > 0);
      const avgP =
        pressures.length > 0
          ? pressures.reduce((acc, v) => acc + v, 0) / pressures.length
          : undefined;
      const effectiveWidthPdf = avgP
        ? Number((penStrokeWidth * (0.7 + avgP * 0.65)).toFixed(2))
        : penStrokeWidth;

      const newInkAnnot: PdfAnnotation = {
        id: `ink_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        pageNumber: primaryDisplayPage,
        kind: 'ink',
        color: highlightColor,
        rects: [bounds],
        strokes: [simplified],
        strokeWidth: effectiveWidthPdf,
        createdAt: Date.now(),
        syncedToPdf: false,
        source: 'vade',
      };
      onAddAnnotation(newInkAnnot);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'add', ann: newInkAnnot }));
    },
    [book.id, primaryDisplayPage, highlightColor, penStrokeWidth, onAddAnnotation]
  );

  const tryEraseInkStrokeAt = useCallback(
    (pdfPt: PdfInkPoint) => {
      const hitId = findHitInkStrokeAnnotation(annotations, primaryDisplayPage, pdfPt, 16);
      if (!hitId || erasedIdsInDragRef.current.has(hitId)) return;
      const targetAnn = annotations.find((a) => a.id === hitId);
      if (!targetAnn) return;
      erasedIdsInDragRef.current.add(hitId);
      onDeleteAnnotation(hitId);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'delete', ann: targetAnn }));
    },
    [annotations, primaryDisplayPage, onDeleteAnnotation]
  );

  const noteStylusActivity = useCallback(() => {
    lastStylusSeenAtRef.current = Date.now();
    if (!stylusDetected) {
      setStylusDetected(true);
      if (!palmRejectionRef.current) {
        setPalmRejection(true);
        flashNotice('Stylus detected — Palm Rejection enabled');
      }
    }
  }, [stylusDetected, flashNotice]);

  // Read Mode surface handlers: Stylus Auto-Ink + 320ms stationary long-press word-snap selection
  const handlePageSurfacePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'read' || !pageViewport) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, [data-selection-handle]')) return;

    const gate = shouldAcceptAnnotationPointer({
      pointerType: e.pointerType,
      tool: 'read',
      palmRejectionEnabled: palmRejection,
      lastStylusSeenAt: lastStylusSeenAtRef.current,
      nowMs: Date.now(),
      contactWidth: e.width,
      contactHeight: e.height,
    });
    if (gate.accept && gate.autoInk) {
      cancelPendingLongPress();
      noteStylusActivity();

      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic or already-ended pointer id
      }
      autoInkPointerIdRef.current = e.pointerId;
      setIsActiveAnnotationStroke(true);
      const pt = getRelativePoint(e);
      const pdfPt = toPdfInkPoint(pt, e.pressure);
      if (pdfPt) {
        const stroke = [pdfPt];
        liveInkStrokeRef.current = stroke;
        setLiveInkStroke(stroke);
      }
      return;
    }

    // 320ms stationary long-press word-snap selection (alongside instant double-tap)
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (reflowMode || scrollMode === 'vertical') return;
    cancelPendingLongPress();
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    longPressOriginRef.current = { pointerId, clientX: startX, clientY: startY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      const origin = longPressOriginRef.current;
      longPressOriginRef.current = null;
      if (!origin || origin.pointerId !== pointerId) return;
      if (toolRef.current !== 'read') return;
      const pageRect = pageContainerRef.current?.getBoundingClientRect();
      if (!pageRect || pageRect.width <= 0) return;
      if (
        selectionOverlayRef.current?.startLongPressWordSelection(
          origin.pointerId,
          origin.clientX,
          origin.clientY,
          pageRect
        )
      ) {
        window.getSelection()?.removeAllRanges();
        suppressNextTapUntilRef.current = Date.now() + 650;
      }
    }, 200);
  };

  const handlePageSurfacePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const lp = longPressOriginRef.current;
    if (lp && lp.pointerId === e.pointerId) {
      if (Math.hypot(e.clientX - lp.clientX, e.clientY - lp.clientY) > 10) {
        cancelPendingLongPress();
      }
    }

    if (autoInkPointerIdRef.current === e.pointerId && liveInkStrokeRef.current) {
      e.preventDefault();
      const pt = getRelativePoint(e);
      const pdfPt = toPdfInkPoint(pt, e.pressure);
      if (!pdfPt) return;
      const prev = liveInkStrokeRef.current;
      const last = prev[prev.length - 1];
      if (Math.hypot(pdfPt.x - last.x, pdfPt.y - last.y) >= 0.8) {
        const next = [...prev, pdfPt];
        liveInkStrokeRef.current = next;
        setLiveInkStroke(next);
      }
    }
  };

  const handlePageSurfacePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (longPressOriginRef.current?.pointerId === e.pointerId) {
      cancelPendingLongPress();
    }
    if (autoInkPointerIdRef.current === e.pointerId) {
      autoInkPointerIdRef.current = null;
      setIsActiveAnnotationStroke(false);
      const stroke = liveInkStrokeRef.current;
      liveInkStrokeRef.current = null;
      setLiveInkStroke(null);
      if (stroke && stroke.length >= 2) {
        commitInkStroke(stroke);
      }
    }
  };

  // Overlay pointer handlers for 1-Swipe Word-Snap Highlight/Underline, Freehand Pen, and Diagram Snip (with Palm Rejection)
  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool === 'read' || !pageViewport) return;

    const gate = shouldAcceptAnnotationPointer({
      pointerType: e.pointerType,
      tool,
      palmRejectionEnabled: palmRejection,
      lastStylusSeenAt: lastStylusSeenAtRef.current,
      nowMs: Date.now(),
      contactWidth: e.width,
      contactHeight: e.height,
    });

    if (gate.isStylus) {
      noteStylusActivity();
    }

    if (!gate.accept) {
      // Palm or finger rejected under Palm Rejection -> do not capture pointer so user can scroll/pinch cleanly
      return;
    }

    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-ended pointer id
    }
    activePointerIdRef.current = e.pointerId;
    setIsActiveAnnotationStroke(true);

    // 1-Swipe 60fps Word-Snap Highlight / Underline (falls back cleanly to box-drag on scanned/blank areas or straight-line mode)
    if ((tool === 'highlight' && !straightLineHighlight) || tool === 'underline') {
      const pageRect = pageContainerRef.current?.getBoundingClientRect();
      if (
        pageRect &&
        selectionOverlayRef.current?.startSwipeSelection(
          tool,
          e.pointerId,
          e.clientX,
          e.clientY,
          pageRect
        )
      ) {
        activeSwipeHighlightPointerRef.current = e.pointerId;
        return;
      }
    }

    const pt = getRelativePoint(e);

    if (tool === 'pen') {
      const pdfPt = toPdfInkPoint(pt, e.pressure);
      if (penSubTool === 'erase') {
        erasedIdsInDragRef.current = new Set();
        if (pdfPt) tryEraseInkStrokeAt(pdfPt);
        return;
      }
      if (pdfPt) {
        const stroke = [pdfPt];
        liveInkStrokeRef.current = stroke;
        setLiveInkStroke(stroke);
      }
      return;
    }

    dragOriginRef.current = pt;
    if (tool === 'highlight' && straightLineHighlight) {
      const box = buildStraightLineHighlightBox({
        startX: pt.x,
        startY: pt.y,
        currentX: pt.x,
        lineHeightPx: 18,
      });
      setDragBox({ x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height });
    } else {
      setDragBox({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    }
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;

    if (activeSwipeHighlightPointerRef.current === e.pointerId) {
      selectionOverlayRef.current?.updateSwipeSelection(e.pointerId, e.clientX, e.clientY);
      return;
    }

    const pt = getRelativePoint(e);

    if (tool === 'pen') {
      const pdfPt = toPdfInkPoint(pt, e.pressure);
      if (penSubTool === 'erase') {
        if (pdfPt) tryEraseInkStrokeAt(pdfPt);
        return;
      }
      if (!liveInkStrokeRef.current || !pdfPt) return;
      const prev = liveInkStrokeRef.current;
      const last = prev[prev.length - 1];
      if (Math.hypot(pdfPt.x - last.x, pdfPt.y - last.y) >= 0.8) {
        const next = [...prev, pdfPt];
        liveInkStrokeRef.current = next;
        setLiveInkStroke(next);
      }
      return;
    }

    if (!dragOriginRef.current) return;
    if (tool === 'highlight' && straightLineHighlight) {
      const box = buildStraightLineHighlightBox({
        startX: dragOriginRef.current.x,
        startY: dragOriginRef.current.y,
        currentX: pt.x,
        lineHeightPx: 18,
      });
      setDragBox({
        x1: box.x,
        y1: box.y,
        x2: box.x + box.width,
        y2: box.y + box.height,
      });
      return;
    }
    setDragBox({
      x1: dragOriginRef.current.x,
      y1: dragOriginRef.current.y,
      x2: pt.x,
      y2: pt.y,
    });
  };

  const handleOverlayPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    setIsActiveAnnotationStroke(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (activeSwipeHighlightPointerRef.current === e.pointerId) {
      activeSwipeHighlightPointerRef.current = null;
      selectionOverlayRef.current?.finishSwipeSelection(e.pointerId);
      return;
    }

    if (tool === 'pen') {
      if (penSubTool === 'erase') {
        if (erasedIdsInDragRef.current.size > 0) {
          flashNotice(
            `Erased ${erasedIdsInDragRef.current.size} pen stroke${erasedIdsInDragRef.current.size === 1 ? '' : 's'}`
          );
        }
        erasedIdsInDragRef.current = new Set();
        return;
      }
      const stroke = liveInkStrokeRef.current;
      liveInkStrokeRef.current = null;
      setLiveInkStroke(null);
      if (stroke && stroke.length >= 2) {
        commitInkStroke(stroke);
      }
      return;
    }

    if (!dragBox || !pageViewport) {
      dragOriginRef.current = null;
      setDragBox(null);
      return;
    }

    const left = Math.min(dragBox.x1, dragBox.x2);
    const right = Math.max(dragBox.x1, dragBox.x2);
    const top = Math.min(dragBox.y1, dragBox.y2);
    const bottom = Math.max(dragBox.y1, dragBox.y2);
    const w = right - left;
    const h = bottom - top;

    dragOriginRef.current = null;
    setDragBox(null);

    if (w < 14) return;
    if (tool === 'snip' && h < 8) return;

    if (tool === 'highlight' || tool === 'underline') {
      const effectiveTop = h < 14 ? Math.max(0, (top + bottom) / 2 - 9) : top;
      const effectiveBottom = h < 14 ? Math.min(pageViewport.height, (top + bottom) / 2 + 9) : bottom;
      const pdfRect: PdfRect = {
        x1: left / pageViewport.scale,
        x2: right / pageViewport.scale,
        y1: pageViewport.pdfHeight - effectiveBottom / pageViewport.scale,
        y2: pageViewport.pdfHeight - effectiveTop / pageViewport.scale,
      };
      const extractedText = extractTextForPdfRects(pageTextItemsRef.current, [pdfRect]);
      const newAnn: PdfAnnotation = {
        id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        pageNumber: primaryDisplayPage,
        kind: tool,
        color: highlightColor,
        rects: normalizeHighlightRects([pdfRect]),
        selectedText: extractedText || undefined,
        createdAt: Date.now(),
        syncedToPdf: false,
        source: 'vade',
      };
      onAddAnnotation(newAnn);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'add', ann: newAnn }));
      flashNotice(
        tool === 'underline'
          ? extractedText
            ? 'Underline saved with captured text'
            : 'Underline added to page (ready to embed into PDF)'
          : extractedText
          ? 'Highlight saved with captured text'
          : 'Highlight added to page (ready to embed into PDF)',
        { canUndo: true }
      );
    } else if (tool === 'snip' && canvasRef.current) {
      // Crop high-res diagram from rendered PDF canvas and compress to binary WebP Blob (q=0.85)
      const srcCanvas = canvasRef.current;
      const dprX = srcCanvas.width / pageViewport.width;
      const dprY = srcCanvas.height / pageViewport.height;
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = Math.max(1, Math.round(w * dprX));
      cropCanvas.height = Math.max(1, Math.round(h * dprY));
      const cctx = cropCanvas.getContext('2d');
      if (cctx) {
        cctx.drawImage(
          srcCanvas,
          left * dprX,
          top * dprY,
          w * dprX,
          h * dprY,
          0,
          0,
          cropCanvas.width,
          cropCanvas.height
        );
        void canvasToWebpBlob(cropCanvas, 0.85).then(({ blob, mimeType }) => {
          const previewUrl = URL.createObjectURL(blob);
          clearSnipDraft();
          setSnipDraft({
            blob,
            previewUrl,
            mimeType,
            sizeBytes: blob.size,
          });
          setCardFront(
            currentTopic
              ? `Recall the key labels/steps in ${currentTopic.title} (p. ${pageNumber})`
              : `Clinical figure from ${book.title} (p. ${pageNumber})`
          );
          setCardBack('');
          setCardError('');
          setShowCardModal(true);
          setTool('read');
        });
      }
    }
  };

  // Annotation undo/redo is managed uniformly via annotHistory + handleUndoAnnotation / handleRedoAnnotation

  const handleSaveCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const hasMasks = Boolean(snipDraft && occlusionMasks.length > 0);
    if (cardFront.trim().length < 4 || (!hasMasks && cardBack.trim().length < 4)) {
      setCardError(
        hasMasks
          ? 'Please add a short clinical prompt (at least 4 characters).'
          : 'Please add both a clinical prompt and answer (at least 4 characters each).'
      );
      return;
    }

    setCardSaving(true);
    try {
      let imageBlobId: string | undefined;
      if (snipDraft) {
        imageBlobId = `cimg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        await saveCardImageBlob(imageBlobId, snipDraft.blob);
      }

      const drafts = buildOcclusionStudyCards({
        baseDraft: {
          bookId: book.id,
          bookTitle: book.title,
          topicId: currentTopic?.id ?? `${book.id}_p${pageNumber}`,
          topicTitle: currentTopic?.title ?? `Page ${pageNumber}`,
          pageNumber,
          front: cardFront.trim(),
          back: cardBack.trim(),
          imageBlobId,
        },
        masks: snipDraft ? occlusionMasks : [],
        mode: occlusionCardMode,
      });

      if (drafts.length > 1) {
        onAddCards(drafts);
      } else if (drafts.length === 1) {
        onAddCard(drafts[0]);
      }

      setShowCardModal(false);
      setCardFront('');
      setCardBack('');
      clearSnipDraft();
      flashNotice(
        drafts.length > 1
          ? `Saved ${drafts.length} image-occlusion flashcards (WebP)`
          : hasMasks
          ? 'Image occlusion card saved to your recall deck (WebP)'
          : 'Clinical pearl saved to your spaced-review deck'
      );
    } catch {
      setCardError('Could not save diagram image locally. Please try again.');
    } finally {
      setCardSaving(false);
    }
  };

  // Real ISO 32000 PDF annotation embedding + Native Android SAF In-Place Overwrite (or Web Share / Download)
  const handleEmbedAndExportPdf = async () => {
    setSaveBusy(true);
    try {
      const { embedAnnotationsIntoPdf } = await import('../lib/pdfAnnotationWriter');
      const useNativeSafWrite = isNativeAndroid() && Boolean(book.nativeSafUri);

      if (useNativeSafWrite && book.nativeSafUri) {
        const originalBytes = await readFullPdfBytesFromNativeSaf(
          book.nativeSafUri,
          book.fileSizeBytes
        );
        const { bytes: savedBytes, embeddedCount } = await embedAnnotationsIntoPdf(
          originalBytes,
          annotations
        );
        await writePdfBytesInPlaceToNativeSaf(book.nativeSafUri, savedBytes);
        onMarkAnnotationsSynced(book.id, savedBytes.byteLength);
        setShowSaveSheet(false);
        flashNotice(
          `Saved ${embeddedCount} ISO PDF annotation${embeddedCount === 1 ? '' : 's'} directly into ${book.fileName} on device storage`
        );
        return;
      }

      const blob = await getPdfBlob(book.id);
      if (!blob) throw new Error('Original PDF not found offline.');
      const originalBytes = new Uint8Array(await blob.arrayBuffer());
      const { bytes: savedBytes, embeddedCount } = await embedAnnotationsIntoPdf(
        originalBytes,
        annotations
      );

      const updatedBlob = new Blob([new Uint8Array(savedBytes)], { type: 'application/pdf' });
      // Persist updated annotated PDF back into IndexedDB so future opens include real PDF /Annots
      await savePdfBlob(book.id, updatedBlob);
      onMarkAnnotationsSynced(book.id, updatedBlob.size);

      const outFileName = book.fileName.toLowerCase().endsWith('.pdf')
        ? book.fileName
        : `${book.fileName}.pdf`;
      const pdfFile = new File([updatedBlob], outFileName, { type: 'application/pdf' });

      const triggerBlobDownload = (dlBlob: Blob, dlName: string) => {
        const url = URL.createObjectURL(dlBlob);
        const a = document.createElement('a');
        a.href = url;
        a.download = dlName;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 15_000);
      };

      // Prefer native Android Share Sheet on OnePlus Ace 5 if supported, else standard download
      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [pdfFile] })
      ) {
        try {
          await navigator.share({
            files: [pdfFile],
            title: book.title,
            text: `${embeddedCount} PDF annotations embedded by Vade`,
          });
        } catch {
          // User dismissed share sheet; still provide direct download fallback
          triggerBlobDownload(updatedBlob, outFileName);
        }
      } else {
        triggerBlobDownload(updatedBlob, outFileName);
      }

      setShowSaveSheet(false);
      flashNotice(
        embeddedCount > 0
          ? `Embedded ${embeddedCount} native PDF annotation${embeddedCount === 1 ? '' : 's'} into ${outFileName}`
          : `Exported annotated ${outFileName}`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Memory limit reached — try XFDF export for 400+ MB files.';
      flashNotice(`Could not write PDF: ${msg}`);
      onJobError?.({
        id: `pdf-save-err-${Date.now()}`,
        title: 'Could Not Save Annotated PDF',
        summary: `Vade could not embed annotations directly into "${book.fileName}".`,
        details: [msg, 'Tip: Use Export .XFDF Sidecar for very large (400+ MB) PDF textbooks.'],
        severity: 'error',
      });
    } finally {
      setSaveBusy(false);
    }
  };

  const handleExportXfdf = async () => {
    const { exportAnnotationsAsXfdf } = await import('../lib/pdfAnnotationWriter');
    const xfdf = exportAnnotationsAsXfdf(book.fileName, annotations);
    const blob = new Blob([xfdf], { type: 'application/vnd.adobe.xfdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${book.fileName.replace(/\.pdf$/i, '')}.xfdf`;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 15_000);
    setShowSaveSheet(false);
    flashNotice('Exported Xodo/Adobe .xfdf annotation sidecar');
  };

  // Explicit topic completion (with optional quick active-recall pearl)
  const handleConfirmComplete = () => {
    if (!currentTopic) return;
    let totalCardsForTopic = topicCards.length;
    const front = quickPearlFront.trim();
    const back = quickPearlBack.trim();

    if ((front.length > 0 || back.length > 0) && (front.length < 4 || back.length < 4)) {
      setCompleteError(
        'Fill in both prompt and takeaway (or leave both blank to mark complete directly).'
      );
      return;
    }

    if (front.length >= 4 && back.length >= 4) {
      onAddCard({
        bookId: book.id,
        bookTitle: book.title,
        topicId: currentTopic.id,
        topicTitle: currentTopic.title,
        pageNumber,
        front,
        back,
      });
      totalCardsForTopic += 1;
    }

    onCompleteTopic(book.id, currentTopic.id, selectedConfidence, totalCardsForTopic);
    setQuickPearlFront('');
    setQuickPearlBack('');
    setCompleteError('');
    setShowCompleteSheet(false);
    flashNotice(`Marked "${currentTopic.title}" complete (${selectedConfidence})`);
  };

  const handleQuickToggleTopicComplete = useCallback(
    (topicToToggle: TopicSection) => {
      if (onToggleTopicComplete) {
        const nextStatus = onToggleTopicComplete(book.id, topicToToggle.id);
        if (nextStatus === 'completed') {
          flashNotice(`Marked "${topicToToggle.title}" complete`);
        } else if (nextStatus === 'unread') {
          flashNotice(`Marked "${topicToToggle.title}" unread`);
        }
        return;
      }
      if (topicToToggle.status !== 'completed') {
        onCompleteTopic(book.id, topicToToggle.id, 'solid', 0);
        flashNotice(`Marked "${topicToToggle.title}" complete`);
      }
    },
    [book.id, onToggleTopicComplete, onCompleteTopic, flashNotice]
  );

  const handleScrollViewport = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = top;

    if (Date.now() < ignoreScrollHideUntilRef.current || hasPinnedOverlay) {
      return;
    }
    if (top - prevTop > 36 && top > 44 && chromeVisible) {
      setChromeVisible(false);
    }
  };

  const handleViewportTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if (tool !== 'read' || loadError) return;
    if (Date.now() < suppressNextTapUntilRef.current) return;
    if (Date.now() - lastPinchEndAtRef.current < 320) return;
    if (Date.now() - lastSwipeFlipAtRef.current < 320) return;

    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, textarea, [role="dialog"], [role="menu"], [data-selection-handle]'
      )
    ) {
      return;
    }

    const blockingModalOpen =
      showDocSearch ||
      showBookmarksDrawer ||
      showToc ||
      showCardModal ||
      showCompleteSheet ||
      showSaveSheet ||
      Boolean(activeAnnotNoteId) ||
      reflowSelectionActive;

    const isOnSecondarySpread = Boolean(
      target?.closest('[data-testid="pdf-spread-secondary-page"]')
    );
    const now = Date.now();
    const prevTap = lastTapRef.current;
    const isDoubleTap =
      !isOnSecondarySpread &&
      !blockingModalOpen &&
      !showOverflowMenu &&
      prevTap !== null &&
      now - prevTap.time <= 320 &&
      Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) <= 44;

    // Instant double-tap: select word under finger (< 16ms) with 60fps teardrop handles;
    // double-tapping blank margin / whitespace preserves 2-column smart zoom snap.
    if (isDoubleTap) {
      lastTapRef.current = null;
      cancelPendingLongPress();
      const pageRect = pageContainerRef.current?.getBoundingClientRect();
      const vp = pageViewportRef.current;
      if (pageRect && pageRect.width > 0) {
        if (
          vp &&
          !reflowMode &&
          scrollMode !== 'vertical' &&
          e.clientX >= pageRect.left &&
          e.clientX <= pageRect.right &&
          e.clientY >= pageRect.top &&
          e.clientY <= pageRect.bottom
        ) {
          const relX = e.clientX - pageRect.left;
          const relY = e.clientY - pageRect.top;
          const pdfX = relX / vp.scale;
          const pdfY = vp.pdfHeight - relY / vp.scale;
          if (selectionOverlayRef.current?.selectWordAtPdfPoint(pdfX, pdfY, 18)) {
            window.getSelection()?.removeAllRanges();
            return;
          }
        }
        if (selectionOverlayRef.current?.isActive()) {
          clearTextSelection();
        }
        const tapXRatio = Math.max(
          0,
          Math.min(1, (e.clientX - pageRect.left) / pageRect.width)
        );
        handleColumnSnap(tapXRatio);
        return;
      }
    }

    // Dismiss active annotation inspector cleanly without popping reader bars
    if (activeAnnotNoteIdRef.current) {
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      setActiveAnnotNoteId(null);
      setAutoEditAnnotNote(false);
      setReflowSelectedAnnot(null);
      return;
    }

    // Single tap while text selection is active: dismiss cleanly without popping reader bars
    if (selectionOverlayRef.current?.isActive() || selectionDraftRef.current) {
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      clearTextSelection();
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
      return;
    }
    if (showOverflowMenu) {
      setShowOverflowMenu(false);
      return;
    }
    if (hasPinnedOverlay) return;

    // Single tap on a word while Word Glow Pacer is active jumps highlight straight to that word
    if (
      wordPacer.enabled &&
      !reflowMode &&
      scrollMode !== 'vertical' &&
      !isOnSecondarySpread
    ) {
      const pageRect = pageContainerRef.current?.getBoundingClientRect();
      const vp = pageViewportRef.current;
      if (
        pageRect &&
        vp &&
        e.clientX >= pageRect.left &&
        e.clientX <= pageRect.right &&
        e.clientY >= pageRect.top &&
        e.clientY <= pageRect.bottom
      ) {
        const pdfX = (e.clientX - pageRect.left) / vp.scale;
        const pdfY = vp.pdfHeight - (e.clientY - pageRect.top) / vp.scale;
        const hit = hitTestWordAtPdfPoint(getPageSpatialIndex().words, pdfX, pdfY, {
          maxDistancePt: 22,
        });
        if (hit) {
          lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
          handlePacerSelectWord(primaryDisplayPage, hit.index);
          return;
        }
      }
    }

    lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };

    // E-Ink hardware ergonomics: left/right margin taps flip pages without swipe ghosting (even in Immersive Mode)
    if (isEinkReader && einkTapZones) {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width > 0) {
        const xFrac = (e.clientX - rect.left) / rect.width;
        const zone = evaluateEinkTapZone(xFrac, true);
        if (zone === 'next' && pageNumber < totalPages) {
          handleStepPage(1);
          return;
        }
        if (zone === 'prev' && pageNumber > 1) {
          handleStepPage(-1);
          return;
        }
      }
    }

    if (e.detail > 1 || immersiveModeRef.current) return;

    setChromeVisible((visible) => {
      const next = !visible;
      if (next) {
        setChromeActivityNonce((n) => n + 1);
      }
      return next;
    });
  };

  const resolvedOpenTabs = useMemo<OpenReaderTab[]>(
    () =>
      openTabs && openTabs.length > 0
        ? openTabs
        : [{ bookId: book.id, title: book.title, pageNumber }],
    [openTabs, book.id, book.title, pageNumber]
  );
  const resolvedAllBooks = useMemo(
    () => (allBooks && allBooks.length > 0 ? allBooks : [book]),
    [allBooks, book]
  );
  const hasVolumeTabStrip =
    Boolean(onSwitchTab) &&
    (resolvedOpenTabs.length > 1 || resolvedAllBooks.length > 1);
  const fallbackTopBarHeight =
    54 +
    (hasVolumeTabStrip ? 40 : 0) +
    (showDocSearch ? 54 : 0) +
    (tool !== 'read' ? 46 : 0);
  const resolvedTopBarHeight = measuredTopBarHeight ?? fallbackTopBarHeight;
  const handleTopBarHeightChange = useCallback((heightPx: number) => {
    setMeasuredTopBarHeight((prev) => (prev === heightPx ? prev : heightPx));
  }, []);

  const handleVisiblePageChange = useCallback((pg: number) => {
    setPageNumber(pg);
  }, []);

  const handleOpenPageInLayout = useCallback(
    (pg: number) => {
      setPageNumber(pg);
      setReflowMode(false);
      flashNotice(`Opened p. ${pg} in Page View`);
    },
    [flashNotice]
  );

  const handleCreateAnnotationFromReflow = useCallback(
    ({
      pageNumber: pg,
      kind,
      color,
      selectedText,
      rects,
      openNoteEditor,
    }: {
      pageNumber: number;
      kind: 'highlight' | 'underline';
      color: HighlightColor;
      selectedText: string;
      rects: PdfAnnotation['rects'];
      openNoteEditor?: boolean;
    }) => {
      const newAnn: PdfAnnotation = {
        id: `ann_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        pageNumber: pg,
        kind,
        color,
        rects,
        selectedText,
        createdAt: Date.now(),
        source: 'vade',
        syncedToPdf: false,
      };
      onAddAnnotation(newAnn);
      setAnnotHistory((prev) => pushAnnotationAction(prev, { type: 'add', ann: newAnn }));
      if (openNoteEditor) {
        setReflowSelectedAnnot(newAnn);
        setAutoEditAnnotNote(true);
        setActiveAnnotNoteId(newAnn.id);
      } else {
        flashNotice(
          kind === 'underline'
            ? `Underlined passage on p. ${pg}`
            : `Highlighted passage on p. ${pg}`,
          { canUndo: true }
        );
      }
    },
    [book.id, onAddAnnotation, flashNotice]
  );

  const handleSelectReflowAnnotation = useCallback(
    (ann: PdfAnnotation, opts?: { autoEditNote?: boolean }) => {
      setReflowSelectedAnnot(ann);
      setAutoEditAnnotNote(Boolean(opts?.autoEditNote));
      setActiveAnnotNoteId(ann.id);
    },
    []
  );

  const handleCreateCardFromText = useCallback(
    (pg: number, text: string) => {
      openCardModalFromHighlight(text, pg);
    },
    [openCardModalFromHighlight]
  );

  const handleCopyPassageNotice = useCallback(() => {
    flashNotice('Copied selected passage');
  }, [flashNotice]);

  const handlePinchZoomCommit = useCallback((nextZoom: number) => {
    const clamped = clampPdfZoom(nextZoom);
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  const handleToggleSelectAnnotationById = useCallback((id: string) => {
    setActiveAnnotNoteId((prev) => (prev === id ? null : id));
  }, []);

  const handleFocusSpreadPage = useCallback(
    (pg: number) => {
      setTwoPageSpread(false);
      setPageNumber(pg);
      flashNotice(`Focused single-page view on p. ${pg}`);
    },
    [flashNotice]
  );

  return (
    <div
      data-chrome-visible={effectiveChromeVisible ? 'true' : 'false'}
      data-immersive-mode={immersiveMode ? 'true' : 'false'}
      data-eink-mode={isEinkReader ? 'true' : 'false'}
      data-eink-dark={isEinkDark ? 'true' : 'false'}
      data-reflow-mode={reflowMode ? 'true' : 'false'}
      data-scroll-mode={scrollMode}
      data-eink-tap-zones={isEinkReader && einkTapZones ? 'true' : 'false'}
      data-auto-crop={autoCropMargins ? 'true' : 'false'}
      data-column-snap={columnSnap}
      data-spread-mode={spreadPair.isSpreadActive && spreadPair.rightPage !== null ? 'two-page' : 'single'}
      className="fixed inset-0 z-40 overflow-hidden touch-manipulation bg-[#F2F4F7] dark:bg-[#090C0F] eink:bg-white eink-dark:bg-black lg:flex"
    >
      {/* Optional brief full-black/white flash to clear residual E-Ink display ghosting */}
      {einkRefreshing && (
        <div
          aria-hidden="true"
          data-testid="eink-refresh-flash"
          className={`fixed inset-0 z-[100] pointer-events-none ${isEinkDark ? 'bg-white' : 'bg-black'}`}
        />
      )}

      {/* Table of Contents: Modal slide-over on phones, Docked Left Split-Pane on Tablets (>=1024px) */}
      <ReaderTocPanel
        open={showToc}
        book={book}
        currentTopic={currentTopic}
        bookProgress={bookProgress}
        onClose={() => setShowToc(false)}
        onSelectTopic={(t) => setPageNumber(t.startPage)}
        onToggleTopicComplete={handleQuickToggleTopicComplete}
        onMarkTopicUnread={
          onMarkTopicUnread
            ? (t) => {
                onMarkTopicUnread(book.id, t.id);
                flashNotice(`Marked "${t.title}" unread`);
              }
            : undefined
        }
        onExcludeTopic={onExcludeTopic}
        onNotice={flashNotice}
      />

      {/* Center Live PDF Viewport Pane (shrinks gracefully alongside docked Tablet panes) */}
      <div className="relative flex-1 min-w-0 h-full overflow-hidden">
      {/* Slim Auto-Hiding Top Header + Integrated Multi-Volume Tab Strip */}
      <ReaderTopBar
        visible={effectiveChromeVisible}
        activeBookId={book.id}
        bookTitle={book.title}
        currentTopic={currentTopic ?? null}
        spreadPair={spreadPair}
        totalPages={totalPages}
        autoCropMargins={autoCropMargins}
        columnSnap={columnSnap}
        reflowMode={reflowMode}
        showDocSearch={showDocSearch}
        showToc={showToc}
        unsavedAnnotCount={unsavedVadeAnnots.length}
        openTabs={resolvedOpenTabs}
        allBooks={resolvedAllBooks}
        onSwitchTab={onSwitchTab ? handleSwitchVolumeTab : undefined}
        onAddTab={onAddTab ? handleAddVolumeTab : undefined}
        onCloseTab={onCloseTab}
        docSearchInputRef={docSearchInputRef}
        docSearchQuery={docSearchQuery}
        docSearchScanning={docSearchScanning}
        docSearchMatchCount={docSearchMatches.length}
        docSearchIdx={docSearchIdx}
        onChangeDocSearchQuery={setDocSearchQuery}
        onStepDocSearchMatch={handleStepDocSearchMatch}
        onCloseDocSearch={() => setShowDocSearch(false)}
        tool={tool}
        highlightColor={highlightColor}
        straightLineHighlight={straightLineHighlight}
        penSubTool={penSubTool}
        penStrokeWidth={penStrokeWidth}
        palmRejection={palmRejection}
        canUndoAnnot={annotHistory.undo.length > 0}
        canRedoAnnot={annotHistory.redo.length > 0}
        onBack={handleExitReader}
        onToggleDocSearch={() => {
          setShowOverflowMenu(false);
          setShowDocSearch((open) => {
            const next = !open;
            if (next) {
              window.setTimeout(() => docSearchInputRef.current?.focus(), 40);
            }
            return next;
          });
        }}
        onToggleToc={() => {
          setShowOverflowMenu(false);
          setShowToc((open) => !open);
        }}
        onOpenSaveSheet={() => {
          setShowOverflowMenu(false);
          setShowSaveSheet(true);
        }}
        onSelectColor={(col) => {
          setHighlightColor(col);
          if (tool === 'pen' && penSubTool === 'erase') setPenSubTool('draw');
        }}
        onToggleStraightLineHighlight={() => {
          setStraightLineHighlight((v) => {
            const next = !v;
            flashNotice(
              next
                ? 'Straight-Line Highlighter ON — drags lock horizontal'
                : 'Straight-Line Highlighter OFF — free box mode'
            );
            return next;
          });
        }}
        onSelectPenSubTool={setPenSubTool}
        onSelectPenStrokeWidth={setPenStrokeWidth}
        onUndoAnnot={handleUndoAnnotation}
        onRedoAnnot={handleRedoAnnotation}
        onTogglePalmRejection={() => {
          setPalmRejection((v) => {
            const next = !v;
            flashNotice(
              next
                ? 'Palm Rejection ON — Stylus draws, finger scrolls'
                : 'Palm Rejection OFF — Touch & stylus can draw'
            );
            return next;
          });
        }}
        onFinishTool={() => setTool('read')}
        onMeasuredHeightChange={handleTopBarHeightChange}
      />

      {/* Discreet Corner Exit Affordance for True Immersive Mode */}
      {immersiveMode &&
        !effectiveChromeVisible &&
        !showDocSearch &&
        !showToc &&
        !showBookmarksDrawer &&
        !showCardModal &&
        !showCompleteSheet &&
        !showSaveSheet && (
          <button
            type="button"
            data-testid="exit-immersive-btn"
            aria-label="Exit immersive mode and show reader bars"
            onClick={(e) => {
              e.stopPropagation();
              setImmersiveMode(false);
              setChromeVisible(true);
              setChromeActivityNonce((n) => n + 1);
            }}
            className={`fixed top-[calc(10px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))] ${
              readerHandedness === 'left' ? 'left-3' : 'right-3'
            } z-30 inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-3 rounded-xl bg-white/85 dark:bg-[#14191F]/85 eink:bg-white eink-dark:bg-black text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white border border-slate-200/85 dark:border-[#26303B]/85 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-sm backdrop-blur-md opacity-80 hover:opacity-100 text-[11px] font-medium transition-opacity duration-150 vade-popover-in`}
          >
            <Minimize2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>Bars</span>
          </button>
        )}

      {/* Cross-Book Return Trail & Internal Hyperlink Jump-Back Controls */}
      {(crossBookReturnEntry || jumpHistory.length > 0) && !showDocSearch && (
        <div
          style={
            effectiveChromeVisible
              ? {
                  top:
                    measuredTopBarHeight !== null
                      ? `${measuredTopBarHeight + 6}px`
                      : `calc(${fallbackTopBarHeight + 6}px + max(0px, env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px)))`,
                }
              : undefined
          }
          className={`fixed left-3 z-30 flex flex-wrap items-center gap-1.5 max-w-[calc(100vw-24px)] transition-[transform,opacity] duration-200 ease-out ${
            effectiveChromeVisible
              ? ''
              : 'top-[calc(12px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
          }`}
        >
          {crossBookReturnEntry && onReturnToOriginBook && (
            <button
              type="button"
              data-testid="cross-book-return-btn"
              onClick={(e) => {
                e.stopPropagation();
                onReturnToOriginBook();
              }}
              aria-label={`Return to ${crossBookReturnEntry.bookTitle}, page ${crossBookReturnEntry.pageNumber}`}
              className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] max-w-[280px] px-3 rounded-xl bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white text-xs font-semibold text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black shadow-md hover:opacity-95 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Return: {crossBookReturnEntry.bookTitle}
              </span>
              <span className="font-mono-num shrink-0 opacity-85">
                · p. {crossBookReturnEntry.pageNumber}
              </span>
            </button>
          )}

          {jumpHistory.length > 0 && (
            <button
              type="button"
              data-testid="pdf-jump-back-btn"
              onClick={(e) => {
                e.stopPropagation();
                handleJumpBack();
              }}
              aria-label={`Return to page ${jumpHistory[jumpHistory.length - 1].pageNumber}`}
              className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 rounded-xl bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black text-xs font-semibold text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-md backdrop-blur-md hover:bg-[#1E4D45]/8 dark:hover:bg-[#1F2A33] eink:hover:bg-neutral-100 whitespace-nowrap"
            >
              <Undo2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="font-mono-num">
                Back to p. {jumpHistory[jumpHistory.length - 1].pageNumber}
                {jumpHistory.length > 1 ? ` (${jumpHistory.length})` : ''}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Subtle transient feedback banner */}
      {statusNotice &&
        !showOverflowMenu &&
        !selectionDraft &&
        !activeAnnotNoteId &&
        !reflowSelectionActive && (
        <div
          key={statusNotice.id}
          role="status"
          className={`fixed left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-24px)] transition-[transform,opacity] duration-200 ease-out ${
            wordPacer.enabled
              ? pacerHasScannedNoWords
                ? effectiveChromeVisible
                  ? 'bottom-[calc(184px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                  : 'bottom-[calc(130px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : effectiveChromeVisible
                ? 'bottom-[calc(136px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'bottom-[calc(82px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
              : bionicHasScannedNoWords
              ? effectiveChromeVisible
                ? 'bottom-[calc(118px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'bottom-[calc(64px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
              : effectiveChromeVisible
              ? 'bottom-[calc(68px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
              : 'bottom-[calc(16px+max(0.5rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
          }`}
        >
          <div className="inline-flex items-center gap-2.5 px-4 py-2 rounded-xl text-center text-xs font-medium bg-[#1E4D45]/95 dark:bg-[#1F3A36]/95 eink:bg-black eink-dark:bg-white text-white dark:text-[#D5F0EA] eink:text-white eink-dark:text-black eink:border eink:border-black eink-dark:border eink-dark:border-white shadow-lg backdrop-blur-md vade-popover-in">
            <span>{statusNotice.text}</span>
            {statusNotice.canUndo && annotHistory.undo.length > 0 && (
              <button
                type="button"
                data-testid="notice-undo-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  handleUndoAnnotation();
                }}
                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-white/18 hover:bg-white/28 eink:bg-white eink:text-black eink-dark:bg-black eink-dark:text-white font-semibold text-[11px] shrink-0 transition-colors"
              >
                Undo
              </button>
            )}
            {statusNotice.actionLabel && statusNotice.onAction && (
              <button
                type="button"
                data-testid="notice-action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  statusNotice.onAction?.();
                }}
                className="min-h-[36px] px-2.5 py-1 rounded-lg bg-white/18 hover:bg-white/28 eink:bg-white eink:text-black eink-dark:bg-black eink-dark:text-white font-semibold text-[11px] shrink-0 transition-colors whitespace-nowrap"
              >
                {statusNotice.actionLabel}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Full-Viewport Scrollable PDF Surface (Reflow Mode, Continuous Vertical Scroll, or Horizontal Flip) */}
      <div ref={readerStageRef} className="relative h-full w-full flex flex-col min-h-0">
        {!loadError && reflowMode && pdfDoc ? (
          <div
            style={
              effectiveChromeVisible && measuredTopBarHeight !== null
                ? { paddingTop: `${measuredTopBarHeight}px` }
                : undefined
            }
            className={`flex-1 flex flex-col min-h-0 ${
              effectiveChromeVisible
                ? 'pb-[calc(58px+max(0.25rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'pb-[max(2px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]'
            } ${
              !effectiveChromeVisible
                ? 'pt-[max(2px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px))]'
                : measuredTopBarHeight !== null
                ? ''
                : showDocSearch && tool !== 'read'
                ? hasVolumeTabStrip
                  ? 'pt-[calc(188px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(148px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : showDocSearch
                ? hasVolumeTabStrip
                  ? 'pt-[calc(144px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(104px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : tool !== 'read'
                ? hasVolumeTabStrip
                  ? 'pt-[calc(138px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(98px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : hasVolumeTabStrip
                ? 'pt-[calc(92px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : 'pt-[calc(52px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
            }`}
          >
            <ReaderReflowView
              pdfDoc={pdfDoc}
              bookId={book.id}
              bookTitle={book.title}
              totalPages={totalPages}
              currentPage={pageNumber}
              paperMode={paperMode}
              topics={book.topics}
              annotations={annotations}
              tool={tool}
              highlightColor={highlightColor}
              bionicReading={bionicReading}
              wordPacer={effectiveSurfaceWordPacer}
              pacerActivePage={pacerActivePage}
              pacerCursorStore={pacerCursorStore}
              chromeVisible={effectiveChromeVisible}
              onSelectHighlightColor={setHighlightColor}
              onVisiblePageChange={handleVisiblePageChange}
              onToggleChrome={handleToggleChrome}
              onSelectionActiveChange={setReflowSelectionActive}
              onTypographyChange={setReflowTypography}
              onPacerPageWordsChange={handlePacerPageWordsChange}
              onPacerSelectWord={handlePacerSelectWord}
              onOpenPageInLayout={handleOpenPageInLayout}
              onCreateAnnotationFromReflow={handleCreateAnnotationFromReflow}
              onSelectAnnotation={handleSelectReflowAnnotation}
              onCreateCardFromText={handleCreateCardFromText}
              onCompareAcrossBooks={openCrossLookup}
              onListenSelection={handleListenSelection}
              isSpeakingSelection={isSpeakingSelection}
              onCopyPassage={handleCopyPassageNotice}
            />
          </div>
        ) : !loadError && scrollMode === 'vertical' && pdfDoc ? (
          <div
            style={
              effectiveChromeVisible && measuredTopBarHeight !== null
                ? { paddingTop: `${measuredTopBarHeight}px` }
                : undefined
            }
            className={`flex-1 flex flex-col min-h-0 ${
              effectiveChromeVisible
                ? 'pb-[calc(56px+max(0.25rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'pb-[max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]'
            } ${
              !effectiveChromeVisible
                ? 'pt-[max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px))]'
                : measuredTopBarHeight !== null
                ? ''
                : showDocSearch && tool !== 'read'
                ? hasVolumeTabStrip
                  ? 'pt-[calc(188px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(148px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : showDocSearch
                ? hasVolumeTabStrip
                  ? 'pt-[calc(142px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(108px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : hasVolumeTabStrip
                ? tool !== 'read'
                  ? 'pt-[calc(132px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                  : 'pt-[calc(92px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : tool !== 'read'
                ? 'pt-[calc(96px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : 'pt-[calc(54px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
            }`}
          >
            <ReaderVerticalScrollView
              pdfDoc={pdfDoc}
              bookId={book.id}
              bookTitle={book.title}
              nativeSafUri={book.nativeSafUri}
              totalPages={totalPages}
              currentPage={pageNumber}
              initialScrollTop={initialScrollTop}
              targetWidth={Math.max(260, Math.min(containerWidth - 12, 1020))}
              zoom={zoom}
              paperMode={paperMode}
              topics={book.topics}
              annotations={annotations}
              searchMatchesByPage={searchMatchesByPage}
              activeSearchMatchId={activeDocSearchMatch?.id ?? null}
              highlightColor={highlightColor}
              penStrokeWidth={penStrokeWidth}
              tool={tool}
              activeSelectionPage={selectionDraft?.pageNumber ?? null}
              selectionClearNonce={selectionClearNonce}
              bionicReading={bionicReading}
              pacerEnabled={wordPacer.enabled}
              pacerChunkSize={effectiveWordPacerChunkSize}
              pacerActivePage={pacerActivePage}
              pacerCursorStore={pacerCursorStore}
              topChromeOffsetPx={effectiveChromeVisible ? measuredTopBarHeight : 0}
              onVisiblePageChange={handleVisiblePageChange}
              onScrollTopChange={handleVerticalScrollTopChange}
              onScrollChromeIntent={handleVerticalScrollChromeIntent}
              onPinchZoomCommit={handlePinchZoomCommit}
              onSelectAnnotation={handleToggleSelectAnnotationById}
              onActivatePdfLink={handleActivatePdfLink}
              onToggleChrome={handleToggleChrome}
              onPacerPageWordsChange={handlePacerPageWordsChange}
              onPacerSelectWord={handlePacerSelectWord}
              onSelectionCommit={handleExternalPageSelectionCommit}
              onSwipeAnnotationCommit={handleSwipeAnnotationCommit}
              onSelectionDraggingChange={handleSelectionDraggingChange}
            />
          </div>
        ) : (
        <div
          ref={scrollContainerRef}
          onScroll={handleScrollViewport}
          onClick={handleViewportTap}
          style={
            effectiveChromeVisible && measuredTopBarHeight !== null
              ? { paddingTop: `${measuredTopBarHeight + 4}px` }
              : undefined
          }
          className={`h-full w-full overflow-auto px-1.5 sm:px-3 ${
            effectiveChromeVisible
              ? 'pb-[calc(64px+max(0.25rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
              : 'pb-[max(0px,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]'
          } ${
            !effectiveChromeVisible
              ? 'pt-[max(2px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px))]'
              : measuredTopBarHeight !== null
              ? ''
              : showDocSearch && tool !== 'read'
              ? hasVolumeTabStrip
                ? 'pt-[calc(192px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : 'pt-[calc(152px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
              : showDocSearch
              ? hasVolumeTabStrip
                ? 'pt-[calc(146px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : 'pt-[calc(112px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
              : hasVolumeTabStrip
              ? tool !== 'read'
                ? 'pt-[calc(136px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
                : 'pt-[calc(94px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
              : tool !== 'read'
              ? 'pt-[calc(100px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
              : 'pt-[calc(60px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
          }`}
        >
          {loadError ? (
            <div
              data-testid="reader-missing-pdf-card"
              className="mx-auto my-12 max-w-md rounded-2xl bg-white dark:bg-[#14191F] eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#232B35] eink:border-2 eink:border-black eink-dark:border-2 eink-dark:border-white p-6 text-center space-y-3"
            >
              <p className="text-sm font-medium text-rose-700 dark:text-rose-400 eink:text-black eink-dark:text-white break-words">
                {loadError}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-white/80">
                If this textbook was moved or restored from a backup onto a new device, relink the local PDF file to restore reading with all your highlights intact.
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                {onRelinkPdf && (
                  <button
                    type="button"
                    data-testid="reader-relink-pdf-btn"
                    onClick={() => onRelinkPdf(book.id)}
                    className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-[#1E4D45] hover:bg-[#173D37] dark:bg-[#4DA897] dark:hover:bg-[#5DBBA9] eink:bg-black eink-dark:bg-white text-white dark:text-[#0B0E11] eink:text-white eink-dark:text-black text-xs font-semibold"
                  >
                    <FilePlus2 className="w-4 h-4" aria-hidden="true" />
                    <span>Relink Local PDF</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExitReader}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-200 dark:border-[#2A333E] eink:border-black eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white text-xs font-semibold"
                >
                  Return to Library
                </button>
              </div>
            </div>
          ) : (
            <>
              {(() => {
                const spreadOpeningPage =
                  spreadPair.isSpreadActive &&
                  spreadPair.rightPage !== null &&
                  topicBreaks.topicByStartPage.has(spreadPair.rightPage)
                    ? spreadPair.rightPage
                    : topicBreaks.topicByStartPage.has(primaryDisplayPage)
                    ? primaryDisplayPage
                    : null;
                const spreadOpeningTopic =
                  spreadOpeningPage !== null
                    ? topicBreaks.topicByStartPage.get(spreadOpeningPage)
                    : undefined;
                if (!spreadOpeningTopic || spreadOpeningPage === null) return null;
                return (
                  <ReaderTopicDivider
                    topic={spreadOpeningTopic}
                    paperMode={paperMode}
                    variant="margin"
                    pageNumber={spreadOpeningPage}
                  />
                );
              })()}
              <div
                ref={pageFlipContainerRef}
                className={
                  spreadPair.isSpreadActive && spreadPair.rightPage !== null
                    ? 'mx-auto flex items-start justify-center gap-3 w-fit'
                    : 'w-fit mx-auto'
                }
              >
            <div
              ref={pageContainerRef}
              data-testid="pdf-page-surface"
              data-auto-crop={autoCropMargins ? 'on' : 'off'}
              data-column-snap={columnSnap}
              data-prerender-cache-hit={lastRenderCacheHit ? 'true' : 'false'}
              data-prerender-cached-pages={cachedPagesList.join(',')}
              data-native-custom-selection={nativeAndroid ? 'true' : 'false'}
              onMouseUp={nativeAndroid ? undefined : handleTextSelectionCheck}
              onTouchEnd={nativeAndroid ? undefined : handleTextSelectionCheck}
              onContextMenu={(e) => {
                if (nativeAndroid || selectionOverlayRef.current?.isActive()) {
                  e.preventDefault();
                }
              }}
              onPointerDown={handlePageSurfacePointerDown}
              onPointerMove={handlePageSurfacePointerMove}
              onPointerUp={handlePageSurfacePointerUp}
              onPointerCancel={handlePageSurfacePointerUp}
              className={`relative isolate ${
                spreadPair.isSpreadActive && spreadPair.rightPage !== null ? 'shrink-0' : 'mx-auto'
              } rounded-sm ${nativeAndroid ? 'select-none' : 'select-text'} ${
                isSelectionDragging || isActiveAnnotationStroke ? 'touch-none' : ''
              } ${
                isEinkDark
                  ? 'box-content bg-black border border-white'
                  : isEinkLight
                  ? 'box-content bg-white border border-black'
                  : nightPaper
                  ? 'bg-[#1C1F22] shadow-md'
                  : 'bg-white shadow-md'
              }`}
              style={
                displayPageViewport
                  ? {
                      width: `${displayPageViewport.width}px`,
                      height: `${displayPageViewport.height}px`,
                    }
                  : { minHeight: '72dvh', width: 'min(92vw, 680px)' }
              }
            >
            <canvas
              ref={canvasRef}
              className={`block w-full h-full ${
                isEinkDark
                  ? 'vade-pdf-eink-dark-paper'
                  : isEinkLight
                  ? 'vade-pdf-eink-paper'
                  : nightPaper
                  ? 'vade-pdf-night-paper'
                  : ''
              }`}
            />

            {/* Selectable transparent PDF text layer (disabled DOM user-select on native Android in favor of custom word-snap handles) */}
            <div
              ref={textLayerRef}
              className={`vade-pdf-text-layer ${
                nativeAndroid ? 'vade-pdf-text-layer--native-custom' : ''
              } ${tool !== 'read' ? 'pointer-events-none' : ''}`}
            />

            {/* Bionic Reading Overlay (Darkened Stems + Softened Endings) on Horizontal Flip Primary Page */}
            {displayPageViewport &&
              bionicReading.enabled &&
              primaryPageWords.length > 0 && (
                <ReaderPdfBionicOverlay
                  pageViewport={displayPageViewport}
                  pdfCanvasRef={canvasRef}
                  words={primaryPageWords}
                  bionicConfig={bionicReading}
                  paperMode={paperMode}
                  bitmapRevision={bitmapVersion}
                  pacerEnabled={wordPacer.enabled}
                  pacerCursorStore={pacerCursorStore}
                  pageNumber={primaryDisplayPage}
                  pacerChunkSize={effectiveWordPacerChunkSize}
                />
              )}

            {/* Non-occluding mid-page passage / internal link / section start bookmark */}
            {headingMarkerFrac !== null && !markerDismissed && displayPageViewport && (() => {
              const isLinkLanding =
                activeLinkLanding !== null && activeLinkLanding.pageNumber === pageNumber;
              const isTargetedPassage =
                isLinkLanding ||
                (pageNumber === initialPage && typeof targetYFraction === 'number');
              const cueLabel = isLinkLanding
                ? activeLinkLanding.label
                : isTargetedPassage && targetPassageLabel
                ? targetPassageLabel
                : 'Section start';
              return (
                <div
                  data-testid="pdf-passage-marker"
                  className="pointer-events-none absolute left-0 right-0 z-10 border-t border-dashed border-[#1E4D45]/40 dark:border-[#66BFAF]/45 eink:border-black eink-dark:border-white"
                  style={{ top: `${headingMarkerFrac * displayPageViewport.height}px` }}
                >
                  {isTargetedPassage && (
                    <div
                      aria-hidden="true"
                      className="w-full h-20 bg-[#1E4D45]/[0.05] dark:bg-[#4DA897]/[0.08] eink:bg-transparent eink-dark:bg-transparent"
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-0.5 w-[3px] h-6 rounded-r-full bg-[#1E4D45] dark:bg-[#4DA897] eink:bg-black eink-dark:bg-white"
                  />
                  <button
                    type="button"
                    onClick={() => setMarkerDismissed(true)}
                    aria-label={`Dismiss ${cueLabel} indicator`}
                    className="pointer-events-auto absolute right-1.5 bottom-full mb-1 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/95 dark:bg-[#0E1318]/95 eink:bg-white eink-dark:bg-black border border-[#1E4D45]/30 dark:border-[#4DA897]/40 eink:border-black eink-dark:border-white text-[10px] font-medium tracking-wide text-[#1E4D45] dark:text-[#7CD0BF] eink:text-black eink-dark:text-white shadow-xs whitespace-nowrap"
                  >
                    <span>{cueLabel}</span>
                    <X className="w-2.5 h-2.5 opacity-75" aria-hidden="true" />
                  </button>
                </div>
              );
            })()}

            {/* Isolated Memoized SVG Highlights, Search Matches, Underlines, Pen Ink, Note Dots & PDF Links */}
            {displayPageViewport && (
              <ReaderAnnotationLayer
                pageViewport={displayPageViewport}
                annotations={visiblePageAnnots}
                searchMatches={pageDocSearchMatches}
                activeSearchMatchId={activeDocSearchMatch?.id ?? null}
                pageLinks={pageLinks}
                liveInkStroke={liveInkStroke}
                highlightColor={highlightColor}
                penStrokeWidth={penStrokeWidth}
                tool={tool}
                isEinkReader={isEinkReader}
                isDarkEink={isEinkDark}
                nightPaper={nightPaper}
                onSelectAnnotation={handleToggleSelectAnnotationById}
                onActivatePdfLink={handleActivatePdfLink}
              />
            )}

            {/* Word-by-Word Glow Pacer Overlay on Horizontal Page Flip Primary Page */}
            {displayPageViewport &&
              wordPacer.enabled &&
              primaryPageWords.length > 0 && (
                <ReaderPdfWordGlowOverlay
                  pageViewport={displayPageViewport}
                  words={primaryPageWords}
                  pacerCursorStore={pacerCursorStore}
                  pageNumber={primaryDisplayPage}
                  enabled={wordPacer.enabled}
                  chunkSize={effectiveWordPacerChunkSize}
                  paperMode={paperMode}
                />
              )}

            {/* 60fps Imperative Direct-DOM Selection Handles + 1-Swipe Highlight/Underline + 1.65x Canvas Loupe */}
            {displayPageViewport && (
              <ReaderSelectionOverlay
                ref={selectionOverlayRef}
                pageViewport={displayPageViewport}
                pageContainerRef={pageContainerRef}
                pdfCanvasRef={canvasRef}
                getSpatialIndex={getPageSpatialIndex}
                highlightColor={highlightColor}
                isEinkReader={isEinkReader}
                isDarkEink={isEinkDark}
                nightPaper={nightPaper}
                onSelectionCommit={(draft) =>
                  setSelectionDraft(draft ? { ...draft, pageNumber: primaryDisplayPage } : null)
                }
                onSwipeAnnotationCommit={handleSwipeAnnotationCommit}
                onDraggingChange={handleSelectionDraggingChange}
              />
            )}

            {/* Drag / Ink capture overlay for Highlight, Underline, Free Pen, or Diagram Snip */}
            {tool !== 'read' && (
              <div
                ref={dragOverlayRef}
                data-testid="pdf-drag-overlay"
                onPointerDown={handleOverlayPointerDown}
                onPointerMove={handleOverlayPointerMove}
                onPointerUp={handleOverlayPointerUp}
                onPointerCancel={handleOverlayPointerUp}
                className={`absolute inset-0 z-20 cursor-crosshair ${
                  palmRejection && !isActiveAnnotationStroke ? 'touch-pan-x touch-pan-y' : 'touch-none'
                }`}
              >
                {dragBox && (
                  <div
                    className={`absolute border-2 ${
                      tool === 'snip'
                        ? 'border-[#1E4D45] bg-[#1E4D45]/12'
                        : tool === 'underline'
                        ? 'border-b-2 border-t-0 border-x-0 border-[#0F766E] bg-transparent'
                        : 'border-amber-600 bg-amber-400/20'
                    }`}
                    style={{
                      left: `${Math.min(dragBox.x1, dragBox.x2)}px`,
                      top: `${Math.min(dragBox.y1, dragBox.y2)}px`,
                      width: `${Math.abs(dragBox.x2 - dragBox.x1)}px`,
                      height: `${Math.abs(dragBox.y2 - dragBox.y1)}px`,
                    }}
                  />
                )}
              </div>
            )}
          </div>

          {/* Optional Companion Right-Hand Page in 2-Page Landscape Spread Mode */}
          {pdfDoc && spreadPair.isSpreadActive && spreadPair.rightPage !== null && (
            <ReaderSpreadSecondaryPage
              pdfDoc={pdfDoc}
              bookId={book.id}
              bookTitle={book.title}
              topicTitle={
                findTopicForPage(book.topics, spreadPair.rightPage, activeTopicId)?.title
              }
              pageNumber={spreadPair.rightPage}
              targetWidth={Math.max(260, Math.min(Math.floor((containerWidth - 40) / 2), 680))}
              zoom={zoom}
              annotations={annotations}
              searchMatches={secondaryDocSearchMatches}
              activeSearchMatchId={activeDocSearchMatch?.id ?? null}
              highlightColor={highlightColor}
              penStrokeWidth={penStrokeWidth}
              tool={tool}
              activeSelectionPage={selectionDraft?.pageNumber ?? null}
              selectionClearNonce={selectionClearNonce}
              isEinkReader={isEinkReader}
              isDarkEink={isEinkDark}
              nightPaper={nightPaper}
              bionicReading={bionicReading}
              pacerEnabled={wordPacer.enabled}
              pacerChunkSize={effectiveWordPacerChunkSize}
              pacerCursorStore={pacerCursorStore}
              onSelectAnnotation={handleToggleSelectAnnotationById}
              onActivatePdfLink={handleActivatePdfLink}
              onFocusPage={handleFocusSpreadPage}
              onEmbeddedAnnotsChange={setSecondaryEmbeddedAnnots}
              onPacerPageWordsChange={handlePacerPageWordsChange}
              onPacerSelectWord={handlePacerSelectWord}
              onSelectionCommit={handleExternalPageSelectionCommit}
              onSwipeAnnotationCommit={handleSwipeAnnotationCommit}
              onSelectionDraggingChange={handleSelectionDraggingChange}
            />
          )}
            </div>
            </>
          )}
        </div>
        )}

        {/* Subtle live feedback pills during pinch zoom or horizontal page swipe */}
        <div
          ref={pinchBadgeRef}
          aria-live="polite"
          style={{
            opacity: 0,
            ...(effectiveChromeVisible && measuredTopBarHeight !== null
              ? { top: `${measuredTopBarHeight + 8}px` }
              : {}),
          }}
          className={`pointer-events-none fixed left-1/2 -translate-x-1/2 ${
            effectiveChromeVisible && measuredTopBarHeight !== null
              ? ''
              : 'top-[calc(16px+max(0px,env(safe-area-inset-top,0px),var(--safe-area-inset-top,0px)))]'
          } z-40 px-3 py-1 rounded-full bg-[#14191F]/90 text-white font-mono-num text-xs font-medium shadow-md transition-opacity duration-100`}
        />

        {swipeHint && (
          <div
            aria-live="polite"
            data-testid="swipe-page-hint"
            className={`pointer-events-none fixed top-1/2 -translate-y-1/2 z-40 inline-flex items-center gap-1 px-3 py-2 rounded-2xl bg-[#14191F]/92 text-white border border-[#4DA897]/45 text-xs font-mono-num font-medium shadow-xl backdrop-blur-md ${
              swipeHint.direction === 'prev' ? 'left-3' : 'right-3'
            }`}
          >
            {swipeHint.direction === 'prev' && <ChevronLeft className="w-4 h-4 text-[#7CD0BF]" />}
            <span>p. {swipeHint.targetPage}</span>
            {swipeHint.direction === 'next' && <ChevronRight className="w-4 h-4 text-[#7CD0BF]" />}
          </div>
        )}

        {/* Viewport-Anchored Reading Ruler / Focus Mask (PDF Scroll, Page Flip & Text Reflow) */}
        {!loadError && pdfDoc && (
          <ReaderFocusRuler
            config={readingRuler}
            paperMode={paperMode}
            readerHandedness={readerHandedness}
            reflowMode={reflowMode}
            zoom={zoom}
            reflowMetrics={reflowTypography}
            topInset={effectiveChromeVisible ? resolvedTopBarHeight + 4 : 12}
            bottomInset={
              wordPacer.enabled
                ? effectiveChromeVisible
                  ? 132
                  : 80
                : effectiveChromeVisible
                ? 64
                : 12
            }
            onChangeConfig={updateReadingRuler}
          />
        )}
      </div>

      {/* Context-Anchored Floating Text Selection Bar with Inline Clinical Note Composer */}
      {selectionDraft && (
        <ReaderSelectionActionBar
          selectedText={selectionDraft.text}
          anchorRect={selectionDraft.anchorRect}
          highlightColor={highlightColor}
          isSelectionDragging={isSelectionDragging}
          chromeVisible={effectiveChromeVisible}
          wordPacerEnabled={wordPacer.enabled}
          onSelectColor={setHighlightColor}
          onHighlight={(noteText) =>
            commitTextSelectionAnnotation('highlight', false, undefined, noteText)
          }
          onUnderline={(noteText) =>
            commitTextSelectionAnnotation('underline', false, undefined, noteText)
          }
          onCreateCard={() => commitTextSelectionAnnotation('highlight', true)}
          onCompare={() => {
            const text = selectionDraft.text;
            clearTextSelection();
            openCrossLookup(text);
          }}
          isSpeaking={isSpeakingSelection}
          onListen={() => {
            if (selectionDraft.text) {
              handleListenSelection(selectionDraft.text, selectionDraft.pageNumber ?? pageNumber);
            }
          }}
          onAddSpeechRule={() => {
            const term = selectionDraft.text;
            stopSelectionSpeech();
            clearTextSelection();
            handleOpenSpeechRuleComposer(term);
          }}
          onCopy={() => {
            const textToCopy = selectionDraft.text;
            clearTextSelection();
            if (textToCopy) {
              void copyTextWithFallback(textToCopy).then((copied) => {
                flashNotice(
                  copied ? 'Copied selected passage' : 'Could not copy to clipboard'
                );
              });
            }
          }}
          onDismiss={() => {
            stopSelectionSpeech();
            clearTextSelection();
          }}
        />
      )}

      {/* Tap-to-Edit / Recolor Annotation Inspector (Highlight, Underline, Ink, Clinical Note) */}
      {(() => {
        if (!activeAnnotNoteId) return null;
        const selectedAnn =
          visiblePageAnnots.find((a) => a.id === activeAnnotNoteId) ??
          secondaryEmbeddedAnnots.find((a) => a.id === activeAnnotNoteId) ??
          annotations.find((a) => a.id === activeAnnotNoteId) ??
          (reflowSelectedAnnot?.id === activeAnnotNoteId ? reflowSelectedAnnot : null);
        if (!selectedAnn) return null;
        return (
          <ReaderAnnotationInspector
            annotation={selectedAnn}
            resolvedText={selectedAnn.kind === 'ink' ? '' : resolveAnnotationText(selectedAnn)}
            autoEditNote={autoEditAnnotNote}
            chromeVisible={effectiveChromeVisible}
            wordPacerEnabled={wordPacer.enabled}
            onClose={() => {
              setActiveAnnotNoteId(null);
              setAutoEditAnnotNote(false);
              setReflowSelectedAnnot(null);
            }}
            onUpdateAnnotation={(updated) => {
              onUpdateAnnotation(updated);
              setAnnotHistory((prev) =>
                pushAnnotationAction(prev, {
                  type: 'update',
                  before: selectedAnn,
                  after: updated,
                })
              );
              setAutoEditAnnotNote(false);
              if (reflowSelectedAnnot?.id === updated.id) {
                setReflowSelectedAnnot(updated);
              }
              flashNotice(
                updated.color !== selectedAnn.color
                  ? `Recolored ${updated.kind === 'underline' ? 'underline' : 'highlight'} to ${HIGHLIGHT_STYLES[updated.color].label}`
                  : 'Saved clinical note on annotation',
                { canUndo: true }
              );
            }}
            onDeleteAnnotation={(id) => {
              onDeleteAnnotation(id);
              setAnnotHistory((prev) =>
                pushAnnotationAction(prev, { type: 'delete', ann: selectedAnn })
              );
              if (reflowSelectedAnnot?.id === id) {
                setReflowSelectedAnnot(null);
              }
              flashNotice('Removed annotation', { canUndo: true });
            }}
            onCreateFlashcard={openCardModalFromHighlight}
          />
        );
      })()}

      {/* Quick Bookmarks & Pinned Protocols Drawer */}
      <ReaderBookmarksDrawer
        open={showBookmarksDrawer}
        bookTitle={book.title}
        currentPage={pageNumber}
        currentTopicTitle={currentTopic?.title}
        bookmarks={bookBookmarks}
        onClose={() => setShowBookmarksDrawer(false)}
        onSaveBookmark={handleSaveBookmark}
        onDeleteBookmark={handleDeleteBookmark}
        onJumpToPage={(pg) => {
          setPageNumber(pg);
          keepChromeAwake();
        }}
      />

      {/* In-Reader Cross-Textbook Lookup Drawer */}
      <ReaderCrossLookupDrawer
        open={showCrossLookupDrawer}
        initialQuery={crossLookupInitialQuery}
        activeBook={book}
        activeTopic={currentTopic ?? null}
        allBooks={allBooks && allBooks.length > 0 ? allBooks : [book]}
        annotations={allAnnotations ?? annotations}
        cards={allCards ?? topicCards}
        indexedPagesByBook={indexedPagesByBook}
        onClose={() => setShowCrossLookupDrawer(false)}
        onOpenIndexSettings={onOpenIndexSettings}
        onJumpToLocation={(targetBookId, targetPage, targetTopicId) => {
          if (targetBookId === book.id) {
            setJumpHistory((prev) =>
              pushJumpHistory(prev, {
                pageNumber,
                scrollTop: 0,
                scrollLeft: 0,
                fromLabel: `p. ${pageNumber}`,
              })
            );
            setPageNumber(targetPage);
            keepChromeAwake();
            return;
          }
          onCrossBookJump?.(
            { bookId: targetBookId, pageNumber: targetPage, topicId: targetTopicId },
            {
              bookId: book.id,
              bookTitle: book.title,
              pageNumber,
              topicId: currentTopic?.id ?? activeTopicId,
              reflowMode,
            }
          );
        }}
      />

      {/* Grouped 3-Section Reader Tools Sheet (Reading & Layout, Paper & Display, Study & Capture) */}
      <ReaderToolsSheet
        open={showOverflowMenu}
        sheetRef={overflowMenuRef}
        readerHandedness={readerHandedness}
        scrollMode={scrollMode}
        reflowMode={reflowMode}
        zoom={zoom}
        autoCropMargins={autoCropMargins}
        columnSnap={columnSnap}
        canSpread={canSpread}
        twoPageSpread={twoPageSpread}
        isVisualLandscape={isVisualLandscape}
        orientationMode={orientationMode}
        immersiveMode={immersiveMode}
        readingRuler={readingRuler}
        bionicReading={bionicReading}
        wordPacer={wordPacer}
        paperMode={paperMode}
        isEinkReader={isEinkReader}
        einkTapZones={einkTapZones}
        tool={tool}
        highlightColor={highlightColor}
        palmRejection={palmRejection}
        onClose={() => setShowOverflowMenu(false)}
        onSelectReadingMode={handleSelectReadingMode}
        onZoomOut={() => {
          keepChromeAwake();
          applyZoomKeepingFocalPoint(stepPdfZoom(zoomRef.current, 'out'));
        }}
        onZoomReset={() => {
          keepChromeAwake();
          applyZoomKeepingFocalPoint(1.0);
        }}
        onZoomIn={() => {
          keepChromeAwake();
          applyZoomKeepingFocalPoint(stepPdfZoom(zoomRef.current, 'in'));
        }}
        onToggleAutoCrop={() => {
          handleToggleAutoCrop();
          setShowOverflowMenu(false);
          keepChromeAwake();
        }}
        onCycleColumnSnap={() => {
          const nextTap =
            columnSnap === 'full' ? 0.25 : columnSnap === 'left' ? 0.75 : 0.75;
          handleColumnSnap(nextTap);
          setShowOverflowMenu(false);
          keepChromeAwake();
        }}
        onToggleTwoPageSpread={handleToggleTwoPageSpread}
        onToggleOrientation={handleToggleOrientation}
        onToggleImmersive={() => {
          setShowOverflowMenu(false);
          setImmersiveMode((prev) => {
            const next = !prev;
            if (next) {
              setTool('read');
              setChromeVisible(false);
              flashNotice('Immersive view active — tap corner button to show bars');
            } else {
              setChromeVisible(true);
              setChromeActivityNonce((n) => n + 1);
              flashNotice('Reader bars restored');
            }
            return next;
          });
        }}
        onToggleReadingRuler={() => {
          updateReadingRuler((prev) => ({ ...prev, enabled: !prev.enabled }));
          keepChromeAwake();
        }}
        onChangeRulerLines={(lines) => {
          updateReadingRuler((prev) => ({ ...prev, lines }));
          keepChromeAwake();
        }}
        onChangeRulerDimLevel={(dimLevel) => {
          updateReadingRuler((prev) => ({ ...prev, dimLevel }));
          keepChromeAwake();
        }}
        onToggleRulerLock={() => {
          updateReadingRuler((prev) => ({ ...prev, locked: !prev.locked }));
          keepChromeAwake();
        }}
        onRecenterRuler={() => {
          updateReadingRuler((prev) => ({
            ...prev,
            centerYRatio: DEFAULT_READING_RULER_CONFIG.centerYRatio,
          }));
          keepChromeAwake();
        }}
        onToggleBionicReading={() => {
          updateBionicReading((prev) => {
            const nextEnabled = !prev.enabled;
            flashNotice(nextEnabled ? 'Bionic Reading ON' : 'Bionic Reading OFF');
            return { ...prev, enabled: nextEnabled };
          });
          keepChromeAwake();
        }}
        onChangeBionicStrength={(strength: BionicStrength) => {
          updateBionicReading((prev) => ({ ...prev, strength }));
          keepChromeAwake();
        }}
        onToggleBionicDimSuffix={() => {
          updateBionicReading((prev) => ({ ...prev, dimSuffix: !prev.dimSuffix }));
          keepChromeAwake();
        }}
        onToggleWordPacer={handleToggleWordPacer}
        onChangePacerWpm={(wpm: number) => {
          updateWordPacer((prev) => ({ ...prev, wpm: clampPacerWpm(wpm) }));
          keepChromeAwake();
        }}
        onChangePacerChunkSize={(chunkSize: PacerChunkSize) => {
          updateWordPacer((prev) => ({ ...prev, chunkSize }));
          keepChromeAwake();
        }}
        onTogglePacerPunctuationPauses={() => {
          updateWordPacer((prev) => ({
            ...prev,
            punctuationPauses: !prev.punctuationPauses,
          }));
          keepChromeAwake();
        }}
        onSelectPaperMode={(mode) => {
          handleSelectPaperMode(mode);
          setShowOverflowMenu(false);
          keepChromeAwake();
        }}
        onToggleEinkTapZones={() => {
          setEinkTapZones((v) => !v);
          setShowOverflowMenu(false);
          keepChromeAwake();
        }}
        onTriggerEinkRefresh={() => {
          setShowOverflowMenu(false);
          triggerEinkFullRefresh();
        }}
        onSelectTool={(nextTool) => {
          setShowOverflowMenu(false);
          if (nextTool !== 'read') {
            if (twoPageSpread) setTwoPageSpread(false);
            if (reflowMode && nextTool !== 'highlight' && nextTool !== 'underline') {
              setReflowMode(false);
            }
            if (scrollMode === 'vertical' && (nextTool === 'pen' || nextTool === 'snip')) {
              setScrollMode('horizontal');
            }
          }
          setTool(nextTool);
        }}
        onSelectColor={(col) => {
          setHighlightColor(col);
          if (tool === 'pen' && penSubTool === 'erase') setPenSubTool('draw');
        }}
        onTogglePalmRejection={() => {
          setPalmRejection((v) => {
            const next = !v;
            flashNotice(
              next
                ? 'Palm Rejection ON — Stylus writes, finger scrolls'
                : 'Palm Rejection OFF — Touch & stylus can draw'
            );
            return next;
          });
          setShowOverflowMenu(false);
          keepChromeAwake();
        }}
        onOpenNewCardModal={() => {
          setShowOverflowMenu(false);
          setCardFront('');
          setCardBack('');
          clearSnipDraft();
          setCardError('');
          setShowCardModal(true);
        }}
        onOpenCompleteSheet={() => {
          setShowOverflowMenu(false);
          setCompleteError('');
          setShowCompleteSheet(true);
        }}
        onOpenGlobalSearch={() => {
          setShowOverflowMenu(false);
          onOpenGlobalSearch();
        }}
      />

      {/* Slim Auto-Hiding Bottom Action Bar */}
      <ReaderBottomDock
        visible={effectiveChromeVisible}
        tool={tool}
        readerHandedness={readerHandedness}
        bookmarkCount={bookBookmarks.length}
        isCurrentPageBookmarked={isCurrentPageBookmarked}
        readingRulerEnabled={readingRuler.enabled}
        hasCurrentTopic={Boolean(currentTopic && !currentTopic.excluded)}
        isCurrentTopicCompleted={currentTopic?.status === 'completed'}
        showToolsSheet={showOverflowMenu}
        toolsTriggerRef={overflowTriggerRef}
        isEinkReader={isEinkReader}
        isDarkEink={isEinkDark}
        totalPages={totalPages}
        spreadPair={spreadPair}
        onQuickToggleAnnotate={() => {
          setShowOverflowMenu(false);
          if (tool === 'highlight' || tool === 'underline' || tool === 'snip') {
            setTool('read');
          } else {
            if (twoPageSpread) setTwoPageSpread(false);
            setTool('highlight');
          }
          keepChromeAwake();
        }}
        onQuickTogglePen={() => {
          setShowOverflowMenu(false);
          if (tool === 'pen') {
            setTool('read');
          } else {
            if (twoPageSpread) setTwoPageSpread(false);
            if (reflowMode) setReflowMode(false);
            if (scrollMode === 'vertical') setScrollMode('horizontal');
            setTool('pen');
          }
          keepChromeAwake();
        }}
        onToggleReadingRuler={() => {
          setShowOverflowMenu(false);
          updateReadingRuler((prev) => ({ ...prev, enabled: !prev.enabled }));
          keepChromeAwake();
        }}
        onToggleCompleteCurrentTopic={() => {
          setShowOverflowMenu(false);
          if (!currentTopic || currentTopic.excluded) {
            flashNotice('No study topic mapped to this page');
            return;
          }
          handleQuickToggleTopicComplete(currentTopic);
          keepChromeAwake();
        }}
        onOpenCrossLookup={() => openCrossLookup('')}
        onToggleBookmarks={() => {
          setShowOverflowMenu(false);
          setShowBookmarksDrawer((open) => !open);
        }}
        onToggleToolsSheet={() => {
          keepChromeAwake();
          setShowOverflowMenu((open) => !open);
        }}
      />

      {/* Scanned PDF Page Notice with One-Tap Skip when Bionic Reading is Active (without Word Glow Dock) */}
      {!loadError &&
        pdfDoc &&
        bionicHasScannedNoWords &&
        !showOverflowMenu &&
        !selectionDraft &&
        !activeAnnotNoteId &&
        !reflowSelectionActive && (
          <div
            role="status"
            data-testid="bionic-no-text-banner"
            onClick={(e) => e.stopPropagation()}
            className={`fixed left-1/2 -translate-x-1/2 z-40 max-w-[calc(100vw-24px)] ${
              effectiveChromeVisible
                ? 'bottom-[calc(64px+max(0.45rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px)))]'
                : 'bottom-[max(0.65rem,env(safe-area-inset-bottom,0px),var(--safe-area-inset-bottom,0px))]'
            }`}
          >
            <div
              className={`inline-flex flex-wrap items-center justify-center gap-2 px-3 py-1.5 rounded-xl text-xs font-medium ${
                isEinkDark
                  ? 'bg-black text-white border-[1.5px] border-white'
                  : isEinkLight
                  ? 'bg-white text-black border-[1.5px] border-black'
                  : nightPaper
                  ? 'bg-[#14191F]/95 text-slate-100 border border-[#2B3540] shadow-xl backdrop-blur-md'
                  : 'bg-white/95 text-slate-900 border border-slate-200 shadow-xl backdrop-blur-md'
              }`}
            >
              <span className="min-w-0 truncate">
                No selectable text on page {pageNumber}
              </span>
              {pageNumber < totalPages && (
                <button
                  type="button"
                  onClick={() => {
                    void handleSkipToNextReadablePage();
                  }}
                  className={`min-h-[40px] sm:min-h-[36px] px-3 rounded-lg inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap ${
                    isEinkDark
                      ? 'bg-white text-black border border-white'
                      : isEinkLight
                      ? 'bg-black text-white border border-black'
                      : nightPaper
                      ? 'bg-[#4DA897] text-[#0B0E11] hover:bg-[#5DBBA9]'
                      : 'bg-[#1E4D45] text-white hover:bg-[#173D37]'
                  }`}
                >
                  <SkipForward className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Skip to Text</span>
                </button>
              )}
            </div>
          </div>
        )}

      {/* Thumb-Zone Floating Word Glow Pacer & Smart Medical Voice Dock */}
      {!loadError && pdfDoc && (
        <ReaderWordPacerDock
          config={wordPacer}
          paperMode={paperMode}
          isPlaying={pacerIsPlaying}
          chromeVisible={effectiveChromeVisible}
          activePage={pacerActivePage}
          totalPages={totalPages}
          activePageWordCount={pacerActivePageWords?.length ?? 0}
          hasScannedNoWords={pacerHasScannedNoWords}
          dockMode={effectiveSpeechPrefs.dockMode}
          speechPrefs={effectiveSpeechPrefs}
          speechStatus={speechStatus}
          speechActiveSource={speechActiveSource}
          onChangeDockMode={handleChangeDockMode}
          onToggleSpeechPlay={handleToggleSpeechPlay}
          onSpeechStepPrev={() => handleSpeechStepSentence(-1)}
          onSpeechStepNext={() => handleSpeechStepSentence(1)}
          onStepSpeechRate={() =>
            updateSpeechPrefs((prev) => ({ ...prev, rate: stepSpeechRate(prev.rate) }))
          }
          onOpenRuleComposer={() => handleOpenSpeechRuleComposer(selectionDraft?.text)}
          onTogglePlay={handleTogglePacerPlay}
          onStepPrev={() => stepPacer(-1)}
          onStepNext={() => stepPacer(1)}
          onAdjustWpm={(delta) =>
            updateWordPacer((prev) => ({ ...prev, wpm: clampPacerWpm(prev.wpm + delta) }))
          }
          onCycleChunkSize={() =>
            updateWordPacer((prev) => ({
              ...prev,
              chunkSize: prev.chunkSize === 1 ? 2 : prev.chunkSize === 2 ? 3 : 1,
            }))
          }
          onSkipToNextReadablePage={() => {
            void handleSkipToNextReadablePage();
          }}
          onClose={handleCloseWordPacer}
        />
      )}
      </div>

      {/* Create Card / Snipped Diagram Pearl: Modal on Phones, Docked Right Split-Pane on Tablets */}
      <ReaderCardComposerModal
        open={showCardModal}
        bookTitle={book.title}
        currentTopicTitle={currentTopic?.title}
        pageNumber={pageNumber}
        snipDraft={snipDraft}
        occlusionMasks={occlusionMasks}
        onChangeOcclusionMasks={setOcclusionMasks}
        occlusionCardMode={occlusionCardMode}
        onChangeOcclusionCardMode={setOcclusionCardMode}
        cardFront={cardFront}
        onChangeCardFront={setCardFront}
        cardBack={cardBack}
        onChangeCardBack={setCardBack}
        cardError={cardError}
        onClearCardError={() => setCardError('')}
        cardSaving={cardSaving}
        onClose={() => {
          setShowCardModal(false);
          clearSnipDraft();
        }}
        onSubmit={handleSaveCard}
      />

      {/* Gentle Active-Recall Topic Completion Sheet */}
      <ReaderCompleteSectionModal
        open={showCompleteSheet}
        currentTopic={currentTopic}
        topicCardsCount={topicCards.length}
        quickPearlFront={quickPearlFront}
        onChangeQuickPearlFront={setQuickPearlFront}
        quickPearlBack={quickPearlBack}
        onChangeQuickPearlBack={setQuickPearlBack}
        selectedConfidence={selectedConfidence}
        onSelectConfidence={setSelectedConfidence}
        completeError={completeError}
        onClearCompleteError={() => setCompleteError('')}
        onClose={() => setShowCompleteSheet(false)}
        onConfirm={handleConfirmComplete}
      />

      {/* Save Annotated PDF / XFDF Sheet */}
      <ReaderSavePdfModal
        open={showSaveSheet}
        book={book}
        unsavedAnnotCount={unsavedVadeAnnots.length}
        saveBusy={saveBusy}
        onClose={() => setShowSaveSheet(false)}
        onEmbedAndExportPdf={() => void handleEmbedAndExportPdf()}
        onExportXfdf={() => void handleExportXfdf()}
      />

      {/* Quick In-Reader Pronunciation Rule Composer */}
      <ReaderSpeechRuleModal
        open={showSpeechRuleModal}
        initialPattern={speechRuleInitialTerm}
        speechPrefs={effectiveSpeechPrefs}
        onSaveRule={handleSaveSpeechRule}
        onDeleteRule={handleDeleteSpeechRule}
        onClose={() => setShowSpeechRuleModal(false)}
      />
    </div>
  );
};
