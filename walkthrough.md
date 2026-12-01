# Security Summary

**Reviewed Files**: 36
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Restored File Path Validation & Session Persistence | `android/app/src/main/java/com/vade/clinicalreader/SafPdfPlugin.java` | 64 | Pending export session IDs and backup payloads lived only in instance RAM and were wiped by `cleanupResourcesOnDestroy` when the Android Activity recreated during the system file picker; restored temp paths needed canonical directory checks. | Medium | Fixed | Persisted active save-picker temp file metadata across Activity recreation, enforced canonical `cacheDir` + `vade_write_*.tmp` confinement via `resolveConfinedWriteTempFile`, and spilled manual backup exports to staged temp files rather than volatile byte arrays. |
| Empty SAF Backup Document Cleanup & Chunk Serialization | `android/app/src/main/java/com/vade/clinicalreader/SafPdfPlugin.java` | 1068 | `appendWriteChunk`, `commitWriteSession`, `commitWriteSessionToBackupFolder`, and `abortWriteSession` shared a 2-thread pool, risking out-of-order writes, and backup stream open errors could leave 0-byte orphan documents in the SAF folder. | Medium | Fixed | Isolated all write-session chunking, commits, and aborts onto a single-threaded `writeSessionExecutor`, and deleted newly created `DocumentsContract` files in `finally` whenever opening or streaming fails. |
| SQLite FTS5 Concurrent Write Contention | `android/app/src/main/java/com/vade/clinicalreader/NativeSearchPlugin.java` | 35 | `upsertPagesBatch`, `removeBook`, and `clearAll` shared a 2-thread executor with FTS5 reads, allowing concurrent write lock contention or interleaved book removals and page upserts. | Medium | Fixed | Separated parallel `readExecutor` (2 threads) from a serialized single-thread `writeExecutor` for all SQLite mutations, shutting both down on destroy. |
| Stale Search Index After Book Deletion | `src/hooks/useRelinkAndRestore.ts` | 681 | Book deletion fired `intelligenceEngine.removeBook(bookId)` without awaiting completion before refreshing diagnostics, leaving removed textbook records momentarily visible in worker/native search state. | Low | Fixed | Awaited `intelligenceEngine.removeBook(bookId)` before updating storage health diagnostics so deleted-book index entries are purged deterministically. |
| Reader Selection & Spaced Recall Reliability | `src/lib/reflowWordSelection.ts`, `src/components/ReviewView.tsx`, `src/components/GlobalSearchModal.tsx` | 176 | Reflow handle drags stalled across ~24px paragraph spacing, Global Search duplicated SAF/Blob source resolution, and 10-minute "Again" learning cards lacked an interactive early-review action on the caught-up screen. | Low | Fixed | Expanded `REFLOW_CARET_PROBE_OFFSETS` to `±24px`, reused `workspace.getBookPdfSource` in `GlobalSearchModal`, and added `resolveReviewQueueState` with an early-review toggle for upcoming learning cards. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| XSS & DOM Sinks | `src/` | Zero instances of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, `eval`, or `new Function`; all PDF, highlight, card, and note content renders via escaped React JSX bindings. |
| File Deletion Confinement | `android/app/src/main/java/com/vade/clinicalreader/SafPdfPlugin.java` | `deleteImportedPdfUri` verifies `file://` URIs resolve canonically inside `filesDir/imported_pdfs/` before deleting imported files. |
| Safe In-Place PDF Truncation | `android/app/src/main/java/com/vade/clinicalreader/SafPdfPlugin.java` | `openTruncatingWritableStream` requires `rwt`, `wt`, or explicit `FileChannel.truncate(0L)` and refuses non-truncating `"w"` fallback so shorter updated PDFs never retain trailing bytes. |
| SQLite FTS5 Parameterization | `android/app/src/main/java/com/vade/clinicalreader/VadeSearchDatabaseHelper.java` | All queries and mutations bind arguments via SQLite `?` placeholders and clamp query/token bounds. |
| WebView Bridge Tab Injection | `android/app/src/main/java/com/vade/clinicalreader/MainActivity.java` | Launch intent tabs are checked against `ALLOWED_LAUNCH_TABS` (`today`, `review`, `library`, `notebook`) and serialized via `JSONObject.quote()`. |
| HTTP Response Headers | `server.ts` | Express disables `x-powered-by`, enforces `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `1mb` JSON body limits. |

## PoC Verification

### Restored Temp File Path Confinement (`SafPdfPlugin.resolveConfinedWriteTempFile`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Path Traversal / Unconfined Temp File Restoration |
| Impact | Medium |
| Affected File | `android/app/src/main/java/com/vade/clinicalreader/SafPdfPlugin.java:108` |
| Test Scenario | Supplying a tampered path escaping `cacheDir` (e.g., `<cacheDir>/../files/vade_write_outside.tmp`) or an unexpected filename prefix (`other_file_.tmp`) to restored save-picker state. |

#### How It Was Fixed
Added `SafPdfPlugin.resolveConfinedWriteTempFile(Context, String)`, which canonicalizes both `ctx.getCacheDir()` and the candidate path and verifies the resolved path begins with `<canonicalCache>/` and matches `vade_write_*.tmp` before restoring or preserving any pending export session file.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Persisted bundle/preferences path arrives at `SafPdfPlugin.restorePendingPickerState` or `restoreState` | Calls `resolveConfinedWriteTempFile(ctx, savedTmpPath)` |
| 2 | `SafPdfPlugin.java:115-120` resolves `cacheDir.getCanonicalFile()` and `candidate.getCanonicalFile()` | Traversal segments (`..`) normalize to `<app>/files/vade_write_outside.tmp` |
| 3 | Prefix check `candidate.getPath().startsWith(canonicalCache.getPath() + File.separator)` evaluates to `false` | Returns `null`; outside files cannot be read, kept, or deleted (`SafPdfPluginTest.resolveConfinedWriteTempFileRejectsTraversalAndWrongPrefix`) |

#### Conclusion
**Fix Verified** - Only staged `vade_write_*.tmp` files strictly inside the app cache directory can be restored or retained across Activity recreation.

### SQLite Mutation Serialization (`NativeSearchPlugin`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Concurrent Database Write Contention & Out-of-Order Execution |
| Impact | Medium |
| Affected File | `android/app/src/main/java/com/vade/clinicalreader/NativeSearchPlugin.java:36` |
| Test Scenario | Triggering rapid `upsertPagesBatch` followed immediately by `removeBook` or `clearAll` on the same textbook ID. |

#### How It Was Fixed
Separated read queries onto a 2-thread `readExecutor` while routing every mutating plugin method (`upsertPagesBatch`, `removeBook`, `clearAll`) onto a dedicated single-thread `writeExecutor`, enforcing strict FIFO transaction ordering under SQLite WAL mode.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `upsertPagesBatch` and `removeBook` arrive across the Capacitor bridge | Both queue onto `writeExecutor` (`Executors.newSingleThreadExecutor()`) |
| 2 | `writeExecutor` completes `upsertPagesBatch` transaction before starting `removeBook` | No concurrent `SQLiteDatabaseLockedException` or stale page re-insertion |
| 3 | `handleOnDestroy()` executes | Both `readExecutor` and `writeExecutor` shut down cleanly alongside `dbHelper.close()` |

#### Conclusion
**Fix Verified** - All SQLite FTS5 writes execute sequentially in submission order while read queries stay concurrent.
