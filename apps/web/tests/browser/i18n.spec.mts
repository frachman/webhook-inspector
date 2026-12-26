import { expect, test, type Page } from "@playwright/test";
import { createViaApi, endpointKey, languageKey, seedStorage, sendCapture } from "./helpers.mts";

const base = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";
const english = ["send requests to", "your webhook url", "try it now", "captured traffic", "refresh", "forget this", "cancel", "no requests yet", "how it works", "why use hookbin", "copy", "unable to", "search requests", "no content type", "empty body", "binary body", "read the usage guide", "create endpoint", "disposable", "this private viewer", "requests:", "access to this endpoint", "expires", "language"];

async function visibleStrings(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [document.body.innerText.toLowerCase()];
    for (const element of Array.from(document.querySelectorAll("[aria-label],[placeholder],[title]"))) {
      for (const attribute of ["aria-label", "placeholder", "title"]) {
        const value = element.getAttribute(attribute);
        if (value) out.push(value.toLowerCase());
      }
    }
    return out.join("\n");
  });
}

test("Indonesian page has no English UI text, with an endpoint, requests and a selected request", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  await sendCapture(request, created, "?x=1", { data: "binary-ish", headers: { "Content-Type": "application/octet-stream" } });
  await sendCapture(request, created, "", { method: "GET" });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "id" });
  await page.goto("/");
  await expect(page.locator(".request-list li").first()).toBeVisible();
  await page.locator(".request-list li button", { hasText: "x=1" }).click();
  await expect(page.locator(".detail")).toBeVisible();
  const text = await visibleStrings(page);
  expect(english.filter((phrase) => text.includes(phrase))).toEqual([]);
  for (const expected of ["kirim request ke", "url webhook anda", "coba sekarang", "request yang masuk", "muat ulang", "metode, path, content type", "salin body", "salin sebagai curl", "lupakan endpoint ini", "m01 ·", "muat ulang untuk melihat data yang masuk.", "body biner (base64):"]) {
    expect(text, expected).toContain(expected);
  }
  expect(text).not.toContain("m001");
  await page.locator(".request-list li button").first().click();
  await expect(page.locator(".detail pre")).toHaveText("(body kosong)");
  expect(await visibleStrings(page)).toContain("tanpa content type");
  await page.getByRole("button", { name: "Lupakan endpoint ini" }).click();
  await expect(page.getByRole("group", { name: /Lupakan endpoint ini\?/ })).toContainText("Anda akan kehilangan akses ke request yang sudah masuk di browser ini.");
  expect(await page.locator(".language-toggle").getAttribute("aria-label")).toBe("Bahasa");
});

test("English page uses the English table strings and an empty body label", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  await sendCapture(request, created, "", { method: "GET" });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "en" });
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await expect(page.locator(".detail pre")).toBeVisible();
  const text = await visibleStrings(page);
  for (const expected of ["send requests to", "your webhook url", "try it now", "captured traffic", "copy as curl", "no content type", "m01 ·"]) expect(text).toContain(expected);
  await expect(page.locator(".detail pre")).toContainText("(empty body)");
});

test("html lang follows the chosen language, on toggle and on reload", async ({ page }) => {
  await page.goto("/");
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
  await page.getByRole("button", { name: "ID", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("id");
  await expect(page.getByRole("button", { name: "ID", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(page.getByRole("button", { name: "Buat endpoint" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("id");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
  expect(await page.evaluate((key) => window.localStorage.getItem(key), languageKey)).toBe("en");
});

test("dates follow the language, not the browser locale", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "id" });
  await page.goto("/");
  const idDate = await page.evaluate((iso) => new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(iso)), created.expiresAt);
  await expect(page.locator(".endpoint-card .muted").first()).toContainText(idDate);
  await page.getByRole("button", { name: "EN", exact: true }).click();
  const enDate = await page.evaluate((iso) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(iso)), created.expiresAt);
  await expect(page.locator(".endpoint-card .muted").first()).toContainText(enDate);
});

test("blocked language storage does not crash the page", async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key === "webhook-inspector.language") throw new DOMException("blocked", "SecurityError");
      return original.call(this, key);
    };
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create endpoint" })).toBeVisible();
  expect(errors).toEqual([]);
});
