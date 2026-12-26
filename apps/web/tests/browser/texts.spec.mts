import { expect, test } from "@playwright/test";
import { baseUrl, createViaApi, endpointKey, languageKey, seedStorage, sendCapture } from "./helpers.mts";

test("a request without a body shows only the empty-body label (GET, any content type)", async ({ page, request }) => {
  const created = await createViaApi(request, baseUrl);
  await sendCapture(request, created, "?a=1", { method: "GET" });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "en" });
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await expect(page.locator(".detail pre")).toHaveText("(empty body)");
  expect(await page.locator(".detail").innerText()).not.toContain("Binary body");
  await page.getByRole("button", { name: "ID", exact: true }).click();
  await expect(page.locator(".detail pre")).toHaveText("(body kosong)");
  expect(await page.locator(".detail").innerText()).not.toContain("Body biner");
});

test("a real binary body still shows the Base64 label; an empty text body shows the empty label", async ({ page, request }) => {
  const created = await createViaApi(request, baseUrl);
  await sendCapture(request, created, "?bin=1", { data: "abc", headers: { "Content-Type": "application/octet-stream" } });
  await sendCapture(request, created, "?txt=1", { data: "", headers: { "Content-Type": "text/plain" } });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "en" });
  await page.goto("/");
  await page.locator(".request-list li button", { hasText: "bin=1" }).click();
  await expect(page.locator(".detail pre")).toContainText("Binary body (Base64):");
  await expect(page.locator(".detail pre")).toContainText("YWJj");
  await page.locator(".request-list li button", { hasText: "txt=1" }).click();
  await expect(page.locator("#detail-heading")).toContainText("txt=1");
  await expect(page.locator(".detail pre")).toHaveText("(empty body)");
});

for (const language of ["en", "id"] as const) {
  test(`card text: one expiry line and clear request counter (${language})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await sendCapture(request, created, "?c=1", { data: "x", headers: { "Content-Type": "text/plain" } });
    await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
    await page.goto("/");
    await expect(page.locator(".request-list li").first()).toBeVisible();
    const date = await page.evaluate(([iso, locale]) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(new Date(iso)), [created.expiresAt, language === "id" ? "id-ID" : "en-US"]);
    const grey = await page.locator(".endpoint-card > .muted").first().innerText();
    const green = await page.locator(".endpoint-card .endpoint-stats").innerText();
    const card = await page.locator(".endpoint-card").innerText();
    if (language === "en") {
      expect(grey).toBe(`Expires ${date}. Access to this endpoint is saved only in this browser.`);
      expect(green).toBe("Requests: 1 / 100");
    } else {
      expect(grey).toBe(`Kedaluwarsa ${date}. Akses ke endpoint ini hanya tersimpan di browser ini.`);
      expect(green).toBe("Request: 1 / 100");
    }
    expect(card.split(date).length - 1).toBe(1);
    expect(card).not.toContain("Viewer privat");
    expect(card).not.toContain("Capture");
    expect(card).not.toContain("viewer expires");
  });
}

for (const language of ["en", "id"] as const) {
  test(`blocked storage keeps the warning and still shows the expiry date (${language})`, async ({ page }) => {
    await seedStorage(page, { [languageKey]: language });
    await page.addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === "webhook-inspector.endpoint") throw new DOMException("blocked", "QuotaExceededError");
        return original.call(this, key, value);
      };
    });
    await page.goto("/");
    await page.getByRole("button", { name: language === "en" ? "Create endpoint" : "Buat endpoint" }).click();
    await expect(page.locator("#endpoint-heading")).toBeVisible();
    const text = await page.locator(".endpoint-card > .muted").first().innerText();
    const expiresAt = JSON.parse(await page.evaluate(() => JSON.stringify({ at: document.querySelector(".endpoint-card .endpoint-stats")?.textContent ?? "" }))).at as string;
    void expiresAt;
    if (language === "en") {
      expect(text).toMatch(/^Expires .+\d.* This browser blocks local storage, so this endpoint will be forgotten when the page reloads\.$/);
    } else {
      expect(text).toMatch(/^Kedaluwarsa .+\d.* Browser ini memblokir local storage, sehingga endpoint akan dilupakan saat reload\.$/);
    }
    expect(text).not.toContain("saved only in this browser");
  });
}
