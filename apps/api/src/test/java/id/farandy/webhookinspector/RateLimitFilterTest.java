package id.farandy.webhookinspector;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class RateLimitFilterTest {

    @Test
    void limitsApiRequestsAndResetsAfterTheWindow() throws Exception {
        MutableClock clock = new MutableClock(Instant.parse("2026-08-27T00:00:00Z"));
        RateLimitFilter filter = new RateLimitFilter(new RateLimitProperties(2, 3, 10, ""), clock);

        assertThat(run(filter, "/api/endpoints").getStatus()).isEqualTo(200);
        assertThat(run(filter, "/api/endpoints").getStatus()).isEqualTo(200);
        MockHttpServletResponse rejected = run(filter, "/api/endpoints");
        assertThat(rejected.getStatus()).isEqualTo(429);
        assertThat(rejected.getHeader("Retry-After")).isEqualTo("60");

        clock.advanceSeconds(60);
        assertThat(run(filter, "/api/endpoints").getStatus()).isEqualTo(200);
    }

    @Test
    void ignoresSpoofedCloudflareClientIpHeader() throws Exception {
        RateLimitFilter filter = new RateLimitFilter(new RateLimitProperties(1, 3, 10, ""),
                Clock.fixed(Instant.parse("2026-08-27T00:00:00Z"), ZoneOffset.UTC));

        MockHttpServletRequest first = new MockHttpServletRequest("POST", "/api/endpoints");
        first.setRemoteAddr("10.0.0.5");
        first.addHeader("CF-Connecting-IP", "198.51.100.10");
        filter.doFilter(first, new MockHttpServletResponse(), new MockFilterChain());

        MockHttpServletRequest spoofed = new MockHttpServletRequest("POST", "/api/endpoints");
        spoofed.setRemoteAddr("10.0.0.5");
        spoofed.addHeader("CF-Connecting-IP", "198.51.100.11");
        MockHttpServletResponse rejected = new MockHttpServletResponse();
        filter.doFilter(spoofed, rejected, new MockFilterChain());

        assertThat(rejected.getStatus()).isEqualTo(429);
    }

    private static final String KEY = "0123456789abcdef0123456789abcdef-test"; // gitleaks:allow (test-only value)
    private static final Instant NOW = Instant.parse("2026-12-26T00:00:00Z");

    @Test
    void featureOffIgnoresClientIpHeaderEvenWithAKey() throws Exception {
        RateLimitFilter filter = filter(new RateLimitProperties(1, 3, 10, ""));

        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.1").getStatus()).isEqualTo(200);
        MockHttpServletResponse rejected = proxied(filter, "/api/endpoints", KEY, "198.51.100.2");
        assertThat(rejected.getStatus()).isEqualTo(429);
        assertThat(rejected.getHeader("Retry-After")).isEqualTo("60");
    }

    @Test
    void matchingKeyGivesEachClientItsOwnBucket() throws Exception {
        RateLimitFilter filter = filter(new RateLimitProperties(1, 2, 10, KEY));

        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.2").getStatus()).isEqualTo(200);
        MockHttpServletResponse rejected = proxied(filter, "/api/endpoints", KEY, "198.51.100.1");
        assertThat(rejected.getStatus()).isEqualTo(429);
        assertThat(rejected.getHeader("Retry-After")).isEqualTo("60");
        assertThat(rejected.getHeader("X-RateLimit-Remaining")).isEqualTo("0");

        assertThat(proxied(filter, "/w/abc", KEY, "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/w/abc", KEY, "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/w/abc", KEY, "198.51.100.1").getStatus()).isEqualTo(429);
        assertThat(proxied(filter, "/w/abc", KEY, "198.51.100.3").getStatus()).isEqualTo(200);
    }

    @Test
    void wrongMissingOrRepeatedKeyFallsBackToThePeerBucket() throws Exception {
        RateLimitFilter filter = filter(new RateLimitProperties(4, 3, 10, KEY));

        assertThat(proxied(filter, "/api/endpoints", null, "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", KEY + "x", "198.51.100.2").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", "short", "198.51.100.3").getStatus()).isEqualTo(200);

        MockHttpServletRequest repeated = request("/api/endpoints", "198.51.100.4");
        repeated.addHeader(RateLimitFilter.PROXY_KEY_HEADER, KEY);
        repeated.addHeader(RateLimitFilter.PROXY_KEY_HEADER, KEY);
        assertThat(run(filter, repeated).getStatus()).isEqualTo(200);

        // All four used the shared peer bucket, so the fifth is rejected.
        assertThat(proxied(filter, "/api/endpoints", "wrong", "198.51.100.5").getStatus()).isEqualTo(429);
        // A correctly keyed client is unaffected.
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.6").getStatus()).isEqualTo(200);
    }

    @Test
    void invalidClientAddressesFallBackToThePeerBucket() throws Exception {
        String[] invalid = {
            "", "unknown", "1.2.3", "256.1.1.1", "01.2.3.4", "1.2.3.4, 5.6.7.8", "1.2.3.4:80",
            "fe80::1%eth0", "[2001:db8::1]", "example.com", "1.2.3.example", ".::1", "2001:db8::g",
            "1:2:3:4:5:6:7:8:9", "2001:0db8:0000:0000:0000:0000:0000:0001:0000:1", "a".repeat(46)
        };
        RateLimitFilter filter = filter(new RateLimitProperties(invalid.length + 1, 3, 10, KEY));
        for (String value : invalid) {
            assertThat(RateLimitFilter.normalizeClientAddress(value)).as(value).isNull();
            assertThat(proxied(filter, "/api/endpoints", KEY, value).getStatus()).as(value).isEqualTo(200);
        }
        MockHttpServletRequest missing = request("/api/endpoints", null);
        missing.addHeader(RateLimitFilter.PROXY_KEY_HEADER, KEY);
        assertThat(run(filter, missing).getStatus()).isEqualTo(200);
        MockHttpServletRequest twoValues = request("/api/endpoints", "198.51.100.1");
        twoValues.addHeader(RateLimitFilter.PROXY_KEY_HEADER, KEY);
        twoValues.addHeader(RateLimitFilter.CLIENT_IP_HEADER, "198.51.100.2");
        assertThat(run(filter, twoValues).getStatus()).isEqualTo(429);
    }

    @Test
    void normalizesIpv4AndGroupsIpv6ByPrefix() {
        assertThat(RateLimitFilter.normalizeClientAddress("198.51.100.1")).isEqualTo("v4:198.51.100.1");
        assertThat(RateLimitFilter.normalizeClientAddress("0.0.0.0")).isEqualTo("v4:0.0.0.0");
        assertThat(RateLimitFilter.normalizeClientAddress("::ffff:198.51.100.1")).isEqualTo("v4:198.51.100.1");
        String prefix = RateLimitFilter.normalizeClientAddress("2001:db8:1:2::1");
        assertThat(prefix).isEqualTo("v6:20010db800010002/64");
        assertThat(RateLimitFilter.normalizeClientAddress("2001:db8:1:2:ffff::9")).isEqualTo(prefix);
        assertThat(RateLimitFilter.normalizeClientAddress("2001:0DB8:0001:0002:0000:0000:0000:0001")).isEqualTo(prefix);
        assertThat(RateLimitFilter.normalizeClientAddress("2001:db8:1:3::1")).isNotEqualTo(prefix);
        assertThat(RateLimitFilter.normalizeClientAddress("::1")).isEqualTo("v6:0000000000000000/64");
    }

    @Test
    void ipv6ClientsInOnePrefixShareABucket() throws Exception {
        RateLimitFilter filter = filter(new RateLimitProperties(1, 3, 10, KEY));

        assertThat(proxied(filter, "/api/endpoints", KEY, "2001:db8:1:2::1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", KEY, "2001:db8:1:2::abcd").getStatus()).isEqualTo(429);
        assertThat(proxied(filter, "/api/endpoints", KEY, "2001:db8:1:3::1").getStatus()).isEqualTo(200);
    }

    @Test
    void evictionRemovesExpiredWindowsBeforeActiveOnes() throws Exception {
        MutableClock clock = new MutableClock(NOW);
        RateLimitFilter filter = new RateLimitFilter(new RateLimitProperties(1, 3, 3, KEY), clock);

        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.2").getStatus()).isEqualTo(200);
        clock.advanceSeconds(61);
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.3").getStatus()).isEqualTo(200);
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.4").getStatus()).isEqualTo(200);
        // The two expired windows were swept, so both active clients keep their used-up windows.
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.3").getStatus()).isEqualTo(429);
        assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100.4").getStatus()).isEqualTo(429);
    }

    @Test
    void trackedKeysStayBounded() throws Exception {
        RateLimitFilter filter = filter(new RateLimitProperties(1, 3, 5, KEY));
        for (int i = 0; i < 50; i++) {
            assertThat(proxied(filter, "/api/endpoints", KEY, "198.51.100." + i).getStatus()).isEqualTo(200);
        }
        java.lang.reflect.Field field = RateLimitFilter.class.getDeclaredField("windows");
        field.setAccessible(true);
        assertThat((java.util.Map<?, ?>) field.get(filter)).hasSizeLessThanOrEqualTo(5);
    }

    @Test
    void propertiesRejectShortKeysAndNeverPrintTheKey() {
        assertThatThrownBy(() -> new RateLimitProperties(1, 1, 1, "too-short"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageNotContaining("too-short");
        assertThat(new RateLimitProperties(1, 1, 1, null).trustsProxy()).isFalse();
        assertThat(new RateLimitProperties(1, 1, 1, "   ").trustsProxy()).isFalse();
        RateLimitProperties configured = new RateLimitProperties(1, 1, 1, KEY);
        assertThat(configured.trustsProxy()).isTrue();
        assertThat(configured.toString()).doesNotContain(KEY).contains("<set>");
    }

    private RateLimitFilter filter(RateLimitProperties properties) {
        return new RateLimitFilter(properties, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private MockHttpServletResponse proxied(RateLimitFilter filter, String path, String key, String clientIp)
            throws Exception {
        MockHttpServletRequest request = request(path, clientIp);
        if (key != null) {
            request.addHeader(RateLimitFilter.PROXY_KEY_HEADER, key);
        }
        return run(filter, request);
    }

    private MockHttpServletRequest request(String path, String clientIp) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        request.setRemoteAddr("172.18.0.5");
        if (clientIp != null) {
            request.addHeader(RateLimitFilter.CLIENT_IP_HEADER, clientIp);
        }
        return request;
    }

    private MockHttpServletResponse run(RateLimitFilter filter, MockHttpServletRequest request) throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, new MockFilterChain());
        return response;
    }

    private MockHttpServletResponse run(RateLimitFilter filter, String path) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilter(request, response, new MockFilterChain());
        return response;
    }

    private static final class MutableClock extends Clock {
        private Instant instant;

        private MutableClock(Instant instant) {
            this.instant = instant;
        }

        private void advanceSeconds(long seconds) {
            instant = instant.plusSeconds(seconds);
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return instant;
        }
    }
}
