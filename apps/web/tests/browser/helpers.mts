import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const endpointKey = "webhook-inspector.endpoint";
export const languageKey = "webhook-inspector.language";

export type Created = { endpointId: string; webhookUrl: string; viewerToken: string; createdAt: string; expiresAt: string };

export async function createViaApi(request: APIRequestContext, base: string): Promise<Created> {
  const response = await request.post(`${base}/api/backend/endpoints`, { data: {} });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as Created;
}

export const baseUrl = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";
export const pgContainer = process.env.HOOKBIN_PG_CONTAINER ?? "hookbin-preview-pg";
export const pgDatabase = process.env.HOOKBIN_PG_DB ?? "hookbin";

/** Sends to the capture path on the tested origin, whatever public origin the API put into webhookUrl. */
export async function sendCapture(request: APIRequestContext, created: Created, suffix: string, init: { method?: string; headers?: Record<string, string>; data?: string } = {}) {
  const url = `${baseUrl}${new URL(created.webhookUrl).pathname}${suffix}`;
  const response = await request.fetch(url, { method: init.method ?? "POST", headers: init.headers, data: init.data });
  expect(response.status()).toBe(202);
}

/** Creates `count` captures, newest last, in small parallel batches (stays far below the capture rate limit). */
export async function sendMany(request: APIRequestContext, created: Created, count: number) {
  for (let start = 0; start < count; start += 10) {
    await Promise.all(Array.from({ length: Math.min(10, count - start) }, (_, offset) => sendCapture(request, created, `?n=${start + offset}`, { data: `body ${start + offset}`, headers: { "Content-Type": "text/plain" } })));
  }
}

/** The page's alert elements, without Next's route announcer. */
export function alerts(page: Page) {
  return page.locator('[role="alert"]:not(#__next-route-announcer__)');
}

export async function rect(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const r = element.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, docTop: r.top + window.scrollY, height: r.height };
  });
}

/** Seeds localStorage before any page script runs (also on reload). */
export async function seedStorage(page: Page, values: Record<string, string>) {
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value);
  }, values);
}

export const widths = [320, 390, 1440] as const;
export const heights: Record<number, number> = { 320: 640, 390: 844, 1440: 900 };

export async function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll("body *"))) {
      if (element.closest("pre")) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.right > window.innerWidth + 1) offenders.push(`${element.tagName.toLowerCase()}.${String((element as HTMLElement).className)}`);
    }
    return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth, offenders: Array.from(new Set(offenders)).slice(0, 12) };
  });
}

/** Document-space top/bottom of the first element matching the selector. */
export async function box(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top + window.scrollY, bottom: rect.bottom + window.scrollY, viewportTop: rect.top, viewportBottom: rect.bottom, left: rect.left, right: rect.right };
  });
}
