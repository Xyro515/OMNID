package app.omnid.browser.preview;

import android.app.Application;
import android.webkit.WebView;

public final class BrowserApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        // Each process selects its WebView data directory before constructing any browser views.
        WebView.setDataDirectorySuffix(getProcessName().endsWith(":work") ? "work" : "personal");
    }
}
