package app.omnid.browser.preview;

import java.net.URI;
import java.io.*;
import java.util.*;
import java.util.regex.Pattern;

// Pure Java so URL matching can be checked without an Android device.
final class Shield {
    private static final Pattern DOMAIN = Pattern.compile("(?:[a-z0-9][a-z0-9-]{0,62}\\.)+[a-z]{2,24}");
    private static final Pattern AD = Pattern.compile("/(?:ads/(?:banner|adserver)\\.js|tracking/pixel\\.gif)");
    private static final Pattern VIDEO = Pattern.compile("^/(?:api/stats/ads|pagead|youtubei/v1/player/ad_break)(?:/|$)");
    private static final Pattern STRICT = Pattern.compile("^/(?:adserver|adsystem|adservice|adverts|advertisements|tracking/pixel|doubleclick)(?:/|$)");
    private final Map<String,Integer> bundled;
    private volatile Map<String,Integer> rules;
    private final Map<String,Integer> counts = new LinkedHashMap<>();
    private int total;
    private int mode = 1;
    private Set<String> exceptions = new HashSet<>();

    Shield(String text) { bundled = parse(text); rules = bundled; }
    static String read(InputStream stream) throws IOException {
        try (InputStream input = stream; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            for (int n; (n = input.read(buffer)) != -1;) {
                if (bytes.size() + n > 65536) throw new IOException("List too large");
                bytes.write(buffer, 0, n);
            }
            return bytes.toString("UTF-8");
        }
    }
    private static Map<String,Integer> parse(String text) {
        Map<String,Integer> map = new HashMap<>();
        if (text.length() > 65536) throw new IllegalArgumentException();
        for (String line : text.trim().split("\\r?\\n")) {
            boolean strict = line.startsWith("strict ");
            String host = strict ? line.substring(7) : line;
            if (host.length() > 253 || !DOMAIN.matcher(host).matches()) throw new IllegalArgumentException();
            map.put(host, strict ? 2 : 1);
        }
        if (!map.containsKey("doubleclick.net")) throw new IllegalArgumentException();
        return map;
    }
    void update(String text) {
        if (text.isEmpty()) { rules = bundled; return; }
        Map<String,Integer> next = parse(text);
        next.putAll(bundled);
        rules = next;
    }
    static String origin(String url) {
        if (url == null) return null;
        try {
            URI uri = URI.create(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null) return null;
            int port = uri.getPort();
            return "https://" + uri.getHost().toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
        } catch (IllegalArgumentException invalid) { return null; }
    }
    static String key(String site) {
        try {
            byte[] bytes = java.security.MessageDigest.getInstance("SHA-256").digest(site.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(bytes);
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }
    synchronized void configure(int level, Set<String> allowed) {
        if (level < 0 || level > 2) throw new IllegalArgumentException();
        mode = level;
        exceptions = new HashSet<>(allowed);
    }
    synchronized int level(String site) {
        return site != null && !exceptions.isEmpty() && exceptions.contains(key(site)) ? 0 : mode;
    }
    synchronized int count(String site) { return counts.getOrDefault(site, 0); }
    synchronized int total() { return total; }
    private static boolean youtube(String host) {
        return host.equals("youtube.com") || host.endsWith(".youtube.com") ||
            host.equals("youtube-nocookie.com") || host.endsWith(".youtube-nocookie.com");
    }
    synchronized boolean block(String site, String url, boolean mainFrame) {
        if (site == null || mainFrame || level(site) == 0) return false;
        URI target;
        try { target = URI.create(url); } catch (IllegalArgumentException invalid) { return false; }
        if (target.getHost() == null || !("https".equalsIgnoreCase(target.getScheme()) ||
                "http".equalsIgnoreCase(target.getScheme()))) return false;
        String host = target.getHost().toLowerCase(Locale.ROOT);
        if (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        String path = target.getRawPath();
        boolean match = AD.matcher(path).matches() || (youtube(host) && VIDEO.matcher(path).find()) ||
            (mode == 2 && STRICT.matcher(path).find());
        while (!match && host.contains(".")) {
            match = rules.getOrDefault(host, 3) <= mode;
            host = host.substring(host.indexOf('.') + 1);
        }
        if (!match) return false;
        total++;
        counts.put(site, count(site) + 1);
        if (counts.size() > 1000) counts.remove(counts.keySet().iterator().next());
        return true;
    }
    synchronized String selectors(String site) {
        if (site == null || level(site) == 0) return "";
        String css = youtube(URI.create(site).getHost())
            ? "ytd-ad-slot-renderer,ytd-promoted-sparkles-web-renderer,ytm-promoted-sparkles-web-renderer,ytd-display-ad-renderer,#masthead-ad,.ytp-ad-overlay-container" : "";
        if (mode == 2) css += (css.isEmpty() ? "" : ",") + "ins.adsbygoogle,[data-ad-slot],iframe[id^=\"google_ads_iframe_\"]";
        return css;
    }
}
