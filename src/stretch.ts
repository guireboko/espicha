import type { JSHandle, Locator, Page } from 'playwright';
import { growthFor } from './grow.js';
import { compose, crop, type Shot } from './picture.js';
import { createProbe, type Probe, type RawFinding } from './probe.js';
import type { Finding, Report, StretchOptions } from './types.js';

/** Text grows in this many steps, to find the length at which each thing breaks. */
const STEPS = 5;

export const isPage = (target: Page | Locator): target is Page => 'goto' in target;

/**
 * Makes the visible text longer step by step, measures the layout at every step,
 * and puts the page back. Returns only what was fine before and broke on the way.
 */
export async function stretch(target: Page | Locator, options: StretchOptions = {}): Promise<Report> {
  const { growth = 1, longWords = false, rtl = false, ignore = [], pictures = 0 } = options;
  if (!(growth > 0) || !Number.isFinite(growth)) throw new Error(`growth must be a number above 0, got ${growth}`);
  const page = isPage(target) ? target : target.page();
  const growthTable = Array.from({ length: 72 }, (_, length) => growthFor(length));
  const settings = { growth, longWords, rtl, ignore, growthTable };
  const root = isPage(target) ? await page.evaluateHandle(() => document) : await target.elementHandle();
  if (!root) throw new Error('the element to stretch was not found');

  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const probe = (await (root as JSHandle<Document>).evaluateHandle(createProbe, settings)) as JSHandle<Probe>;
  try {
    const { count, leftAlone, iframes } = await probe.evaluate((p) => ({
      count: p.count,
      leftAlone: p.leftAlone,
      iframes: p.iframes,
    }));
    // Finding nothing wrong with no text at all would be a lie.
    if (count === 0) throw new Error('there is no visible text to stretch');

    const measureAt = async (fraction: number | null): Promise<{ found: RawFinding[]; lost: number }> => {
      await probe.evaluate((p, f) => (f === null ? p.restore() : p.stretch(f)), fraction);
      await probe.evaluate((p) => p.settle());
      return probe.evaluate((p) => ({ lost: p.lost(), found: p.measure() }));
    };

    const before = await measureAt(null);
    const known = new Set(before.found.map((f) => f.key));
    const steps = Array.from({ length: STEPS }, (_, i) => (i + 1) / STEPS);
    if (rtl) steps.unshift(0);

    const broken = new Map<string, { raw: RawFinding; step: number }>();
    let lost = 0;
    for (const [step, fraction] of steps.entries()) {
      const { found, lost: gone } = await measureAt(fraction);
      lost = Math.max(lost, gone);
      for (const raw of found) if (!known.has(raw.key) && !broken.has(raw.key)) broken.set(raw.key, { raw, step });
    }
    if (lost >= count) throw new Error('the page put its own text back every time, so nothing could be checked');

    // Whatever is still wrong with the original text was not caused by its length.
    const after = await measureAt(null);
    for (const { key } of after.found) broken.delete(key);

    const groups = group([...broken.values()]);
    const findings: Finding[] = [];
    for (const { raw, step, similar } of groups) {
      const at = (fraction: number): Promise<number> =>
        probe.evaluate((p, [key, f]) => p.lengthAt(key, f), [raw.key, fraction] as const);
      const breaksAt = await at(steps[step]!);
      const finding: Finding = {
        kind: raw.kind,
        selector: raw.selector,
        text: raw.text,
        length: await at(0),
        fits: Math.min(breaksAt, await at(steps[step - 1] ?? 0)),
        breaksAt,
        pixels: raw.pixels,
        similar,
      };
      if (raw.against) finding.against = raw.against;
      findings.push(finding);
    }

    if (pictures > 0 && groups.length > 0) {
      const wanted = groups.slice(0, pictures);
      const shots = new Map<string, Shot>();
      const photograph = async (keys: string[]): Promise<void> => {
        for (const key of keys) {
          const boxes = await probe.evaluate((p, k) => p.show(k), key);
          const shot = boxes && (await crop(page, boxes));
          if (shot) shots.set(key, shot);
        }
      };
      const befores = new Map<string, Shot>();
      await photograph(wanted.map((g) => g.raw.key));
      for (const [key, shot] of shots) befores.set(key, shot);
      shots.clear();
      for (const step of new Set(wanted.map((g) => g.step))) {
        await probe.evaluate((p, f) => p.stretch(f), steps[step]!);
        await probe.evaluate((p) => p.settle());
        await photograph(wanted.filter((g) => g.step === step).map((g) => g.raw.key));
      }
      await probe.evaluate((p) => p.restore());
      for (const [index, { raw }] of wanted.entries()) {
        const one = befores.get(raw.key);
        const two = shots.get(raw.key);
        if (one && two) findings[index]!.picture = await compose(page, one, two);
      }
    }

    return {
      url: page.url(),
      viewport: page.viewportSize(),
      stretched: count,
      leftAlone,
      lost,
      alreadyBroken: known.size,
      iframes,
      findings,
    };
  } finally {
    await probe.evaluate((p) => p.dispose()).catch(() => undefined);
    await probe.dispose().catch(() => undefined);
  }
}

interface Group {
  raw: RawFinding;
  step: number;
  similar: number;
}

const ORDER = ['page-overflow', 'clipped', 'overlap', 'spill', 'truncated'];

/** Twenty cards that break in the same way are one problem. Keeps the one that broke first. */
function group(broken: { raw: RawFinding; step: number }[]): Group[] {
  const cut = new Set(broken.filter((b) => b.raw.key.startsWith('cut:')).map((b) => b.raw.key.slice(4)));
  const page = broken.find((b) => b.raw.key === 'page');
  const groups = new Map<string, Group>();
  for (const { raw, step } of broken) {
    // The text that makes the page scroll has usually left its box too. Say it once.
    if (raw.kind === 'spill' && raw.selector === page?.raw.selector) continue;
    if (raw.key.startsWith('spill:') && cut.has(raw.key.slice(6))) continue;
    const known = groups.get(raw.signature);
    if (!known) groups.set(raw.signature, { raw, step, similar: 0 });
    else {
      known.similar++;
      if (step < known.step) Object.assign(known, { raw, step });
    }
  }
  return [...groups.values()].sort((a, b) => ORDER.indexOf(a.raw.kind) - ORDER.indexOf(b.raw.kind) || a.step - b.step);
}
