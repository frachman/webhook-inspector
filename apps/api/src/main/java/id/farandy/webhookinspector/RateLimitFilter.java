package id.farandy.webhookinspector;

import id.farandy.webhookinspector.service.UsageMetricsService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Instant;
import java.util.Enumeration;
import java.util.HexFormat;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.filter.OncePerRequestFilter;

public class RateLimitFilter extends OncePerRequestFilter {

    /** Secret header the ingress proxy sends to prove it set the client-address header. */
    public static final String PROXY_KEY_HEADER = "X-Hookbin-Proxy-Key";
    /** Client address set by the ingress proxy; trusted only with a matching proxy key. */
    public static final String CLIENT_IP_HEADER = "X-Hookbin-Client-IP";

    private static final Logger log = LoggerFactory.getLogger(RateLimitFilter.class);
    private static final long WINDOW_SECONDS = 60;
    private static final long WARN_INTERVAL_SECONDS = 60;
    private static final long SWEEP_INTERVAL_MILLIS = 1000;
    // The longest textual IPv6 address with an embedded IPv4 part is 45 characters.
    private static final int MAX_CLIENT_IP_LENGTH = 45;
    private static final Pattern IPV4 = Pattern.compile(
            "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(?:\\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}");
    private static final Pattern IPV6_CHARS = Pattern.compile("[0-9A-Fa-f:.]+");

    private final RateLimitProperties properties;
    private final Clock clock;
    private final UsageMetricsService metrics;
    private final Map<String, Window> windows = new ConcurrentHashMap<>();
    private final byte[] trustedProxyKeyDigest;
    private final AtomicLong lastWarnEpochSecond = new AtomicLong(Long.MIN_VALUE);
    private final AtomicLong lastSweepEpochMilli = new AtomicLong(Long.MIN_VALUE);

    public RateLimitFilter(RateLimitProperties properties) {
        this(properties, Clock.systemUTC(), null);
    }

    RateLimitFilter(RateLimitProperties properties, Clock clock) {
        this(properties, clock, null);
    }

    RateLimitFilter(RateLimitProperties properties, Clock clock, UsageMetricsService metrics) {
        this.properties = properties;
        this.clock = clock;
        this.metrics = metrics;
        this.trustedProxyKeyDigest = properties.trustsProxy() ? sha256(properties.trustedProxyKey()) : null;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String category = category(request);
        if (category == null) {
            chain.doFilter(request, response);
            return;
        }

        int limit = category.equals("webhook") ? properties.webhookPerMinute() : properties.apiPerMinute();
        String key = category + ":" + clientKey(request);
        Window window = windows.computeIfAbsent(key, ignored -> new Window(windowStart()));
        int remaining;
        synchronized (window) {
            Instant now = Instant.now(clock);
            if (now.getEpochSecond() - window.startedAt.getEpochSecond() >= WINDOW_SECONDS) {
                window.startedAt = now;
                window.count.set(0);
            }
            int used = window.count.incrementAndGet();
            remaining = Math.max(0, limit - used);
            if (used > limit) {
                if (metrics != null) metrics.increment("rate_limited_requests");
                long retryAfter = WINDOW_SECONDS - (now.getEpochSecond() - window.startedAt.getEpochSecond());
                response.setStatus(429);
                response.setHeader("Retry-After", Long.toString(Math.max(1, retryAfter)));
                response.setHeader("X-RateLimit-Limit", Integer.toString(limit));
                response.setHeader("X-RateLimit-Remaining", "0");
                return;
            }
        }

        response.setHeader("X-RateLimit-Limit", Integer.toString(limit));
        response.setHeader("X-RateLimit-Remaining", Integer.toString(remaining));
        evictIfNeeded();
        chain.doFilter(request, response);
    }

    private String category(HttpServletRequest request) {
        String path = request.getRequestURI();
        if (path.equals("/actuator/health") || path.startsWith("/actuator/health/")) {
            return null;
        }
        if (path.startsWith("/w/")) {
            return "webhook";
        }
        if (path.startsWith("/api/")) {
            return "api";
        }
        return null;
    }

    private String clientKey(HttpServletRequest request) {
        String peer = request.getRemoteAddr() == null ? "unknown" : request.getRemoteAddr();
        // Client-controlled forwarding headers (X-Forwarded-For, CF-Connecting-IP)
        // are never used. X-Hookbin-Client-IP is used only when the request also
        // carries the shared secret that the ingress proxy adds; the proxy
        // always overwrites both headers. Without a configured secret, or when
        // the secret does not match, the peer address is the key as before.
        if (trustedProxyKeyDigest == null || !proxyKeyMatches(request)) {
            return peer;
        }
        String client = singleHeader(request, CLIENT_IP_HEADER);
        String key = client == null ? null : normalizeClientAddress(client);
        if (key == null) {
            warnInvalidClientAddress();
            return peer;
        }
        return key;
    }

    private boolean proxyKeyMatches(HttpServletRequest request) {
        String provided = singleHeader(request, PROXY_KEY_HEADER);
        // Comparing fixed-length digests keeps the comparison constant-time and
        // does not reveal the configured key length.
        return provided != null && MessageDigest.isEqual(trustedProxyKeyDigest, sha256(provided));
    }

    /** Returns the header value when it is present exactly once, otherwise null. */
    private static String singleHeader(HttpServletRequest request, String name) {
        Enumeration<String> values = request.getHeaders(name);
        if (values == null || !values.hasMoreElements()) {
            return null;
        }
        String value = values.nextElement();
        return values.hasMoreElements() ? null : value;
    }

    /**
     * Maps a literal IP address to a bucket key: IPv4 (including IPv4-mapped
     * IPv6) by full address, other IPv6 by its /64 prefix. Returns null for
     * anything that is not a plain address literal. Never performs DNS lookups.
     */
    static String normalizeClientAddress(String value) {
        if (value == null || value.isEmpty() || value.length() > MAX_CLIENT_IP_LENGTH) {
            return null;
        }
        if (IPV4.matcher(value).matches()) {
            return "v4:" + value;
        }
        // Only strings that contain ':', start with a hex digit or ':', and use
        // only hex digits, ':' and '.' reach InetAddress. The JDK parses such
        // strings as IPv6 literals and rejects them otherwise; it never resolves them.
        if (value.indexOf(':') < 0
                || (Character.digit(value.charAt(0), 16) < 0 && value.charAt(0) != ':')
                || !IPV6_CHARS.matcher(value).matches()) {
            return null;
        }
        InetAddress address;
        try {
            address = InetAddress.getByName(value);
        } catch (UnknownHostException | IllegalArgumentException invalid) {
            return null;
        }
        byte[] bytes = address.getAddress();
        if (address instanceof Inet4Address) {
            return "v4:" + address.getHostAddress();
        }
        if (bytes.length != 16) {
            return null;
        }
        return "v6:" + HexFormat.of().formatHex(bytes, 0, 8) + "/64";
    }

    private void warnInvalidClientAddress() {
        long now = Instant.now(clock).getEpochSecond();
        long last = lastWarnEpochSecond.get();
        if ((last == Long.MIN_VALUE || now - last >= WARN_INTERVAL_SECONDS)
                && lastWarnEpochSecond.compareAndSet(last, now)) {
            // The header value is not logged: it is untrusted input.
            log.warn("Trusted proxy sent a missing or invalid {} header; using the peer address", CLIENT_IP_HEADER);
        }
    }

    private static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 is unavailable", impossible);
        }
    }

    private Instant windowStart() {
        return Instant.now(clock);
    }

    private void evictIfNeeded() {
        if (windows.size() <= properties.maxTrackedKeys()) {
            return;
        }
        sweepExpiredWindows();
        while (windows.size() > properties.maxTrackedKeys()) {
            String first = windows.keySet().stream().findFirst().orElse(null);
            if (first == null || windows.remove(first) == null) {
                return;
            }
        }
    }

    /**
     * Removes windows that have already ended, so that active clients' windows
     * are not evicted while stale ones remain. Runs at most once per second to
     * keep the cost bounded when many new keys arrive.
     */
    private void sweepExpiredWindows() {
        Instant now = Instant.now(clock);
        long nowMillis = now.toEpochMilli();
        long last = lastSweepEpochMilli.get();
        if ((last != Long.MIN_VALUE && nowMillis - last < SWEEP_INTERVAL_MILLIS)
                || !lastSweepEpochMilli.compareAndSet(last, nowMillis)) {
            return;
        }
        windows.entrySet().removeIf(entry -> {
            Window window = entry.getValue();
            synchronized (window) {
                return now.getEpochSecond() - window.startedAt.getEpochSecond() >= WINDOW_SECONDS;
            }
        });
    }

    private static final class Window {
        private Instant startedAt;
        private final AtomicInteger count = new AtomicInteger();

        private Window(Instant startedAt) {
            this.startedAt = startedAt;
        }
    }
}
