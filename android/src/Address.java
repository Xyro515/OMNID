package app.omnid.browser.preview;

import java.net.URI;
import java.net.URLEncoder;

final class Address {
    static boolean site(String input) {
        if (input == null) return false;
        try {
            URI uri = URI.create(input);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null &&
                uri.getRawUserInfo() == null && uri.getPort() <= 65535;
        } catch (IllegalArgumentException e) { return false; }
    }

    static String resolve(String text) {
        String input = text.trim();
        if (input.isEmpty()) return null;
        if (site(input)) return input;
        if (input.matches("(?i)^[a-z][a-z0-9+.-]*:.*") || input.contains("://")) return null;
        String candidate = "https://" + input;
        if (site(candidate) && URI.create(candidate).getHost().contains(".")) return candidate;
        if (input.contains("@") && !input.contains(" ")) return null;
        try {
            return "https://www.google.com/search?q=" + URLEncoder.encode(input, "UTF-8");
        } catch (java.io.UnsupportedEncodingException impossible) { throw new AssertionError(impossible); }
    }
}
