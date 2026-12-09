package app.moneypilot;

import android.app.Activity;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * MoneyPilot Android 版。
 *
 * 画面は APK 内の assets/www を https://appassets.androidplatform.net/ として WebView に読み込む
 * （ES モジュール・IndexedDB・Web Crypto に安全なオリジンが必要なため。実際の通信は発生しない）。
 * このホスト以外へのリクエストはすべて空の応答で遮断し、マニフェストにも INTERNET 権限を宣言しない。
 * 家計データは WebView の IndexedDB（アプリ専用領域）に保存され、OS の自動バックアップ対象から除外している。
 */
public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String ORIGIN = "https://" + HOST;
    static final String START_URL = ORIGIN + "/index.html#/home";

    private static final int REQ_SAVE = 1;
    private static final int REQ_OPEN = 2;

    private static final Map<String, String> MIME;
    static {
        Map<String, String> m = new HashMap<>();
        m.put("html", "text/html");
        m.put("js", "text/javascript");
        m.put("mjs", "text/javascript");
        m.put("bcmap", "application/octet-stream");
        m.put("css", "text/css");
        m.put("json", "application/json");
        m.put("webmanifest", "application/manifest+json");
        m.put("svg", "image/svg+xml");
        m.put("png", "image/png");
        MIME = Collections.unmodifiableMap(m);
    }

    private WebView web;
    private FrameLayout root;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        setupInsets();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(false);
        s.setUserAgentString(s.getUserAgentString() + " MoneyPilotAndroid/" + versionName());

        web.addJavascriptInterface(new Bridge(), "MoneyPilotAndroid");
        web.setWebViewClient(new LocalClient());
        web.setWebChromeClient(new ChromeClient());

        if (state != null) web.restoreState(state);
        if (web.getUrl() == null) web.loadUrl(START_URL);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            root.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }

    /** Android 15 以降の全画面表示（edge-to-edge）で、システムバーとキーボードに画面が隠れないよう余白を取る */
    private void setupInsets() {
        if (Build.VERSION.SDK_INT < 30) return; // Android 10 以前は OS が余白とキーボードを処理する
        Window w = getWindow();
        w.setDecorFitsSystemWindows(false);
        root.setOnApplyWindowInsetsListener((View v, WindowInsets insets) -> {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsets.CONSUMED;
        });
    }

    private String versionName() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "0";
        }
    }

    // 戻るボタン: 開いているシートを閉じる → 前の画面 → アプリを閉じる
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.mpHandleBack ? window.mpHandleBack() : false)", (String handled) -> {
            if ("true".equals(handled)) return;
            if (web.canGoBack()) web.goBack();
            else finish();
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_OPEN) {
            if (fileCallback != null) {
                fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
                fileCallback = null;
            }
        } else if (req == REQ_SAVE) {
            byte[] bytes = pendingSave;
            pendingSave = null;
            if (result != RESULT_OK || data == null || data.getData() == null || bytes == null) {
                Toast.makeText(this, "保存をキャンセルしました", Toast.LENGTH_SHORT).show();
                return;
            }
            try (OutputStream os = getContentResolver().openOutputStream(data.getData(), "wt")) {
                if (os == null) throw new IOException("保存先を開けません");
                os.write(bytes);
                Toast.makeText(this, "保存しました", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "保存できませんでした: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        }
    }

    /** アプリ画面（assets/www）だけを返す。他のホスト・存在しないパスは通信せずに遮断する */
    private class LocalClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return blocked(403);
            String path = u.getPath();
            if (path == null || path.equals("/")) path = "/index.html";
            if (path.contains("..")) return blocked(400);
            String ext = path.substring(path.lastIndexOf('.') + 1).toLowerCase();
            String mime = MIME.get(ext);
            if (mime == null) return blocked(404);
            try {
                AssetManager am = getAssets();
                InputStream in = am.open("www" + path);
                WebResourceResponse r = new WebResourceResponse(mime, "UTF-8", in);
                Map<String, String> h = new HashMap<>();
                h.put("Cache-Control", "no-store");
                r.setResponseHeaders(h);
                return r;
            } catch (IOException e) {
                return blocked(404);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            // アプリ内の画面遷移のみ許可。外部リンクは開かない（通信しない）
            return !("https".equals(u.getScheme()) && HOST.equals(u.getHost()));
        }

        private WebResourceResponse blocked(int code) {
            WebResourceResponse r = new WebResourceResponse("text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
            r.setStatusCodeAndReasonPhrase(code, code == 404 ? "Not Found" : code == 400 ? "Bad Request" : "Forbidden");
            return r;
        }
    }

    private class ChromeClient extends WebChromeClient {
        @Override
        @SuppressWarnings("deprecation")
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            // accept の拡張子（.csv 等）は Android の MIME 指定と合わないため、全種類から選ばせて内容はアプリ側で検証する
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("*/*");
            try {
                startActivityForResult(i, REQ_OPEN);
            } catch (Exception e) {
                fileCallback = null;
                callback.onReceiveValue(null);
                Toast.makeText(MainActivity.this, "ファイルを選択できません", Toast.LENGTH_LONG).show();
            }
            return true;
        }
    }

    /** JavaScript から呼ばれる窓口。ファイルの保存（バックアップ・CSV）だけを提供する */
    private class Bridge {
        @JavascriptInterface
        public void saveFile(final String filename, final String mime, final String base64) {
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return;
            }
            runOnUiThread(() -> {
                String url = web.getUrl();
                if (url == null || !url.startsWith(ORIGIN + "/")) return; // アプリ画面以外からは受け付けない
                pendingSave = bytes;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                i.putExtra(Intent.EXTRA_TITLE, filename == null ? "moneypilot" : filename.replaceAll("[\\\\/:*?\"<>|]", "_"));
                try {
                    startActivityForResult(i, REQ_SAVE);
                } catch (Exception e) {
                    pendingSave = null;
                    Toast.makeText(MainActivity.this, "保存画面を開けません", Toast.LENGTH_LONG).show();
                }
            });
        }
    }
}
