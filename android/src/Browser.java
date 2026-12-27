package app.omnid.browser.preview;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.text.TextUtils;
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
    private Button count;
    private ImageButton back, forward, reload;
    private ProgressBar progress;
    private View home;
    private boolean work;
    private int accent;
    private android.content.SharedPreferences shieldPrefs;
    private Shield shield;
    private ImageButton shieldButton;
    private int updateGeneration;

    private void startShield() {
        shieldPrefs = getSharedPreferences(work ? "work-shield" : "personal-shield", MODE_PRIVATE);
        try {
            shield = new Shield(Shield.read(getAssets().open("shield-hosts.txt")));
        } catch (java.io.IOException e) { throw new IllegalStateException(e); }
        shield.configure(shieldPrefs.getInt("mode", 1), shieldPrefs.getStringSet("allowed", java.util.Collections.emptySet()));
        if (shieldPrefs.getBoolean("updates", false)) {
            try { shield.update(shieldPrefs.getString("extra", "")); }
            catch (IllegalArgumentException ignored) { shieldPrefs.edit().remove("updated").remove("extra").apply(); }
            updateShield();
        }
    }
    private void updateShield() {
        if (System.currentTimeMillis() - shieldPrefs.getLong("updated", 0) < 86400000L) return;
        int generation = ++updateGeneration;
        new Thread(() -> {
            java.net.HttpURLConnection connection = null;
            try {
                connection = (java.net.HttpURLConnection) new java.net.URL(
                    "https://raw.githubusercontent.com/Xyro515/OMNID/main/src/shield-hosts.txt").openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(5000);
                connection.setReadTimeout(5000);
                if (connection.getResponseCode() != 200) return;
                String text = Shield.read(connection.getInputStream());
                new Shield(text); // Validate the entire list before replacing the cache.
                runOnUiThread(() -> {
                    if (generation != updateGeneration || isDestroyed()) return;
                    shield.update(text);
                    shieldPrefs.edit().putString("extra", text).putLong("updated", System.currentTimeMillis()).apply();
                });
            } catch (java.io.IOException | IllegalArgumentException ignored) {
                // Offline or invalid list. Continue using the last known rules.
            } finally { if (connection != null) connection.disconnect(); }
        }, "Shield rules").start();
    }
    private void shieldMenu() {
        WebView owner = active;
        String site = Shield.origin(owner.getUrl());
        int mode = shieldPrefs.getInt("mode", 1);
        java.util.Set<String> allowed = new java.util.HashSet<>(shieldPrefs.getStringSet("allowed", java.util.Collections.emptySet()));
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(20), dp(8), dp(20), dp(8));
        panel.addView(heading((work ? "Work" : "Personal") + "  /  " + shield.total() + " blocked this session", 14, accent));
        RadioGroup modes = new RadioGroup(this);
        String[] names = {"Off", "Standard", "Strict"};
        for (int i = 0; i < names.length; i++) {
            RadioButton option = new RadioButton(this);
            option.setId(View.generateViewId());
            option.setText(names[i]);
            option.setMinHeight(dp(48));
            modes.addView(option);
            if (mode == i) modes.check(option.getId());
        }
        panel.addView(modes);
        panel.addView(heading("Standard blocks known ads and trackers. Strict adds analytics and page filters that may break sites.", 13, INK));
        CheckBox allow = new CheckBox(this);
        if (site != null) {
            panel.addView(heading(site + "  /  " + shield.count(site) + " blocked", 13, accent));
            allow.setText("Allow ads and trackers here");
            allow.setMinHeight(dp(48));
            allow.setChecked(allowed.contains(Shield.key(site)));
            panel.addView(allow);
        }
        CheckBox updates = new CheckBox(this);
        updates.setText("Check GitHub for rules on startup (daily)");
        updates.setMinHeight(dp(48));
        updates.setChecked(shieldPrefs.getBoolean("updates", false));
        panel.addView(updates);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel);
        showDialog(new AlertDialog.Builder(this).setTitle("OMNID Shield").setView(scroll)
            .setNegativeButton("Cancel", null).setPositiveButton("Save", (dialog, which) -> {
                if (owner != active || !java.util.Objects.equals(site, Shield.origin(owner.getUrl()))) {
                    Toast.makeText(this, "Page changed. Reopen Shield.", Toast.LENGTH_SHORT).show();
                    return;
                }
                int chosen = modes.indexOfChild(modes.findViewById(modes.getCheckedRadioButtonId()));
                if (site != null) {
                    if (allow.isChecked()) allowed.add(Shield.key(site)); else allowed.remove(Shield.key(site));
                }
                boolean enableUpdates = updates.isChecked();
                boolean changed = enableUpdates != shieldPrefs.getBoolean("updates", false);
                shield.configure(chosen, allowed);
                android.content.SharedPreferences.Editor edit = shieldPrefs.edit().putInt("mode", chosen)
                    .putStringSet("allowed", allowed).putBoolean("updates", enableUpdates);
                if (!enableUpdates) {
                    updateGeneration++;
                    edit.remove("extra").remove("updated");
                    shield.update("");
                }
                edit.apply();
                if (changed && enableUpdates) updateShield();
                refresh();
                if (site != null) Toast.makeText(this, "Reload the page to apply all changes.", Toast.LENGTH_SHORT).show();
            }).create());
    }


    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radius));
        return bg;
    }
    private RippleDrawable surface(int color, int radius) {
        return new RippleDrawable(ColorStateList.valueOf(0x33ffffff), rounded(color, radius), null);
    }
    private ImageButton icon(int resource, String label, Runnable action) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(resource);
        b.setBackground(surface(BASE, 24));
        b.setContentDescription(label);
        b.setTooltipText(label);
        b.setOnClickListener(v -> action.run());
        return b;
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
        b.setBackground(surface(PANEL, 16));
        b.setSingleLine();
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setContentDescription(label);
        b.setOnClickListener(v -> action.run());
        return b;
    }
    private LinearLayout row() {
        LinearLayout row = new LinearLayout(this);
        row.setPadding(dp(4), dp(6), dp(4), dp(6));
        row.setGravity(Gravity.CENTER_VERTICAL);
        return row;
    }
    private void cell(LinearLayout row, View child, float weight) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(48), weight);
        p.setMargins(dp(2), 0, dp(2), 0);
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
        body.addView(mark, dp(82), dp(82));
        TextView title = heading("OMNID", 30, INK);
        title.setLetterSpacing(.16f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        body.addView(title);
        body.addView(heading((work ? "Work" : "Personal") + " workspace", 16, accent));
        Button search = button("Search the web", "Search or enter URL", () -> {
            address.requestFocus();
            getSystemService(InputMethodManager.class).showSoftInput(address, InputMethodManager.SHOW_IMPLICIT);
        });
        search.setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.ic_search, 0, 0, 0);
        search.setCompoundDrawablePadding(dp(10));
        search.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        search.setTextColor(0xffc8cde0);
        search.setPaddingRelative(dp(18), 0, dp(16), 0);
        search.setBackground(surface(PANEL, 28));
        LinearLayout.LayoutParams bar = new LinearLayout.LayoutParams(-1, dp(56));
        bar.setMargins(dp(6), dp(24), dp(6), dp(10));
        body.addView(search, bar);
        LinearLayout sites = row();
        cell(sites, button("Google", "Open Google", () -> visit("https://www.google.com/")), 1);
        cell(sites, button("ChatGPT", "Open ChatGPT", () -> visit("https://chatgpt.com/")), 1);
        body.addView(sites);
        body.addView(heading("HTTPS only", 12, 0xffbdc3db));
        scroll.addOnLayoutChangeListener((v, left, top, right, bottom, oldL, oldT, oldR, oldB) -> {
            int side = Math.max(dp(18), (right - left - dp(480)) / 2);
            body.setPadding(side, dp(18), side, dp(18));
        });
        scroll.addView(body);
        return scroll;
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        work = this instanceof Work;
        startShield();
        accent = work ? 0xff73ebce : 0xffff83a0;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setFocusableInTouchMode(true);
        root.setBackgroundColor(BASE);
        LinearLayout tools = row();
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, window) -> {
                android.graphics.Insets pad = window.getInsets(WindowInsets.Type.systemBars() |
                    WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(pad.left, pad.top, pad.right, pad.bottom);
                tools.setVisibility(window.isVisible(WindowInsets.Type.ime()) ? View.GONE : View.VISIBLE);
                return window;
            });
        }
        LinearLayout top = row();
        String workspace = work ? "Work" : "Personal";
        Button space = button(work ? "W" : "P", workspace + " workspace, switch workspace", this::spaces);
        space.setTooltipText(workspace + " workspace");
        space.setTypeface(Typeface.DEFAULT_BOLD);
        space.setBackground(surface(work ? 0xff173b3d : 0xff402433, 24));
        space.setTextColor(accent);
        top.addView(space, dp(48), dp(48));
        address = new EditText(this);
        address.setHint("Search or URL");
        address.setTextSize(16);
        address.setTextColor(INK);
        address.setHintTextColor(0xffbdc3db);
        address.setSingleLine();
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        address.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        address.setSelectAllOnFocus(true);
        address.setBackground(rounded(PANEL, 24));
        address.setPadding(dp(12), 0, dp(12), 0);
        address.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO && action != EditorInfo.IME_NULL) return false;
            String url = Address.resolve(address.getText().toString());
            if (url == null) address.setError("Enter an HTTPS address or search words");
            else visit(url);
            return true;
        });
        address.setOnFocusChangeListener((v, focus) -> {
            GradientDrawable field = rounded(PANEL, 24);
            if (focus) field.setStroke(dp(2), accent);
            address.setBackground(field);
            if (!focus) refresh();
        });
        cell(top, address, 1);
        reload = icon(R.drawable.ic_reload, "Reload", () -> active.reload());
        top.addView(reload, dp(48), dp(48));
        root.addView(top);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setProgressTintList(ColorStateList.valueOf(accent));
        root.addView(progress, -1, dp(2));
        viewport = new FrameLayout(this);
        root.addView(viewport, new LinearLayout.LayoutParams(-1, 0, 1));
        home = startPage();
        back = icon(R.drawable.ic_back, "Go back", () -> active.goBack());
        forward = icon(R.drawable.ic_forward, "Go forward", () -> active.goForward());
        count = button("1", "Manage tabs", this::tabMenu);
        count.setTypeface(Typeface.DEFAULT_BOLD);
        count.setTooltipText("Manage tabs");
        cell(tools, back, 1);
        cell(tools, forward, 1);
        cell(tools, icon(R.drawable.ic_home, "Open start page", () -> {
            for (WebView tab : tabs) {
                if (tab.getUrl() == null) { select(tab); return; }
            }
            newTab();
        }), 1);
        shieldButton = icon(R.drawable.ic_shield, "OMNID Shield", this::shieldMenu);
        cell(tools, shieldButton, 1);
        cell(tools, count, 1);
        ImageButton add = icon(R.drawable.ic_add, "New tab", this::newTab);
        add.setBackground(surface(accent, 24));
        add.setColorFilter(BASE);
        tools.addView(add, dp(48), dp(48));
        root.addView(tools);
        setContentView(root);
        newTab();
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::goBack);
    }

    private void showDialog(AlertDialog dialog) {
        dialog.show();
        Window window = dialog.getWindow();
        if (window != null) window.setBackgroundDrawable(rounded(0xff191e2c, 22));
        for (int action : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE}) {
            Button button = dialog.getButton(action);
            if (button == null) continue;
            button.setAllCaps(false);
            button.setTextColor(action == AlertDialog.BUTTON_POSITIVE ? accent : INK);
        }
    }
    private void spaces() {
        showDialog(new AlertDialog.Builder(this).setTitle("Switch workspace")
            .setSingleChoiceItems(new String[]{"Personal", "Work"}, work ? 1 : 0, (dialog, index) -> {
                dialog.dismiss();
                if ((index == 1) != work) startActivity(new Intent(this, work ? Browser.class : Work.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            }).setNegativeButton("Cancel", null).create());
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
        int level = shield.level(Shield.origin(active.getUrl()));
        shieldButton.setColorFilter(level == 0 ? 0xffadb4c4 : accent);
        shieldButton.setContentDescription("OMNID Shield, " + (level == 0 ? "off" : level == 1 ? "standard" : "strict"));
        count.setText(String.valueOf(tabs.size()));
        count.setContentDescription("Manage tabs, " + tabs.size() + " open");
        reload.setEnabled(active.getUrl() != null);
        reload.setAlpha(reload.isEnabled() ? 1f : .4f);
        back.setEnabled(active.canGoBack());
        forward.setEnabled(active.canGoForward());
        back.setAlpha(back.isEnabled() ? 1f : .45f);
        forward.setAlpha(forward.isEnabled() ? 1f : .45f);
        progress.setProgress(active.getProgress());
        progress.setVisibility(active.getUrl() != null && active.getProgress() < 100 ? View.VISIBLE : View.INVISIBLE);
    }
    private void select(WebView next) {
        if (address.hasFocus()) {
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
            address.clearFocus();
        }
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
        prefs.setJavaScriptCanOpenWindowsAutomatically(false);
        prefs.setDomStorageEnabled(true);
        prefs.setAllowFileAccess(false);
        prefs.setAllowContentAccess(false);
        prefs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        prefs.setSafeBrowsingEnabled(true);
        prefs.setBuiltInZoomControls(true);
        prefs.setDisplayZoomControls(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false);
        page.setWebViewClient(new WebViewClient() {
            // Interception runs off the UI thread. Never access the WebView from it.
            private volatile String site;
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                if (!shield.block(site, req.getUrl().toString(), req.isForMainFrame())) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked by OMNID Shield",
                    java.util.Collections.singletonMap("Cache-Control", "no-store"), new java.io.ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (req.isForMainFrame() && (req.isRedirect() || !req.hasGesture()) &&
                        shield.block(site, req.getUrl().toString(), false)) return true;
                return req.isForMainFrame() && !Address.site(req.getUrl().toString());
            }
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                site = Shield.origin(url);
                if (active == v) refresh();
            }
            @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                if (active == v) refresh();
            }
            @Override public void onPageFinished(WebView v, String url) {
                String selectors = shield.selectors(site);
                if (!selectors.isEmpty() && url.equals(v.getUrl()) && site.equals(Shield.origin(url))) {
                    // Only fixed, packaged selectors are inserted. No bridge to native code.
                    v.evaluateJavascript("(()=>{if(location.origin!==" + org.json.JSONObject.quote(site) +
                        "||document.getElementById('omnid-shield'))return;const style=document.createElement('style');" +
                        "style.id='omnid-shield';style.textContent=" +
                        org.json.JSONObject.quote(selectors + "{display:none!important}") +
                        ";document.head?.append(style)})()", null);
                }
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
        ScrollView scroll = new ScrollView(this);
        LinearLayout entries = new LinearLayout(this);
        entries.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(entries);
        AlertDialog dialog = new AlertDialog.Builder(this)
            .setTitle((work ? "Work" : "Personal") + " tabs (" + tabs.size() + ")")
            .setView(scroll)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("New tab", (d, which) -> newTab()).create();
        for (WebView tab : tabs) {
            LinearLayout entry = row();
            String host = tab.getUrl() == null ? null : android.net.Uri.parse(tab.getUrl()).getHost();
            String name = TextUtils.isEmpty(tab.getTitle()) ? (host == null ? "New tab" : host) : tab.getTitle();
            Button choose = button(name, (tab == active ? "Current tab, " : "") + name, () -> {
                dialog.dismiss();
                select(tab);
            });
            choose.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
            choose.setPaddingRelative(dp(16), 0, dp(12), 0);
            if (tab == active) {
                choose.setTextColor(accent);
                choose.setTypeface(Typeface.DEFAULT_BOLD);
                choose.setSelected(true);
            }
            cell(entry, choose, 1);
            entry.addView(icon(R.drawable.ic_close, "Close " + name, () -> {
                dialog.dismiss();
                if (tab == active) closeTab();
                else if (tabs.remove(tab)) {
                    tab.destroy();
                    refresh();
                }
            }), dp(48), dp(48));
            entries.addView(entry);
        }
        showDialog(dialog);
        if (tabs.size() >= 12) {
            Button add = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            add.setEnabled(false);
            add.setAlpha(.45f);
        }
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
        if (address.hasFocus()) {
            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(address.getWindowToken(), 0);
            address.clearFocus();
            address.setError(null);
        } else if (active.canGoBack()) active.goBack();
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
