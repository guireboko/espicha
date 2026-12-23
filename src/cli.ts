#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import * as playwright from 'playwright';
import type { Browser, BrowserType, Page } from 'playwright';
import { formatReport } from './format.js';
import { stretch } from './stretch.js';
import type { Finding, Report } from './types.js';

const HELP = `Usage: espicha <url or html file>... [options]

Makes the text of a page longer, step by step, and reports what breaks and at what length.

Options:
      --viewport <WxH>     window size, can be repeated (default: 1280x800 and 375x812)
      --growth <n>         multiply how much text grows (default: 1)
      --long-words         also join words, as German compounds do
      --rtl                also lay the page out from right to left
      --within <selector>  stretch only this element
      --ignore <selector>  leave this out, can be repeated
  -o, --out <folder>       where to write the pictures (default: espicha-report)
      --no-pictures        do not write pictures
      --max-pictures <n>   pictures per page and window size (default: 20)
      --browser <name>     chromium, firefox or webkit (default: chromium)
      --channel <name>     use an installed browser, such as chrome or msedge
      --json               print the reports as JSON
  -h, --help               show this help
  -v, --version            show the version

Exit codes: 0 nothing broke, 1 something broke, 2 a page could not be checked.`;

class UsageError extends Error {}

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        viewport: { type: 'string', multiple: true, default: ['1280x800', '375x812'] },
        growth: { type: 'string', default: '1' },
        'long-words': { type: 'boolean', default: false },
        rtl: { type: 'boolean', default: false },
        within: { type: 'string' },
        ignore: { type: 'string', multiple: true, default: [] },
        out: { type: 'string', short: 'o', default: 'espicha-report' },
        'no-pictures': { type: 'boolean', default: false },
        'max-pictures': { type: 'string', default: '20' },
        browser: { type: 'string', default: 'chromium' },
        channel: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function toUrl(target: string): string {
  if (existsSync(target)) return pathToFileURL(target).href;
  if (/^(https?|file|data|about):/i.test(target)) return target;
  if (/^(?:[a-z]:[\\/]|[./\\]|[^/?#]+\.html?$)/i.test(target)) throw new UsageError(`no such file: ${target}`);
  const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(target);
  return `${local ? 'http' : 'https'}://${target}`;
}

async function launch(type: BrowserType, channel: string | undefined): Promise<Browser> {
  if (channel) return type.launch({ channel });
  try {
    return await type.launch();
  } catch (error) {
    if (!/Executable doesn't exist/i.test(String(error))) throw error;
    if (type.name() === 'chromium') {
      for (const installed of ['chrome', 'msedge']) {
        const browser = await type.launch({ channel: installed }).catch(() => null);
        if (browser) return browser;
      }
    }
    throw new Error(`no browser found. Run: npx playwright install ${type.name()}`);
  }
}

async function open(page: Page, url: string): Promise<void> {
  const response = await page.goto(url, { waitUntil: 'load' });
  if (response && response.status() >= 400) throw new Error(`the server answered ${response.status()}`);
  // Give scripts time to render. A page that never goes quiet is checked as it is.
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  // Scroll through once, for images and sections that wait to be seen.
  await page.evaluate(async () => {
    for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 30_000); y += innerHeight) {
      scrollTo({ top: y, behavior: 'instant' });
      await new Promise((done) => setTimeout(done, 50));
    }
    scrollTo({ top: 0, behavior: 'instant' });
  });
  await page.waitForTimeout(200);
}

async function main(): Promise<number> {
  const { values, positionals } = readArgs();
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    const manifest = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    console.log((JSON.parse(manifest) as { version: string }).version);
    return 0;
  }
  if (positionals.length === 0) throw new UsageError('give at least one URL or HTML file');
  const urls = positionals.map(toUrl);
  const viewports = values.viewport.map((text) => {
    const size = /^(\d+)x(\d+)$/.exec(text);
    if (!size || !Number(size[1]) || !Number(size[2])) throw new UsageError(`--viewport must look like 1280x800, got "${text}"`);
    return { width: Number(size[1]), height: Number(size[2]) };
  });
  const growth = Number(values.growth);
  if (!(growth > 0) || !Number.isFinite(growth)) throw new UsageError(`--growth must be a number above 0, got "${values.growth}"`);
  const maxPictures = Number(values['max-pictures']);
  if (!Number.isInteger(maxPictures) || maxPictures < 0) throw new UsageError('--max-pictures must be a whole number');
  if (!['chromium', 'firefox', 'webkit'].includes(values.browser)) {
    throw new UsageError(`--browser must be chromium, firefox or webkit, got "${values.browser}"`);
  }

  const browser = await launch(playwright[values.browser as 'chromium' | 'firefox' | 'webkit'], values.channel);
  const reports: Report[] = [];
  const files = new Map<Finding, string>();
  let failed = false;
  try {
    for (const url of urls) {
      for (const viewport of viewports) {
        const context = await browser.newContext({ viewport, reducedMotion: 'reduce', locale: 'en-US' });
        try {
          const page = await context.newPage();
          await open(page, url);
          const target = values.within ? page.locator(values.within).first() : page;
          if (values.within && (await page.locator(values.within).count()) === 0) {
            throw new Error(`nothing matches --within "${values.within}"`);
          }
          const report = await stretch(target, {
            growth,
            longWords: values['long-words'],
            rtl: values.rtl,
            ignore: values.ignore,
            pictures: values['no-pictures'] ? 0 : maxPictures,
          });
          reports.push(report);
          for (const finding of report.findings) {
            if (!finding.picture) continue;
            mkdirSync(values.out, { recursive: true });
            const file = join(values.out, `${String(files.size + 1).padStart(2, '0')}-${finding.kind}-${viewport.width}.png`);
            writeFileSync(file, finding.picture);
            files.set(finding, file);
          }
          if (!values.json) console.log(formatReport(report, (finding) => files.get(finding)));
        } catch (error) {
          // Go on with the other pages, but never call this run a success.
          failed = true;
          const message = (error instanceof Error ? error.message : String(error)).split('\n')[0];
          console.error(`espicha: ${url} at ${viewport.width}x${viewport.height}: ${message}`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  if (values.json) {
    const withFiles = reports.map((report) => ({
      ...report,
      findings: report.findings.map((finding) => ({ ...finding, picture: files.get(finding) })),
    }));
    console.log(JSON.stringify(withFiles, null, 2));
  }
  if (failed) return 2;
  return reports.some((report) => report.findings.length > 0) ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`espicha: ${message}`);
  if (error instanceof UsageError) console.error('Run "espicha --help" for the options.');
  process.exitCode = 2;
}
