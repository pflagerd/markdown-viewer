// The side pane: filetree.js's folder tree, as in text-editor.
const os = require('os');
const {
  test, expect, openApp, appErrors, writeFile, openFiles, view, tabs, statusText,
  clickFileMenuItem, fileMenuItem, openFileMenu, filePath, work,
} = require('./helpers');

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test.afterEach(async ({ page }) => {
  expect(appErrors(page)).toEqual([]);
});

const pane = (page) => page.locator('#sidepane');
const rootName = (page) => pane(page).locator('.ft-root');
const row = (page, name) => pane(page).locator('.ft-row').filter({ has: page.locator('.ft-name', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
const selected = (page) => pane(page).locator('li.sel > .ft-row .ft-name');

async function withFiles(page) {
  await writeFile(page, 'sub/inner.md', '# Inner');
  await writeFile(page, 'notes.txt', 'plain');
  await writeFile(page, '.hidden.md', '# Hidden');
  await openFiles(page, [{ name: 'a.md', content: '# Alpha' }, { name: 'b.md', content: '# Beta' }]);
}

test('the side pane is hidden at first', async ({ page }) => {
  await expect(pane(page)).toBeHidden();
  await openFileMenu(page);
  await expect(fileMenuItem(page, 'Side-Pane')).toHaveAttribute('aria-checked', 'false');
  await expect(fileMenuItem(page, 'Side-Pane').locator('kbd')).toHaveText('Ctrl+Alt+P');
});

test('File → Side-Pane shows the folder of the shown file, with that file selected', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await expect(pane(page)).toBeVisible();
  await expect(rootName(page)).toHaveText('docs');
  await expect(rootName(page)).toHaveAttribute('title', work(page).dir);
  await expect(selected(page)).toHaveText('a.md');
  // Folders first; dot files only with the eye button
  await expect(pane(page).locator('.ft-tree > li > .ft-row .ft-name')).toHaveText(['sub', 'a.md', 'b.md', 'notes.txt']);
  await openFileMenu(page);
  await expect(fileMenuItem(page, 'Side-Pane')).toHaveAttribute('aria-checked', 'true');
});

test('the document moves right of the pane instead of under it', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  const paneBox = await pane(page).boundingBox();
  const toolbarBox = await page.locator('#toolbar').boundingBox();
  const viewBox = await view(page).boundingBox();
  expect(toolbarBox.x).toBeGreaterThanOrEqual(paneBox.x + paneBox.width - 1);
  expect(viewBox.x).toBeGreaterThanOrEqual(paneBox.x + paneBox.width - 1);
});

test('Ctrl+Alt+P shows and hides the pane, and the choice survives a reload', async ({ page }) => {
  await withFiles(page);
  await page.keyboard.press('Control+Alt+p');
  await expect(pane(page)).toBeVisible();
  await page.reload();
  await page.waitForFunction(() => typeof openPaths === 'function');
  await expect(pane(page)).toBeVisible();
  await page.keyboard.press('Control+Alt+p');
  await expect(pane(page)).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => typeof openPaths === 'function');
  await expect(pane(page)).toBeHidden();
});

test('a click on a Markdown file opens it as a tab of this window', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await row(page, 'sub').click();
  await row(page, 'inner.md').click();
  await expect(view(page).locator('h1')).toHaveText('Inner');
  expect(await tabs(page)).toEqual({ names: ['a.md', 'b.md', 'inner.md'], active: 'inner.md' });
});

test('a click on a file that is open already switches to it', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await row(page, 'b.md').click();
  await expect(view(page).locator('h1')).toHaveText('Beta');
  expect(await tabs(page)).toEqual({ names: ['a.md', 'b.md'], active: 'b.md' });
});

test('a click on a file that is not Markdown says so and opens nothing', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await row(page, 'notes.txt').click();
  await expect.poll(() => statusText(page)).toMatch(/Only Markdown files open in the viewer.*notes\.txt/);
  expect((await tabs(page)).names).toEqual(['a.md', 'b.md']);
});

test('the tree follows the shown file into another folder', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await page.evaluate((p) => openPaths([p]), filePath(page, 'sub/inner.md'));
  await expect(rootName(page)).toHaveText('sub');
  await expect(selected(page)).toHaveText('inner.md');
  await page.locator('#tabs [role="tab"]').first().click();
  await expect(rootName(page)).toHaveText('docs');
  await expect(selected(page)).toHaveText('a.md');
});

test('Up shows the parent folder, and a double click on a folder makes it the root', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await pane(page).locator('.ft-up').click();
  await expect(rootName(page)).toHaveText(work(page).root.split('/').pop());
  await row(page, 'docs').dblclick();
  await expect(rootName(page)).toHaveText('docs');
});

test('the eye button shows dot files', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await expect(row(page, '.hidden.md')).toHaveCount(0);
  await pane(page).locator('.ft-hidden').click();
  await expect(row(page, '.hidden.md')).toHaveCount(1);
});

test('the keyboard walks the tree: arrows, then Enter opens', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await pane(page).locator('.ft-tree').focus();
  await page.keyboard.press('ArrowDown');   // a.md → b.md
  await expect(selected(page)).toHaveText('b.md');
  await page.keyboard.press('Enter');
  await expect(view(page).locator('h1')).toHaveText('Beta');
});

test('a right-click in the tree shows the tree\'s menu, not the viewer\'s', async ({ page }) => {
  await withFiles(page);
  await clickFileMenuItem(page, 'Side-Pane');
  await row(page, 'sub').click({ button: 'right' });
  await expect(pane(page).locator('.ft-menu')).toBeVisible();
  await expect(pane(page).locator('.ft-menu button')).toContainText(['Set as Root']);
  await expect(page.locator('#context-menu')).toBeHidden();
});

test('with no file shown the tree starts in your home folder', async ({ page }) => {
  await clickFileMenuItem(page, 'Side-Pane');
  await expect(rootName(page)).toHaveAttribute('title', os.homedir());
});

test('in tab mode a click on a file asks for a new Chrome tab of its own', async ({ page }) => {
  await withFiles(page);
  await page.evaluate(() => {
    window.__tabs = [];
    chromeApp.mode = 'tab';
    chromeApp.openTab = (p) => window.__tabs.push(p);
  });
  await clickFileMenuItem(page, 'Side-Pane');
  await row(page, 'sub').click();
  await row(page, 'inner.md').click();
  await expect.poll(() => page.evaluate(() => window.__tabs)).toEqual([filePath(page, 'sub/inner.md')]);
  expect((await tabs(page)).names).toEqual(['a.md', 'b.md']);
});
