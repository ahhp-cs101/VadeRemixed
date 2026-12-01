package com.vade.clinicalreader;

import android.content.Context;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import androidx.test.core.app.ApplicationProvider;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * JVM / Robolectric unit tests for {@link SafPdfPlugin}.
 *
 * Covers:
 * - openTruncatingWritableStream strict truncation via "rwt", "wt" fallback, and ParcelFileDescriptor
 *   FileChannel.truncate(0L) fallback (ensuring shrunk PDFs never retain trailing stale bytes).
 * - openTruncatingWritableStream failing fast with IOException instead of falling back to non-truncating "w".
 * - deleteImportedPdfUri path confinement inside filesDir/imported_pdfs/ (rejecting path traversal / external files).
 * - cleanupResourcesOnDestroy deleting staged pendingWriteFiles and orphaned vade_write_*.tmp cache files.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 34)
public class SafPdfPluginTest {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private Context context;
    private SafPdfPlugin plugin;

    @Before
    public void setUp() {
        context = ApplicationProvider.getApplicationContext();
        plugin = new SafPdfPlugin();
    }

    @After
    public void tearDown() {
        if (plugin != null) {
            plugin.cleanupResourcesOnDestroy(context);
        }
    }

    private static byte[] readAllBytes(File file) throws IOException {
        byte[] data = new byte[(int) file.length()];
        try (FileInputStream in = new FileInputStream(file)) {
            int offset = 0;
            while (offset < data.length) {
                int n = in.read(data, offset, data.length - offset);
                if (n < 0) break;
                offset += n;
            }
        }
        return data;
    }

    private static void writeBytes(File file, byte[] bytes) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
    }

    /**
     * Test double WritableUriOpener backed by a local file, allowing deterministic simulation
     * of OEM/SAF providers that reject specific openOutputStream modes ("rwt", "wt", "rw")
     * without attempting to override final methods on Android's ContentResolver.
     */
    private static class ModeSimulatingOpener implements SafPdfPlugin.WritableUriOpener {
        private final File backingFile;
        private final Set<String> allowedStreamModes;
        private final boolean allowRwPfd;
        String lastUsedStreamMode = null;
        boolean usedRwPfd = false;

        ModeSimulatingOpener(
            File backingFile,
            Set<String> allowedStreamModes,
            boolean allowRwPfd
        ) {
            this.backingFile = backingFile;
            this.allowedStreamModes = allowedStreamModes;
            this.allowRwPfd = allowRwPfd;
        }

        @Override
        public OutputStream openOutputStream(Uri uri, String mode) throws FileNotFoundException {
            if (!allowedStreamModes.contains(mode)) {
                throw new UnsupportedOperationException("Mode not supported by provider: " + mode);
            }
            lastUsedStreamMode = mode;
            // FileOutputStream(file, false) truncates like Android "rwt"/"wt"
            return new FileOutputStream(backingFile, false);
        }

        @Override
        public ParcelFileDescriptor openFileDescriptor(Uri uri, String mode) throws FileNotFoundException {
            if (!allowRwPfd || !"rw".equals(mode)) {
                return null;
            }
            usedRwPfd = true;
            return ParcelFileDescriptor.open(backingFile, ParcelFileDescriptor.MODE_READ_WRITE);
        }
    }

    @Test
    public void openTruncatingWritableStreamTruncatesViaRwtWhenSupported() throws Exception {
        File pdfFile = tempFolder.newFile("rwt_test.pdf");
        byte[] original = new byte[16 * 1024];
        Arrays.fill(original, (byte) 'A');
        writeBytes(pdfFile, original);

        ModeSimulatingOpener opener = new ModeSimulatingOpener(
            pdfFile,
            new HashSet<>(Arrays.asList("rwt", "wt")),
            true
        );

        byte[] smaller = "%PDF-1.7\nshrunk".getBytes(StandardCharsets.UTF_8);
        try (OutputStream out = plugin.openTruncatingWritableStream(opener, Uri.fromFile(pdfFile))) {
            out.write(smaller);
            out.flush();
        }

        assertEquals("rwt", opener.lastUsedStreamMode);
        assertFalse(opener.usedRwPfd);
        assertEquals(smaller.length, pdfFile.length());
        assertArrayEquals(smaller, readAllBytes(pdfFile));
    }

    @Test
    public void openTruncatingWritableStreamFallsBackToWtWhenRwtUnsupported() throws Exception {
        File pdfFile = tempFolder.newFile("wt_test.pdf");
        byte[] original = new byte[8 * 1024];
        Arrays.fill(original, (byte) 'B');
        writeBytes(pdfFile, original);

        ModeSimulatingOpener opener = new ModeSimulatingOpener(
            pdfFile,
            new HashSet<>(Arrays.asList("wt")),
            true
        );

        byte[] smaller = "%PDF-1.7\nwt-mode".getBytes(StandardCharsets.UTF_8);
        try (OutputStream out = plugin.openTruncatingWritableStream(opener, Uri.fromFile(pdfFile))) {
            out.write(smaller);
            out.flush();
        }

        assertEquals("wt", opener.lastUsedStreamMode);
        assertEquals(smaller.length, pdfFile.length());
        assertArrayEquals(smaller, readAllBytes(pdfFile));
    }

    @Test
    public void openTruncatingWritableStreamTruncatesViaFileChannelWhenRwtAndWtUnsupported() throws Exception {
        File pdfFile = tempFolder.newFile("pfd_truncate_test.pdf");
        byte[] original = new byte[24 * 1024];
        Arrays.fill(original, (byte) 'Z');
        writeBytes(pdfFile, original);

        // Neither "rwt" nor "wt" is supported; only "rw" ParcelFileDescriptor is available.
        // Without explicit FileChannel.truncate(0L), overwriting 24 KB with 20 bytes would leave stale 'Z' bytes!
        ModeSimulatingOpener opener = new ModeSimulatingOpener(
            pdfFile,
            new HashSet<>(),
            true
        );

        byte[] smaller = "%PDF-1.7\nexact-bytes".getBytes(StandardCharsets.UTF_8);
        try (OutputStream out = plugin.openTruncatingWritableStream(opener, Uri.fromFile(pdfFile))) {
            out.write(smaller);
            out.flush();
        }

        assertTrue(opener.usedRwPfd);
        assertEquals(smaller.length, pdfFile.length());
        assertArrayEquals(smaller, readAllBytes(pdfFile));
    }

    @Test
    public void openTruncatingWritableStreamThrowsInsteadOfNonTruncatingFallback() throws Exception {
        File pdfFile = tempFolder.newFile("no_truncate_test.pdf");
        byte[] original = "ORIGINAL_BYTES_MUST_STAY_UNCORRUPTED".getBytes(StandardCharsets.UTF_8);
        writeBytes(pdfFile, original);

        // Provider supports only non-truncating "w" (never called) and rejects rwt/wt/rw PFD
        ModeSimulatingOpener opener = new ModeSimulatingOpener(
            pdfFile,
            new HashSet<>(Arrays.asList("w")),
            false
        );

        try {
            plugin.openTruncatingWritableStream(opener, Uri.fromFile(pdfFile));
            fail("Expected IOException when no truncating write mode is available");
        } catch (IOException expected) {
            assertTrue(expected.getMessage().toLowerCase().contains("truncat"));
        }

        // Original file must remain completely untouched
        assertArrayEquals(original, readAllBytes(pdfFile));
    }

    @Test
    public void deleteImportedPdfUriConfinesDeletionStrictlyToImportedPdfsDir() throws Exception {
        File importedDir = new File(context.getFilesDir(), "imported_pdfs");
        assertTrue(importedDir.exists() || importedDir.mkdirs());

        File validCopy = new File(importedDir, "vade_sample.pdf");
        writeBytes(validCopy, "%PDF-1.4".getBytes(StandardCharsets.UTF_8));
        assertTrue(validCopy.exists());

        File outsideFile = new File(context.getFilesDir(), "do_not_delete.pdf");
        writeBytes(outsideFile, "%PDF-1.4".getBytes(StandardCharsets.UTF_8));
        assertTrue(outsideFile.exists());

        // Path traversal attempt targeting outsideFile via imported_pdfs/../do_not_delete.pdf must be rejected
        String traversalUri = "file://" + importedDir.getAbsolutePath() + "/../do_not_delete.pdf";
        assertFalse(SafPdfPlugin.deleteImportedPdfUri(context, traversalUri));
        assertTrue("Outside file must NOT be deleted via traversal", outsideFile.exists());

        // Direct outside file URI must be rejected
        assertFalse(SafPdfPlugin.deleteImportedPdfUri(context, Uri.fromFile(outsideFile).toString()));
        assertTrue(outsideFile.exists());

        // Non-file content:// URI must be rejected
        assertFalse(SafPdfPlugin.deleteImportedPdfUri(context, "content://com.android.externalstorage.documents/document/1"));

        // Valid app-private imported PDF copy must be deleted
        assertTrue(SafPdfPlugin.deleteImportedPdfUri(context, Uri.fromFile(validCopy).toString()));
        assertFalse(validCopy.exists());

        // Cleanup
        //noinspection ResultOfMethodCallIgnored
        outsideFile.delete();
    }

    @Test
    public void cleanupResourcesOnDestroyRemovesStagedAndOrphanedTempFiles() throws Exception {
        File cacheDir = context.getCacheDir();
        assertTrue(cacheDir.exists() || cacheDir.mkdirs());

        File stagedFile = File.createTempFile("vade_write_staged_", ".tmp", cacheDir);
        File orphanedFile = File.createTempFile("vade_write_orphan_", ".tmp", cacheDir);
        File unrelatedCacheFile = File.createTempFile("unrelated_cache_", ".dat", cacheDir);

        plugin.pendingWriteFiles.put("session-1", stagedFile);
        assertTrue(stagedFile.exists());
        assertTrue(orphanedFile.exists());
        assertTrue(unrelatedCacheFile.exists());

        plugin.cleanupResourcesOnDestroy(context);

        assertTrue(plugin.pendingWriteFiles.isEmpty());
        assertFalse("Staged write session file should be deleted", stagedFile.exists());
        assertFalse("Orphaned vade_write_*.tmp cache file should be deleted", orphanedFile.exists());
        assertTrue("Unrelated cache file should remain untouched", unrelatedCacheFile.exists());

        // Cleanup
        //noinspection ResultOfMethodCallIgnored
        unrelatedCacheFile.delete();
    }

    @Test
    public void selectAutoBackupDocIdsToPruneKeepsNewestAndProtectsCurrentAndUnrelatedFiles() {
        java.util.List<SafPdfPlugin.BackupFileEntry> entries = Arrays.asList(
            new SafPdfPlugin.BackupFileEntry("doc-old-1", "vade-autobackup-2026-01-01-0800.json", 1000L),
            new SafPdfPlugin.BackupFileEntry("doc-old-2", "vade-autobackup-2026-01-02-0800.json", 2000L),
            new SafPdfPlugin.BackupFileEntry("doc-mid-3", "vade-autobackup-2026-01-03-0800.json", 3000L),
            new SafPdfPlugin.BackupFileEntry("doc-new-4", "vade-autobackup-2026-01-04-0800.json", 4000L),
            new SafPdfPlugin.BackupFileEntry("doc-cur-5", "vade-autobackup-2026-01-05-0800.json", 5000L),
            new SafPdfPlugin.BackupFileEntry("doc-manual", "vade-backup-manual.json", 500L),
            new SafPdfPlugin.BackupFileEntry("doc-notes", "clinical_notes.md", 100L)
        );

        java.util.List<String> pruned = SafPdfPlugin.selectAutoBackupDocIdsToPrune(
            entries,
            "doc-cur-5",
            "vade-autobackup-",
            3
        );

        assertEquals(Arrays.asList("doc-old-2", "doc-old-1"), pruned);
    }

    @Test
    public void selectAutoBackupDocIdsToPruneNeverDeletesCurrentDocEvenWithStaleTimestamp() {
        java.util.List<SafPdfPlugin.BackupFileEntry> entries = Arrays.asList(
            new SafPdfPlugin.BackupFileEntry("doc-cur", "vade-autobackup-2026-01-05-0800.json", 0L),
            new SafPdfPlugin.BackupFileEntry("doc-a", "vade-autobackup-2026-01-04-0800.json", 4000L),
            new SafPdfPlugin.BackupFileEntry("doc-b", "vade-autobackup-2026-01-03-0800.json", 3000L)
        );

        java.util.List<String> pruned = SafPdfPlugin.selectAutoBackupDocIdsToPrune(
            entries,
            "doc-cur",
            "vade-autobackup-",
            2
        );

        assertFalse("Current newly written backup must never be pruned", pruned.contains("doc-cur"));
        assertEquals(Arrays.asList("doc-b"), pruned);
    }

    @Test
    public void streamFileToOutputCopiesMultiChunkPayloadByteForByte() throws Exception {
        File src = tempFolder.newFile("staged_backup.tmp");
        File dst = tempFolder.newFile("dest_backup.json");
        byte[] payload = new byte[192 * 1024 + 37];
        for (int i = 0; i < payload.length; i++) {
            payload[i] = (byte) (32 + (i % 90));
        }
        writeBytes(src, payload);

        long written;
        try (FileOutputStream out = new FileOutputStream(dst)) {
            written = SafPdfPlugin.streamFileToOutput(src, out);
        }

        assertEquals(payload.length, written);
        assertArrayEquals(payload, readAllBytes(dst));
    }

    @Test
    public void pendingSaveSessionSurvivesActivityDestroyAndRestoresAcrossPluginInstance() throws Exception {
        File cacheDir = context.getCacheDir();
        assertTrue(cacheDir.exists() || cacheDir.mkdirs());

        File activePickerFile = File.createTempFile("vade_write_picker_", ".tmp", cacheDir);
        File orphanFile = File.createTempFile("vade_write_orphan_2_", ".tmp", cacheDir);
        writeBytes(activePickerFile, "%PDF-1.7-active-export".getBytes(StandardCharsets.UTF_8));
        writeBytes(orphanFile, "stale".getBytes(StandardCharsets.UTF_8));

        String sessionId = "save-session-restore-1";
        plugin.pendingWriteFiles.put(sessionId, activePickerFile);
        plugin.markPendingSaveSessionForPicker(context, sessionId, activePickerFile);

        // Simulate Activity destroy while ACTION_CREATE_DOCUMENT file picker is open
        plugin.cleanupResourcesOnDestroy(context);

        assertFalse("Orphaned temp file should still be purged", orphanFile.exists());
        assertTrue("Active picker temp file must survive destroy", activePickerFile.exists());

        // Simulate new SafPdfPlugin instance created on Activity recreation
        SafPdfPlugin recreated = new SafPdfPlugin();
        recreated.restorePendingPickerState(context);
        assertEquals(sessionId, recreated.pendingSaveSessionId);
        assertEquals(
            activePickerFile.getCanonicalPath(),
            recreated.pendingWriteFiles.get(sessionId).getCanonicalPath()
        );

        // Cleanup shared prefs + active file
        context.getSharedPreferences(SafPdfPlugin.PREFS_PENDING_SAVE, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit();
        //noinspection ResultOfMethodCallIgnored
        activePickerFile.delete();
    }

    @Test
    public void resolveConfinedWriteTempFileRejectsTraversalAndWrongPrefix() throws Exception {
        File cacheDir = context.getCacheDir();
        assertTrue(cacheDir.exists() || cacheDir.mkdirs());

        File validTmp = File.createTempFile("vade_write_valid_", ".tmp", cacheDir);
        File wrongPrefix = File.createTempFile("other_file_", ".tmp", cacheDir);
        File outsideCache = new File(context.getFilesDir(), "vade_write_outside.tmp");
        writeBytes(outsideCache, "x".getBytes(StandardCharsets.UTF_8));

        assertTrue(SafPdfPlugin.resolveConfinedWriteTempFile(context, validTmp.getAbsolutePath()) != null);
        assertEquals(null, SafPdfPlugin.resolveConfinedWriteTempFile(context, wrongPrefix.getAbsolutePath()));
        assertEquals(null, SafPdfPlugin.resolveConfinedWriteTempFile(
            context,
            cacheDir.getAbsolutePath() + "/../files/vade_write_outside.tmp"
        ));

        //noinspection ResultOfMethodCallIgnored
        validTmp.delete();
        //noinspection ResultOfMethodCallIgnored
        wrongPrefix.delete();
        //noinspection ResultOfMethodCallIgnored
        outsideCache.delete();
    }
}
