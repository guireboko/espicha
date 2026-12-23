import { expect, test, type Page } from '@playwright/test';
import { growthFor, stretch, type StretchOptions } from '../dist/index.js';

const BASE = `<!doctype html><html lang="en"><meta charset="utf-8"><style>
  * { box-sizing: border-box } body { margin: 20px; font: 16px/1.5 Arial, sans-serif }
</style>`;

async function run(page: Page, html: string, options?: StretchOptions) {
  await page.setContent(BASE + html);
  return stretch(page, options);
}
const kinds = (report: Awaited<ReturnType<typeof stretch>>) => report.findings.map((f) => f.kind);

test('a layout that adapts has no findings', async ({ page }) => {
  const report = await run(
    page,
    `<style>nav { display: flex; flex-wrap: wrap; gap: 16px } button { padding: 8px 16px }</style>
     <nav><a href="#">Home</a><a href="#">Products</a><a href="#">Contact us</a></nav>
     <h1>Welcome back</h1><p>This paragraph wraps like every paragraph does.</p><button>Save</button>`,
  );
  expect(report.findings).toEqual([]);
  expect(report.stretched).toBe(6);
  expect(report.alreadyBroken).toBe(0);
});

test('text cut off by a fixed width is found, with the length that still fits', async ({ page }) => {
  const report = await run(
    page,
    '<div id="tab" style="font: 16px monospace; width: 20ch; overflow: hidden; white-space: nowrap">Account settings</div>',
  );
  expect(kinds(report)).toEqual(['clipped']);
  const [finding] = report.findings;
  expect(finding).toMatchObject({ selector: '#tab', text: 'Account settings', length: 16, similar: 0 });
  expect(finding!.fits).toBeGreaterThan(16);
  expect(finding!.fits).toBeLessThanOrEqual(20);
  expect(finding!.breaksAt).toBeGreaterThan(20);
  expect(finding!.breaksAt).toBeLessThanOrEqual(23);
});

test('lines pushed out of a fixed height are cut off', async ({ page }) => {
  const report = await run(
    page,
    '<p id="note" style="width: 220px; height: 48px; overflow: hidden; margin: 0">Your order leaves tomorrow at nine in the morning</p>',
  );
  expect(kinds(report)).toEqual(['clipped']);
});

test('text that leaves its button is a spill', async ({ page }) => {
  const report = await run(
    page,
    '<button id="buy" style="width: 110px; font: 16px Arial; white-space: nowrap; background: #146; color: #fff; border: 0">Add to cart</button>',
  );
  expect(kinds(report)).toEqual(['spill']);
  expect(report.findings[0]!.against!.selector).toBe('#buy');
});

test('two labels that run into each other overlap', async ({ page }) => {
  const report = await run(
    page,
    `<div style="position: relative; width: 260px; height: 30px; white-space: nowrap">
       <span id="one">Monthly payment</span><span id="two" style="position: absolute; right: 0">Per person</span></div>`,
  );
  expect(kinds(report)).toEqual(['overlap']);
  expect(report.findings[0]).toMatchObject({ selector: '#one', against: { selector: '#two', text: 'Per person' } });
});

test('text that runs under an icon overlaps', async ({ page }) => {
  const report = await run(
    page,
    `<button id="more" style="position: relative; font: 16px Arial; width: 150px; white-space: nowrap; text-align: left">Show filters
       <svg width="16" height="16" style="position: absolute; right: 6px; top: 4px"><rect width="16" height="16"/></svg></button>`,
  );
  expect(kinds(report)).toContain('overlap');
  expect(report.findings.find((f) => f.kind === 'overlap')!.against!.selector).toContain('svg');
});

test('a row that no longer fits makes the page scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const report = await run(
    page,
    '<div style="display: flex; gap: 12px; white-space: nowrap"><a>Overview</a><a>Integrations</a><a>Billing</a><a id="last">Team members</a></div>',
  );
  expect(kinds(report)).toEqual(['page-overflow']);
  expect(report.findings[0]).toMatchObject({ selector: '#last', text: 'Team members' });
});

test('text pushed out by a longer neighbour is found, even if it does not grow itself', async ({ page }) => {
  const report = await run(
    page,
    `<div style="display: flex; width: 240px; overflow: hidden; white-space: nowrap; gap: 8px">
       <span style="flex: none">Delivery to your door</span><span id="price" style="flex: none">12.50</span></div>`,
  );
  const price = report.findings.find((f) => f.selector === '#price')!;
  expect(price).toMatchObject({ kind: 'clipped', length: 5, fits: 5, breaksAt: 5 });
});

test.describe('ellipsis', () => {
  const cell = (attributes: string) =>
    `<div id="cell" ${attributes} style="width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">Quarterly report</div>`;

  test('is reported when the full text is nowhere', async ({ page }) => {
    expect(kinds(await run(page, cell('')))).toEqual(['truncated']);
  });
  test('is fine when a tooltip has the full text', async ({ page }) => {
    expect(kinds(await run(page, cell('title="Quarterly report"')))).toEqual([]);
  });
  test('is reported when the tooltip says something else', async ({ page }) => {
    expect(kinds(await run(page, cell('title="Click to open"')))).toEqual(['truncated']);
  });
});

test('a line clamp counts as truncated', async ({ page }) => {
  const report = await run(
    page,
    `<p style="width: 230px; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2">
       A short summary of the article that takes just two lines here</p>`,
  );
  expect(kinds(report)).toEqual(['truncated']);
});

test('a placeholder that no longer fits its field is truncated', async ({ page }) => {
  const report = await run(page, '<input id="q" placeholder="Search products" style="width: 140px; font: 16px Arial">');
  expect(report.findings).toMatchObject([{ kind: 'truncated', selector: '#q', text: 'Search products' }]);
});

test('scroll areas, screen reader text and fixed bars are not noise', async ({ page }) => {
  const report = await run(
    page,
    `<div style="width: 300px; overflow-x: auto; white-space: nowrap"><a>General</a> <a>Members</a> <a>Security</a> <a>Webhooks</a></div>
     <span style="position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap">Skip to content</span>
     <span style="position: absolute; left: -9999px">Off screen on purpose</span>
     <aside style="position: fixed; left: -260px; top: 0; width: 250px; height: 100px; overflow-y: auto"><div style="height: 200px"></div>
       <div style="width: 60px; overflow: hidden; white-space: nowrap">Closed menu</div></aside>
     <div style="height: 1000px">${'<p>Some text under the bar at the bottom of the window.</p>'.repeat(12)}</div>
     <div style="position: fixed; bottom: 0; left: 0; right: 0; background: #eee">We use cookies</div>`,
  );
  expect(report.findings).toEqual([]);
  // Neither the text for screen readers nor the closed menu counts as visible.
  expect(report).toMatchObject({ stretched: 17, alreadyBroken: 0 });
});

test('an open menu may cover what is under it', async ({ page }) => {
  const report = await run(
    page,
    `<div style="position: relative">File<div style="position: absolute; top: 24px; width: 200px; background: #fff; box-shadow: 0 0 4px #000">
       <div>Open</div><div>Save a copy</div><div>Print</div></div></div>
     <p>First paragraph of the document behind the menu, long enough to wrap when it grows a little.</p><p>Second paragraph.</p>`,
  );
  expect(report.findings).toEqual([]);
});

test('what was broken before is counted, not reported', async ({ page }) => {
  const report = await run(
    page,
    '<div style="width: 60px; overflow: hidden; white-space: nowrap">Already cut off here</div><p>Fine text.</p>',
  );
  expect(report.findings).toEqual([]);
  expect(report.alreadyBroken).toBe(1);
});

test('a change the page makes by itself is not blamed on the text', async ({ page }) => {
  await page.setContent(`${BASE}<div id="box" style="white-space: nowrap; overflow: hidden; width: 600px">Opening hours</div>`);
  // The box shrinks for good while espicha is working.
  await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>('#box')!;
    new MutationObserver(() => (box.style.width = '30px')).observe(box, { characterData: true, subtree: true });
  });
  expect((await stretch(page)).findings).toEqual([]);
});

test('no visible text is an error, not a pass', async ({ page }) => {
  await expect(run(page, '<div hidden>Nothing to see</div>')).rejects.toThrow('no visible text');
  await expect(run(page, '<p>12.50</p>')).rejects.toThrow('no visible text');
});

test('a page that keeps restoring its text is an error, and one that restores some says how many', async ({ page }) => {
  const guard = (selector: string) =>
    page.evaluate((s) => {
      for (const el of document.querySelectorAll(s)) {
        const text = el.textContent;
        new MutationObserver(() => el.textContent !== text && (el.textContent = text)).observe(el, {
          characterData: true, childList: true, subtree: true,
        });
      }
    }, selector);
  await page.setContent(`${BASE}<p class="a">Controlled text</p>`);
  await guard('.a');
  await expect(stretch(page)).rejects.toThrow('nothing could be checked');

  await page.setContent(`${BASE}<p class="a">Controlled text</p><p>Free text</p>`);
  await guard('.a');
  expect(await stretch(page)).toMatchObject({ stretched: 2, lost: 1 });
});

test('the page is put back as it was', async ({ page }) => {
  await page.setContent(
    `${BASE}<button style="width: 60px; white-space: nowrap">Save</button><input placeholder="Search"><input type="submit" value="Send">
     <select><option>One</option><option>Two</option></select><p>Some <b>bold</b> text</p><div style="height: 3000px"></div>`,
  );
  await page.evaluate(() => scrollTo(0, 200));
  const state = () =>
    page.evaluate(() => ({
      html: document.documentElement.outerHTML,
      values: [...document.querySelectorAll('input')].map((i) => i.value),
      scroll: scrollY,
      sheets: document.adoptedStyleSheets.length,
    }));
  const before = await state();
  const report = await stretch(page, { rtl: true, pictures: 5 });
  expect(report.findings.length).toBeGreaterThan(0);
  expect(await state()).toEqual(before);
});

test('code, addresses and marked parts keep their length', async ({ page }) => {
  await page.setContent(
    `${BASE}<p id="a">Write to help@example.com now</p><code id="b">npm install</code><b id="c" translate="no">Brand</b><i id="d">Skipped</i>`,
  );
  const seen = page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        let longest: string[] = [];
        new MutationObserver(() => {
          const now = ['a', 'b', 'c', 'd'].map((id) => document.getElementById(id)!.textContent!);
          if (now.join().length > longest.join().length) longest = now;
        }).observe(document.body, { characterData: true, subtree: true });
        setTimeout(() => done(longest), 2500);
      }),
  );
  expect(await stretch(page, { ignore: ['#d'] })).toMatchObject({ stretched: 1, leftAlone: 2 });
  const [a, b, c, d] = await seen;
  expect(a).toContain('help@example.com');
  expect(a!.length).toBeGreaterThan(29);
  expect([b, c, d]).toEqual(['npm install', 'Brand', 'Skipped']);
});

test('icon fonts are left alone, and a font stack that ends in one is not', async ({ page }) => {
  const report = await run(
    page,
    `<p style="font-family: system-ui, 'Segoe UI Symbol'">Plain text</p><i style="font-family: 'Material Icons'">arrow_back home</i>`,
  );
  expect(report.stretched).toBe(1);
});

test('translate="no" around a whole application does not switch the check off', async ({ page }) => {
  const report = await run(
    page,
    '<main translate="no"><h1>Your drawings</h1><p>They are stored in this browser.</p><button>New drawing</button></main>',
  );
  expect(report).toMatchObject({ stretched: 3, leftAlone: 0 });
});

test('long words break what longer text alone does not', async ({ page }) => {
  const html = '<div style="width: 150px; overflow: hidden">Privacy and data settings</div>';
  expect(kinds(await run(page, html))).toEqual([]);
  expect(kinds(await run(page, html, { longWords: true }))).toEqual(['clipped']);
});

test('right to left breaks a layout that assumes left to right', async ({ page }) => {
  const html = `<div style="position: relative; width: 400px; height: 30px">
    <span>Total</span><span style="position: absolute; right: 0; top: 0">Paid</span></div>`;
  expect(kinds(await run(page, html))).toEqual([]);
  const report = await run(page, html, { rtl: true });
  expect(report.findings).toMatchObject([{ kind: 'overlap', length: 5, breaksAt: 5 }]);
});

test('open shadow roots are checked', async ({ page }) => {
  await page.setContent(`${BASE}<x-tag></x-tag>`);
  await page.evaluate(() => {
    document.querySelector('x-tag')!.attachShadow({ mode: 'open' }).innerHTML =
      '<div style="width: 80px; overflow: hidden; white-space: nowrap">New items</div>';
  });
  expect((await stretch(page)).findings).toMatchObject([{ kind: 'clipped', selector: 'x-tag >>> div' }]);
});

test('repeated elements become one finding', async ({ page }) => {
  const report = await run(
    page,
    '<div class="tag" style="width: 70px; overflow: hidden; white-space: nowrap">In stock</div>'.repeat(8),
  );
  expect(report.findings).toMatchObject([{ kind: 'clipped', similar: 7 }]);
});

test('a locator limits what is stretched', async ({ page }) => {
  await page.setContent(
    `${BASE}<div class="t" style="width: 70px; overflow: hidden; white-space: nowrap">In stock</div><section><p>Fine here.</p></section>`,
  );
  expect(await stretch(page.locator('section'))).toMatchObject({ stretched: 1, findings: [] });
  expect((await stretch(page)).findings).toHaveLength(1);
});

test('short texts grow more than long ones', () => {
  const rates = [4, 15, 25, 60, 200].map(growthFor);
  expect(rates).toEqual([...rates].sort((a, b) => b - a));
  expect(growthFor(4)).toBe(1);
  expect(growthFor(200)).toBe(0.3);
});
