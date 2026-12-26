package app.omnid.browser.preview;

public final class AddressTest {
    public static void main(String[] args) {
        assert Address.resolve("example.org/a").equals("https://example.org/a");
        assert Address.resolve("two words").endsWith("q=two+words");
        assert Address.resolve(" https://example.org/ ").equals("https://example.org/");
        for (String invalid : new String[]{"", "javascript:alert(1)", "file:///tmp/x", "http://example.org/",
                "https://name@example.org", "data:text/plain,x", "intent://x", "https://", "content://test"}) {
            assert Address.resolve(invalid) == null : invalid;
            assert !Address.site(invalid);
        }
    }
}
