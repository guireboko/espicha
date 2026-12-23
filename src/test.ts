import { expect as baseExpect, test } from '@playwright/test';
import type { Locator, Page } from 'playwright';
import { formatReport } from './format.js';
import { stretch } from './stretch.js';
import type { StretchOptions } from './types.js';

/**
 * Makes the text of a page, or of one element, longer and fails when the layout
 * breaks. The pictures are attached to the test report.
 */
async function toFitLongerText(this: { isNot: boolean }, target: Page | Locator, options: StretchOptions = {}) {
  if (this.isNot) throw new Error('espicha: toFitLongerText cannot be used with .not');
  const report = await stretch(target, { pictures: 10, ...options });
  for (const [index, finding] of report.findings.entries()) {
    if (!finding.picture) continue;
    await test.info().attach(`espicha-${index + 1}-${finding.kind}.png`, { body: finding.picture, contentType: 'image/png' });
  }
  return {
    pass: report.findings.length === 0,
    name: 'toFitLongerText',
    message: () => `The layout breaks when text gets longer:\n\n${formatReport(report)}`,
  };
}

/** The matcher on its own, for your own `expect.extend(...)`. */
export const matchers = { toFitLongerText };

/** Playwright's `expect` with `toFitLongerText` added. */
export const expect = baseExpect.extend(matchers);
