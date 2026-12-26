package app.omnid.browser.preview;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.widget.*;
import java.util.ArrayList;

public class Browser extends Activity {
    private static final int BASE = 0xff10131c, PANEL = 0xff242938, INK = 0xfff2f4ff;
    private final ArrayList<WebView> tabs = new ArrayList<>();
    private WebView active;
    private FrameLayout viewport;
    private EditText address;
    private Button count, back, forward;
    private ProgressBar progress;
    private View home;
    private boolean work;
    private int accent;

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radius));
        return bg;
    }
    private Button button(String text, String label, Runnable action) {
        Button b = new Button(this);
        b.setAllCaps(false);
        b.setText(text);
        b.setTextColor(INK);
        b.setTextSize(15);
        b.setPadding(dp(4), 0, dp(4), 0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setBackground(rounded(PANEL, 14));
        b.setContentDescription(label);
        b.setOnClickListener(v -> action.run());
        return b;
    }
    private LinearLayout row() {
        LinearLayout row = new LinearLayout(this);
        row.setPadding(dp(6), dp(4), dp(6), dp(4));
        row.setGravity(Gravity.CENTER_VERTICAL);
        return row;
    }
    private void cell(LinearLayout row, View child, float weight) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(48), weight);
        p.setMargins(dp(3), 0, dp(3), 0);
        row.addView(child, p);
    }
    private TextView heading(String text, int size, int color) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(color);
        t.setTextSize(size);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(12), dp(6), dp(12), dp(6));
        return t;
    }
    private View startPage() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackground(new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{work ? 0xff173b44 : 0xff36213c, BASE, 0xff202645}));
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setGravity(Gravity.CENTER);
        body.setPadding(dp(18), dp(18), dp(18), dp(18));
        ImageView mark = new ImageView(this);
        mark.setImageResource(R.drawable.mark);
        body.addView(mark, dp(70), dp(70));
        TextView title = heading("OMNID", 30, INK);
        title.setLetterSpacing(.16f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        body.addView(title);
        body.addView(heading((work ? "Work" : "Personal") + " workspace", 16, accent));
        LinearLayout sites = row();
        cell(sites, button("Google", "Open Google", () -> visit("https://www.google.com/")), 1);
        cell(sites, button("ChatGPT", "Open ChatGPT", () -> visit("https://chatgpt.com/")), 1);
        body.addView(sites);
        body.addView(heading("Android preview  ·  HTTPS only", 13, 0xffbdc3db));
        scroll.addView(body);
        return scroll;
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        work = this instanceof Work;
        accent = work ? 0xff73ebce : 0xffff83a0;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BASE);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, window) -> {
                android.graphics.Insets pad = window.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(pad.left, pad.top, pad.right, pad.bottom);
                return window;
            });
        }
        LinearLayout top = row();
        Button space = button(work ? "Work" : "Personal", "Switch workspace", this::spaces);
        space.setTextColor(accent);
        top.addView(space, dp(84), dp(48));
        address = new EditText(this);
        address.setHint("Search or enter URL");
        address.setTextSize(15);
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        address.setSelectAllOnFocus(true);
        address.setBackground(rounded(PANEL, 18));
        address.setPadding(dp(12), 0, dp(12), 0);
        address.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO && action != EditorInfo.IME_NULL) return false;
            String url = Address.resolve(address.getText().toString());
            if (url == null) address.setError("Enter an HTTPS address or search words");
            else visit(url);
            return true;
        });
        address.setOnFocusChangeListener((v, focus) -> { if (!focus) refresh(); });
        cell(top, address, 1);
        top.addView(button("↻", "Reload", () -> { if (active.getUrl() != null) active.reload(); }), dp(48), dp(48));
        root.addView(top);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        root.addView(progress, -1, dp(3));
        viewport = new FrameLayout(this);
        root.addView(viewport, new LinearLayout.LayoutParams(-1, 0, 1));
        home = startPage();
        LinearLayout tools = row();
        back = button("←", "Go back", () -> active.goBack());
        forward = button("→", "Go forward", () -> active.goForward());
        count = button("1", "Manage tabs", this::tabMenu);
        cell(tools, back, 1);
        cell(tools, forward, 1);
        cell(tools, button("Home", "Open start page", () -> {
            for (WebView tab : tabs) {
                if (tab.getUrl() == null) { select(tab); return; }
            }
            newTab();
        }), 1.4f);
        cell(tools, count, 1);
        cell(tools, button("＋", "New tab", this::newTab), 1);
        root.addView(tools);
        setContentView(root);
        newTab();
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::goBack);
    }

    private void spaces() {
        new AlertDialog.Builder(this).setTitle("Switch workspace")
            .setSingleChoiceItems(new String[]{"Personal", "Work"}, work ? 1 : 0, (dialog, index) -> {
                dialog.dismiss();
                if ((index == 1) != work) startActivity(new Intent(this, work ? Browser.class : Work.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            }).show();
    }
    private void visit(String url) {
        getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
        address.clearFocus();
        home.setVisibility(View.GONE);
        active.setVisibility(View.VISIBLE);
        active.requestFocus();
        address.setText(url);
        active.loadUrl(url);
    }
    private void refresh() {
        if (active == null) return;
        if (!address.hasFocus()) {
            address.setText(active.getUrl());
            address.setSelection(0);
        }
        count.setText(String.valueOf(tabs.size()));
        back.setEnabled(active.canGoBack());
        forward.setEnabled(active.canGoForward());
        back.setAlpha(back.isEnabled() ? 1f : .45f);
        forward.setAlpha(forward.isEnabled() ? 1f : .45f);
        progress.setProgress(active.getProgress());
        progress.setVisibility(active.getUrl() != null && active.getProgress() < 100 ? View.VISIBLE : View.INVISIBLE);
    }
    private void select(WebView next) {
        address.clearFocus();
        if (active != null) active.onPause();
        viewport.removeAllViews();
        active = next;
        boolean blank = active.getUrl() == null;
        active.setVisibility(blank ? View.GONE : View.VISIBLE);
        viewport.addView(active, -1, -1);
        home.setVisibility(blank ? View.VISIBLE : View.GONE);
        viewport.addView(home, -1, -1);
        active.onResume();
        refresh();
    }
    private void newTab() {
        if (tabs.size() >= 12) {
            Toast.makeText(this, "Close a tab first (12 per workspace)", Toast.LENGTH_SHORT).show();
            return;
        }
        WebView page = new WebView(this);
        WebSettings prefs = page.getSettings();
        prefs.setJavaScriptEnabled(true);
        prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false);
        prefs.setAllowContentAccess(false);
        prefs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        prefs.setSafeBrowsingEnabled(true);
        prefs.setBuiltInZoomControls(true);
        prefs.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                return req.isForMainFrame() && !Address.site(req.getUrl().toString());
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                if (active == v) refresh();
            }
            @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                if (active == v) refresh();
            }
            @Override public void onPageFinished(WebView v, String url) {
                if (active == v) refresh();
            }
        });
        page.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int percentage) {
                if (active == v) refresh();
            }
        });
        tabs.add(page);
        select(page);
    }
    private void tabMenu() {
        String[] labels = new String[tabs.size()];
        for (int i = 0; i < tabs.size(); i++) {
            WebView t = tabs.get(i);
            labels[i] = t.getTitle() != null ? t.getTitle() : t.getUrl() != null ? t.getUrl() : "New tab";
        }
        new AlertDialog.Builder(this).setTitle(work ? "Work tabs" : "Personal tabs")
            .setSingleChoiceItems(labels, tabs.indexOf(active), (dialog, index) -> {
                dialog.dismiss();
                select(tabs.get(index));
            }).setNegativeButton("Close current tab", (dialog, which) -> closeTab()).show();
    }
    private void closeTab() {
        WebView old = active;
        int index = tabs.indexOf(old);
        tabs.remove(old);
        viewport.removeAllViews();
        active = null;
        old.destroy();
        if (tabs.isEmpty()) newTab();
        else select(tabs.get(Math.min(index, tabs.size() - 1)));
    }
    private void goBack() {
        if (active.canGoBack()) active.goBack();
        else if (tabs.size() > 1) closeTab();
        else moveTaskToBack(true);
    }
    @Override public void onBackPressed() { goBack(); }
    @Override protected void onPause() {
        if (active != null) active.onPause();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        if (active != null) active.onResume();
    }
    @Override protected void onDestroy() {
        viewport.removeAllViews();
        active = null;
        for (WebView page : tabs) page.destroy();
        tabs.clear();
        super.onDestroy();
    }
}
