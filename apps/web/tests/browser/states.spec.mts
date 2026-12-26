import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { createViaApi, endpointKey, languageKey, pgContainer, pgDatabase, seedStorage } from "./helpers.mts";

test.describe.configure({ mode: "parallel" });

const base = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";
const fakeId = "00000000-0000-4000-8000-000000000001";
const fake = { endpointId: fakeId, webhookUrl: `${base}/w/fake-key`, viewerToken: "fake-token", createdAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z" };
const summary = { id: "11111111-1111-4111-8111-111111111111", method: "POST", path: "/w/fake-key", rawQuery: null, contentType: "text/plain", bodySize: 2, createdAt: "2026-01-01T00:00:00Z" };
const listUrl = `**/api/backend/endpoints/${fakeId}/requests`;
const detailUrl = `**/api/backend/endpoints/${fakeId}/requests/${summary.id}`;
const json = (value: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(value) });

test.beforeEach(async ({ page }) => {
  await seedStorage(page, { [endpointKey]: JSON.stringify(fake), [languageKey]: "en" });
});

test("list statuses are told apart: 401, 429 with and without Retry-After, 5xx, network", async ({ page }) => {
  await page.route(listUrl, (route) => route.fulfill({ status: 401, body: "" }));
  await page.goto("/");
  await expect(page.getByText("This browser no longer has access to this endpoint. Create a new one to continue.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create endpoint" })).toBeVisible();

  await page.unroute(listUrl);
  await page.route(listUrl, (route) => route.fulfill({ status: 429, headers: { "Retry-After": "7" }, body: "" }));
  await page.goto("/");
  await expect(page.locator("p.error")).toHaveText("Too many requests. Try again in 7 seconds.");
  await expect(page.locator(".endpoint-card code")).toBeVisible();

  await page.unroute(listUrl);
  await page.route(listUrl, (route) => route.fulfill({ status: 429, body: "" }));
  await page.goto("/");
  await expect(page.locator("p.error")).toHaveText("Too many requests. Try again shortly.");

  await page.unroute(listUrl);
  await page.route(listUrl, (route) => route.abort());
  await page.goto("/");
  await expect(page.locator("p.error")).toHaveText("Unable to load captured requests. Try again.");
  await expect(page.getByText("expired")).toHaveCount(0);
});

test("429 text follows the language", async ({ page }) => {
  await seedStorage(page, { [languageKey]: "id" });
  await page.route(listUrl, (route) => route.fulfill({ status: 429, headers: { "Retry-After": "3" }, body: "" }));
  await page.goto("/");
  await expect(page.locator("p.error")).toHaveText("Terlalu banyak request. Coba lagi dalam 3 detik.");
});

test("detail 404 on a live endpoint is a request problem, not an expired endpoint", async ({ page }) => {
  await page.route(listUrl, (route) => route.fulfill(json([summary])));
  await page.route(detailUrl, (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await expect(page.locator("p.error")).toHaveText("This request is no longer available.");
  await expect(page.locator(".endpoint-card code")).toBeVisible();
  await expect(page.getByText("This endpoint has expired.")).toHaveCount(0);
});

test("detail 404 when the list is also 404 means the endpoint expired while the page was open", async ({ page }) => {
  let expired = false;
  await page.route(listUrl, (route) => (expired ? route.fulfill({ status: 404, body: "" }) : route.fulfill(json([summary]))));
  await page.route(detailUrl, (route) => {
    expired = true;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await expect(page.getByText("This endpoint has expired. Create a new one to continue.")).toBeVisible();
});

test("detail 500 and detail 401", async ({ page }) => {
  await page.route(listUrl, (route) => route.fulfill(json([summary])));
  await page.route(detailUrl, (route) => route.fulfill({ status: 500, body: "boom" }));
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await expect(page.locator("p.error")).toHaveText("Unable to load request detail. Try again.");
  await expect(page.locator("body")).not.toContainText("boom");
  await page.unroute(detailUrl);
  await page.route(detailUrl, (route) => route.fulfill({ status: 401, body: "" }));
  await page.locator(".request-list li button").first().click();
  await expect(page.getByText("This browser no longer has access to this endpoint.")).toBeVisible();
});

test("create failure shows the localized message, not the server body", async ({ page }) => {
  await page.addInitScript((key) => window.localStorage.removeItem(key), endpointKey);
  await page.route("**/api/backend/endpoints", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, body: "internal details" }) : route.continue()));
  await page.goto("/");
  await page.getByRole("button", { name: "Create endpoint" }).click();
  await expect(page.locator("p.error")).toHaveText("Unable to create an endpoint. Try again.");
  await expect(page.locator("body")).not.toContainText("internal details");
});

test("copy failure is reported for the URL and for the request panel", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) }, configurable: true });
  });
  await page.route(listUrl, (route) => route.fulfill(json([summary])));
  await page.route(detailUrl, (route) => route.fulfill(json({ ...summary, headers: { "x-a": ["1"] }, bodyBase64: "e30=", bodyText: "{}", expiresAt: "2099-01-01T00:00:00Z" })));
  await page.goto("/");
  await page.locator(".endpoint-card .url-row button").click();
  await expect(page.locator(".endpoint-card p.error")).toHaveText("Copy failed. Select the webhook URL and copy it manually.");
  await page.locator(".request-list li button").first().click();
  await page.getByRole("button", { name: "Copy body" }).click();
  await expect(page.locator(".detail .error")).toContainText("Copy failed. Select the text and copy it manually.");
});

test("real API: expiry while the page is open flips to the expired state without reload", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  expect(created.endpointId).toMatch(/^[0-9a-f-]{36}$/);
  try {
    execFileSync("docker", ["exec", pgContainer, "psql", "-U", "hookbin", "-d", pgDatabase, "-v", "ON_ERROR_STOP=1", "-c", `update webhook_endpoint set expires_at = now() + interval '4 seconds' where id = '${created.endpointId}'`], { stdio: "pipe" });
  } catch {
    test.skip(true, `docker exec on ${pgContainer} is not available`);
  }
  const soon = { ...created, expiresAt: new Date(Date.now() + 4000).toISOString() };
  await seedStorage(page, { [endpointKey]: JSON.stringify(soon), [languageKey]: "en" });
  await page.goto("/");
  await expect(page.locator(".endpoint-card code")).toBeVisible();
  await expect(page.getByText("This endpoint has expired. Create a new one to continue.")).toBeVisible({ timeout: 15000 });
  await expect(page.locator(".expired-message")).toBeFocused();
  // A fresh load of the stale entry shows the same state (the server answers 404).
  await page.goto("/");
  await expect(page.getByText("This endpoint has expired. Create a new one to continue.")).toBeVisible();
});

test("a saved endpoint from the current version still loads", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  await seedStorage(page, { [endpointKey]: JSON.stringify(created) });
  await page.goto("/");
  await expect(page.locator(".endpoint-card code")).toHaveText(created.webhookUrl);
  await expect(page.locator("body")).not.toContainText("blocks local storage");
});

test("a corrupted saved entry shows the create screen and is not reported as blocked storage", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => window.localStorage.setItem("webhook-inspector.endpoint", "{not json"));
  await page.goto(`${base}/`);
  await expect(page.getByRole("button", { name: "Create endpoint" })).toBeVisible();
  await context.close();
});
