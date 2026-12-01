import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  BookText,
  Compass,
  Layers,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  WifiOff,
  X,
} from 'lucide-react';
import type { ActiveTab, ConfidenceLevel, JobAlertItem } from './types/vade';
import { getAppIconSrc } from './lib/displayTheme';
import type { RelinkCandidateFile } from './lib/batchRelink';
import { isNativeAndroid } from './lib/nativeSafBridge';
import { useBackHandler } from './lib/backNavigation';
import {
  buildMergedDynamicConcepts,
  loadUserConceptAliases,
  saveUserConceptAliases,
  type UserConceptAliasEntry,
} from './lib/customConcepts';
import { setDynamicClinicalConcepts } from './lib/clinicalOntology';
import { resolveBookArchetype } from './lib/bookArchetypeEngine';
import { intelligenceEngine } from './lib/intelligenceClient';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useStudyWorkspace } from './hooks/useStudyWorkspace';
import { useIndexingController } from './hooks/useIndexingController';
import { useRelinkAndRestore } from './hooks/useRelinkAndRestore';
import { TodayView } from './components/TodayView';
import { LibraryView } from './components/LibraryView';
import { NotebookView } from './components/NotebookView';
import { ReviewView } from './components/ReviewView';
import { PdfReaderView } from './components/PdfReaderView';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { BackupRestoreModal } from './components/BackupRestoreModal';
import { BookMetadataModal } from './components/BookMetadataModal';
import { DeleteBookModal } from './components/DeleteBookModal';
import { JobAlertModal } from './components/JobAlertModal';
import { WorkspacePreferencesDrawer } from './components/WorkspacePreferencesDrawer';
import { ConceptDossierModal, type SmartCardSeed } from './components/ConceptDossierModal';
import { SmartClozeComposerModal } from './components/SmartClozeComposerModal';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('today');
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showPreferencesDrawer, setShowPreferencesDrawer] = useState(false);
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [backupModalInitialTab, setBackupModalInitialTab] = useState<'sync' | 'health'>('sync');
  const [jobAlert, setJobAlert] = useState<JobAlertItem | null>(null);
  const [libraryStatusMessage, setLibraryStatusMessage] = useState<string | null>(null);
  const [dossierQuery, setDossierQuery] = useState<string | null>(null);
  const [smartClozeSeed, setSmartClozeSeed] = useState<SmartCardSeed | null>(null);
  const [userConceptAliases, setUserConceptAliases] = useState<UserConceptAliasEntry[]>(() =>
    loadUserConceptAliases()
  );

  const isOnline = useOnlineStatus();
  const workspace = useStudyWorkspace();

  const mergedDynamicConcepts = useMemo(
    () => buildMergedDynamicConcepts(workspace.books, userConceptAliases),
    [workspace.books, userConceptAliases]
  );

  useEffect(() => {
    setDynamicClinicalConcepts(mergedDynamicConcepts);
    void intelligenceEngine.syncDynamicConcepts(mergedDynamicConcepts).catch(() => {});
  }, [mergedDynamicConcepts]);

  const handleChangeUserConceptAliases = useCallback((next: UserConceptAliasEntry[]) => {
    setUserConceptAliases(next);
    saveUserConceptAliases(next);
  }, []);

  const resolvedSmartClozeSeed = useMemo<SmartCardSeed | null>(() => {
    if (!smartClozeSeed) return null;
    if (smartClozeSeed.bookArchetype && smartClozeSeed.contextBreadcrumb) {
      return smartClozeSeed;
    }
    const matchedBook = workspace.books.find((b) => b.id === smartClozeSeed.bookId);
    if (!matchedBook) return smartClozeSeed;
    const matchedTopic =
      matchedBook.topics.find((t) => t.id === smartClozeSeed.topicId) ??
      matchedBook.topics.find(
        (t) =>
          smartClozeSeed.pageNumber >= t.startPage &&
          smartClozeSeed.pageNumber <= t.endPage &&
          !t.excluded
      );
    return {
      ...smartClozeSeed,
      bookArchetype: smartClozeSeed.bookArchetype ?? resolveBookArchetype(matchedBook),
      contextBreadcrumb: smartClozeSeed.contextBreadcrumb ?? matchedTopic?.contextBreadcrumb,
    };
  }, [smartClozeSeed, workspace.books]);

  const indexing = useIndexingController({
    loading: workspace.loading,
    books: workspace.books,
    booksRef: workspace.booksRef,
    indexedCountsByBook: workspace.indexedCountsByBook,
    getBookPdfSource: workspace.getBookPdfSource,
    refreshStorageDiagnostics: workspace.refreshStorageDiagnostics,
    setLibraryStatusMessage,
    setJobAlert,
  });

  const relink = useRelinkAndRestore({
    loading: workspace.loading,
    isOnline,
    books: workspace.books,
    setBooks: workspace.setBooks,
    booksRef: workspace.booksRef,
    allAnnotations: workspace.allAnnotations,
    setAllAnnotations: workspace.setAllAnnotations,
    cards: workspace.cards,
    setCards: workspace.setCards,
    logs: workspace.logs,
    setLogs: workspace.setLogs,
    readerState: workspace.readerState,
    setReaderState: workspace.setReaderState,
    setReaderAnnotations: workspace.setReaderAnnotations,
    setActiveTab,
    setPreferredBookId: workspace.setPreferredBookId,
    setPinnedTopicOverride: workspace.setPinnedTopicOverride,
    setSkippedTopicIds: workspace.setSkippedTopicIds,
    setActivePassageIndex: workspace.setActivePassageIndex,
    setActiveSubSectionIndex: workspace.setActiveSubSectionIndex,
    setDrawNonce: workspace.setDrawNonce,
    setStorageInfo: workspace.setStorageInfo,
    missingPdfBookIds: workspace.missingPdfBookIds,
    autoBackupSettings: workspace.autoBackupSettings,
    setAutoBackupSettings: workspace.setAutoBackupSettings,
    getBookPdfSource: workspace.getBookPdfSource,
    refreshStorageDiagnostics: workspace.refreshStorageDiagnostics,
    persistBookMetadataDraft: workspace.persistBookMetadataDraft,
    resetIndexedPagesSnapshot: indexing.resetIndexedPagesSnapshot,
    enqueueAutoIndexBooks: indexing.enqueueAutoIndexBooks,
    setLibraryStatusMessage,
    setJobAlert,
  });

  // Android back gesture on Library/Notebook/Review returns to Today before backgrounding
  useBackHandler(
    () => {
      if (activeTab !== 'today') {
        setActiveTab('today');
        return true;
      }
      return false;
    },
    !workspace.readerState
  );

  // Cmd/Ctrl + K opens Global Search from anywhere in the app
  useEffect(() => {
    const handleGlobalShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowGlobalSearch((open) => !open);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, []);

  const openBackupModal = useCallback((tab: 'sync' | 'health' = 'sync') => {
    setBackupModalInitialTab(tab);
    setShowBackupModal(true);
  }, []);

  const handleCompleteTopic = useCallback(
    (bookId: string, topicId: string, confidence: ConfidenceLevel, cardsCaptured: number) => {
      const completedAt = workspace.completeTopicCore(bookId, topicId, confidence, cardsCaptured);
      relink.maybeRunSessionCompleteAutoBackup(completedAt);
    },
    [workspace.completeTopicCore, relink.maybeRunSessionCompleteAutoBackup]
  );

  return (
    <div
      data-display-theme={workspace.displayTheme}
      className="min-h-screen flex flex-col touch-manipulation bg-[#F7F8FA] text-[#14191F] dark:bg-[#0B0E11] dark:text-[#E8EDF2] eink:bg-white eink:text-black eink-dark:bg-black eink-dark:text-white"
    >
      {/* Keyboard Accessibility Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2.5 focus:rounded-xl focus:bg-[#1E4D45] dark:focus:bg-[#4DA897] focus:text-white dark:focus:text-[#0B0E11] focus:text-sm focus:font-semibold focus:shadow-lg"
      >
        Skip to main content
      </a>

      {/* Polite Screen-Reader Status Region for Background Indexing & Library Tasks */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {relink.importingStatus || indexing.indexingProgressLabel || libraryStatusMessage || ''}
      </div>

      {/* Hidden quick-add input for header/library actions */}
      <input
        ref={relink.quickFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            setActiveTab('library');
            void relink.handleImportFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Hidden relink PDF input for single-book missing/moved local PDF recovery */}
      <input
        ref={relink.relinkFileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        data-testid="relink-pdf-file-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void relink.handleRelinkFileSelected(file);
            e.target.value = '';
          }
        }}
      />

      {/* Hidden multi-file / folder input fallback for web Auto-Relink Folder */}
      <input
        ref={relink.batchRelinkFolderInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        className="hidden"
        data-testid="batch-relink-files-input"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          const resolver = relink.batchRelinkResolveRef.current;
          relink.batchRelinkResolveRef.current = null;
          if (resolver) {
            resolver(files);
          } else if (files.length > 0) {
            const candidates: RelinkCandidateFile[] = files
              .filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'))
              .map((f, idx) => ({
                id: `${f.name}_${f.size}_${idx}`,
                fileName: f.name,
                fileSizeBytes: f.size,
                file: f,
              }));
            void relink.runBatchRelinkWithCandidates(candidates);
          }
        }}
      />

      {/* Top Bar — strictly 3 calm zones + safe-area top inset */}
      <header className="sticky top-0 z-30 pt-safe bg-white/95 dark:bg-[#0E1217]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md border-b border-slate-200/80 dark:border-[#1E252D] eink:border-b-[1.5px] eink:border-black eink-dark:border-b-[1.5px] eink-dark:border-white">
        <div className="mx-auto min-h-[56px] md:min-h-[60px] py-1.5 max-w-6xl px-3.5 sm:px-6 lg:px-8 flex items-center justify-between gap-2.5 sm:gap-6">
          {/* Zone 1: Clean Brand Mark & Single-Line Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('today')}
            className="flex items-center gap-2.5 min-h-[44px] text-left min-w-0 group"
          >
            <img
              src={getAppIconSrc(workspace.displayTheme)}
              alt=""
              aria-hidden="true"
              data-testid="app-brand-icon"
              className="w-8 h-8 md:w-9 md:h-9 rounded-xl shrink-0 object-cover shadow-xs ring-1 ring-black/10 dark:ring-white/15 eink:ring-0 eink:border-[1.5px] eink:border-black eink-dark:ring-0 eink-dark:border-[1.5px] eink-dark:border-white eink-monochrome-media"
            />
            <span className="font-display text-lg md:text-xl font-semibold tracking-tight text-[#14191F] dark:text-[#F1F5F9] eink:text-black eink-dark:text-white leading-none">
              Vade
            </span>
          </button>

          {/* Zone 2: Clean single-line text nav links (Desktop) */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium"
          >
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'library', label: 'Library' },
                { id: 'notebook', label: 'Notebook' },
                { id: 'review', label: `Review (${workspace.filteredDueCards.length})` },
              ] as const
            ).map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`min-h-[44px] px-2 py-1 rounded-t-lg border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white text-[#14191F] dark:text-white eink:text-black eink-dark:text-white eink:font-semibold eink-dark:font-semibold'
                      : 'border-transparent text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 hover:text-slate-900 dark:hover:text-slate-100 eink:hover:text-black eink-dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Global Search + Unified Workspace Preferences Drawer Trigger */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowGlobalSearch(true)}
              aria-label="Global search"
              title="Search textbooks, highlights & cards (Ctrl+K)"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] sm:px-3.5 rounded-xl border border-slate-200 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-600 dark:text-slate-300 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 text-xs font-medium transition-colors shrink-0"
            >
              <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
            </button>
            <button
              type="button"
              data-testid="preferences-drawer-trigger"
              onClick={() => setShowPreferencesDrawer(true)}
              aria-label={
                workspace.autoBackupSettings.lastAutoBackupError
                  ? 'Workspace preferences and display settings (auto-backup needs attention)'
                  : workspace.autoBackupDue
                  ? 'Workspace preferences and display settings (backup due)'
                  : 'Workspace preferences and display settings'
              }
              title="Display, comfort size, rotation focus & backups"
              className="relative inline-flex items-center justify-center gap-1.5 min-h-[44px] min-w-[44px] sm:px-3.5 rounded-xl border border-slate-200 dark:border-[#252E38] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1A2129] eink:hover:bg-neutral-100 eink-dark:hover:bg-neutral-900 text-xs font-medium transition-colors shrink-0"
            >
              <SlidersHorizontal
                className="w-4 h-4 shrink-0 text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white"
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Preferences</span>
              {(workspace.autoBackupDue || Boolean(workspace.autoBackupSettings.lastAutoBackupError)) && (
                <span
                  aria-hidden="true"
                  className={`w-2 h-2 rounded-full eink:bg-black eink-dark:bg-white shrink-0 ${
                    workspace.autoBackupSettings.lastAutoBackupError
                      ? 'bg-rose-500 dark:bg-rose-400'
                      : 'bg-amber-500 dark:bg-amber-400'
                  }`}
                />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Non-intrusive offline indicator */}
      {!isOnline && (
        <div className="bg-slate-800 dark:bg-[#1B232C] eink:bg-white eink:text-black eink:border-b eink:border-black eink-dark:bg-black eink-dark:text-white eink-dark:border-b eink-dark:border-white text-slate-100 px-4 py-1.5 text-center text-xs flex items-center justify-center gap-2">
          <WifiOff
            className="w-3.5 h-3.5 text-[#66BFAF] eink:text-black eink-dark:text-white shrink-0"
            aria-hidden="true"
          />
          <span className="break-words">
            Offline Mode — All textbooks, highlights, and flashcards remain available locally.
          </span>
        </div>
      )}

      {/* Main Content */}
      <main id="main-content" tabIndex={-1} className="flex-1 touch-manipulation focus:outline-hidden">
        {workspace.loading ? (
          <div className="mx-auto max-w-6xl px-6 py-20 flex items-center justify-center gap-3 text-sm text-slate-500 dark:text-slate-400 eink:text-black eink-dark:text-white">
            <span className="h-4 w-4 rounded-full border-2 border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white border-t-transparent animate-spin" />
            <span>Preparing your offline medical library...</span>
          </div>
        ) : activeTab === 'today' ? (
          <TodayView
            books={
              workspace.rotationFilteredBooks.length > 0
                ? workspace.rotationFilteredBooks
                : workspace.books
            }
            allBooks={workspace.books}
            activeBookId={workspace.activeBookId}
            onSelectActiveBook={workspace.handleSelectActiveBook}
            pick={workspace.todaysPick}
            granularity={workspace.granularity}
            onChangeGranularity={workspace.handleChangeGranularity}
            activePassageIndex={workspace.activePassageIndex}
            onNextPassage={workspace.handleNextPassage}
            activeSubSectionIndex={workspace.activeSubSectionIndex}
            onNextSubSection={workspace.handleNextSubSection}
            lengthPreference={workspace.lengthPref}
            onChangeLengthPreference={workspace.setLengthPref}
            onNextPick={workspace.handleNextPick}
            passageAnalyzing={workspace.passageAnalyzing}
            onBeginReading={(bookId, topicId, startPage, targetYFraction, targetPassageLabel) =>
              workspace.handleOpenBook(
                bookId,
                startPage,
                topicId,
                targetYFraction,
                targetPassageLabel
              )
            }
            onOpenReview={() => setActiveTab('review')}
            onOpenLibrary={() => setActiveTab('library')}
            dueCards={workspace.filteredDueCards}
            allCards={workspace.cards}
            allAnnotations={workspace.allAnnotations}
            indexedPagesByBook={indexing.indexedPagesByBook}
            recentLogs={workspace.logs}
            rotationFocus={workspace.rotationFocus}
            onChangeRotationFocus={workspace.handleChangeRotationFocus}
            onOpenTopicLocation={workspace.handleOpenBook}
            onOpenIndexSettings={() => openBackupModal('health')}
            onOpenPreferences={() => setShowPreferencesDrawer(true)}
            onOpenConceptDossier={(q) => setDossierQuery(q)}
            onBuildSmartCard={(seed) => setSmartClozeSeed(seed)}
          />
        ) : activeTab === 'library' ? (
          <LibraryView
            books={workspace.books}
            activeBookId={workspace.activeBookId}
            onSelectActiveBook={(bookId) => {
              workspace.handleSelectActiveBook(bookId);
              setActiveTab('today');
            }}
            importingStatus={relink.importingStatus}
            storageInfo={workspace.storageInfo}
            isOnline={isOnline}
            scanBusyBookId={relink.scanBusyBookId}
            libraryStatusMessage={libraryStatusMessage}
            missingPdfBookIds={workspace.missingPdfBookIds}
            savedTextbookFolderName={relink.savedTextbookFolder?.folderName ?? null}
            indexedCountsByBook={workspace.indexedCountsByBook}
            indexStatsByBook={workspace.storageHealth?.indexStatsByBook}
            indexingBookId={indexing.indexingBookId}
            indexingProgressLabel={indexing.indexingProgressLabel}
            onFetchBookInfo={(bookId) => void relink.handleFetchBookInfo(bookId)}
            onEditBookInfo={(bookId) => relink.setEditingBookInfoId(bookId)}
            onDeepScanStructure={(bookId) => void relink.handleDeepScanStructure(bookId)}
            onRelinkPdf={(bookId) => void relink.handleRelinkBookPdf(bookId)}
            onAutoRelinkMissingPdfs={(mode) => void relink.handleAutoRelinkMissingPdfs(mode)}
            onIndexBookOffline={(bookId, opts) => void indexing.handleIndexBookOffline(bookId, opts)}
            onCancelIndexing={indexing.handleCancelIndexing}
            onImportFiles={(files) => void relink.handleImportFiles(files)}
            onNativeImport={isNativeAndroid() ? () => void relink.handleNativeSafPick() : undefined}
            onOpenBook={workspace.handleOpenBook}
            onUpdateBook={workspace.handleUpdateBook}
            onDeleteBook={relink.handleDeleteBook}
            onOpenBackup={() => openBackupModal('sync')}
          />
        ) : activeTab === 'notebook' ? (
          <NotebookView
            books={workspace.books}
            annotations={workspace.allAnnotations}
            onOpenLocation={workspace.handleOpenBook}
            onCreateCardFromEntry={workspace.handleCreateCardFromNotebookEntry}
            onOpenSmartClozeFromEntry={(entry) =>
              setSmartClozeSeed({
                sourceText: entry.excerpt || entry.noteText || '',
                noteContext: entry.excerpt && entry.noteText ? entry.noteText : undefined,
                bookId: entry.bookId,
                bookTitle: entry.bookTitle,
                topicId: entry.topicId ?? 'notebook',
                topicTitle: entry.chapterTitle,
                pageNumber: entry.pageNumber,
              })
            }
            onDeleteAnnotation={workspace.handleDeleteAnnotation}
          />
        ) : (
          <ReviewView
            cards={workspace.rotationFilteredCards}
            nowMs={workspace.reviewClockNow}
            canUndoGrade={workspace.canUndoGrade}
            lastGradedRating={workspace.lastGradedRating}
            onUndoGrade={() => {
              workspace.handleUndoLastGrade();
            }}
            shortcutsDisabled={
              Boolean(workspace.activeReaderBook) ||
              showGlobalSearch ||
              showBackupModal ||
              dossierQuery !== null ||
              Boolean(smartClozeSeed) ||
              Boolean(relink.deletingBookId) ||
              Boolean(relink.activeMetadataModalBook) ||
              showPreferencesDrawer ||
              Boolean(jobAlert)
            }
            onGradeCard={workspace.handleGradeCard}
            onDeleteCard={workspace.handleDeleteCard}
            onJumpToSource={(bookId, pageNumber) => workspace.handleOpenBook(bookId, pageNumber)}
            onAddManualCard={workspace.handleAddManualCard}
            onOpenSmartCloze={(initialText) =>
              setSmartClozeSeed({
                sourceText:
                  initialText ||
                  'Dantrolene is administered at an initial bolus of 2.5 mg/kg IV and inhibits RYR1 calcium release from the sarcoplasmic reticulum.',
                bookId: 'manual',
                bookTitle: 'Clinical Pearls',
                topicId: 'manual',
                topicTitle: 'Spaced Recall',
                pageNumber: 1,
              })
            }
            activeRotationTag={workspace.rotationFocus.activeTag}
            onClearRotationFilter={() =>
              workspace.handleChangeRotationFocus({ ...workspace.rotationFocus, activeTag: null })
            }
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      {!workspace.activeReaderBook && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-[#0E1217]/95 eink:bg-white eink-dark:bg-black backdrop-blur-md border-t border-slate-200 dark:border-[#1E252D] eink:border-t-[1.5px] eink:border-black eink-dark:border-t-[1.5px] eink-dark:border-white pb-safe"
        >
          <div className="grid grid-cols-4 h-[58px]">
            <button
              type="button"
              onClick={() => setActiveTab('today')}
              className={`min-w-0 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                activeTab === 'today'
                  ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:font-bold eink-dark:font-bold eink:underline eink-dark:underline eink:underline-offset-4 eink-dark:underline-offset-4'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-400'
              }`}
            >
              <Compass className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-full px-1">Today</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('library')}
              className={`min-w-0 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                activeTab === 'library'
                  ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:font-bold eink-dark:font-bold eink:underline eink-dark:underline eink:underline-offset-4 eink-dark:underline-offset-4'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-400'
              }`}
            >
              <BookMarked className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-full px-1">Library</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('notebook')}
              className={`min-w-0 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                activeTab === 'notebook'
                  ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:font-bold eink-dark:font-bold eink:underline eink-dark:underline eink:underline-offset-4 eink-dark:underline-offset-4'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-400'
              }`}
            >
              <BookText className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-full px-1">Notebook</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('review')}
              className={`min-w-0 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                activeTab === 'review'
                  ? 'text-[#1E4D45] dark:text-[#66BFAF] eink:text-black eink-dark:text-white eink:font-bold eink-dark:font-bold eink:underline eink-dark:underline eink:underline-offset-4 eink-dark:underline-offset-4'
                  : 'text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-400'
              }`}
            >
              <Layers className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-full px-1">
                Review ({workspace.filteredDueCards.length})
              </span>
            </button>
          </div>
        </nav>
      )}

      {/* Full-Viewport Distraction-Free PDF Reader */}
      {workspace.activeReaderBook && workspace.readerState && (
        <PdfReaderView
          key={`${workspace.activeReaderBook.id}-${relink.relinkNonce}`}
          book={workspace.activeReaderBook}
          initialPage={workspace.readerState.pageNumber}
          initialReflowMode={workspace.readerState.initialReflowMode}
          activeTopicId={workspace.readerState.topicId}
          targetYFraction={workspace.readerState.targetYFraction}
          targetPassageLabel={workspace.readerState.targetPassageLabel}
          annotations={workspace.readerAnnotations}
          topicCards={workspace.activeTopicCards}
          allBooks={workspace.books}
          allAnnotations={workspace.allAnnotations}
          allCards={workspace.cards}
          indexedPagesByBook={indexing.indexedPagesByBook}
          crossBookReturnEntry={
            workspace.crossBookReturnStack.length > 0
              ? workspace.crossBookReturnStack[workspace.crossBookReturnStack.length - 1]
              : null
          }
          displayTheme={workspace.displayTheme}
          readerHandedness={workspace.readerHandedness}
          onChangeDisplayTheme={workspace.handleChangeDisplayTheme}
          onBack={() => {
            workspace.setCrossBookReturnStack([]);
            workspace.setReaderState(null);
          }}
          onPageChange={workspace.handleReaderPageChange}
          onAddAnnotation={workspace.handleAddAnnotation}
          onUpdateAnnotation={workspace.handleUpdateAnnotation}
          onDeleteAnnotation={workspace.handleDeleteAnnotation}
          onMarkAnnotationsSynced={workspace.handleMarkAnnotationsSynced}
          onUpdateBook={workspace.handleUpdateBook}
          onRelinkPdf={(bookId) => void relink.handleRelinkBookPdf(bookId)}
          onAddCard={workspace.handleAddCard}
          onAddCards={workspace.handleAddCards}
          onCompleteTopic={handleCompleteTopic}
          onExcludeTopic={workspace.handleExcludeTopic}
          onOpenGlobalSearch={() => setShowGlobalSearch(true)}
          onCrossBookJump={workspace.handleCrossBookJump}
          onReturnToOriginBook={workspace.handleReturnToOriginBook}
          onRequestLoadIndexedPages={() => void indexing.hydrateIndexedPages(false)}
          onOpenIndexSettings={() => {
            workspace.setReaderState(null);
            workspace.setCrossBookReturnStack([]);
            openBackupModal('health');
          }}
          onPassivePageIndexed={workspace.handlePassivePageIndexed}
          onJobError={(alert) => setJobAlert(alert)}
        />
      )}

      {/* Global Search across Textbooks, PDF Pages, Highlights & Flashcards */}
      <GlobalSearchModal
        open={showGlobalSearch}
        books={workspace.books}
        annotations={workspace.allAnnotations}
        cards={workspace.cards}
        indexedCountsByBook={workspace.indexedCountsByBook}
        userConceptAliases={userConceptAliases}
        getBookPdfSource={workspace.getBookPdfSource}
        onClose={() => setShowGlobalSearch(false)}
        onOpenLocation={(bookId, pageNumber, topicId) =>
          workspace.handleOpenBook(bookId, pageNumber, topicId)
        }
        onOpenReview={() => {
          workspace.setReaderState(null);
          setActiveTab('review');
        }}
        onOpenConceptDossier={(q) => setDossierQuery(q)}
        onLivePagesIndexed={() => void workspace.refreshStorageDiagnostics()}
      />

      {/* Offline Backup, Cross-Device Sync & Storage Health Modal */}
      <BackupRestoreModal
        open={showBackupModal}
        initialTab={backupModalInitialTab}
        books={workspace.books}
        annotations={workspace.allAnnotations}
        cards={workspace.cards}
        logs={workspace.logs}
        onClose={() => setShowBackupModal(false)}
        onRestoreBackup={relink.handleRestoreBackup}
        onRestoreIndexBackup={relink.handleRestoreIndexBackup}
        autoBackupSettings={workspace.autoBackupSettings}
        onChangeAutoBackupSettings={workspace.handleChangeAutoBackupSettings}
        onPickAutoBackupFolder={relink.handlePickAutoBackupFolder}
        onRunAutoBackupNow={relink.handleRunAutoBackupNow}
        storageHealth={workspace.storageHealth}
        intelligenceStatus={indexing.intelligenceStatus}
        savedTextbookFolderName={relink.savedTextbookFolder?.folderName ?? null}
        indexingBusy={Boolean(indexing.indexingBookId)}
        indexingStatusLabel={indexing.indexingProgressLabel}
        onRefreshStorageHealth={workspace.refreshStorageDiagnostics}
        onPurgeOrphanedImages={workspace.handlePurgeOrphanedImages}
        onIndexAllBooksOffline={() => indexing.handleIndexAllBooksOffline()}
        onIndexSingleBook={(bookId, opts) => indexing.handleIndexBookOffline(bookId, opts)}
        onUpgradeAllLegacyIndexes={() =>
          indexing.handleIndexAllBooksOffline({ upgradeLegacyOnly: true })
        }
        onCancelIndexing={indexing.handleCancelIndexing}
        onClearSearchIndex={indexing.handleClearSearchIndex}
        onAutoRelinkMissingPdfs={relink.handleAutoRelinkMissingPdfs}
        onJumpToLibraryForRelink={() => {
          workspace.setReaderState(null);
          setActiveTab('library');
        }}
        onReoptimizeAllBooks={workspace.handleReoptimizeAllBooks}
      />

      {/* Zero-Cloud Clinical Concept Dossier & Cross-Book Discrepancy Comparator */}
      <ConceptDossierModal
        open={dossierQuery !== null}
        initialQuery={dossierQuery ?? ''}
        books={workspace.books}
        annotations={workspace.allAnnotations}
        cards={workspace.cards}
        indexedCountsByBook={workspace.indexedCountsByBook}
        userConceptAliases={userConceptAliases}
        getBookPdfSource={workspace.getBookPdfSource}
        indexingBusy={Boolean(indexing.indexingBookId)}
        indexingProgressLabel={indexing.indexingProgressLabel}
        onIndexRemainingBooks={() => void indexing.handleIndexRemainingBooksOffline()}
        onLivePagesIndexed={() => void workspace.refreshStorageDiagnostics()}
        onClose={() => setDossierQuery(null)}
        onOpenLocation={(bookId, pageNumber, topicId) =>
          workspace.handleOpenBook(bookId, pageNumber, topicId)
        }
        onOpenSmartCloze={(seed) => setSmartClozeSeed(seed)}
        onOpenIndexSettings={() => openBackupModal('health')}
      />

      {/* 1-Tap Zero-AI Smart Cloze & Q&A Flashcard Composer */}
      <SmartClozeComposerModal
        open={Boolean(resolvedSmartClozeSeed)}
        seed={resolvedSmartClozeSeed}
        existingCards={workspace.cards}
        onClose={() => setSmartClozeSeed(null)}
        onSaveCard={(payload) => {
          workspace.handleAddCard({
            bookId: payload.bookId,
            bookTitle: payload.bookTitle,
            topicId: payload.topicId,
            topicTitle: payload.topicTitle,
            pageNumber: payload.pageNumber,
            front: payload.front,
            back: payload.back,
          });
        }}
      />

      {/* Smart Textbook Removal Modal */}
      <DeleteBookModal
        impact={relink.deletingBookImpact}
        onClose={() => relink.setDeletingBookId(null)}
        onConfirm={relink.handleConfirmDeleteBook}
      />

      {/* Textbook Metadata Review (on Import) & Book Info Editor + Fixed-Metadata PDF Export */}
      <BookMetadataModal
        open={Boolean(relink.activeMetadataModalBook)}
        mode={relink.activeMetadataModalMode}
        book={relink.activeMetadataModalBook}
        embeddedMetadata={relink.activeReviewItem?.embeddedMetadata}
        queuePosition={
          relink.activeReviewItem
            ? { current: relink.activeReviewItem.queueIndex, total: relink.activeReviewItem.queueTotal }
            : undefined
        }
        isOnline={isOnline}
        onClose={relink.handleCloseMetadataModal}
        onSkipRemaining={
          relink.activeReviewItem ? () => relink.setMetadataReviewQueue([]) : undefined
        }
        onSave={relink.handleSaveBookMetadata}
        onExportFixedPdf={relink.handleExportFixedMetadataPdf}
        onReoptimizeTopics={workspace.handleReoptimizeBookTopics}
      />

      {/* Unified Workspace Preferences Drawer */}
      <WorkspacePreferencesDrawer
        open={showPreferencesDrawer}
        onClose={() => setShowPreferencesDrawer(false)}
        displayTheme={workspace.displayTheme}
        onChangeDisplayTheme={workspace.handleChangeDisplayTheme}
        uiTextScale={workspace.uiTextScale}
        onChangeUiTextScale={workspace.handleChangeUiTextScale}
        readerHandedness={workspace.readerHandedness}
        onChangeReaderHandedness={workspace.handleChangeReaderHandedness}
        books={workspace.books}
        rotationFocus={workspace.rotationFocus}
        onChangeRotationFocus={workspace.handleChangeRotationFocus}
        userConceptAliases={userConceptAliases}
        onChangeUserConceptAliases={handleChangeUserConceptAliases}
        autoBackupDue={workspace.autoBackupDue || Boolean(workspace.autoBackupSettings.lastAutoBackupError)}
        onOpenBackup={() => openBackupModal('sync')}
        onOpenStorageHealth={() => openBackupModal('health')}
      />

      {/* Quiet Dismissible Background Auto-Indexing Indicator */}
      {!workspace.activeReaderBook &&
        !indexing.autoIndexDismissed &&
        (indexing.autoIndexActiveBookId || indexing.autoIndexQueue.length > 0) && (
          <div
            data-testid="quiet-auto-index-bar"
            role="status"
            aria-live="polite"
            className="fixed bottom-[70px] md:bottom-4 right-3 left-3 md:left-auto md:max-w-sm z-40 px-3.5 py-2.5 rounded-xl bg-white/95 dark:bg-[#14191F]/95 eink:bg-white eink-dark:bg-black border border-slate-200 dark:border-[#26303B] eink:border-[1.5px] eink:border-black eink-dark:border-[1.5px] eink-dark:border-white shadow-lg flex items-center justify-between gap-2.5"
          >
            <div className="min-w-0 flex items-center gap-2">
              {!indexing.autoIndexPaused && (
                <span className="h-3 w-3 rounded-full border-2 border-[#1E4D45] dark:border-[#4DA897] eink:border-black eink-dark:border-white border-t-transparent animate-spin shrink-0" />
              )}
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 eink:text-black eink-dark:text-white truncate">
                  {indexing.autoIndexPaused
                    ? `Auto-indexing paused (${indexing.autoIndexQueue.length} queued)`
                    : 'Quietly indexing for instant search'}
                </p>
                {indexing.autoIndexProgressLabel && !indexing.autoIndexPaused && (
                  <p className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400 eink:text-neutral-700 eink-dark:text-neutral-300 truncate">
                    {indexing.autoIndexProgressLabel}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label={indexing.autoIndexPaused ? 'Resume auto-indexing' : 'Pause auto-indexing'}
                onClick={indexing.togglePauseAutoIndexing}
                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-[#2A333E] eink:border eink:border-black eink-dark:border eink-dark:border-white text-slate-700 dark:text-slate-200 eink:text-black eink-dark:text-white hover:bg-slate-100 dark:hover:bg-[#1D252F]"
              >
                {indexing.autoIndexPaused ? (
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label="Dismiss background indexing indicator"
                onClick={indexing.dismissAutoIndexBanner}
                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 eink:text-black eink-dark:text-white"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

      {/* Task / Background Job Error & Warning Pop-Up Modal */}
      <JobAlertModal
        alert={jobAlert}
        onDismiss={() => setJobAlert(null)}
        onRetry={jobAlert?.onRetry}
      />
    </div>
  );
}
