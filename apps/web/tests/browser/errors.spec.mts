import { expect, test, type Page } from "@playwright/test";
import { alerts, baseUrl, createViaApi, endpointKey, heights, horizontalOverflow, languageKey, rect, seedStorage, sendCapture, sendMany, type Created } from "./helpers.mts";

let many: Created;
test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  many = await createViaApi(request, baseUrl);
  await sendMany(request, many, 100);
});

async function open(page: Page, created: Created, width: number, language = "en") {
  await page.setViewportSize({ width, height: heights[width] });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
}

async function clipboard(page: Page, mode: "fail" | "ok") {
  await page.evaluate((value) => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => (value === "fail" ? Promise.reject(new Error("denied")) : Promise.resolve()) }, configurable: true });
  }, mode);
}

const inViewport = (box: { top: number; bottom: number }, height: number) => {
  expect(box.top).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(height);
};

for (const width of [390, 1440]) {
  test(`URL copy failure appears in the card next to Copy and clears on success (${width})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await open(page, created, width);
    await page.goto("/");
    await clipboard(page, "fail");
    await page.locator(".endpoint-card .url-row button").click();
    const alert = alerts(page);
    await expect(alert).toHaveText("Copy failed. Select the webhook URL and copy it manually.");
    const card = await rect(page, ".endpoint-card");
    const copy = await rect(page, ".endpoint-card .url-row button");
    const box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inCard: !!element.closest(".endpoint-card") }));
    console.log(`ERROR url width=${width} copyBottom=${Math.round(copy.bottom)} alertTop=${Math.round(box.top)} alertBottom=${Math.round(box.bottom)}`);
    expect(box.inCard).toBe(true);
    expect(box.top).toBeGreaterThanOrEqual(copy.bottom - 1);
    expect(box.top - copy.bottom).toBeLessThan(120);
    expect(box.bottom).toBeLessThanOrEqual(card.bottom);
    inViewport(box, heights[width]);
    await clipboard(page, "ok");
    await page.locator(".endpoint-card .url-row button").click();
    await expect(alerts(page)).toHaveCount(0);
  });
}

for (const width of [390, 1440]) {
  test(`Refresh failure appears under the Captured traffic heading and clears on a good refresh (${width})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await sendCapture(request, created, "?r=1", { data: "x", headers: { "Content-Type": "text/plain" } });
    await open(page, created, width);
    await page.goto("/");
    await expect(page.locator(".request-list li").first()).toBeVisible();
    const pattern = `**/endpoints/${created.endpointId}/requests`;
    await page.route(pattern, (route) => route.fulfill({ status: 500, body: "" }));
    await page.getByRole("button", { name: "Refresh" }).click();
    const alert = alerts(page);
    await expect(alert).toHaveText("Unable to load captured requests. Try again.");
    const heading = await rect(page, "#inspector-heading");
    const refresh = await rect(page, ".inspector .section-heading button");
    const box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inInspector: !!element.closest(".inspector") }));
    console.log(`ERROR refresh width=${width} headingBottom=${Math.round(heading.bottom)} refreshBottom=${Math.round(refresh.bottom)} alertTop=${Math.round(box.top)}`);
    expect(box.inInspector).toBe(true);
    expect(box.top).toBeGreaterThanOrEqual(heading.bottom - 1);
    expect(box.top - refresh.bottom).toBeLessThan(120);
    inViewport(box, heights[width]);
    await page.unroute(pattern);
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(alerts(page)).toHaveCount(0);
  });
}

test("429 on refresh is shown under the heading too", async ({ page, request }) => {
  const created = await createViaApi(request, baseUrl);
  await open(page, created, 390);
  await page.goto("/");
  await expect(page.getByText("No requests yet.")).toBeVisible();
  await page.route(`**/endpoints/${created.endpointId}/requests`, (route) => route.fulfill({ status: 429, headers: { "Retry-After": "9" }, body: "" }));
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(alerts(page)).toHaveText("Too many requests. Try again in 9 seconds.");
  const box = await alerts(page).evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inInspector: !!element.closest(".inspector") }));
  expect(box.inInspector).toBe(true);
  inViewport(box, heights[390]);
});

for (const kind of ["500", "404", "429"] as const) {
  test(`detail failure (${kind}) after tapping a request far down a 100-item list at 390 is on screen under the heading`, async ({ page }) => {
    await open(page, many, 390);
    await page.goto("/");
    await expect(page.locator(".request-list li").first()).toBeVisible();
    const last = page.locator(".request-list li button").last();
    const lastId = await last.getAttribute("data-request-id");
    await page.route(`**/requests/${lastId}`, (route) => (kind === "429" ? route.fulfill({ status: 429, headers: { "Retry-After": "4" }, body: "" }) : route.fulfill({ status: Number(kind), body: "" })));
    await last.scrollIntoViewIfNeeded();
    const tappedTop = await last.evaluate((element) => element.getBoundingClientRect().top);
    await last.click();
    const alert = alerts(page);
    const expected = kind === "500" ? "Unable to load request detail. Try again." : kind === "404" ? "This request is no longer available." : "Too many requests. Try again in 4 seconds.";
    await expect(alert).toHaveText(expected);
    await page.waitForTimeout(300);
    const box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inInspector: !!element.closest(".inspector"), underHeading: element.getBoundingClientRect().top >= (document.getElementById("inspector-heading")?.getBoundingClientRect().bottom ?? 0) - 1 }));
    console.log(`ERROR detail-${kind} tappedViewportTop=${Math.round(tappedTop)} alertViewportTop=${Math.round(box.top)} alertBottom=${Math.round(box.bottom)}`);
    expect(box.inInspector).toBe(true);
    expect(box.underHeading).toBe(true);
    inViewport(box, heights[390]);
  });
}

for (const width of [320, 390, 1440]) {
  test(`detail panel copy failures are shown under the copy buttons; cURL failure also shows the text to select (${width})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await sendCapture(request, created, `?token=${"q".repeat(200)}`, { data: JSON.stringify({ a: "b".repeat(300) }), headers: { "Content-Type": "application/json", "X-Long": "h".repeat(250) } });
    await open(page, created, width);
    await page.goto("/");
    await page.locator(".request-list li button").first().click();
    await expect(page.locator("#detail-heading")).toBeVisible();
    await clipboard(page, "fail");
    const buttons = await rect(page, ".detail-actions");
    await page.getByRole("button", { name: "Copy body" }).click();
    let alert = alerts(page);
    await expect(alert).toHaveText("Copy failed. Select the text and copy it manually.");
    let box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inDetail: !!element.closest(".detail") }));
    const actions = await rect(page, ".detail-actions");
    console.log(`ERROR copy-body width=${width} buttonsBottom=${Math.round(actions.bottom)} alertTop=${Math.round(box.top)} alertBottom=${Math.round(box.bottom)} viewport=${heights[width]}`);
    expect(box.inDetail).toBe(true);
    expect(box.top).toBeGreaterThanOrEqual(actions.bottom - 1);
    expect(box.top - actions.bottom).toBeLessThan(80);
    inViewport(box, heights[width]);
    expect(await alert.locator("pre").count()).toBe(0);
    void buttons;

    await page.getByRole("button", { name: "Copy as cURL" }).click();
    alert = alerts(page);
    await expect(alert).toContainText("Copy failed. Select the text and copy it manually.");
    await expect(alert.locator("pre")).toContainText("curl -X POST");
    await expect(alert.locator("pre")).toContainText("x-long");
    const overflow = await horizontalOverflow(page);
    expect(overflow.scrollWidth, overflow.offenders.join(",")).toBeLessThanOrEqual(overflow.innerWidth);
    expect(overflow.offenders).toEqual([]);

    await clipboard(page, "ok");
    await page.getByRole("button", { name: "Copy as cURL" }).click();
    await expect(alerts(page)).toHaveCount(0);
  });
}

test("Indonesian copy and detail messages", async ({ page, request }) => {
  const created = await createViaApi(request, baseUrl);
  await sendCapture(request, created, "", { data: "x", headers: { "Content-Type": "text/plain" } });
  await open(page, created, 390, "id");
  await page.goto("/");
  await page.locator(".request-list li button").first().click();
  await clipboard(page, "fail");
  await page.getByRole("button", { name: "Salin body" }).click();
  await expect(alerts(page)).toHaveText("Gagal menyalin. Pilih teksnya lalu salin manual.");
});

test("creation failure appears next to the Create button, with no endpoint and in the expired state, and clears on retry", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedStorage(page, { [languageKey]: "en" });
  await page.route("**/api/backend/endpoints", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, body: "" }) : route.continue()));
  await page.goto("/");
  const create = page.getByRole("button", { name: "Create endpoint" });
  await create.click();
  let alert = alerts(page);
  await expect(alert).toHaveText("Unable to create an endpoint. Try again.");
  let button = await rect(page, "main .hero > button");
  let box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inCard: !!element.closest(".hero") }));
  console.log(`ERROR create-empty buttonBottom=${Math.round(button.bottom)} alertTop=${Math.round(box.top)}`);
  expect(box.top).toBeGreaterThanOrEqual(button.bottom - 1);
  expect(box.top - button.bottom).toBeLessThan(80);
  inViewport(box, 844);
  await create.click();
  await expect(alerts(page)).toHaveText("Unable to create an endpoint. Try again.");

  // Retry that succeeds clears the message.
  await page.unroute("**/api/backend/endpoints");
  await create.click();
  await expect(page.locator("#endpoint-heading")).toBeVisible();
  await expect(alerts(page)).toHaveCount(0);

  // Expired state.
  const fakeId = "00000000-0000-4000-8000-0000000000e1";
  const fake = { endpointId: fakeId, webhookUrl: `${baseUrl}/w/fake`, viewerToken: "t", createdAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z" };
  await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), [endpointKey, JSON.stringify(fake)]);
  await page.route(`**/endpoints/${fakeId}/requests`, (route) => route.fulfill({ status: 404, body: "" }));
  await page.route("**/api/backend/endpoints", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, body: "" }) : route.continue()));
  await page.reload();
  await expect(page.getByText("This endpoint has expired.")).toBeVisible();
  await page.getByRole("button", { name: "Create endpoint" }).click();
  alert = alerts(page);
  await expect(alert).toHaveText("Unable to create an endpoint. Try again.");
  button = await rect(page, ".expired-card button");
  box = await alert.evaluate((element) => ({ top: element.getBoundingClientRect().top, bottom: element.getBoundingClientRect().bottom, inCard: !!element.closest(".expired-card") }));
  console.log(`ERROR create-expired buttonBottom=${Math.round(button.bottom)} alertTop=${Math.round(box.top)}`);
  expect(box.inCard).toBe(true);
  expect(box.top).toBeGreaterThanOrEqual(button.bottom - 1);
  expect(box.top - button.bottom).toBeLessThan(80);
  inViewport(box, 844);
});
