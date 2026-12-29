# Security and privacy

Hookbin is designed for temporary debugging with test or non-sensitive data.

- Viewer access uses a separate random bearer token; only its SHA-256 digest is
  persisted.
- The viewer token is returned when the endpoint is created and should be kept
  out of logs, source control, and public client code.
- Captured request headers and bodies are stored as data. Textual bodies are
  shown as text, not rendered as trusted HTML.
- Request bodies are bounded, and expired resources are removed.
- API and webhook requests have separate in-memory rate limits; the configured
  defaults are 60 API requests and 120 webhook requests per minute per tracked
  client key. A rejected request gets HTTP 429 with a `Retry-After` header.
- The client key is the peer address. Client-supplied forwarding headers such
  as `X-Forwarded-For` are never trusted. When the operator sets
  `HOOKBIN_PROXY_KEY`, the address in `X-Hookbin-Client-IP` is used instead, but
  only on requests that carry that secret in `X-Hookbin-Proxy-Key`; the reverse
  proxy must set both headers and overwrite any client value. IPv6 clients are
  grouped by /64, and an invalid address falls back to the peer address. Old
  windows are dropped first when the number of tracked keys reaches its bound.
- `X-Hookbin-Proxy-Key` and `X-Hookbin-Client-IP` are removed before a request
  is captured, so they are never stored or shown to endpoint owners.

Do not send passwords, private keys, access tokens, payment data, or production
payloads to a disposable public endpoint. Hookbin does not make a compliance
or data-retention guarantee beyond the behavior documented here.
