package com.vade.clinicalreader;

import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.os.Bundle;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;
import java.io.File;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    public static volatile boolean isPdfReaderActive = false;

    private static final int MENU_ID_VADE_HIGHLIGHT = 91001;
    private static final int MENU_ID_VADE_MAKE_CARD = 91002;
    private static final String BOOT_PREFS = "vade_native_boot";
    private static final String KEY_LAST_CLEANED_VERSION = "last_cleaned_sw_version";
    private static final Set<String> ALLOWED_LAUNCH_TABS = new HashSet<>(
        Arrays.asList("today", "library", "notebook", "review")
    );

    @Override
    public void onCreate(Bundle savedInstanceState) {
        boolean upgradedVersion = purgeStaleWebViewServiceWorkersOnUpgrade();
        registerPlugin(SafPdfPlugin.class);
        registerPlugin(NativeSearchPlugin.class);
        registerPlugin(NativePdfPlugin.class);
        registerPlugin(NativeTtsPlugin.class);
        super.onCreate(savedInstanceState);

        if (upgradedVersion && bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().clearCache(true);
        }

        handleIncomingIntent(getIntent());

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge == null || bridge.getWebView() == null) {
                    moveTaskToBack(true);
                    return;
                }
                WebView webView = bridge.getWebView();
                webView.evaluateJavascript(
                    "(function(){ return typeof window.__vadeHandleBack === 'function' ? Boolean(window.__vadeHandleBack()) : false; })()",
                    value -> {
                        if (!"true".equals(value)) {
                            moveTaskToBack(true);
                        }
                    }
                );
            }
        });
    }

    /**
     * Clears only stale Chromium Service Worker / CacheStorage files on APK version upgrades
     * BEFORE WebView boots, so old hashed web bundles can never hijack local Capacitor assets
     * and cause a blank dark screen. Strictly leaves IndexedDB and Local Storage untouched.
     */
    @SuppressWarnings("deprecation")
    private boolean purgeStaleWebViewServiceWorkersOnUpgrade() {
        try {
            long currentVersion = 1L;
            PackageInfo pkg = getPackageManager().getPackageInfo(getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                currentVersion = pkg.getLongVersionCode();
            } else {
                currentVersion = pkg.versionCode;
            }

            SharedPreferences prefs = getSharedPreferences(BOOT_PREFS, MODE_PRIVATE);
            long lastCleaned = prefs.getLong(KEY_LAST_CLEANED_VERSION, -1L);
            if (lastCleaned == currentVersion) {
                return false;
            }

            File dataDir = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N
                ? getDataDir()
                : getFilesDir().getParentFile();
            if (dataDir != null) {
                File webViewDefault = new File(new File(dataDir, "app_webview"), "Default");
                deleteRecursively(new File(webViewDefault, "Service Worker"));
                deleteRecursively(new File(webViewDefault, "CacheStorage"));
                deleteRecursively(new File(webViewDefault, "Code Cache"));
            }

            prefs.edit().putLong(KEY_LAST_CLEANED_VERSION, currentVersion).apply();
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) {
            return;
        }

        // Handle home-screen widget tab launch with strict allowlist validation + JS string escaping
        String rawLaunchTab = intent.getStringExtra("vade_launch_tab");
        if (rawLaunchTab != null) {
            String normalizedTab = rawLaunchTab.trim().toLowerCase(java.util.Locale.US);
            if (ALLOWED_LAUNCH_TABS.contains(normalizedTab)) {
                SafPdfPlugin.storePendingLaunchTab(normalizedTab);
                String safeQuotedTab = JSONObject.quote(normalizedTab);
                dispatchJsEvent("if (typeof window.__vadeLaunchTab === 'function') { window.__vadeLaunchTab(" + safeQuotedTab + "); }");
            }
        }

        // Handle Open-With (ACTION_VIEW) or Share-To (ACTION_SEND) PDF intent off the main thread
        SafPdfPlugin.storeIncomingPdfIntentAsync(getApplicationContext(), intent, () ->
            dispatchJsEvent("if (typeof window.__vadeIncomingPdf === 'function') { window.__vadeIncomingPdf(); }")
        );
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        super.onActionModeStarted(mode);
        if (!isPdfReaderActive || mode == null) {
            return;
        }
        Menu menu = mode.getMenu();
        if (menu == null) {
            return;
        }

        if (menu.findItem(MENU_ID_VADE_HIGHLIGHT) == null) {
            MenuItem highlightItem = menu.add(Menu.NONE, MENU_ID_VADE_HIGHLIGHT, 0, "Highlight");
            highlightItem.setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS);
            highlightItem.setOnMenuItemClickListener(item -> {
                dispatchPdfContextAction("highlight");
                mode.finish();
                return true;
            });
        }

        if (menu.findItem(MENU_ID_VADE_MAKE_CARD) == null) {
            MenuItem cardItem = menu.add(Menu.NONE, MENU_ID_VADE_MAKE_CARD, 1, "Make Card");
            cardItem.setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
            cardItem.setOnMenuItemClickListener(item -> {
                dispatchPdfContextAction("highlight_card");
                mode.finish();
                return true;
            });
        }
    }

    private void dispatchPdfContextAction(String action) {
        dispatchJsEvent("if (typeof window.__vadeContextAction === 'function') { window.__vadeContextAction('" + action + "'); }");
    }

    private void dispatchJsEvent(String jsBody) {
        if (bridge == null || bridge.getWebView() == null) {
            return;
        }
        WebView webView = bridge.getWebView();
        webView.post(() -> webView.evaluateJavascript("(function(){" + jsBody + "})()", null));
    }
}
