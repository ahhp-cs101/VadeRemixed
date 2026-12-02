package com.vade.clinicalreader;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Vade Native Android PDF Engine Plugin (Stage 1).
 *
 * Uses Android's built-in PdfRenderer + direct SAF ParcelFileDescriptors + bounded
 * multi-volume LRU document pool + zero-Base64 WebP disk cache served via Capacitor's
 * native file asset loader to eliminate WebView PDF rasterization stalls and JS heap bloat.
 */
@CapacitorPlugin(name = "NativePdf")
public class NativePdfPlugin extends Plugin {

    private static final int MAX_OPEN_DOCS = 3;
    private static final int MAX_RENDER_PIXELS = 6_000_000;
    private static final int MIN_RENDER_WIDTH_PX = 160;
    private static final int MAX_RENDER_WIDTH_PX = 2800;
    private static final long MAX_DISK_CACHE_BYTES = 96L * 1024L * 1024L;
    private static final long PRUNE_TARGET_BYTES = 72L * 1024L * 1024L;
    private static final int WEBP_QUALITY = 92;

    private static final class OpenNativeDoc {
        final String uriString;
        final String docHash;
        final ParcelFileDescriptor pfd;
        final PdfRenderer renderer;
        final int pageCount;
        final Object renderLock = new Object();

        OpenNativeDoc(
            String uriString,
            String docHash,
            ParcelFileDescriptor pfd,
            PdfRenderer renderer
        ) {
            this.uriString = uriString;
            this.docHash = docHash;
            this.pfd = pfd;
            this.renderer = renderer;
            this.pageCount = renderer.getPageCount();
        }

        void closeQuietly() {
            synchronized (renderLock) {
                try {
                    renderer.close();
                } catch (Throwable ignored) {
                    // ignore
                }
                try {
                    pfd.close();
                } catch (Throwable ignored) {
                    // ignore
                }
            }
        }
    }

    private static final class PageRenderResult {
        final String filePath;
        final int pageNumber;
        final int pixelWidth;
        final int pixelHeight;
        final int pdfWidthPts;
        final int pdfHeightPts;
        final boolean cacheHit;
        final long elapsedMs;

        PageRenderResult(
            String filePath,
            int pageNumber,
            int pixelWidth,
            int pixelHeight,
            int pdfWidthPts,
            int pdfHeightPts,
            boolean cacheHit,
            long elapsedMs
        ) {
            this.filePath = filePath;
            this.pageNumber = pageNumber;
            this.pixelWidth = pixelWidth;
            this.pixelHeight = pixelHeight;
            this.pdfWidthPts = pdfWidthPts;
            this.pdfHeightPts = pdfHeightPts;
            this.cacheHit = cacheHit;
            this.elapsedMs = elapsedMs;
        }
    }

    private final Object docPoolLock = new Object();
    private final LinkedHashMap<String, OpenNativeDoc> openDocsPool =
        new LinkedHashMap<>(4, 0.75f, true);
    private final ConcurrentHashMap<String, int[]> pagePointSizes = new ConcurrentHashMap<>();
    private final ExecutorService renderExecutor = Executors.newFixedThreadPool(2);
    private final ExecutorService prerenderExecutor = Executors.newSingleThreadExecutor();
    private final AtomicLong activePrerenderGen = new AtomicLong(0);
    private final AtomicInteger writesSincePrune = new AtomicInteger(0);

    private File cacheRootDir;

    @Override
    public void load() {
        super.load();
        cacheRootDir = new File(getContext().getCacheDir(), "vade_pdf_pages");
        if (!cacheRootDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            cacheRootDir.mkdirs();
        }
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        activePrerenderGen.incrementAndGet();
        try {
            prerenderExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        try {
            renderExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // ignore
        }
        closeAllDocs();
    }

    private void closeAllDocs() {
        List<OpenNativeDoc> docs;
        synchronized (docPoolLock) {
            docs = new ArrayList<>(openDocsPool.values());
            openDocsPool.clear();
        }
        for (OpenNativeDoc doc : docs) {
            doc.closeQuietly();
        }
    }

    private OpenNativeDoc acquireOpenDoc(String uriString) throws IOException {
        if (uriString == null || uriString.trim().isEmpty()) {
            throw new IOException("PDF URI is required");
        }
        synchronized (docPoolLock) {
            OpenNativeDoc cached = openDocsPool.get(uriString);
            if (cached != null) {
                return cached;
            }
        }

        Uri uri = Uri.parse(uriString);
        ContentResolver resolver = getContext().getContentResolver();
        ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
        if (pfd == null) {
            throw new IOException("Unable to open PDF descriptor for URI");
        }

        PdfRenderer renderer;
        try {
            renderer = new PdfRenderer(pfd);
        } catch (Throwable err) {
            try {
                pfd.close();
            } catch (Throwable ignored) {
                // ignore
            }
            throw new IOException("PdfRenderer failed to open document: " + err.getMessage(), err);
        }

        OpenNativeDoc fresh = new OpenNativeDoc(uriString, hashUri(uriString), pfd, renderer);
        List<OpenNativeDoc> toEvict = new ArrayList<>();
        synchronized (docPoolLock) {
            OpenNativeDoc raced = openDocsPool.get(uriString);
            if (raced != null) {
                fresh.closeQuietly();
                return raced;
            }
            openDocsPool.put(uriString, fresh);
            while (openDocsPool.size() > MAX_OPEN_DOCS) {
                Iterator<Map.Entry<String, OpenNativeDoc>> it = openDocsPool.entrySet().iterator();
                if (it.hasNext()) {
                    toEvict.add(it.next().getValue());
                    it.remove();
                } else {
                    break;
                }
            }
        }
        for (OpenNativeDoc evicted : toEvict) {
            evicted.closeQuietly();
        }
        return fresh;
    }

    private int[] readOrFetchPagePoints(OpenNativeDoc doc, int pageNumber) throws IOException {
        String key = doc.uriString + "#" + pageNumber;
        int[] cached = pagePointSizes.get(key);
        if (cached != null && cached.length == 2) {
            return cached;
        }
        int pageIndex = pageNumber - 1;
        if (pageIndex < 0 || pageIndex >= doc.pageCount) {
            throw new IOException("Page out of range: " + pageNumber);
        }
        synchronized (doc.renderLock) {
            PdfRenderer.Page page = doc.renderer.openPage(pageIndex);
            try {
                int[] dims = new int[] {
                    Math.max(1, page.getWidth()),
                    Math.max(1, page.getHeight())
                };
                pagePointSizes.put(key, dims);
                return dims;
            } finally {
                page.close();
            }
        }
    }

    private File ensureCacheDir() {
        if (cacheRootDir == null) {
            cacheRootDir = new File(getContext().getCacheDir(), "vade_pdf_pages");
        }
        if (!cacheRootDir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            cacheRootDir.mkdirs();
        }
        return cacheRootDir;
    }

    private File buildPageCacheFile(String docHash, int pageNumber, int clampedWidthPx, boolean isPreview) {
        String name = String.format(
            Locale.US,
            "%s_p%d_w%d_%s.webp",
            docHash,
            pageNumber,
            clampedWidthPx,
            isPreview ? "prev" : "crisp"
        );
        return new File(ensureCacheDir(), name);
    }

    private static int clampRequestedWidth(int requestedWidthPx) {
        return Math.max(MIN_RENDER_WIDTH_PX, Math.min(MAX_RENDER_WIDTH_PX, requestedWidthPx));
    }

    @SuppressWarnings("deprecation")
    private static Bitmap.CompressFormat resolveWebpFormat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Bitmap.CompressFormat.WEBP_LOSSY;
        }
        return Bitmap.CompressFormat.WEBP;
    }

    private PageRenderResult renderOrReadPageInternal(
        String uriString,
        int pageNumber,
        int requestedWidthPx,
        boolean isPreview
    ) throws IOException {
        long startNs = System.nanoTime();
        OpenNativeDoc doc = acquireOpenDoc(uriString);
        if (pageNumber < 1 || pageNumber > doc.pageCount) {
            throw new IOException("Page " + pageNumber + " out of range (1.." + doc.pageCount + ")");
        }

        int targetWidthPx = clampRequestedWidth(requestedWidthPx);
        File outFile = buildPageCacheFile(doc.docHash, pageNumber, targetWidthPx, isPreview);

        if (outFile.exists() && outFile.length() > 0) {
            BitmapFactory.Options boundsOpts = new BitmapFactory.Options();
            boundsOpts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(outFile.getAbsolutePath(), boundsOpts);
            if (boundsOpts.outWidth > 0 && boundsOpts.outHeight > 0) {
                //noinspection ResultOfMethodCallIgnored
                outFile.setLastModified(System.currentTimeMillis());
                int[] pts = readOrFetchPagePoints(doc, pageNumber);
                long elapsedMs = Math.max(0L, (System.nanoTime() - startNs) / 1_000_000L);
                return new PageRenderResult(
                    outFile.getAbsolutePath(),
                    pageNumber,
                    boundsOpts.outWidth,
                    boundsOpts.outHeight,
                    pts[0],
                    pts[1],
                    true,
                    elapsedMs
                );
            }
        }

        int[] renderedMeta = new int[4]; // [pxW, pxH, ptsW, ptsH]
        Bitmap bitmap = null;
        try {
            synchronized (doc.renderLock) {
                PdfRenderer.Page page = doc.renderer.openPage(pageNumber - 1);
                try {
                    int ptsW = Math.max(1, page.getWidth());
                    int ptsH = Math.max(1, page.getHeight());
                    pagePointSizes.put(doc.uriString + "#" + pageNumber, new int[] { ptsW, ptsH });

                    double aspect = (double) ptsH / (double) ptsW;
                    int pxW = targetWidthPx;
                    int pxH = Math.max(1, (int) Math.round(pxW * aspect));
                    long pixelBudget = (long) pxW * (long) pxH;
                    if (pixelBudget > MAX_RENDER_PIXELS) {
                        double down = Math.sqrt((double) MAX_RENDER_PIXELS / (double) pixelBudget);
                        pxW = Math.max(1, (int) Math.floor(pxW * down));
                        pxH = Math.max(1, (int) Math.floor(pxH * down));
                    }

                    bitmap = Bitmap.createBitmap(pxW, pxH, Bitmap.Config.ARGB_8888);
                    bitmap.eraseColor(Color.WHITE);
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);

                    renderedMeta[0] = pxW;
                    renderedMeta[1] = pxH;
                    renderedMeta[2] = ptsW;
                    renderedMeta[3] = ptsH;
                } finally {
                    page.close();
                }
            }

            File tmpFile = new File(outFile.getParentFile(), outFile.getName() + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmpFile)) {
                if (!bitmap.compress(resolveWebpFormat(), WEBP_QUALITY, fos)) {
                    throw new IOException("Failed to compress rendered PDF bitmap");
                }
                fos.flush();
            }
            if (outFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
            }
            if (!tmpFile.renameTo(outFile)) {
                throw new IOException("Failed to commit rendered page file");
            }
        } finally {
            if (bitmap != null && !bitmap.isRecycled()) {
                bitmap.recycle();
            }
        }

        if (writesSincePrune.incrementAndGet() >= 10) {
            writesSincePrune.set(0);
            pruneDiskCacheIfNeeded();
        }

        long elapsedMs = Math.max(0L, (System.nanoTime() - startNs) / 1_000_000L);
        return new PageRenderResult(
            outFile.getAbsolutePath(),
            pageNumber,
            renderedMeta[0],
            renderedMeta[1],
            renderedMeta[2],
            renderedMeta[3],
            false,
            elapsedMs
        );
    }

    private void pruneDiskCacheIfNeeded() {
        File dir = ensureCacheDir();
        File[] files = dir.listFiles((d, name) -> name.endsWith(".webp"));
        if (files == null || files.length == 0) return;

        long totalBytes = 0L;
        for (File f : files) {
            totalBytes += f.length();
        }
        if (totalBytes <= MAX_DISK_CACHE_BYTES) {
            return;
        }

        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (File f : files) {
            if (totalBytes <= PRUNE_TARGET_BYTES) break;
            long len = f.length();
            if (f.delete()) {
                totalBytes -= len;
            }
        }
    }

    private static String hashUri(String uriString) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(uriString.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(16);
            for (int i = 0; i < 8 && i < digest.length; i++) {
                sb.append(String.format(Locale.US, "%02x", digest[i] & 0xff));
            }
            return sb.toString();
        } catch (Throwable err) {
            return Integer.toHexString(uriString.hashCode());
        }
    }

    @PluginMethod
    public void ping(PluginCall call) {
        JSObject res = new JSObject();
        res.put("available", true);
        res.put("engine", "native-android-pdfrenderer");
        res.put("maxOpenDocs", MAX_OPEN_DOCS);
        res.put("cacheDir", ensureCacheDir().getAbsolutePath());
        call.resolve(res);
    }

    @PluginMethod
    public void openDocument(PluginCall call) {
        String uri = call.getString("uri", "");
        if (uri == null || uri.trim().isEmpty()) {
            call.reject("uri is required");
            return;
        }
        renderExecutor.execute(() -> {
            try {
                OpenNativeDoc doc = acquireOpenDoc(uri);
                JSObject res = new JSObject();
                res.put("uri", uri);
                res.put("pageCount", doc.pageCount);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Failed to open native PDF document: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void renderPage(PluginCall call) {
        String uri = call.getString("uri", "");
        int pageNumber = call.getInt("pageNumber", 1);
        int pixelWidth = call.getInt("pixelWidth", 900);
        boolean isPreview = Boolean.TRUE.equals(call.getBoolean("isPreview", false));

        if (uri == null || uri.trim().isEmpty()) {
            call.reject("uri is required");
            return;
        }

        renderExecutor.execute(() -> {
            try {
                PageRenderResult result = renderOrReadPageInternal(uri, pageNumber, pixelWidth, isPreview);
                JSObject res = new JSObject();
                res.put("filePath", result.filePath);
                res.put("pageNumber", result.pageNumber);
                res.put("pixelWidth", result.pixelWidth);
                res.put("pixelHeight", result.pixelHeight);
                res.put("pdfWidthPts", result.pdfWidthPts);
                res.put("pdfHeightPts", result.pdfHeightPts);
                res.put("cacheHit", result.cacheHit);
                res.put("elapsedMs", result.elapsedMs);
                call.resolve(res);
            } catch (Throwable err) {
                call.reject("Native PDF render failed: " + err.getMessage());
            }
        });
    }

    @PluginMethod
    public void prerenderPages(PluginCall call) {
        String uri = call.getString("uri", "");
        int centerPage = call.getInt("centerPage", 1);
        int radius = Math.max(1, Math.min(3, call.getInt("radius", 1)));
        int pixelWidth = call.getInt("pixelWidth", 900);

        if (uri == null || uri.trim().isEmpty()) {
            call.reject("uri is required");
            return;
        }

        final long myGen = activePrerenderGen.incrementAndGet();
        prerenderExecutor.execute(() -> {
            try {
                if (activePrerenderGen.get() != myGen) return;
                OpenNativeDoc doc = acquireOpenDoc(uri);
                for (int offset = 1; offset <= radius; offset++) {
                    int[] candidates = new int[] { centerPage + offset, centerPage - offset };
                    for (int pg : candidates) {
                        if (activePrerenderGen.get() != myGen) return;
                        if (pg < 1 || pg > doc.pageCount) continue;
                        File cached = buildPageCacheFile(
                            doc.docHash,
                            pg,
                            clampRequestedWidth(pixelWidth),
                            false
                        );
                        if (!cached.exists() || cached.length() == 0) {
                            renderOrReadPageInternal(uri, pg, pixelWidth, false);
                        }
                    }
                }
            } catch (Throwable ignored) {
                // Pre-render failures are strictly non-fatal
            }
        });

        JSObject res = new JSObject();
        res.put("queued", true);
        call.resolve(res);
    }

    @PluginMethod
    public void closeDocument(PluginCall call) {
        String uri = call.getString("uri", "");
        if (uri == null || uri.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("closed", false);
            call.resolve(res);
            return;
        }
        OpenNativeDoc removed;
        synchronized (docPoolLock) {
            removed = openDocsPool.remove(uri);
        }
        if (removed != null) {
            removed.closeQuietly();
        }
        JSObject res = new JSObject();
        res.put("closed", removed != null);
        call.resolve(res);
    }

    @PluginMethod
    public void clearCache(PluginCall call) {
        activePrerenderGen.incrementAndGet();
        renderExecutor.execute(() -> {
            long clearedBytes = 0L;
            File dir = ensureCacheDir();
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    long len = f.length();
                    if (f.delete()) {
                        clearedBytes += len;
                    }
                }
            }
            pagePointSizes.clear();
            JSObject res = new JSObject();
            res.put("clearedBytes", clearedBytes);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void getStats(PluginCall call) {
        int openDocsCount;
        synchronized (docPoolLock) {
            openDocsCount = openDocsPool.size();
        }
        File dir = ensureCacheDir();
        File[] files = dir.listFiles((d, name) -> name.endsWith(".webp"));
        int cachedFilesCount = files != null ? files.length : 0;
        long cachedBytes = 0L;
        if (files != null) {
            for (File f : files) {
                cachedBytes += f.length();
            }
        }
        JSObject res = new JSObject();
        res.put("openDocsCount", openDocsCount);
        res.put("cachedFilesCount", cachedFilesCount);
        res.put("cachedBytes", cachedBytes);
        call.resolve(res);
    }
}
