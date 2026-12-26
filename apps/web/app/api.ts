/** Thrown for any non-2xx response (status) or a network failure (status 0). Never carries the response body. */
export class ApiError extends Error {
  readonly status: number;
  readonly retryAfter: number | null;

  constructor(status: number, retryAfter: number | null = null) {
    super(status === 0 ? "Network error" : `Request failed (${status})`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number.parseInt(value, 10);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new ApiError(0);
  }
  if (!response.ok) throw new ApiError(response.status, parseRetryAfter(response.headers.get("Retry-After")));
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(502);
  }
}
