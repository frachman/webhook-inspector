# Lifecycle and limits

Hookbin resources are intentionally temporary.

| Setting | Current behavior |
| --- | --- |
| Default endpoint lifetime | 24 hours |
| Configurable endpoint lifetime | 1–168 hours |
| Default request body limit | 256 KiB |
| Captured requests per endpoint | 100; the oldest is evicted at capacity |
| Expired-resource cleanup | Scheduled hourly by default |

## Expiry

The endpoint and its captures are available only while the endpoint has not
expired. Access stops immediately at the expiry time: a request sent to the
webhook URL is not captured and gets `404`, and the viewer can no longer read
the endpoint or its captures. The data is not deleted at that moment. The cleanup
job deletes expired endpoints later (hourly by default), and their captures are
removed through the database relationship.

## Error responses

| Status | When |
| --- | --- |
| `401` | Viewer API: the bearer viewer token is missing or wrong for the endpoint. |
| `404` | Webhook URL: unknown key, an expired endpoint, or extra path segments after `/w/<key>`. Viewer API: unknown or expired endpoint, or an unknown request ID. An expired endpoint returns `404` even with a valid viewer token. |
| `413` | Request body larger than the body limit (256 KiB by default). The body is checked before the endpoint, so an oversized request to an unknown URL also returns `413`. |
| `429` | Rate limit reached for the current one-minute window. The `Retry-After` header gives the seconds to wait (1 to 60); the viewer shows "Try again in N seconds". |

Rate limits are counted separately for the webhook URL (`/w/`) and the API
(`/api/`), by default 120 and 60 requests per minute for each address that the
API sees. When requests pass through the web app, as `/w/` and `/api/backend/`
do, the API sees the web app's address, so all users share these limits. An operator can instead key the limits by
client address with a trusted proxy key; see [security](security.md).
A successful capture returns `202 Accepted`.

These values are deployment configuration defaults and may be changed by the
operator. Hookbin should not be used as durable storage.
