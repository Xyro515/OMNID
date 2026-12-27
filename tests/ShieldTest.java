package app.omnid.browser.preview;

import java.util.Collections;
import java.io.FileInputStream;

public final class ShieldTest {
    public static void main(String[] args) throws Exception {
        Shield a = new Shield(Shield.read(new FileInputStream(args[0])));
        String site = Shield.origin("https://M.YouTube.com:443/watch?v=test");
        assert "https://m.youtube.com".equals(site);
        assert Shield.origin("https://someone@example.test") == null;
        assert a.block(site, site + "/api/stats/ads?q=video", false);
        assert !a.block(site, "https://notyoutube.com/api/stats/ads", false);
        assert !a.block(site, "https://m.youtube.com/youtubei/v1/player", false);
        assert !a.block(site, "https://r1.googlevideo.com/videoplayback", false);
        assert a.selectors(site).contains("ytd-ad-slot");
        assert a.block(site, "https://ad.doubleclick.net/banner", false);
        assert !a.block(site, "https://notdoubleclick.net/banner", false);
        assert !a.block(site, "https://doubleclick.net/", true);
        assert a.total() == 2 && a.count(site) == 2;
        assert !a.block(site, "https://hotjar.io/", false);
        a.configure(2, Collections.singleton(Shield.key(site)));
        assert !a.block(site, "https://doubleclick.net/", false);
        assert a.selectors(site).isEmpty();
        assert a.block("https://other.test", "https://hotjar.io/", false);
        a.update("doubleclick.net\ntracker.test");
        assert a.block("https://other.test", "https://tracker.test/", false);
        try { a.update("doubleclick.net\n<script>"); throw new AssertionError(); }
        catch (IllegalArgumentException expected) {}
        assert a.block("https://other.test", "https://tracker.test/", false);
        a.configure(0, Collections.emptySet());
        assert !a.block("https://other.test", "https://tracker.test/", false);
    }
}
