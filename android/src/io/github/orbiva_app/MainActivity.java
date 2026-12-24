package io.github.orbiva_app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;

/**
 * O app do Orbiva: a página do site em tela cheia, com o que o navegador embutido não faz sozinho
 * (câmera, escolha de fotos, fala, tela travada de lado e o botão Voltar).
 *
 * A conversa com a página usa uma porta de mensagens entregue só ao endereço do Orbiva (js/device.js).
 * Os sites abertos dentro dele, em quadros, não têm acesso a ela.
 */
public final class MainActivity extends Activity {
    private static final String HOST = "orbiva-app.github.io", ORIGIN = "https://" + HOST, HOME = ORIGIN + "/";
    private static final int ASK_CAMERA = 1, ASK_MIC = 2, PICK = 3, NIGHT = 0xFF04060F;

    private FrameLayout root;
    private WebView web;
    private View offline;
    private WebMessagePort port;
    private PermissionRequest camera;
    private ValueCallback<Uri[]> files;
    private SpeechRecognizer ear;
    private String waitingLang;
    private boolean failed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams p = getWindow().getAttributes();
            p.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30 ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(p);
        }
        root = new FrameLayout(this);
        root.setBackgroundColor(NIGHT);
        setContentView(root);
        openPage();
        immersive();
    }

    /* ---- página ---- */

    private void openPage() {
        failed = false;
        web = new WebView(this);
        web.setBackgroundColor(NIGHT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " OrbivaApp/1");
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);      // o player do YouTube guarda as preferências dele assim
        web.setWebViewClient(new Page());
        web.setWebChromeClient(new Chrome());
        root.addView(web, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(HOME);
    }

    private void closePage() {
        port = null;
        if (web == null) return;
        root.removeView(web);
        web.destroy();
        web = null;
    }

    private static boolean ours(Uri u) { return u != null && "https".equals(u.getScheme()) && HOST.equals(u.getHost()); }

    private final class Page extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!r.isForMainFrame() || ours(u)) return false;
            // Outro endereço no lugar do Orbiva: abre no navegador do celular.
            if ("https".equals(u.getScheme()) || "http".equals(u.getScheme())) {
                try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (ActivityNotFoundException e) { /* sem navegador */ }
            }
            return true;
        }
        @Override public void onPageStarted(WebView v, String url, Bitmap icon) { port = null; }
        @Override public void onPageFinished(WebView v, String url) {
            if (failed || port != null || !ours(Uri.parse(url))) return;
            WebMessagePort[] ends = v.createWebMessageChannel();
            port = ends[0];
            port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
                @Override public void onMessage(WebMessagePort from, WebMessage m) { hear(m.getData()); }
            });
            v.postWebMessage(new WebMessage("orbiva", new WebMessagePort[] { ends[1] }), Uri.parse(ORIGIN));
        }
        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) showOffline(); }
        /** O Android encerrou a página para liberar memória: começa outra em vez de fechar o app. */
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            closePage();
            openPage();
            return true;
        }
    }

    private void showOffline() {
        failed = true;
        if (offline != null) return;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(NIGHT);
        int gap = Math.round(14 * getResources().getDisplayMetrics().density);
        TextView title = new TextView(this), text = new TextView(this);
        title.setText(R.string.sem_rede); title.setTextSize(24); title.setTextColor(0xFFFFFFFF); title.setGravity(Gravity.CENTER);
        text.setText(R.string.sem_rede_texto); text.setTextSize(16); text.setTextColor(0xFFAAB4C8); text.setGravity(Gravity.CENTER); text.setPadding(gap, gap, gap, gap * 2);
        Button again = new Button(this);
        again.setText(R.string.tentar);
        again.setOnClickListener(v -> { root.removeView(offline); offline = null; closePage(); openPage(); });
        box.addView(title);
        box.addView(text);
        box.addView(again, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        offline = box;
        root.addView(offline, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    /* ---- câmera e fotos ---- */

    private final class Chrome extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest r) {
            boolean video = false;
            for (String k : r.getResources()) video |= PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(k);
            if (!video || !ours(r.getOrigin())) { r.deny(); return; }           // só a página do Orbiva, e só a câmera
            if (has(Manifest.permission.CAMERA)) { r.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE }); return; }
            if (camera != null) camera.deny();
            camera = r;
            requestPermissions(new String[] { Manifest.permission.CAMERA }, ASK_CAMERA);
        }
        @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (camera == r) camera = null; }
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> back, FileChooserParams p) {
            if (files != null) files.onReceiveValue(null);
            files = back;
            try { startActivityForResult(p.createIntent(), PICK); return true; } catch (ActivityNotFoundException e) { files = null; return false; }
        }
        /** Sem isto, a câmera aparece com um botão de play cinza até a primeira imagem. */
        @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }
    }

    private boolean has(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == ASK_CAMERA && camera != null) {
            if (ok) camera.grant(new String[] { PermissionRequest.RESOURCE_VIDEO_CAPTURE }); else camera.deny();
            camera = null;
        } else if (code == ASK_MIC && waitingLang != null) {
            String lang = waitingLang;
            waitingLang = null;
            if (ok) listen(lang); else speech("error", null, "not-allowed");
        }
        immersive();
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK || files == null) return;
        files.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        files = null;
    }

    /* ---- conversa com a página ---- */

    private void hear(String text) {
        try {
            JSONObject m = new JSONObject(text);
            switch (m.optString("cmd")) {
                case "landscape": setRequestedOrientation(m.optBoolean("on") ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_SENSOR); break;
                case "listen": listen(m.optString("lang", "pt-BR")); break;
                case "listen-stop": if (ear != null) ear.stopListening(); break;
                case "listen-cancel": if (ear != null) ear.cancel(); break;
                case "exit": finishAndRemoveTask(); break;
                default: break;
            }
        } catch (JSONException e) { /* mensagem desconhecida */ }
    }

    private void tell(JSONObject m) { if (port != null) port.postMessage(new WebMessage(m.toString())); }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (port == null) { finish(); return; }
        try { tell(new JSONObject().put("ev", "back")); } catch (JSONException e) { finish(); }
    }

    /* ---- fala ---- */

    private void listen(String lang) {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { speech("error", null, "service-not-allowed"); return; }
        if (!has(Manifest.permission.RECORD_AUDIO)) {
            waitingLang = lang;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, ASK_MIC);
            return;
        }
        if (ear == null) { ear = SpeechRecognizer.createSpeechRecognizer(this); ear.setRecognitionListener(new Ear()); }
        ear.cancel();
        ear.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3));
    }

    private void speech(String type, ArrayList<String> text, String error) {
        try {
            JSONObject m = new JSONObject().put("ev", "speech").put("type", type);
            if (text != null) m.put("text", new JSONArray(text));
            if (error != null) m.put("error", error);
            tell(m);
        } catch (JSONException e) { /* nunca acontece com estes tipos */ }
    }

    private final class Ear implements RecognitionListener {
        private ArrayList<String> words(Bundle b) { ArrayList<String> w = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); return w == null ? new ArrayList<>() : w; }
        @Override public void onReadyForSpeech(Bundle b) { speech("start", null, null); }
        @Override public void onPartialResults(Bundle b) { ArrayList<String> w = words(b); if (!w.isEmpty() && !w.get(0).isEmpty()) speech("partial", w, null); }
        @Override public void onResults(Bundle b) { speech("final", words(b), null); }
        @Override public void onError(int code) {
            String e;
            switch (code) {
                case SpeechRecognizer.ERROR_NO_MATCH: case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: e = "no-speech"; break;
                case SpeechRecognizer.ERROR_NETWORK: case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: case SpeechRecognizer.ERROR_SERVER: e = "network"; break;
                case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: e = "not-allowed"; break;
                case 12: case 13: e = "service-not-allowed"; break;              // idioma sem suporte, ou ainda não baixado
                default: e = "audio-capture";
            }
            speech("error", null, e);
        }
        @Override public void onBeginningOfSpeech() { }
        @Override public void onRmsChanged(float db) { }
        @Override public void onBufferReceived(byte[] b) { }
        @Override public void onEndOfSpeech() { }
        @Override public void onEvent(int type, Bundle b) { }
    }

    /* ---- tela cheia e vida do app ---- */

    @SuppressWarnings("deprecation")
    private void immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            c.hide(WindowInsets.Type.systemBars());
        } else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override public void onWindowFocusChanged(boolean on) { super.onWindowFocusChanged(on); if (on) immersive(); }
    @Override protected void onPause() { if (ear != null) ear.cancel(); if (web != null) web.onPause(); super.onPause(); }
    @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
    @Override protected void onDestroy() { if (ear != null) ear.destroy(); closePage(); super.onDestroy(); }
}
