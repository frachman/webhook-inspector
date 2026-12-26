import { expect, test } from "@playwright/test";
import { createViaApi, endpointKey, horizontalOverflow, languageKey, seedStorage, sendCapture } from "./helpers.mts";

const base = process.env.HOOKBIN_BASE_URL ?? "http://127.0.0.1:13000";
const long = "a".repeat(300);

for (const width of [320, 390]) {
  for (const language of ["en", "id"]) {
    test(`no horizontal page scroll at ${width}px (${language}) with long query, header and body`, async ({ page, request }) => {
      await page.setViewportSize({ width, height: 700 });
      const created = await createViaApi(request, base);
      await sendCapture(request, created, `?token=${long}`, {
        headers: { "Content-Type": "text/plain", [`X-Long-${"h".repeat(120)}`]: long, "X-Plain": "ok" },
        data: "b".repeat(5000),
      });
      await sendCapture(request, created, "?second=1", { headers: { "Content-Type": `application/vnd.${"c".repeat(150)}+json` }, data: `{"k":"${"d".repeat(400)}"}` });
      await seedStorage(page, { [endpointKey]: JSON.stringify(created), [languageKey]: language });
      await page.goto("/");
      await expect(page.locator(".request-list li").first()).toBeVisible();

      const list = await horizontalOverflow(page);
      console.log(`OVERFLOW list width=${width} ${language} ${JSON.stringify(list)}`);
      expect(list.scrollWidth, `offenders: ${list.offenders.join(", ")}`).toBeLessThanOrEqual(list.innerWidth);
      expect(list.offenders).toEqual([]);

      await page.locator(".request-list li button").first().click();
      await expect(page.locator(".detail")).toBeVisible();
      const detail = await horizontalOverflow(page);
      console.log(`OVERFLOW detail width=${width} ${language} ${JSON.stringify(detail)}`);
      expect(detail.scrollWidth, `offenders: ${detail.offenders.join(", ")}`).toBeLessThanOrEqual(detail.innerWidth);
      expect(detail.offenders).toEqual([]);

      await page.locator(".request-list li button").nth(1).click();
      const detailTwo = await horizontalOverflow(page);
      expect(detailTwo.scrollWidth, `offenders: ${detailTwo.offenders.join(", ")}`).toBeLessThanOrEqual(detailTwo.innerWidth);
    });
  }
}

test("no horizontal page scroll at 320px without an endpoint and with an endpoint without requests", async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  expect((await horizontalOverflow(page)).offenders).toEqual([]);
  const created = await createViaApi(request, base);
  await seedStorage(page, { [endpointKey]: JSON.stringify(created) });
  await page.goto("/");
  await expect(page.locator(".endpoint-card")).toBeVisible();
  const state = await horizontalOverflow(page);
  expect(state.scrollWidth).toBeLessThanOrEqual(state.innerWidth);
  expect(state.offenders).toEqual([]);
});
