import { expect, test } from "@playwright/test";
import { box, createViaApi, endpointKey, heights, languageKey, seedStorage, sendCapture } from "./helpers.mts";

const base = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";

for (const width of [390, 1440]) {
  test(`after creating an endpoint the card, full URL and Copy are in the first viewport at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: heights[width] });
    await page.goto("/");
    const before = await box(page, "main .how-it-works");
    await page.getByRole("button", { name: "Create endpoint" }).click();
    await expect(page.locator("#endpoint-heading")).toBeVisible();
    await expect(page.locator(".endpoint-card code")).toBeVisible();

    const heading = await box(page, "#endpoint-heading");
    const url = await box(page, ".endpoint-card code");
    const copy = await box(page, ".endpoint-card .url-row button");
    const viewport = heights[width];
    console.log(`MEASURE width=${width} howItWorksTop(before create)=${Math.round(before.top)} headingTop=${Math.round(heading.top)} urlBottom=${Math.round(url.bottom)} copyBottom=${Math.round(copy.bottom)} viewportHeight=${viewport} scrollY=${await page.evaluate(() => window.scrollY)}`);

    // Visible in the viewport without the user scrolling (viewport coordinates after focus handling).
    for (const part of [heading, url, copy]) {
      expect(part.viewportTop).toBeGreaterThanOrEqual(0);
      expect(part.viewportBottom).toBeLessThanOrEqual(viewport);
    }
    // The full URL text is rendered, not clipped.
    const created = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"), endpointKey);
    await expect(page.locator(".endpoint-card code")).toHaveText(created.webhookUrl);
    expect(url.left).toBeGreaterThanOrEqual(0);
    expect(url.right).toBeLessThanOrEqual(width);
    expect(copy.right).toBeLessThanOrEqual(width);

    // Focus moved to the card heading, which is programmatically focusable only.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("endpoint-heading");
    await expect(page.locator("#endpoint-heading")).toHaveAttribute("tabindex", "-1");
  });
}

for (const restored of [false, true]) {
  test(`block order with an endpoint (${restored ? "restored from localStorage" : "just created"})`, async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const created = await createViaApi(request, base);
    await sendCapture(request, created, "?probe=1", { data: "{}", headers: { "Content-Type": "application/json" } });
    if (restored) {
      await seedStorage(page, { [endpointKey]: JSON.stringify(created) });
      await page.goto("/");
    } else {
      await page.goto("/");
      await page.getByRole("button", { name: "Create endpoint" }).click();
      await expect(page.locator("#endpoint-heading")).toBeVisible();
      const own = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"), endpointKey);
      await sendCapture(request, own, "?probe=1", { data: "{}", headers: { "Content-Type": "application/json" } });
      await page.getByRole("button", { name: "Refresh" }).click();
    }
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator(".request-list li").first()).toBeVisible();
    const y = {
      title: (await box(page, "main h1")).top,
      card: (await box(page, ".endpoint-card")).top,
      list: (await box(page, ".inspector")).top,
      how: (await box(page, ".how-it-works")).top,
      why: (await box(page, ".benefits")).top,
    };
    console.log(`ORDER restored=${restored} ${JSON.stringify(y)}`);
    expect(y.title).toBeLessThan(y.card);
    expect(y.card).toBeLessThan(y.list);
    expect(y.list).toBeLessThan(y.how);
    expect(y.how).toBeLessThan(y.why);
  });
}

test("without an endpoint the order is unchanged: title, how it works, create button, why", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Create endpoint" })).toBeVisible();
  const y = { title: (await box(page, "main h1")).top, how: (await box(page, ".how-it-works")).top, create: (await box(page, "main .hero > button")).top, why: (await box(page, ".benefits")).top };
  expect(y.title).toBeLessThan(y.how);
  expect(y.how).toBeLessThan(y.create);
  expect(y.create).toBeLessThan(y.why);
});

test("forget needs a confirmation, Cancel keeps the endpoint, Forget removes the stored credentials", async ({ page, request }) => {
  const created = await createViaApi(request, base);
  await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: "en" });
  await page.goto("/");
  const forget = page.getByRole("button", { name: "Forget this endpoint" });
  await expect(forget).toBeVisible();
  // It is the last interactive block of the card (bottom, secondary).
  const cardBottom = (await box(page, ".endpoint-card")).bottom;
  expect(cardBottom - (await box(page, ".endpoint-card .forget-action")).bottom).toBeLessThan(40);
  await forget.click();
  const confirm = page.getByRole("group", { name: /Forget this endpoint\?/ });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("You will lose access to its captured requests in this browser.");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(forget).toBeFocused();
  expect(await page.evaluate((key) => window.localStorage.getItem(key), endpointKey)).not.toBeNull();
  await forget.click();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(forget).toBeFocused();
  await forget.click();
  await confirm.getByRole("button", { name: "Forget", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create endpoint" })).toBeFocused();
  expect(await page.evaluate((key) => window.localStorage.getItem(key), endpointKey)).toBeNull();
});
