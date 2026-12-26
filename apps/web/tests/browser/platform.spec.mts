import { expect, test } from "@playwright/test";

test("the home page HTML still contains Webhook Inspector (production healthcheck)", async ({ request }) => {
  const response = await request.get("/");
  expect(response.ok()).toBeTruthy();
  expect(await response.text()).toContain("Webhook Inspector");
});

test("no console errors or failed requests, no /docs prefetch, nothing sent to Google Analytics", async ({ page }) => {
  const problems: string[] = [];
  const requested: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
  page.on("request", (request) => requested.push(request.url()));
  await page.goto("/");
  const link = page.getByRole("link", { name: /usage guide/i });
  await link.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  expect(problems).toEqual([]);
  expect(requested.filter((url) => new URL(url).pathname.startsWith("/docs"))).toEqual([]);
  expect(requested.filter((url) => /googletagmanager|google-analytics|analytics\.google/.test(url))).toEqual([]);
  await expect(link).toHaveAttribute("href", "/docs");
});

test("the guide link navigates to the docs host", async ({ page }) => {
  await page.route("https://docs.mikrolyt.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>docs</title>" }));
  await page.goto("/");
  await page.getByRole("link", { name: /usage guide/i }).click();
  await page.waitForURL("https://docs.mikrolyt.com/hookbin");
});
