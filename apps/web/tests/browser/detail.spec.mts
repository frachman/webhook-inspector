import { expect, test, type Locator, type Page } from "@playwright/test";
import { createViaApi, endpointKey, heights, horizontalOverflow, languageKey, rect, seedStorage, sendCapture, sendMany, baseUrl, type Created } from "./helpers.mts";

// The list is newest first, but sendMany posts in parallel batches: never assume which n a list position holds.
// One endpoint with 100 requests (plus one very tall request) is shared by the tests of this file.
let big: Created;
let tall: Created;

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  big = await createViaApi(request, baseUrl);
  await sendMany(request, big, 100);
  tall = await createViaApi(request, baseUrl);
  const headers: Record<string, string> = { "Content-Type": "text/plain" };
  for (let index = 0; index < 40; index += 1) headers[`x-tall-${index}`] = `value-${index}`;
  await sendCapture(request, tall, "?tall=1", { headers, data: Array.from({ length: 120 }, (_, line) => `line ${line}`).join("\n") });
});

/** The path shown on a list item, to compare with the detail heading. */
const pathOf = (item: Locator) => item.locator("span").nth(1).innerText();

async function open(page: Page, created: Created, width: number, language = "en") {
  await page.setViewportSize({ width, height: heights[width] });
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
  await page.goto("/");
  await expect(page.locator(".request-list li").first()).toBeVisible();
}

const stackedCases = [320, 390] as const;

for (const width of stackedCases) {
  for (const which of ["first", "last"] as const) {
    test(`stacked ${width}: opening the ${which} of 100 requests puts the detail heading at the top and focuses it; Back returns to the request`, async ({ page }) => {
      await open(page, big, width);
      const items = page.locator(".request-list li button");
      expect(await items.count()).toBe(100);
      const item = which === "first" ? items.first() : items.last();
      await item.scrollIntoViewIfNeeded();
      const itemId = await item.getAttribute("data-request-id");
      await item.click();
      await expect(page.locator("#detail-heading")).toBeVisible();
      await page.waitForTimeout(300);
      const heading = await rect(page, "#detail-heading");
      const viewport = heights[width];
      console.log(`DETAIL stacked width=${width} ${which} headingViewportTop=${Math.round(heading.top)} headingDocTop=${Math.round(heading.docTop)} viewport=${viewport}`);
      expect(heading.top).toBeGreaterThanOrEqual(0);
      expect(heading.bottom).toBeLessThanOrEqual(viewport * 0.6);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("detail-heading");
      await expect(page.locator("#detail-heading")).toHaveAttribute("tabindex", "-1");
      const back = page.getByRole("button", { name: "Back to list" });
      await expect(back).toBeVisible();
      expect((await rect(page, ".detail .back-button")).top).toBeGreaterThanOrEqual(0);
      const overflow = await horizontalOverflow(page);
      expect(overflow.offenders).toEqual([]);

      await back.click();
      const focused = await page.evaluate(() => ({ id: (document.activeElement as HTMLElement | null)?.dataset.requestId ?? null, top: document.activeElement?.getBoundingClientRect().top ?? -1, bottom: document.activeElement?.getBoundingClientRect().bottom ?? -1 }));
      expect(focused.id).toBe(itemId);
      expect(focused.top).toBeGreaterThanOrEqual(0);
      expect(focused.bottom).toBeLessThanOrEqual(viewport);
    });
  }
}

test("stacked 390, Indonesian: back button and keyboard use", async ({ page }) => {
  await open(page, big, 390, "id");
  const item = page.locator(".request-list li button").nth(5);
  await item.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#detail-heading")).toBeFocused();
  await expect(page.getByRole("button", { name: "Kembali ke daftar" })).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Kembali ke daftar" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(item).toBeFocused();
});

test("wide 1440: the detail stays visible while the list scrolls, without a page jump or a Back button", async ({ page }) => {
  await open(page, big, 1440);
  const viewport = heights[1440];
  const items = page.locator(".request-list li button");
  await items.first().click();
  await expect(page.locator(".detail")).toBeVisible();
  expect(await page.getByRole("button", { name: "Back to list" }).count()).toBe(0);
  // Scroll down the list until its last item is at the bottom of the screen: the sticky detail must still be on screen.
  await items.last().evaluate((element) => element.scrollIntoView({ block: "end" }));
  await page.waitForTimeout(200);
  const afterFirst = await rect(page, ".detail");
  console.log(`DETAIL wide first scrolledDown detailViewportTop=${Math.round(afterFirst.top)} bottom=${Math.round(afterFirst.bottom)} viewport=${viewport}`);
  expect(afterFirst.top).toBeGreaterThanOrEqual(0);
  expect(afterFirst.top).toBeLessThan(viewport / 2);
  expect(afterFirst.bottom).toBeLessThanOrEqual(viewport);

  const last = items.last();
  await last.evaluate((element) => element.scrollIntoView({ block: "end" }));
  const before = await page.evaluate(() => window.scrollY);
  const lastPath = await pathOf(last);
  await last.click();
  await expect(page.locator("#detail-heading")).toContainText(lastPath);
  await page.waitForTimeout(300);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(3);
  const afterLast = await rect(page, ".detail");
  console.log(`DETAIL wide last detailViewportTop=${Math.round(afterLast.top)} bottom=${Math.round(afterLast.bottom)}`);
  expect(afterLast.top).toBeGreaterThanOrEqual(0);
  expect(afterLast.bottom).toBeLessThanOrEqual(viewport);
  // Focus stays on the list item in the wide layout.
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.requestId ?? null)).not.toBeNull();
});

test("wide 1440: a detail taller than the viewport is a labelled scroll region that scrolls by keyboard", async ({ page }) => {
  await open(page, tall, 1440);
  await page.locator(".request-list li button").first().click();
  const region = page.getByRole("region", { name: /tall=1/ });
  await expect(region).toBeVisible();
  const metrics = await region.evaluate((element) => ({ scroll: element.scrollHeight, client: element.clientHeight, tabindex: element.getAttribute("tabindex") }));
  console.log(`DETAIL wide tall scrollHeight=${metrics.scroll} clientHeight=${metrics.client}`);
  expect(metrics.scroll).toBeGreaterThan(metrics.client);
  expect(metrics.tabindex).toBe("0");
  await region.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(200);
  expect((await rect(page, ".detail")).top).toBeGreaterThanOrEqual(0);
  expect((await rect(page, ".detail")).bottom).toBeLessThanOrEqual(heights[1440]);
  await region.focus();
  await page.keyboard.press("PageDown");
  await expect.poll(() => region.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test("a late response must not replace a newer selection or move focus", async ({ page }) => {
  await open(page, big, 390);
  const items = page.locator(".request-list li button");
  const firstId = await items.nth(0).getAttribute("data-request-id");
  await page.route(`**/requests/${firstId}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await route.continue();
  });
  const newer = await pathOf(items.nth(1));
  await items.nth(0).click();
  await items.nth(1).click();
  await expect(page.locator("#detail-heading")).toContainText(newer);
  await expect(page.locator("#detail-heading")).toBeFocused();
  await page.locator("#request-search").focus();
  await page.waitForTimeout(2500);
  await expect(page.locator("#detail-heading")).toContainText(newer);
  await expect(page.locator("#request-search")).toBeFocused();
});

test("wide 1440: fast successive selection keeps the newest detail too", async ({ page }) => {
  await open(page, big, 1440);
  const items = page.locator(".request-list li button");
  const firstId = await items.nth(0).getAttribute("data-request-id");
  await page.route(`**/requests/${firstId}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const newer = await pathOf(items.nth(2));
  await items.nth(0).click();
  await items.nth(2).click();
  await expect(page.locator("#detail-heading")).toContainText(newer);
  await page.waitForTimeout(2000);
  await expect(page.locator("#detail-heading")).toContainText(newer);
});
