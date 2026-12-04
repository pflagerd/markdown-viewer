// The toolbar's theme button flips Light ↔ Dark, one click each way;
// Automatic (follow Chrome) is the default and a File menu item.
const fs = require('fs');
const { test, expect, openApp, appErrors, openMarkdown, view, work, openFileMenu, fileMenuItem, clickFileMenuItem } = require('./helpers');

test.afterEach(async ({ page }) => {
  expect(appErrors(page)).toEqual([]);
});

const button = (page) => page.locator('#theme-btn');
const bg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const WHITE = 'rgb(255, 255, 255)';
const DARK = 'rgb(13, 17, 23)';   // --bg in style.css's dark colours
const saved = (page) => {
  try {
    return JSON.parse(fs.readFileSync(work(page).settingsFile, 'utf8')).theme;
  } catch {
    return undefined;
  }
};
const hlSheets = (page) => page.evaluate(() => [...document.querySelectorAll('link[data-theme-variant]')].map((l) => [l.getAttribute('href').split('/').pop(), l.media]));

for (const scheme of ['light', 'dark']) {
  test(`Auto follows Chrome's ${scheme} scheme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page);
    await expect(button(page)).toHaveAttribute('data-theme', 'auto');
    const look = scheme === 'dark' ? 'Dark' : 'Light';
    await expect(button(page)).toHaveAttribute('title', `Theme: ${look} (automatic, follows Chrome). Click for ${scheme === 'dark' ? 'Light' : 'Dark'}`);
    expect(await bg(page)).toBe(scheme === 'dark' ? DARK : WHITE);
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-theme'))).toBe(false);
  });
}

for (const scheme of ['light', 'dark']) {
  test(`on a ${scheme} Chrome each click flips the look, and each choice is saved`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page);
    const first = scheme === 'dark' ? 'light' : 'dark';
    const second = scheme === 'dark' ? 'dark' : 'light';
    const colour = { light: WHITE, dark: DARK };
    await button(page).click();
    await expect(button(page)).toHaveAttribute('data-theme', first);
    expect(await bg(page)).toBe(colour[first]);
    await expect.poll(() => saved(page)).toBe(first);
    await button(page).click();
    await expect(button(page)).toHaveAttribute('data-theme', second);
    expect(await bg(page)).toBe(colour[second]);
    await expect.poll(() => saved(page)).toBe(second);
  });
}

test('the tip names the theme and what a click does', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page);
  await button(page).click();
  await expect(button(page)).toHaveAttribute('title', 'Theme: Dark. Click for Light');
  await button(page).click();
  await expect(button(page)).toHaveAttribute('title', 'Theme: Light. Click for Dark');
});

test('File → Dark Theme is checked when dark and flips the theme like the button', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page);
  await openFileMenu(page);
  await expect(fileMenuItem(page, 'Dark Theme')).toHaveAttribute('aria-checked', 'false');
  await expect(fileMenuItem(page, 'Automatic Theme')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await clickFileMenuItem(page, 'Dark Theme');
  expect(await bg(page)).toBe(DARK);
  await openFileMenu(page);
  await expect(fileMenuItem(page, 'Dark Theme')).toHaveAttribute('aria-checked', 'true');
  await expect(fileMenuItem(page, 'Automatic Theme')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect.poll(() => saved(page)).toBe('dark');
});

test('File → Automatic Theme goes back to following Chrome', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page);
  await button(page).click();   // Light
  expect(await bg(page)).toBe(WHITE);
  await clickFileMenuItem(page, 'Automatic Theme');
  await expect(button(page)).toHaveAttribute('data-theme', 'auto');
  expect(await bg(page)).toBe(DARK);
  await expect.poll(() => saved(page)).toBe('auto');
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await bg(page)).toBe(WHITE);
  await openFileMenu(page);
  await expect(fileMenuItem(page, 'Dark Theme')).toHaveAttribute('aria-checked', 'false');
});

test('a forced theme overrides Chrome, and code colours switch with it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page);
  expect(await hlSheets(page)).toEqual([['github.min.css', '(prefers-color-scheme: light)'], ['github-dark.min.css', '(prefers-color-scheme: dark)']]);
  await button(page).click();   // Dark
  expect(await bg(page)).toBe(DARK);
  expect(await hlSheets(page)).toEqual([['github.min.css', 'not all'], ['github-dark.min.css', 'all']]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await bg(page)).toBe(DARK);
});

test('the saved theme is used when the viewer starts', async ({ page }) => {
  fs.mkdirSync(require('path').dirname(work(page).settingsFile), { recursive: true });
  fs.writeFileSync(work(page).settingsFile, JSON.stringify({ theme: 'dark' }));
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page);
  await expect(button(page)).toHaveAttribute('data-theme', 'dark');
  expect(await bg(page)).toBe(DARK);
});

test('Mermaid diagrams are drawn again in the new theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page);
  await openMarkdown(page, '```mermaid\ngraph TD\n  Start --> Finish\n```');
  const fill = () => view(page).locator('.mermaid-diagram svg .node rect').first().evaluate((r) => getComputedStyle(r).fill);
  await expect(view(page).locator('.mermaid-diagram svg')).toHaveCount(1);
  const lightFill = await fill();
  await button(page).click();   // Dark
  await expect.poll(fill).not.toBe(lightFill);
});
