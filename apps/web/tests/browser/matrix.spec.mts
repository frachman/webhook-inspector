import { expect, test, type Locator, type Page } from "@playwright/test";
import { createViaApi, endpointKey, heights, horizontalOverflow, languageKey, seedStorage, sendCapture, widths } from "./helpers.mts";

test.describe.configure({ mode: "parallel" });

const base = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";
const fakeId = "00000000-0000-4000-8000-000000000000";
const fakeEndpoint = { endpointId: fakeId, webhookUrl: `${base}/w/fake-key`, viewerToken: "fake-token", createdAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z" };

const text = {
  en: { create: "Create endpoint", copy: "Copy", refresh: "Refresh", forget: "Forget this endpoint", expired: "This endpoint has expired. Create a new one to continue.", listFailed: "Unable to load captured requests. Try again.", empty: "No requests yet." },
  id: { create: "Buat endpoint", copy: "Salin", refresh: "Muat ulang", forget: "Lupakan endpoint ini", expired: "Endpoint ini sudah kedaluwarsa. Buat endpoint baru untuk melanjutkan.", listFailed: "Request gagal dimuat. Coba lagi.", empty: "Belum ada request." },
} as const;

async function tabTo(page: Page, target: Locator, max = 30) {
  for (let step = 0; step < max; step += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error("target was not reachable with Tab");
}

async function mockFake(page: Page, listStatus: number) {
  await page.route(`**/api/backend/endpoints/${fakeId}/requests*`, (route) => route.fulfill({ status: listStatus, body: "" }));
}

for (const width of widths) {
  for (const language of ["en", "id"] as const) {
    const t = text[language];
    const setup = async (page: Page) => {
      await page.setViewportSize({ width, height: heights[width] });
    };
    const verify = async (page: Page) => {
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(language);
      const overflow = await horizontalOverflow(page);
      expect(overflow.scrollWidth, overflow.offenders.join(", ")).toBeLessThanOrEqual(overflow.innerWidth);
      expect(overflow.offenders).toEqual([]);
    };

    test(`S1 no endpoint ${width} ${language}: keyboard creates an endpoint and focus lands on the card`, async ({ page }) => {
      await setup(page);
      await seedStorage(page, { [languageKey]: language });
      await page.goto("/");
      const create = page.getByRole("button", { name: t.create });
      await tabTo(page, create);
      await verify(page);
      await page.keyboard.press("Enter");
      await expect(page.locator("#endpoint-heading")).toBeFocused();
      await verify(page);
    });

    test(`S2 endpoint without requests ${width} ${language}`, async ({ page, request }) => {
      await setup(page);
      const created = await createViaApi(request, base);
      await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
      await page.goto("/");
      await expect(page.getByText(t.empty)).toBeVisible();
      await verify(page);
      await tabTo(page, page.getByRole("button", { name: t.copy, exact: true }));
      await tabTo(page, page.getByRole("button", { name: t.forget }));
      await tabTo(page, page.getByRole("button", { name: t.refresh, exact: true }));
    });

    test(`S3 endpoint with requests ${width} ${language}: keyboard opens a request`, async ({ page, request }) => {
      await setup(page);
      const created = await createViaApi(request, base);
      await sendCapture(request, created, "?a=1", { data: '{"a":1}', headers: { "Content-Type": "application/json" } });
      await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
      await page.goto("/");
      const item = page.locator(".request-list li button").first();
      await expect(item).toBeVisible();
      await tabTo(page, item);
      await page.keyboard.press("Enter");
      await expect(page.locator(".detail")).toBeVisible();
      await verify(page);
    });

    test(`S4 error ${width} ${language}: list failure is announced and Refresh stays reachable`, async ({ page }) => {
      await setup(page);
      await seedStorage(page, { [endpointKey]: JSON.stringify(fakeEndpoint), [languageKey]: language });
      await mockFake(page, 500);
      await page.goto("/");
      await expect(page.locator("p.error")).toHaveText(t.listFailed);
      await expect(page.locator("body")).not.toContainText("Request failed");
      await verify(page);
      await tabTo(page, page.getByRole("button", { name: t.refresh, exact: true }));
    });

    test(`S5 expired ${width} ${language}: message, Create button by keyboard, new endpoint gets focus`, async ({ page }) => {
      await setup(page);
      await seedStorage(page, { [endpointKey]: JSON.stringify(fakeEndpoint), [languageKey]: language });
      await mockFake(page, 404);
      await page.goto("/");
      await expect(page.getByText(t.expired)).toBeVisible();
      await expect(page.locator("body")).not.toContainText("Request failed");
      await expect(page.locator("body")).not.toContainText("Endpoint not found");
      await expect(page.locator(".expired-message")).toBeFocused();
      await verify(page);
      // The stale entry is kept until a new endpoint replaces it.
      expect(await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").endpointId, endpointKey)).toBe(fakeId);
      await tabTo(page, page.getByRole("button", { name: t.create }));
      await page.keyboard.press("Enter");
      await expect(page.locator("#endpoint-heading")).toBeFocused();
      expect(await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").endpointId, endpointKey)).not.toBe(fakeId);
      await verify(page);
    });
  }
}
