import { expect, test, type Locator, type Page } from "@playwright/test";
import { alerts, baseUrl, createViaApi, endpointKey, heights, languageKey, seedStorage, sendCapture, type Created } from "./helpers.mts";

// Every failure message must be fully on screen when the control that caused it sits at the bottom edge of the viewport.
// The control is scrolled to the bottom with scrollIntoView({block:"end"}) and clicked with the mouse, so Playwright
// does not scroll the page before the click.

const sizes = [320, 390, 1440] as const;
let twelve: Created;
test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  twelve = await createViaApi(request, baseUrl);
  for (let index = 0; index < 11; index += 1) await sendCapture(request, twelve, `?small=${index}`, { data: `small ${index}`, headers: { "Content-Type": "text/plain" } });
  // Newest request (first in the list): a tall body, so the wide detail panel scrolls on its own and the cURL fallback is taller than the screen.
  const lines = Array.from({ length: 80 }, (_, index) => `line ${index} ${"x".repeat(20)}`).join("\n");
  await sendCapture(request, twelve, "?tall=1", { data: lines, headers: { "Content-Type": "text/plain" } });
});

async function open(page: Page, created: Created | null, width: number, language = "en") {
  await page.setViewportSize({ width, height: heights[width] });
  await seedStorage(page, { ...(created ? { [endpointKey]: JSON.stringify(created) } : {}), [languageKey]: language });
}

async function clipboardFails(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("denied")) }, configurable: true });
  });
}

/** Scrolls the control to the bottom edge (also inside the scrolling detail panel) and clicks it with the mouse. */
async function clickAtBottom(page: Page, control: Locator) {
  await control.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.waitForTimeout(150);
  const box = (await control.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(heights[page.viewportSize()!.width] + 0.5);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** The message text line must be inside the viewport and inside every scrolling ancestor; a message that fits must be entirely visible. */
async function expectOnScreen(page: Page, alert: Locator) {
  const result = await alert.evaluate((element) => {
    const line = element.querySelector("p") ?? element;
    let top = 0;
    let bottom = window.innerHeight;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const { overflowY } = getComputedStyle(parent);
      if (overflowY !== "auto" && overflowY !== "scroll") continue;
      const area = parent.getBoundingClientRect();
      top = Math.max(top, area.top);
      bottom = Math.min(bottom, area.bottom);
    }
    const whole = element.getBoundingClientRect();
    const text = line.getBoundingClientRect();
    return { top, bottom, wholeTop: whole.top, wholeBottom: whole.bottom, textTop: text.top, textBottom: text.bottom, viewport: window.innerHeight };
  });
  console.log(`REVEAL ${JSON.stringify({ ...result, wholeTop: Math.round(result.wholeTop), wholeBottom: Math.round(result.wholeBottom), textTop: Math.round(result.textTop), textBottom: Math.round(result.textBottom) })}`);
  expect(result.textTop).toBeGreaterThanOrEqual(result.top - 1);
  expect(result.textBottom).toBeLessThanOrEqual(result.bottom + 1);
  if (result.wholeBottom - result.wholeTop <= result.bottom - result.top) {
    expect(result.wholeTop).toBeGreaterThanOrEqual(result.top - 1);
    expect(result.wholeBottom).toBeLessThanOrEqual(result.bottom + 1);
  }
}

for (const width of sizes) {
  test(`URL copy failure is on screen when Copy is at the bottom edge, twice in a row (${width})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await open(page, created, width);
    await page.goto("/");
    await expect(page.locator(".endpoint-card .url-row button")).toBeVisible();
    await clipboardFails(page);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await clickAtBottom(page, page.locator(".endpoint-card .url-row button"));
      await expect(alerts(page)).toHaveText("Copy failed. Select the webhook URL and copy it manually.");
      await page.waitForTimeout(200);
      await expectOnScreen(page, alerts(page));
    }
  });

  test(`list refresh failure is on screen when Refresh is at the bottom edge (${width})`, async ({ page }) => {
    await open(page, twelve, width);
    await page.goto("/");
    await expect(page.locator(".request-list li").first()).toBeVisible();
    await page.route(`**/endpoints/${twelve.endpointId}/requests`, (route) => route.fulfill({ status: 500, body: "" }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await clickAtBottom(page, page.getByRole("button", { name: "Refresh" }));
      await expect(alerts(page)).toHaveText("Unable to load captured requests. Try again.");
      await page.waitForTimeout(200);
      await expectOnScreen(page, alerts(page));
    }
  });

  test(`detail failure is on screen when the tapped request is at the bottom edge (${width})`, async ({ page }) => {
    await open(page, twelve, width);
    await page.goto("/");
    const first = page.locator(".request-list li button").first();
    await expect(first).toBeVisible();
    const id = await first.getAttribute("data-request-id");
    await page.route(`**/requests/${id}`, (route) => route.fulfill({ status: 500, body: "" }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await clickAtBottom(page, first);
      await expect(alerts(page)).toHaveText("Unable to load request detail. Try again.");
      await page.waitForTimeout(200);
      await expectOnScreen(page, alerts(page));
    }
  });

  test(`creation failure is on screen when Create is at the bottom edge, with no endpoint and expired (${width})`, async ({ page }) => {
    await open(page, null, width);
    await page.route("**/api/backend/endpoints", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, body: "" }) : route.continue()));
    await page.goto("/");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await clickAtBottom(page, page.getByRole("button", { name: "Create endpoint" }));
      await expect(alerts(page)).toHaveText("Unable to create an endpoint. Try again.");
      await page.waitForTimeout(200);
      await expectOnScreen(page, alerts(page));
    }
    const fakeId = "00000000-0000-4000-8000-0000000000e2";
    const fake = { endpointId: fakeId, webhookUrl: `${baseUrl}/w/fake`, viewerToken: "t", createdAt: "2026-01-01T00:00:00Z", expiresAt: "2099-01-01T00:00:00Z" };
    await page.evaluate(([key, value]) => window.localStorage.setItem(key, value), [endpointKey, JSON.stringify(fake)]);
    await page.route(`**/endpoints/${fakeId}/requests`, (route) => route.fulfill({ status: 404, body: "" }));
    await page.reload();
    await expect(page.getByText("This endpoint has expired.")).toBeVisible();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await clickAtBottom(page, page.locator(".expired-card button"));
      await expect(alerts(page)).toHaveText("Unable to create an endpoint. Try again.");
      await page.waitForTimeout(200);
      await expectOnScreen(page, alerts(page));
    }
  });

  for (const kind of ["body", "curl"] as const) {
    test(`detail copy ${kind} failure is on screen when its button is at the bottom edge, twice in a row (${width})`, async ({ page }) => {
      await open(page, twelve, width);
      await page.goto("/");
      await page.locator(".request-list li button").first().click();
      await expect(page.locator("#detail-heading")).toBeVisible();
      await clipboardFails(page);
      const button = page.locator(".detail-actions button").nth(kind === "body" ? 0 : 1);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await clickAtBottom(page, button);
        await expect(alerts(page).first()).toContainText("Copy failed. Select the text and copy it manually.");
        await page.waitForTimeout(200);
        await expectOnScreen(page, alerts(page));
        await expect(page.locator("#detail-heading")).not.toBeFocused();
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test(`nothing scrolls when the message is already visible (${width})`, async ({ page, request }) => {
    const created = await createViaApi(request, baseUrl);
    await open(page, created, width);
    await page.goto("/");
    await clipboardFails(page);
    const button = page.locator(".endpoint-card .url-row button");
    await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => window.scrollY);
    await button.click();
    await expect(alerts(page)).toBeVisible();
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
}
