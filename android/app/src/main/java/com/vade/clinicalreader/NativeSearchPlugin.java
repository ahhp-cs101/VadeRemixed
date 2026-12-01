package com.vade.clinicalreader;

import android.content.Context;
import android.content.Intent;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Vade v4.1 — Capacitor Native Android SQLite FTS5 & Foreground Indexing Service Plugin.
 *
 * Implements the native side of Vade's pluggable `SearchBackendAdapter` seam (`native-sqlite-fts5`),
 * offloading all SQLite WAL transactions and FTS5 BM25 queries onto a dedicated native thread pool.
 */
@CapacitorPlugin(name = "NativeSearch")
public class NativeSearchPlugin extends Plugin {

    private static volatile WeakReference<NativeSearchPlugin> activeInstance = new WeakReference<>(null);

    private VadeSearchDatabaseHelper dbHelper;
    private final ExecutorService readExecutor = Executors.newFixedThreadPool(2);
    private final ExecutorService writeExecutor = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        dbHelper = new VadeSearchDatabaseHelper(getContext().getApplicationContext());
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        try {
            readExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        try {
            writeExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        if (dbHelper != null) {
            try {
                dbHelper.close();
            } catch (Throwable ignored) {
                // ignore
            }
        }
    }

    public static void notifyIndexingCancelledByUser() {
        NativeSearchPlugin instance = activeInstance.get();
        if (instance != null) {
            JSObject payload = new JSObject();
            payload.put("source", "notification_stop");
            instance.notifyListeners("indexingCancelled", payload);
        }
    }

    @PluginMethod
    public void ping(PluginCall call) {
        readExecutor.execute(() -> {
            try {
                String module = dbHelper.getFtsModule();
                JSObject res = new JSObject();
                res.put("available", true);
                res.put("ftsModule", module);
                res.put("foregroundServiceSupported", true);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native SQLite FTS5 unavailable: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void getStats(PluginCall call) {
        readExecutor.execute(() -> {
            try {
                JSObject stats = dbHelper.getStats();
                stats.put("foregroundIndexingActive", VadeIndexingService.isServiceRunning());
                call.resolve(stats);
            } catch (Throwable err) {
                call.reject("Failed to read native search stats: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void getBookPageNumbers(PluginCall call) {
        String bookId = call.getString("bookId", "");
        if (bookId == null || bookId.isEmpty()) {
            call.reject("bookId is required");
            return;
        }
        readExecutor.execute(() -> {
            try {
                JSArray pageNumbers = dbHelper.getBookPageNumbers(bookId);
                JSObject res = new JSObject();
                res.put("pageNumbers", pageNumbers);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Failed to read indexed page numbers: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void upsertPagesBatch(PluginCall call) {
        String bookId = call.getString("bookId", "");
        String bookTitle = call.getString("bookTitle", "");
        JSArray pages = call.getArray("pages");
        JSArray facts = call.getArray("facts");
        JSArray vocabDeltas = call.getArray("vocabDeltas");

        if (bookId == null || bookId.isEmpty()) {
            call.reject("bookId is required");
            return;
        }

        writeExecutor.execute(() -> {
            try {
                dbHelper.upsertPagesBatch(
                    bookId,
                    bookTitle,
                    pages != null ? pages : new JSONArray(),
                    facts != null ? facts : new JSONArray(),
                    vocabDeltas != null ? vocabDeltas : new JSONArray()
                );
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native FTS5 batch upsert failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void searchFts(PluginCall call) {
        String ftsQuery = call.getString("ftsQuery", "");
        String excludeBookId = call.getString("excludeBookId", null);
        boolean includeReferences = Boolean.TRUE.equals(call.getBoolean("includeReferences", false));
        int limit = call.getInt("limit", 40);
        JSArray scopeArr = call.getArray("scopeBookIds");

        List<String> scopeBookIds = new ArrayList<>();
        if (scopeArr != null) {
            for (int i = 0; i < scopeArr.length(); i++) {
                String id = scopeArr.optString(i, "");
                if (!id.isEmpty()) scopeBookIds.add(id);
            }
        }

        readExecutor.execute(() -> {
            try {
                JSObject result = dbHelper.searchFts(
                    ftsQuery,
                    scopeBookIds.isEmpty() ? null : scopeBookIds,
                    excludeBookId,
                    includeReferences,
                    limit
                );
                call.resolve(result);
            } catch (Throwable err) {
                call.reject("Native FTS5 search failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void autocompleteTerms(PluginCall call) {
        String prefix = call.getString("prefix", "");
        int limit = call.getInt("limit", 10);

        readExecutor.execute(() -> {
            try {
                JSArray terms = dbHelper.autocompleteTerms(prefix, limit);
                JSObject res = new JSObject();
                res.put("terms", terms);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native autocomplete failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void getFuzzyVocabCandidates(PluginCall call) {
        String token = call.getString("token", "");
        int maxLenDiff = call.getInt("maxLenDiff", 2);
        int limit = call.getInt("limit", 400);

        readExecutor.execute(() -> {
            try {
                boolean exact = dbHelper.hasExactTerm(token);
                JSObject res = new JSObject();
                res.put("hasExact", exact);
                res.put("candidates", exact ? new JSArray() : dbHelper.getFuzzyVocabCandidates(token, maxLenDiff, limit));
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native fuzzy candidate fetch failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void getConceptFacts(PluginCall call) {
        JSArray conceptArr = call.getArray("conceptIds");
        int limit = call.getInt("limit", 160);
        List<String> conceptIds = new ArrayList<>();
        if (conceptArr != null) {
            for (int i = 0; i < conceptArr.length(); i++) {
                String id = conceptArr.optString(i, "");
                if (!id.isEmpty()) conceptIds.add(id);
            }
        }

        readExecutor.execute(() -> {
            try {
                JSArray facts = dbHelper.getConceptFacts(conceptIds, limit);
                JSObject res = new JSObject();
                res.put("facts", facts);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native concept facts query failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void removeBook(PluginCall call) {
        String bookId = call.getString("bookId", "");
        if (bookId == null || bookId.isEmpty()) {
            call.reject("bookId is required");
            return;
        }
        writeExecutor.execute(() -> {
            try {
                dbHelper.removeBook(bookId);
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native removeBook failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void clearAll(PluginCall call) {
        writeExecutor.execute(() -> {
            try {
                dbHelper.clearAll();
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native clearAll failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void startForegroundIndexing(PluginCall call) {
        String title = call.getString("title", "Indexing Offline Textbook Library");
        String subtitle = call.getString("subtitle", "Building native FTS5 clinical index…");
        int processed = call.getInt("processed", 0);
        int total = call.getInt("total", 0);

        try {
            Context ctx = getContext().getApplicationContext();
            Intent svc = new Intent(ctx, VadeIndexingService.class);
            svc.setAction(VadeIndexingService.ACTION_START_OR_UPDATE);
            svc.putExtra(VadeIndexingService.EXTRA_TITLE, title);
            svc.putExtra(VadeIndexingService.EXTRA_SUBTITLE, subtitle);
            svc.putExtra(VadeIndexingService.EXTRA_PROCESSED, processed);
            svc.putExtra(VadeIndexingService.EXTRA_TOTAL, total);
            ContextCompat.startForegroundService(ctx, svc);
            JSObject res = new JSObject();
            res.put("started", true);
            call.resolve(res);
        } catch (Throwable err) {
            // Never fail indexing if OEM blocks foreground start while backgrounded
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("reason", err.getMessage());
            call.resolve(res);
        }
    }

    @PluginMethod
    public void updateForegroundIndexing(PluginCall call) {
        if (!VadeIndexingService.isServiceRunning()) {
            call.resolve();
            return;
        }
        String title = call.getString("title", "Indexing Offline Textbook Library");
        String subtitle = call.getString("subtitle", "");
        int processed = call.getInt("processed", 0);
        int total = call.getInt("total", 0);

        VadeIndexingService.updateNotificationDirect(
            getContext().getApplicationContext(),
            title,
            subtitle,
            processed,
            total
        );
        call.resolve();
    }

    @PluginMethod
    public void stopForegroundIndexing(PluginCall call) {
        try {
            Context ctx = getContext().getApplicationContext();
            Intent svc = new Intent(ctx, VadeIndexingService.class);
            ctx.stopService(svc);
        } catch (Throwable ignored) {
            // Non-fatal
        }
        call.resolve();
    }
}
