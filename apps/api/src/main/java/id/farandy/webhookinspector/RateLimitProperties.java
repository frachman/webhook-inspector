package id.farandy.webhookinspector;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Rate-limit settings. {@code trustedProxyKey} is a shared secret that the
 * ingress proxy sends in {@code X-Hookbin-Proxy-Key}; only when it matches is
 * {@code X-Hookbin-Client-IP} used as the bucket key. An empty key (the
 * default) disables that and keys every request by the peer address.
 */
@ConfigurationProperties("rate-limit")
public record RateLimitProperties(
        int apiPerMinute,
        int webhookPerMinute,
        int maxTrackedKeys,
        String trustedProxyKey) {

    static final int MIN_TRUSTED_PROXY_KEY_LENGTH = 32;

    public RateLimitProperties {
        if (apiPerMinute < 1 || webhookPerMinute < 1 || maxTrackedKeys < 1) {
            throw new IllegalArgumentException("Rate-limit values must be positive");
        }
        trustedProxyKey = trustedProxyKey == null ? "" : trustedProxyKey.strip();
        if (!trustedProxyKey.isEmpty() && trustedProxyKey.length() < MIN_TRUSTED_PROXY_KEY_LENGTH) {
            throw new IllegalArgumentException(
                    "rate-limit.trusted-proxy-key must be empty or at least "
                            + MIN_TRUSTED_PROXY_KEY_LENGTH + " characters");
        }
    }

    public boolean trustsProxy() {
        return !trustedProxyKey.isEmpty();
    }

    @Override
    public String toString() {
        return "RateLimitProperties[apiPerMinute=" + apiPerMinute
                + ", webhookPerMinute=" + webhookPerMinute
                + ", maxTrackedKeys=" + maxTrackedKeys
                + ", trustedProxyKey=" + (trustsProxy() ? "<set>" : "<empty>") + "]";
    }
}
