package com.vade.clinicalreader;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Map;
import java.util.UUID;
import android.content.UriPermission;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native Android Storage Access Framework (SAF), External PDF Intent,
 * Local Folder Auto-Backup, and Home-Screen Widget bridge for Vade.
 */
@CapacitorPlugin(name = "SafPdf")
public class SafPdfPlugin extends Plugin {

    static final String PREFS_PENDING_SAVE = "vade_saf_pending_save";
    private static final String KEY_PENDING_SAVE_SESSION_ID = "pending_save_session_id";
    private static final String KEY_PENDING_SAVE_TMP_PATH = "pending_save_tmp_path";
    private static final String KEY_PENDING_BACKUP_TMP_PATH = "pending_backup_tmp_path";

    final Map<String, File> pendingWriteFiles = new ConcurrentHashMap<>();
    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(2);
    private final ExecutorService writeSessionExecutor = Executors.newSingleThreadExecutor();
    private static final ExecutorService intentIoExecutor = Executors.newSingleThreadExecutor();
    private volatile File pendingBackupTmpFile = null;
    volatile String pendingSaveSessionId = null;

    private static final int MAX_CACHED_READ_FDS = 2;
    private final Object readChannelLock = new Object();
    private final java.util.LinkedHashMap<String, CachedReadHandle> cachedReadHandles =
        new java.util.LinkedHashMap<>(4, 0.75f, true);

    private static final class CachedReadHandle {
        final ParcelFileDescriptor pfd;
        final FileInputStream fis;
        final FileChannel channel;

        CachedReadHandle(ParcelFileDescriptor pfd, FileInputStream fis, FileChannel channel) {
            this.pfd = pfd;
            this.fis = fis;
            this.channel = channel;
        }

        void closeQuietly() {
            try { channel.close(); } catch (Throwable ignored) {}
            try { fis.close(); } catch (Throwable ignored) {}
            try { pfd.close(); } catch (Throwable ignored) {}
        }
    }

    private void closeCachedReadHandle(String uriStr) {
        if (uriStr == null) return;
        CachedReadHandle removed;
        synchronized (readChannelLock) {
            removed = cachedReadHandles.remove(uriStr);
        }
        if (removed != null) {
            removed.closeQuietly();
        }
    }

    private void closeAllCachedReadHandles() {
        List<CachedReadHandle> toClose;
        synchronized (readChannelLock) {
            toClose = new ArrayList<>(cachedReadHandles.values());
            cachedReadHandles.clear();
        }
        for (CachedReadHandle h : toClose) {
            h.closeQuietly();
        }
    }

    private CachedReadHandle acquireCachedReadHandle(ContentResolver resolver, String uriStr, Uri uri) throws IOException {
        synchronized (readChannelLock) {
            CachedReadHandle existing = cachedReadHandles.get(uriStr);
            if (existing != null && existing.channel.isOpen()) {
                return existing;
            }
            if (existing != null) {
                cachedReadHandles.remove(uriStr);
                existing.closeQuietly();
            }
        }
        ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
        if (pfd == null) {
            throw new IOException("Unable to open PDF descriptor");
        }
        FileInputStream fis = new FileInputStream(pfd.getFileDescriptor());
        FileChannel channel = fis.getChannel();
        CachedReadHandle fresh = new CachedReadHandle(pfd, fis, channel);
        CachedReadHandle evicted = null;
        synchronized (readChannelLock) {
            CachedReadHandle prev = cachedReadHandles.put(uriStr, fresh);
            if (prev != null && prev != fresh) {
                prev.closeQuietly();
            }
            if (cachedReadHandles.size() > MAX_CACHED_READ_FDS) {
                java.util.Iterator<Map.Entry<String, CachedReadHandle>> it = cachedReadHandles.entrySet().iterator();
                if (it.hasNext()) {
                    evicted = it.next().getValue();
                    it.remove();
                }
            }
        }
        if (evicted != null) {
            evicted.closeQuietly();
        }
        return fresh;
    }

    private static volatile JSObject pendingExternalPdf = null;
    private static volatile String pendingLaunchTab = null;

    @Override
    public void load() {
        super.load();
        restorePendingPickerState(getContext());
    }

    @Override
    protected void restoreState(Bundle state) {
        super.restoreState(state);
        if (state != null) {
            Context ctx = getContext();
            String savedSessionId = state.getString(KEY_PENDING_SAVE_SESSION_ID);
            String savedTmpPath = state.getString(KEY_PENDING_SAVE_TMP_PATH);
            File resolvedSaveFile = resolveConfinedWriteTempFile(ctx, savedTmpPath);
            if (savedSessionId != null && resolvedSaveFile != null && resolvedSaveFile.exists()) {
                pendingSaveSessionId = savedSessionId;
                pendingWriteFiles.put(savedSessionId, resolvedSaveFile);
            }
            String savedBackupPath = state.getString(KEY_PENDING_BACKUP_TMP_PATH);
            File resolvedBackupFile = resolveConfinedWriteTempFile(ctx, savedBackupPath);
            if (resolvedBackupFile != null && resolvedBackupFile.exists()) {
                pendingBackupTmpFile = resolvedBackupFile;
            }
        }
        restorePendingPickerState(getContext());
    }

    @Override
    protected Bundle saveInstanceState() {
        Bundle out = super.saveInstanceState();
        if (out == null) {
            out = new Bundle();
        }
        String sessionId = pendingSaveSessionId;
        File sessionFile = sessionId != null ? pendingWriteFiles.get(sessionId) : null;
        if (sessionId != null && sessionFile != null && sessionFile.exists()) {
            out.putString(KEY_PENDING_SAVE_SESSION_ID, sessionId);
            out.putString(KEY_PENDING_SAVE_TMP_PATH, sessionFile.getAbsolutePath());
        }
        File backupTmp = pendingBackupTmpFile;
        if (backupTmp != null && backupTmp.exists()) {
            out.putString(KEY_PENDING_BACKUP_TMP_PATH, backupTmp.getAbsolutePath());
        }
        return out;
    }

    static File resolveConfinedWriteTempFile(Context ctx, String path) {
        if (ctx == null || path == null || path.trim().isEmpty()) {
            return null;
        }
        try {
            File cacheDir = ctx.getCacheDir();
            if (cacheDir == null) return null;
            File canonicalCache = cacheDir.getCanonicalFile();
            File candidate = new File(path).getCanonicalFile();
            String prefix = canonicalCache.getPath() + File.separator;
            String name = candidate.getName();
            if (candidate.getPath().startsWith(prefix)
                && name.startsWith("vade_write_")
                && name.endsWith(".tmp")) {
                return candidate;
            }
        } catch (Throwable ignored) {
            return null;
        }
        return null;
    }

    void markPendingSaveSessionForPicker(Context ctx, String sessionId, File tmpFile) {
        pendingSaveSessionId = sessionId;
        if (ctx == null || sessionId == null || tmpFile == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_PENDING_SAVE_SESSION_ID, sessionId)
            .putString(KEY_PENDING_SAVE_TMP_PATH, tmpFile.getAbsolutePath())
            .apply();
    }

    private void clearPendingSaveSessionForPicker(Context ctx) {
        pendingSaveSessionId = null;
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
        prefs.edit()
            .remove(KEY_PENDING_SAVE_SESSION_ID)
            .remove(KEY_PENDING_SAVE_TMP_PATH)
            .apply();
    }

    void markPendingBackupTmpForPicker(Context ctx, File tmpFile) {
        pendingBackupTmpFile = tmpFile;
        if (ctx == null || tmpFile == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_PENDING_BACKUP_TMP_PATH, tmpFile.getAbsolutePath())
            .apply();
    }

    private void clearPendingBackupTmpForPicker(Context ctx) {
        pendingBackupTmpFile = null;
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
        prefs.edit()
            .remove(KEY_PENDING_BACKUP_TMP_PATH)
            .apply();
    }

    void restorePendingPickerState(Context ctx) {
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
        String savedSessionId = prefs.getString(KEY_PENDING_SAVE_SESSION_ID, null);
        String savedTmpPath = prefs.getString(KEY_PENDING_SAVE_TMP_PATH, null);
        if (savedSessionId != null && savedTmpPath != null) {
            File resolved = resolveConfinedWriteTempFile(ctx, savedTmpPath);
            if (resolved != null && resolved.exists()) {
                pendingSaveSessionId = savedSessionId;
                pendingWriteFiles.put(savedSessionId, resolved);
            } else {
                clearPendingSaveSessionForPicker(ctx);
            }
        }
        String savedBackupPath = prefs.getString(KEY_PENDING_BACKUP_TMP_PATH, null);
        if (savedBackupPath != null) {
            File resolvedBackup = resolveConfinedWriteTempFile(ctx, savedBackupPath);
            if (resolvedBackup != null && resolvedBackup.exists()) {
                pendingBackupTmpFile = resolvedBackup;
            } else {
                clearPendingBackupTmpForPicker(ctx);
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        cleanupResourcesOnDestroy(getContext());
    }

    void cleanupResourcesOnDestroy(Context ctx) {
        try {
            ioExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        try {
            writeSessionExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        closeAllCachedReadHandles();

        String protectedSessionId = pendingSaveSessionId;
        File protectedSessionFile = protectedSessionId != null ? pendingWriteFiles.get(protectedSessionId) : null;
        File protectedBackupFile = pendingBackupTmpFile;
        if (ctx != null) {
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_PENDING_SAVE, Context.MODE_PRIVATE);
            if (protectedSessionId != null && protectedSessionFile == null) {
                protectedSessionFile = resolveConfinedWriteTempFile(
                    ctx,
                    prefs.getString(KEY_PENDING_SAVE_TMP_PATH, null)
                );
            }
            if (protectedBackupFile == null) {
                protectedBackupFile = resolveConfinedWriteTempFile(
                    ctx,
                    prefs.getString(KEY_PENDING_BACKUP_TMP_PATH, null)
                );
            }
        }

        String protectedSessionPath = null;
        String protectedBackupPath = null;
        try {
            if (protectedSessionFile != null) {
                protectedSessionPath = protectedSessionFile.getCanonicalPath();
            }
            if (protectedBackupFile != null) {
                protectedBackupPath = protectedBackupFile.getCanonicalPath();
            }
        } catch (Throwable ignored) {
            // Best-effort canonical comparison
        }

        for (Map.Entry<String, File> entry : pendingWriteFiles.entrySet()) {
            File tmp = entry.getValue();
            if (tmp == null) continue;
            if (protectedSessionId != null && protectedSessionId.equals(entry.getKey())) {
                continue;
            }
            if (tmp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        }
        if (protectedSessionId != null && protectedSessionFile != null) {
            pendingWriteFiles.clear();
            pendingWriteFiles.put(protectedSessionId, protectedSessionFile);
        } else {
            pendingWriteFiles.clear();
            pendingSaveSessionId = null;
        }
        pendingBackupTmpFile = protectedBackupFile;

        try {
            if (ctx != null && ctx.getCacheDir() != null) {
                File[] cacheFiles = ctx.getCacheDir().listFiles();
                if (cacheFiles != null) {
                    for (File f : cacheFiles) {
                        if (f.isFile() && f.getName().startsWith("vade_write_") && f.getName().endsWith(".tmp")) {
                            String candidatePath = f.getCanonicalPath();
                            if ((protectedSessionPath != null && protectedSessionPath.equals(candidatePath))
                                || (protectedBackupPath != null && protectedBackupPath.equals(candidatePath))) {
                                continue;
                            }
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            // ignore
        }
    }

    public static void storePendingLaunchTab(String tab) {
        pendingLaunchTab = tab;
    }

    /**
     * Extracts a PDF URI from ACTION_VIEW or ACTION_SEND intents (e.g. Downloads, WhatsApp, Email)
     * asynchronously off the UI thread so copying large shared PDFs into app-private storage never blocks ANR.
     */
    @SuppressWarnings("deprecation")
    public static void storeIncomingPdfIntentAsync(Context context, Intent intent, Runnable onStored) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        Uri extractedUri = null;

        if (Intent.ACTION_VIEW.equals(action)) {
            extractedUri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                extractedUri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                extractedUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            }
        }

        if (extractedUri == null) return;
        final Uri uri = extractedUri;
        final Context appCtx = context.getApplicationContext();

        intentIoExecutor.execute(() -> {
            if (storeIncomingPdfUriSync(appCtx, uri) && onStored != null) {
                onStored.run();
            }
        });
    }

    private static boolean storeIncomingPdfUriSync(Context context, Uri uri) {
        ContentResolver resolver = context.getContentResolver();
        String mime = resolver.getType(uri);
        String displayName = queryDisplayName(resolver, uri);
        if (mime != null && !mime.toLowerCase().contains("pdf") && !displayName.toLowerCase().endsWith(".pdf")) {
            return false;
        }
        if (!displayName.toLowerCase().endsWith(".pdf")) {
            displayName = displayName + ".pdf";
        }

        boolean writable = false;
        boolean persisted = false;
        try {
            int rwFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            resolver.takePersistableUriPermission(uri, rwFlags);
            writable = true;
            persisted = true;
        } catch (SecurityException rwError) {
            try {
                resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                persisted = true;
            } catch (SecurityException ignored) {
                persisted = false;
            }
        }

        Uri resolvedUri = uri;
        long sizeBytes = queryFileSize(resolver, uri);

        // If provider only granted temporary permission (e.g. WhatsApp/Gmail share), copy safely into app files/imported_pdfs
        if (!persisted && !"file".equalsIgnoreCase(uri.getScheme())) {
            File localCopy = null;
            try {
                File dir = new File(context.getFilesDir(), "imported_pdfs");
                if (!dir.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    dir.mkdirs();
                }
                localCopy = new File(dir, "vade_" + UUID.randomUUID() + ".pdf");
                try (InputStream in = resolver.openInputStream(uri);
                     OutputStream out = new FileOutputStream(localCopy)) {
                    if (in == null) {
                        //noinspection ResultOfMethodCallIgnored
                        localCopy.delete();
                        return false;
                    }
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    long total = 0L;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        total += n;
                    }
                    out.flush();
                    sizeBytes = total;
                }
                resolvedUri = Uri.fromFile(localCopy);
                writable = true;
            } catch (Exception e) {
                if (localCopy != null && localCopy.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    localCopy.delete();
                }
                return false;
            }
        }

        JSObject payload = new JSObject();
        payload.put("uri", resolvedUri.toString());
        payload.put("fileName", displayName);
        payload.put("fileSizeBytes", sizeBytes);
        payload.put("writable", writable);
        pendingExternalPdf = payload;
        return true;
    }

    static boolean deleteImportedPdfUri(Context context, String uriStr) {
        if (context == null || uriStr == null || uriStr.trim().isEmpty()) {
            return false;
        }
        try {
            Uri uri = Uri.parse(uriStr);
            if ("file".equalsIgnoreCase(uri.getScheme()) && uri.getPath() != null) {
                File allowedDir = new File(context.getFilesDir(), "imported_pdfs").getCanonicalFile();
                File target = new File(uri.getPath()).getCanonicalFile();
                String allowedPrefix = allowedDir.getPath() + File.separator;
                if (target.getPath().startsWith(allowedPrefix) && target.isFile()) {
                    return target.delete();
                }
            }
        } catch (Throwable ignored) {
            return false;
        }
        return false;
    }

    /**
     * Deletes an app-private imported PDF copy strictly confined inside `filesDir/imported_pdfs/`.
     */
    @PluginMethod
    public void deleteImportedPdfFile(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("deleted", false);
            call.resolve(ret);
            return;
        }
        Context ctx = getContext();
        ioExecutor.execute(() -> {
            boolean deleted = deleteImportedPdfUri(ctx, uriStr);
            JSObject ret = new JSObject();
            ret.put("deleted", deleted);
            call.resolve(ret);
        });
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        String displayName = "Clinical_Guideline.pdf";
        try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0) {
                    String n = cursor.getString(nameIdx);
                    if (n != null && !n.trim().isEmpty()) {
                        return n.trim();
                    }
                }
            }
        } catch (Exception ignored) {
            // Fallback to URI path segment
        }
        String lastSegment = uri.getLastPathSegment();
        if (lastSegment != null && !lastSegment.trim().isEmpty()) {
            int slash = lastSegment.lastIndexOf('/');
            return slash >= 0 ? lastSegment.substring(slash + 1) : lastSegment;
        }
        return displayName;
    }

    private static long queryFileSize(ContentResolver resolver, Uri uri) {
        long sizeBytes = 0L;
        try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    sizeBytes = cursor.getLong(sizeIdx);
                }
            }
        } catch (Exception ignored) {
            // Fallback below
        }
        if (sizeBytes <= 0L) {
            try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                if (pfd != null) {
                    sizeBytes = Math.max(0L, pfd.getStatSize());
                }
            } catch (Exception ignored) {
                // Keep 0
            }
        }
        return sizeBytes;
    }

    @PluginMethod
    public void getPendingExternalPdf(PluginCall call) {
        JSObject pending = pendingExternalPdf;
        pendingExternalPdf = null;
        JSObject ret = new JSObject();
        if (pending != null) {
            ret.put("pdf", pending);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void getPendingLaunchTab(PluginCall call) {
        String tab = pendingLaunchTab;
        pendingLaunchTab = null;
        JSObject ret = new JSObject();
        if (tab != null) {
            ret.put("tab", tab);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void pickPdfDocument(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/pdf");
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onPdfPicked");
    }

    private JSObject persistAndBuildPickedPdf(ContentResolver resolver, Uri uri) {
        boolean writable = false;
        try {
            int rwFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            resolver.takePersistableUriPermission(uri, rwFlags);
            writable = true;
        } catch (SecurityException rwError) {
            try {
                resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Document provider granted temporary read permission
            }
        }

        String displayName = queryDisplayName(resolver, uri);
        long sizeBytes = queryFileSize(resolver, uri);

        JSObject item = new JSObject();
        item.put("uri", uri.toString());
        item.put("fileName", displayName);
        item.put("fileSizeBytes", sizeBytes);
        item.put("writable", writable);
        return item;
    }

    @ActivityCallback
    private void onPdfPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled document selection");
            return;
        }

        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("No PDF document URI returned");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        call.resolve(persistAndBuildPickedPdf(resolver, uri));
    }

    @PluginMethod
    public void pickPdfDocuments(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/pdf");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onMultiplePdfsPicked");
    }

    @ActivityCallback
    private void onMultiplePdfsPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled document selection");
            return;
        }

        Intent data = result.getData();
        ContentResolver resolver = getContext().getContentResolver();
        JSArray files = new JSArray();

        ClipData clipData = data.getClipData();
        if (clipData != null && clipData.getItemCount() > 0) {
            for (int i = 0; i < clipData.getItemCount(); i++) {
                ClipData.Item item = clipData.getItemAt(i);
                if (item != null && item.getUri() != null) {
                    try {
                        files.put(persistAndBuildPickedPdf(resolver, item.getUri()));
                    } catch (Exception ignored) {
                        // Skip an unreadable item without aborting remaining selected PDFs
                    }
                }
            }
        } else if (data.getData() != null) {
            try {
                files.put(persistAndBuildPickedPdf(resolver, data.getData()));
            } catch (Exception ignored) {
                // Handled by empty-files check below
            }
        }

        if (files.length() == 0) {
            call.reject("No PDF documents selected");
            return;
        }

        JSObject ret = new JSObject();
        ret.put("files", files);
        call.resolve(ret);
    }

    @PluginMethod
    public void checkUriAccessible(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("accessible", false);
            call.resolve(ret);
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        ioExecutor.execute(() -> {
            boolean accessible = false;
            try {
                Uri uri = Uri.parse(uriStr);
                try (ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r")) {
                    accessible = pfd != null;
                }
            } catch (Exception ignored) {
                accessible = false;
            }
            JSObject ret = new JSObject();
            ret.put("accessible", accessible);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void pickBackupFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onBackupFolderPicked");
    }

    @ActivityCallback
    private void onBackupFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled backup folder selection");
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("No backup folder URI returned");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        try {
            int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            resolver.takePersistableUriPermission(treeUri, flags);
        } catch (SecurityException ignored) {
            // Best-effort persistable tree grant
        }

        String folderName = "Selected Folder";
        try {
            String treeId = DocumentsContract.getTreeDocumentId(treeUri);
            if (treeId != null && !treeId.trim().isEmpty()) {
                int colon = treeId.lastIndexOf(':');
                folderName = colon >= 0 && colon + 1 < treeId.length()
                    ? treeId.substring(colon + 1)
                    : treeId;
            }
        } catch (Exception ignored) {
            // Keep fallback label
        }

        JSObject ret = new JSObject();
        ret.put("uri", treeUri.toString());
        ret.put("folderName", folderName);
        call.resolve(ret);
    }

    @PluginMethod
    public void pickTextbookFolderAndScan(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onTextbookFolderPicked");
    }

    @ActivityCallback
    private void onTextbookFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled textbook folder selection");
            return;
        }
        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("No textbook folder URI returned");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        boolean treeWritable = false;
        try {
            int flags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            resolver.takePersistableUriPermission(treeUri, flags);
            treeWritable = true;
        } catch (SecurityException rwErr) {
            try {
                resolver.takePersistableUriPermission(treeUri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException ignored) {
                // Best-effort persistable tree grant
            }
        }

        resolveScannedFolder(call, resolver, treeUri, treeWritable);
    }

    private boolean hasPersistedWritePermission(ContentResolver resolver, Uri treeUri) {
        try {
            List<UriPermission> perms = resolver.getPersistedUriPermissions();
            if (perms != null) {
                for (UriPermission perm : perms) {
                    if (treeUri.equals(perm.getUri()) && perm.isWritePermission()) {
                        return true;
                    }
                }
            }
        } catch (Throwable ignored) {
            // Fallback below
        }
        return false;
    }

    @PluginMethod
    public void scanSavedTextbookFolder(PluginCall call) {
        String treeUriStr = call.getString("treeUri");
        if (treeUriStr == null || treeUriStr.trim().isEmpty()) {
            call.reject("Missing saved textbook folder URI");
            return;
        }
        try {
            Uri treeUri = Uri.parse(treeUriStr);
            ContentResolver resolver = getContext().getContentResolver();
            boolean treeWritable = hasPersistedWritePermission(resolver, treeUri);
            resolveScannedFolder(call, resolver, treeUri, treeWritable);
        } catch (Exception e) {
            call.reject("Could not scan saved textbook folder: " + e.getMessage());
        }
    }

    private void resolveScannedFolder(
        PluginCall call,
        ContentResolver resolver,
        Uri treeUri,
        boolean treeWritable
    ) {
        ioExecutor.execute(() -> {
            String folderName = "Textbooks Folder";
            String rootDocId;
            try {
                rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                if (rootDocId != null && !rootDocId.trim().isEmpty()) {
                    int colon = rootDocId.lastIndexOf(':');
                    folderName = colon >= 0 && colon + 1 < rootDocId.length()
                        ? rootDocId.substring(colon + 1)
                        : rootDocId;
                }
            } catch (Exception e) {
                call.reject("Invalid Android folder tree URI: " + e.getMessage());
                return;
            }

            JSArray files = new JSArray();
            try {
                scanPdfTreeRecursive(resolver, treeUri, rootDocId, treeWritable, files, 0);
            } catch (Exception e) {
                call.reject("Could not scan folder contents: " + e.getMessage());
                return;
            }

            JSObject ret = new JSObject();
            ret.put("treeUri", treeUri.toString());
            ret.put("folderName", folderName);
            ret.put("files", files);
            call.resolve(ret);
        });
    }

    private void scanPdfTreeRecursive(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        boolean treeWritable,
        JSArray outFiles,
        int depth
    ) {
        if (depth > 5 || outFiles.length() >= 600) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_FLAGS
        };

        try (Cursor cursor = resolver.query(childrenUri, projection, null, null, null)) {
            if (cursor == null) return;
            while (cursor.moveToNext() && outFiles.length() < 600) {
                String docId = cursor.getString(0);
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                long size = cursor.isNull(3) ? 0L : cursor.getLong(3);
                int flags = cursor.isNull(4) ? 0 : cursor.getInt(4);

                if (docId == null) continue;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    scanPdfTreeRecursive(resolver, treeUri, docId, treeWritable, outFiles, depth + 1);
                } else if (
                    (mime != null && mime.toLowerCase().contains("pdf")) ||
                    (name != null && name.toLowerCase().endsWith(".pdf"))
                ) {
                    Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    boolean docWritable = treeWritable
                        && ((flags & DocumentsContract.Document.FLAG_SUPPORTS_WRITE) != 0);
                    JSObject item = new JSObject();
                    item.put("uri", docUri.toString());
                    item.put("fileName", name != null ? name.trim() : "Textbook.pdf");
                    item.put("fileSizeBytes", Math.max(0L, size));
                    item.put("writable", docWritable);
                    outFiles.put(item);
                }
            }
        } catch (Exception ignored) {
            // Skip unreadable subfolder without aborting remaining folder scan
        }
    }

    private OutputStream openWritableStream(ContentResolver resolver, Uri uri) throws Exception {
        try {
            OutputStream out = resolver.openOutputStream(uri, "w");
            if (out != null) return out;
        } catch (IllegalArgumentException | UnsupportedOperationException ignored) {
            // Some OEM / HarmonyOS / cloud providers only accept the default write mode
        }
        return resolver.openOutputStream(uri);
    }

    interface WritableUriOpener {
        OutputStream openOutputStream(Uri uri, String mode) throws IOException;
        ParcelFileDescriptor openFileDescriptor(Uri uri, String mode) throws IOException;
    }

    OutputStream openTruncatingWritableStream(final ContentResolver resolver, Uri uri) throws Exception {
        return openTruncatingWritableStream(new WritableUriOpener() {
            @Override
            public OutputStream openOutputStream(Uri target, String mode) throws IOException {
                return resolver.openOutputStream(target, mode);
            }

            @Override
            public ParcelFileDescriptor openFileDescriptor(Uri target, String mode) throws IOException {
                return resolver.openFileDescriptor(target, mode);
            }
        }, uri);
    }

    OutputStream openTruncatingWritableStream(WritableUriOpener opener, Uri uri) throws Exception {
        String[] truncatingModes = new String[] { "rwt", "wt" };
        for (String mode : truncatingModes) {
            try {
                OutputStream out = opener.openOutputStream(uri, mode);
                if (out != null) return out;
            } catch (IllegalArgumentException | UnsupportedOperationException ignored) {
                // Try next truncating mode supported by this SAF provider
            }
        }

        // Explicit FileChannel truncation fallback so shrunk PDFs never retain trailing stale bytes
        ParcelFileDescriptor pfd = opener.openFileDescriptor(uri, "rw");
        if (pfd != null) {
            try {
                FileOutputStream fos = new FileOutputStream(pfd.getFileDescriptor());
                fos.getChannel().truncate(0L);
                fos.getChannel().position(0L);
                return new OutputStream() {
                    @Override
                    public void write(int b) throws IOException {
                        fos.write(b);
                    }
                    @Override
                    public void write(byte[] b, int off, int len) throws IOException {
                        fos.write(b, off, len);
                    }
                    @Override
                    public void flush() throws IOException {
                        fos.flush();
                    }
                    @Override
                    public void close() throws IOException {
                        try {
                            fos.close();
                        } finally {
                            pfd.close();
                        }
                    }
                };
            } catch (Exception err) {
                try {
                    pfd.close();
                } catch (Exception ignored) {
                    // ignore
                }
                throw new IOException("Provider does not support safe file truncation; use Save As instead.", err);
            }
        }
        throw new IOException("Unable to open truncating write stream for document URI.");
    }

    @PluginMethod
    public void writeFileToBackupFolder(PluginCall call) {
        String treeUriStr = call.getString("treeUri");
        String fileName = call.getString("fileName");
        String content = call.getString("content");
        if (treeUriStr == null || fileName == null || content == null) {
            call.reject("Missing treeUri, fileName, or content");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        ioExecutor.execute(() -> {
            Uri createdUri = null;
            boolean writeSucceeded = false;
            try {
                Uri treeUri = Uri.parse(treeUriStr);
                String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
                Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
                String mime = fileName.toLowerCase().endsWith(".md") ? "text/markdown" : "application/json";
                createdUri = DocumentsContract.createDocument(
                    resolver,
                    parentDocUri,
                    mime,
                    fileName
                );
                if (createdUri == null) {
                    createdUri = DocumentsContract.createDocument(
                        resolver,
                        parentDocUri,
                        "application/octet-stream",
                        fileName
                    );
                }
                if (createdUri == null) {
                    call.reject("Failed to create backup file in selected folder");
                    return;
                }
                byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = openWritableStream(resolver, createdUri)) {
                    if (out == null) {
                        call.reject("Unable to open backup output stream");
                        return;
                    }
                    out.write(bytes);
                    out.flush();
                }
                writeSucceeded = true;

                JSObject ret = new JSObject();
                ret.put("uri", createdUri.toString());
                ret.put("bytesWritten", bytes.length);
                call.resolve(ret);
            } catch (SecurityException se) {
                call.reject("Backup folder permission expired — tap Change Folder to re-link it.", se);
            } catch (Exception e) {
                call.reject("Failed to write auto-backup file: " + e.getMessage(), e);
            } finally {
                if (!writeSucceeded && createdUri != null) {
                    try {
                        DocumentsContract.deleteDocument(resolver, createdUri);
                    } catch (Exception ignored) {
                        // Best-effort cleanup of empty document
                    }
                }
            }
        });
    }

    @PluginMethod
    public void saveBackupDocument(PluginCall call) {
        String fileName = call.getString("fileName", "vade-backup.json");
        String content = call.getString("content");
        if (content == null) {
            call.reject("Missing backup content");
            return;
        }
        Context ctx = getContext();
        File stagedFile = new File(ctx.getCacheDir(), "vade_write_backup_" + UUID.randomUUID() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(stagedFile)) {
            fos.write(content.getBytes(StandardCharsets.UTF_8));
            fos.flush();
        } catch (Exception e) {
            if (stagedFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                stagedFile.delete();
            }
            call.reject("Failed to stage backup file: " + e.getMessage(), e);
            return;
        }

        File previous = pendingBackupTmpFile;
        if (previous != null && previous.exists()) {
            //noinspection ResultOfMethodCallIgnored
            previous.delete();
        }
        markPendingBackupTmpForPicker(ctx, stagedFile);

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        startActivityForResult(call, intent, "onBackupDocumentCreated");
    }

    @ActivityCallback
    private void onBackupDocumentCreated(PluginCall call, ActivityResult result) {
        Context ctx = getContext();
        restorePendingPickerState(ctx);
        File tmpFile = pendingBackupTmpFile;
        clearPendingBackupTmpForPicker(ctx);

        if (call == null) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            return;
        }
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            call.reject("User cancelled backup save");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null || tmpFile == null || !tmpFile.exists()) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            call.reject("No destination file URI returned");
            return;
        }

        ContentResolver resolver = ctx.getContentResolver();
        ioExecutor.execute(() -> {
            try (OutputStream out = openWritableStream(resolver, uri)) {
                if (out == null) {
                    call.reject("Unable to open destination file for writing");
                    return;
                }
                long written = streamFileToOutput(tmpFile, out);

                String displayName = queryDisplayName(resolver, uri);
                JSObject ret = new JSObject();
                ret.put("uri", uri.toString());
                ret.put("fileName", displayName);
                ret.put("bytesWritten", written);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to save backup file: " + e.getMessage(), e);
            } finally {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
            }
        });
    }

    @PluginMethod
    public void pickBackupDocument(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        // Use */* so Android & HarmonyOS file pickers never grey out .json/.gz files stored as octet-stream/text
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "onBackupDocumentPicked");
    }

    /**
     * Picks a backup or `.vade-index.gz` file and returns ONLY its URI, name, and byte size
     * so JS can stream-read it in 1 MB binary chunks via `readRange` without hitting WebView bridge limits.
     */
    @PluginMethod
    public void pickBackupDocumentMeta(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "onBackupDocumentMetaPicked");
    }

    @ActivityCallback
    private void onBackupDocumentMetaPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled backup selection");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("No backup file selected");
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        String displayName = queryDisplayName(resolver, uri);
        long sizeBytes = queryFileSize(resolver, uri);

        JSObject ret = new JSObject();
        ret.put("uri", uri.toString());
        ret.put("fileName", displayName);
        ret.put("fileSizeBytes", Math.max(0L, sizeBytes));
        call.resolve(ret);
    }

    @ActivityCallback
    private void onBackupDocumentPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("User cancelled backup selection");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null) {
            call.reject("No backup file selected");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        final int maxBytes = 64 * 1024 * 1024;
        ioExecutor.execute(() -> {
            try (InputStream in = resolver.openInputStream(uri);
                 ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                if (in == null) {
                    call.reject("Unable to read selected backup file");
                    return;
                }
                byte[] buf = new byte[32 * 1024];
                int n;
                int total = 0;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > maxBytes) {
                        call.reject("Backup file exceeds the 64 MB limit");
                        return;
                    }
                    baos.write(buf, 0, n);
                }
                String content = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                String displayName = queryDisplayName(resolver, uri);

                JSObject ret = new JSObject();
                ret.put("fileName", displayName);
                ret.put("content", content);
                ret.put("bytesRead", total);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to read backup file: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void updateStudyWidget(PluginCall call) {
        String topicTitle = call.getString("topicTitle", "Open Vade for Today's Read");
        String bookSubtitle = call.getString("bookSubtitle", "Offline clinical textbook & recall");
        Integer dueCount = call.getInt("dueCount", 0);
        Integer streakDays = call.getInt("streakDays", 0);

        Context ctx = getContext();
        SharedPreferences prefs = ctx.getSharedPreferences(
            VadeStudyWidgetProvider.PREFS_NAME,
            Context.MODE_PRIVATE
        );
        prefs.edit()
            .putString(VadeStudyWidgetProvider.KEY_TOPIC_TITLE, topicTitle)
            .putString(VadeStudyWidgetProvider.KEY_BOOK_SUBTITLE, bookSubtitle)
            .putInt(VadeStudyWidgetProvider.KEY_DUE_COUNT, dueCount != null ? dueCount : 0)
            .putInt(VadeStudyWidgetProvider.KEY_STREAK_DAYS, streakDays != null ? streakDays : 0)
            .apply();

        VadeStudyWidgetProvider.refreshAllWidgets(ctx);
        call.resolve();
    }

    @PluginMethod
    public void readRange(PluginCall call) {
        String uriStr = call.getString("uri");
        Object rawOffset = call.getData().opt("offset");
        Object rawLength = call.getData().opt("length");

        if (uriStr == null || !(rawOffset instanceof Number) || !(rawLength instanceof Number)) {
            call.reject("Missing uri, offset, or length");
            return;
        }

        final long offset = Math.max(0L, ((Number) rawOffset).longValue());
        final int length = (int) Math.max(0L, Math.min(((Number) rawLength).longValue(), 4L * 1024L * 1024L));
        final Uri uri = Uri.parse(uriStr);
        final ContentResolver resolver = getContext().getContentResolver();

        ioExecutor.execute(() -> {
            try {
                byte[] buf = new byte[length];
                int totalRead = 0;
                IOException lastIoErr = null;
                for (int attempt = 0; attempt < 2; attempt++) {
                    try {
                        CachedReadHandle handle = acquireCachedReadHandle(resolver, uriStr, uri);
                        ByteBuffer buffer = ByteBuffer.wrap(buf);
                        totalRead = 0;
                        while (totalRead < length) {
                            // Positional pread does not mutate shared channel position and avoids reopening Binder FDs
                            int n = handle.channel.read(buffer, offset + totalRead);
                            if (n <= 0) break;
                            totalRead += n;
                        }
                        lastIoErr = null;
                        break;
                    } catch (IOException ioErr) {
                        lastIoErr = ioErr;
                        closeCachedReadHandle(uriStr);
                    }
                }
                if (lastIoErr != null) {
                    // Fallback for virtual/cloud DocumentProviders that do not support seekable FileChannel FDs
                    try (InputStream in = resolver.openInputStream(uri)) {
                        if (in == null) {
                            throw lastIoErr;
                        }
                        long remainingToSkip = offset;
                        byte[] skipBuf = new byte[16 * 1024];
                        while (remainingToSkip > 0) {
                            int toSkip = (int) Math.min(skipBuf.length, remainingToSkip);
                            int skipped = in.read(skipBuf, 0, toSkip);
                            if (skipped <= 0) break;
                            remainingToSkip -= skipped;
                        }
                        totalRead = 0;
                        if (remainingToSkip == 0) {
                            while (totalRead < length) {
                                int n = in.read(buf, totalRead, length - totalRead);
                                if (n <= 0) break;
                                totalRead += n;
                            }
                        }
                    } catch (Exception fallbackErr) {
                        throw lastIoErr;
                    }
                }
                byte[] outBytes = totalRead == length ? buf : Arrays.copyOf(buf, totalRead);

                JSObject ret = new JSObject();
                ret.put("base64", Base64.encodeToString(outBytes, Base64.NO_WRAP));
                ret.put("bytesRead", totalRead);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to read PDF range: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void beginWriteSession(PluginCall call) {
        String sessionId = UUID.randomUUID().toString();
        File tmpFile = new File(getContext().getCacheDir(), "vade_write_" + sessionId + ".tmp");
        pendingWriteFiles.put(sessionId, tmpFile);

        JSObject ret = new JSObject();
        ret.put("sessionId", sessionId);
        call.resolve(ret);
    }

    @PluginMethod
    public void appendWriteChunk(PluginCall call) {
        String sessionId = call.getString("sessionId");
        String base64 = call.getString("base64");
        if (sessionId == null || base64 == null) {
            call.reject("Missing sessionId or base64 chunk");
            return;
        }

        File tmpFile = pendingWriteFiles.get(sessionId);
        if (tmpFile == null) {
            call.reject("Invalid write session");
            return;
        }

        writeSessionExecutor.execute(() -> {
            try {
                byte[] decoded = Base64.decode(base64, Base64.DEFAULT);
                synchronized (tmpFile) {
                    try (FileOutputStream fos = new FileOutputStream(tmpFile, true)) {
                        fos.write(decoded);
                    }
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("Failed to append write chunk: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void commitWriteSession(PluginCall call) {
        String sessionId = call.getString("sessionId");
        String uriStr = call.getString("uri");
        if (sessionId == null || uriStr == null) {
            call.reject("Missing sessionId or uri");
            return;
        }

        File tmpFile = pendingWriteFiles.remove(sessionId);
        if (tmpFile == null || !tmpFile.exists()) {
            call.reject("Staged PDF file not found");
            return;
        }

        Uri uri = Uri.parse(uriStr);
        ContentResolver resolver = getContext().getContentResolver();
        writeSessionExecutor.execute(() -> {
            closeCachedReadHandle(uriStr);
            long written = 0L;
            try (InputStream in = new FileInputStream(tmpFile);
                 OutputStream out = openTruncatingWritableStream(resolver, uri)) {
                if (out == null) {
                    call.reject("Document provider did not grant write stream permission");
                    return;
                }
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();

                JSObject ret = new JSObject();
                ret.put("bytesWritten", written);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to write annotated PDF in place: " + e.getMessage(), e);
            } finally {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
        });
    }

    static final class BackupFileEntry {
        final String docId;
        final String displayName;
        final long lastModified;

        BackupFileEntry(String docId, String displayName, long lastModified) {
            this.docId = docId;
            this.displayName = displayName != null ? displayName : "";
            this.lastModified = lastModified;
        }
    }

    /**
     * Pure retention selector for rolling auto-backups inside a SAF backup folder.
     * Keeps the newest {@code maxRetained} matching files (never pruning {@code currentDocId})
     * and returns the document IDs of older auto-backups to delete.
     */
    static List<String> selectAutoBackupDocIdsToPrune(
        List<BackupFileEntry> entries,
        String currentDocId,
        String prefix,
        int maxRetained
    ) {
        List<String> toDelete = new ArrayList<>();
        if (entries == null || entries.isEmpty() || maxRetained <= 0) {
            return toDelete;
        }
        String normalizedPrefix = (prefix == null || prefix.trim().isEmpty())
            ? "vade-autobackup-"
            : prefix.trim().toLowerCase(java.util.Locale.US);

        List<BackupFileEntry> matching = new ArrayList<>();
        for (BackupFileEntry entry : entries) {
            if (entry == null || entry.docId == null || entry.docId.trim().isEmpty()) continue;
            String lowerName = entry.displayName.toLowerCase(java.util.Locale.US);
            if (lowerName.startsWith(normalizedPrefix) && lowerName.endsWith(".json")) {
                matching.add(entry);
            }
        }

        if (matching.size() <= maxRetained) {
            return toDelete;
        }

        matching.sort((a, b) -> {
            boolean aCur = currentDocId != null && currentDocId.equals(a.docId);
            boolean bCur = currentDocId != null && currentDocId.equals(b.docId);
            if (aCur != bCur) {
                return aCur ? -1 : 1;
            }
            int byTime = Long.compare(b.lastModified, a.lastModified);
            if (byTime != 0) return byTime;
            int byName = b.displayName.compareTo(a.displayName);
            if (byName != 0) return byName;
            return b.docId.compareTo(a.docId);
        });

        int kept = 0;
        for (BackupFileEntry entry : matching) {
            boolean isCurrent = currentDocId != null && currentDocId.equals(entry.docId);
            if (isCurrent) {
                kept++;
                continue;
            }
            if (kept < maxRetained) {
                kept++;
            } else {
                toDelete.add(entry.docId);
            }
        }
        return toDelete;
    }

    static long streamFileToOutput(File srcFile, OutputStream out) throws IOException {
        long written = 0L;
        try (InputStream in = new FileInputStream(srcFile)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                written += n;
            }
            out.flush();
        }
        return written;
    }

    private int pruneOldAutoBackupsInTree(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String currentDocId,
        String prunePrefix,
        int maxRetained
    ) {
        if (maxRetained <= 0) return 0;
        List<BackupFileEntry> entries = new ArrayList<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_MIME_TYPE
        };

        try (Cursor cursor = resolver.query(childrenUri, projection, null, null, null)) {
            if (cursor != null) {
                while (cursor.moveToNext()) {
                    String docId = cursor.getString(0);
                    String name = cursor.getString(1);
                    long lastMod = cursor.isNull(2) ? 0L : cursor.getLong(2);
                    String mime = cursor.getString(3);
                    if (docId == null || DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                        continue;
                    }
                    entries.add(new BackupFileEntry(docId, name, lastMod));
                }
            }
        } catch (Exception ignored) {
            return 0;
        }

        List<String> staleDocIds = selectAutoBackupDocIdsToPrune(entries, currentDocId, prunePrefix, maxRetained);
        int deleted = 0;
        for (String staleId : staleDocIds) {
            try {
                Uri staleUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, staleId);
                if (DocumentsContract.deleteDocument(resolver, staleUri)) {
                    deleted++;
                }
            } catch (Exception ignored) {
                // Best-effort pruning; never fail a completed backup write
            }
        }
        return deleted;
    }

    /**
     * Streams a chunk-staged write session (`beginWriteSession` + `appendWriteChunk`) directly
     * into a newly created document inside the user's persisted SAF backup folder tree,
     * then prunes older rolling auto-backups without ever holding the full JSON in Java heap.
     */
    @PluginMethod
    public void commitWriteSessionToBackupFolder(PluginCall call) {
        String sessionId = call.getString("sessionId");
        String treeUriStr = call.getString("treeUri");
        String fileName = call.getString("fileName");
        String mimeType = call.getString("mimeType", "application/json");
        String prunePrefix = call.getString("prunePrefix", "vade-autobackup-");
        Integer maxRetainedRaw = call.getInt("maxRetainedFiles", 10);
        final int maxRetained = maxRetainedRaw != null ? maxRetainedRaw : 10;

        if (sessionId == null || treeUriStr == null || fileName == null) {
            call.reject("Missing sessionId, treeUri, or fileName");
            return;
        }

        File tmpFile = pendingWriteFiles.remove(sessionId);
        if (tmpFile == null || !tmpFile.exists()) {
            call.reject("Staged backup file not found");
            return;
        }

        ContentResolver resolver = getContext().getContentResolver();
        writeSessionExecutor.execute(() -> {
            Uri createdUri = null;
            boolean writeSucceeded = false;
            try {
                Uri treeUri = Uri.parse(treeUriStr);
                String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
                Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
                String baseMime = mimeType != null ? mimeType.split(";")[0].trim() : "";
                String effectiveMime = !baseMime.isEmpty()
                    ? baseMime
                    : (fileName.toLowerCase().endsWith(".md") ? "text/markdown" : "application/json");

                createdUri = DocumentsContract.createDocument(
                    resolver,
                    parentDocUri,
                    effectiveMime,
                    fileName
                );
                if (createdUri == null) {
                    createdUri = DocumentsContract.createDocument(
                        resolver,
                        parentDocUri,
                        "application/octet-stream",
                        fileName
                    );
                }
                if (createdUri == null) {
                    call.reject("Failed to create backup file in selected folder");
                    return;
                }

                long written;
                try (OutputStream out = openWritableStream(resolver, createdUri)) {
                    if (out == null) {
                        call.reject("Unable to open backup output stream");
                        return;
                    }
                    written = streamFileToOutput(tmpFile, out);
                }
                writeSucceeded = true;

                String createdDocId = null;
                try {
                    createdDocId = DocumentsContract.getDocumentId(createdUri);
                } catch (Exception ignored) {
                    // Best-effort doc ID lookup
                }
                int prunedCount = pruneOldAutoBackupsInTree(
                    resolver,
                    treeUri,
                    treeDocId,
                    createdDocId,
                    prunePrefix,
                    maxRetained
                );

                JSObject ret = new JSObject();
                ret.put("uri", createdUri.toString());
                ret.put("bytesWritten", written);
                ret.put("prunedCount", prunedCount);
                call.resolve(ret);
            } catch (SecurityException se) {
                call.reject("Backup folder permission expired — tap Change Folder to re-link it.", se);
            } catch (Exception e) {
                call.reject("Failed to stream auto-backup file: " + e.getMessage(), e);
            } finally {
                if (!writeSucceeded && createdUri != null) {
                    try {
                        DocumentsContract.deleteDocument(resolver, createdUri);
                    } catch (Exception ignored) {
                        // Best-effort cleanup of empty document
                    }
                }
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
            }
        });
    }

    @PluginMethod
    public void saveWriteSessionAsDocument(PluginCall call) {
        String sessionId = call.getString("sessionId");
        String fileName = call.getString("fileName", "textbook.pdf");
        String mimeType = call.getString("mimeType", "application/pdf");
        File tmpFile = sessionId != null ? pendingWriteFiles.get(sessionId) : null;
        if (sessionId == null || tmpFile == null) {
            call.reject("Staged file not found");
            return;
        }
        markPendingSaveSessionForPicker(getContext(), sessionId, tmpFile);

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        String baseMime = mimeType != null ? mimeType.split(";")[0].trim() : "";
        intent.setType(!baseMime.isEmpty() ? baseMime : "application/octet-stream");
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        startActivityForResult(call, intent, "onStagedDocumentCreated");
    }

    @ActivityCallback
    private void onStagedDocumentCreated(PluginCall call, ActivityResult result) {
        Context ctx = getContext();
        restorePendingPickerState(ctx);
        String sessionId = pendingSaveSessionId;
        clearPendingSaveSessionForPicker(ctx);
        File tmpFile = sessionId != null ? pendingWriteFiles.remove(sessionId) : null;

        if (call == null) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            return;
        }

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            call.reject("User cancelled file save");
            return;
        }
        Uri uri = result.getData().getData();
        if (uri == null || tmpFile == null || !tmpFile.exists()) {
            if (tmpFile != null && tmpFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpFile.delete();
            }
            call.reject("Destination file URI or staged file unavailable");
            return;
        }

        ContentResolver resolver = ctx.getContentResolver();
        writeSessionExecutor.execute(() -> {
            long written = 0L;
            try (InputStream in = new FileInputStream(tmpFile);
                 OutputStream out = openWritableStream(resolver, uri)) {
                if (out == null) {
                    call.reject("Unable to open destination file for writing");
                    return;
                }
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();

                String displayName = queryDisplayName(resolver, uri);
                JSObject ret = new JSObject();
                ret.put("uri", uri.toString());
                ret.put("fileName", displayName);
                ret.put("bytesWritten", written);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Failed to export file: " + e.getMessage(), e);
            } finally {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
            }
        });
    }

    @PluginMethod
    public void abortWriteSession(PluginCall call) {
        String sessionId = call.getString("sessionId");
        if (sessionId != null) {
            if (sessionId.equals(pendingSaveSessionId)) {
                clearPendingSaveSessionForPicker(getContext());
            }
            File tmpFile = pendingWriteFiles.remove(sessionId);
            if (tmpFile != null) {
                writeSessionExecutor.execute(() -> {
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }
                });
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        String mode = call.getString("mode", "auto");
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }
        final int requested;
        if ("landscape".equalsIgnoreCase(mode)) {
            requested = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE;
        } else if ("portrait".equalsIgnoreCase(mode)) {
            requested = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT;
        } else {
            requested = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        }
        activity.runOnUiThread(() -> {
            activity.setRequestedOrientation(requested);
            JSObject ret = new JSObject();
            ret.put("mode", mode);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void setPdfReaderActive(PluginCall call) {
        Boolean active = call.getBoolean("active", false);
        MainActivity.isPdfReaderActive = Boolean.TRUE.equals(active);
        call.resolve();
    }
}
