# espicha

**Make the text of a page longer, step by step, and see which labels break and at what length.**

Interfaces are designed with short English words. Then "Save" becomes "Speichern", or a customer has a long name, and a button overflows, a label is cut off or the page scrolls sideways. Nobody notices until someone reads the page in that language.

espicha opens your page in a real browser, stretches the visible text ("Save" becomes "Saavvee"), and measures the layout at each step. It reports only what was fine before and broke on the way.

![The button Add to cart before, and with longer text that runs past the right edge of the button.](docs/spill.png)

*Espicha* is Portuguese for "stretch it". The project is young: expect rough edges.

## Quick start

Needs Node.js 22 or later. Not on npm yet. Install the packaged release from GitHub:

```sh
npm install --save-dev https://github.com/guireboko/espicha/releases/download/v0.1.0/espicha-0.1.0.tgz
npm install --save-dev playwright
npx espicha http://localhost:3000
```

It uses Playwright's Chromium, or your installed Chrome or Edge when that is missing. No translation files and no configuration are needed.

This is the output for [`test/fixtures/shop.html`](test/fixtures/shop.html) with `--viewport 1280x800` (exit code 1):

```text
file:///home/me/espicha/test/fixtures/shop.html  1280x800

  CLIPPED    "Low stock"  section.card:nth-of-type(2) > span.tag
             cut off by its own box, 7px hidden
             has 9 characters, fits 9, breaks at 11
             and 1 more like this
             espicha-report/01-clipped-1280.png

  SPILL      "Add to cart"  section.card:nth-of-type(1) > button.buy
             sticks out of its own box by 8px
             has 11 characters, fits 15, breaks at 17
             and 1 more like this
             espicha-report/02-spill-1280.png

  15 texts stretched, 2 problems
```

"Fits 15, breaks at 17" are the last length that worked and the first that did not, among the lengths it tried. Use them to decide whether to fix the layout or to give translators a limit.

## What it reports

| | |
| --- | --- |
| `PAGE` | The page scrolls sideways. Names the text that reaches furthest |
| `CLIPPED` | Text is cut off by something that hides its overflow |
| `OVERLAP` | Text runs into other text, a small icon or a form control |
| `SPILL` | Text leaves the visible box around it, such as a button |
| `TRUNCATED` | Text ends in an ellipsis or line clamp, and no `title` or similar attribute has the full text. Also placeholders that do not fit |

These are not reported:

- What was already wrong before. The report says how many there were.
- What is still wrong after the original text is back. The text length did not cause it.
- Text you can scroll to, text for screen readers, closed menus, and content passing under a fixed bar.

## In your Playwright tests

```ts
import { test } from '@playwright/test';
import { expect } from 'espicha/test';

test('settings survive longer text', async ({ page }) => {
  await page.goto('/settings');
  await expect(page).toFitLongerText();
});
```

Pass a locator, such as `page.getByRole('dialog')`, to stretch only one part. The page is put back afterwards, and the pictures are attached to the test report. It needs `@playwright/test`.

Without the matcher:

```ts
import { formatReport, stretch } from 'espicha';

const report = await stretch(page, { longWords: true });
report.findings[0]?.breaksAt;
console.log(formatReport(report));
```

| Option | Default | |
| --- | --- | --- |
| `growth` | `1` | Multiply how much text grows |
| `longWords` | `false` | Also join neighbouring words, as German compounds do |
| `rtl` | `false` | Also set `dir="rtl"` on the page |
| `ignore` | `[]` | Selectors to leave out |
| `pictures` | `0`, or `10` in the matcher | How many findings get a picture |

`data-espicha-ignore` on an element leaves it out too.

## Command line

```text
Usage: espicha <url or html file>... [options]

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
```

Exit codes: `0` nothing broke, `1` something broke, `2` a page could not be checked. A page with no visible text, or an error page, is a `2` and never a pass.

In CI, start your site and run the command:

```yaml
- run: npx playwright install --with-deps chromium
- run: npm run build
- run: npm run preview & npx wait-on http://localhost:4173
- run: npx espicha http://localhost:4173 http://localhost:4173/pricing
```

## How much longer

Short labels grow more than sentences. The rates are the low end of the [table W3C publishes](https://www.w3.org/International/articles/article-text-size) from IBM, read as total length:

| Characters | Grows by |
| --- | --- |
| up to 10 | 100% |
| 11 to 20 | 80% |
| 21 to 30 | 60% |
| 31 to 70 | 40% |
| more | 30% |

A link inside a sentence grows like the sentence. The growth comes in five steps. Letters are repeated, so the font stays the same and a word stays one word. Numbers, addresses, URLs, code and icon fonts keep their length, and so do names of up to 40 characters marked `translate="no"`.

## Limitations

- All text grows together. A label may break earlier in the report than it would alone, because its neighbours take room as well. On one page the report said a name breaks at 21 characters. Put in by hand, with nothing else changed, a 21 character name still fitted and a 25 character one did not.
- Repeated letters are not a translation. Real text has other widths, and Chinese or Arabic need other checks, such as fonts and line height.
- `--rtl` mirrors the layout but keeps the letters. It finds collisions, not icons that point the wrong way.
- It sees the page as it loads. Open menus, dialogs and later steps yourself in a Playwright test.
- Iframes, closed shadow roots, SVG text, canvas, text from CSS `content`, and the chosen value of a `select` are not checked.
- `clip-path` and masks are not seen as cutting text off.
- If scripts change a text back, it is counted as "not checked".
- Tested in Edge (Chromium) only. Firefox and WebKit can be selected but are untested.

## Tried on

During development it ran on local builds of three open source projects, at both default window sizes:

- **Bootstrap** home page and five example pages. In a phone window the navigation of the pricing example makes the page scroll sideways once "Pricing" goes from 7 to 11 characters. Eight of the twelve runs found nothing.
- **AdminLTE**, four pages. A longer user name makes the dashboard scroll sideways at 1280 pixels, and "Layout Options" in the sidebar runs into its badge at 20 characters.
- **Excalidraw** start screen. Nothing broke. Two texts were not checked, because the page changed them back.

These runs also exposed mistakes in espicha, such as taking a normal font stack for an icon font and skipping a whole application marked `notranslate`. Both are fixed and have tests.

## Alternatives

Two maintained tools already find text that breaks when it gets longer. They do more than espicha, and may suit you better:

- **[fitlocale](https://github.com/melliforge/fitlocale)** works inside Playwright tests. It makes text 40% longer, compares with the source page, checks right-to-left mirroring in depth, finds untranslated text, and keeps a baseline of accepted issues. Choose it if you already have translations or care about right to left.
- **[glotshot](https://github.com/Kimal0815/glotshot)** is a CLI that opens your site in every language you ship, also checks the translation files, and can stretch text with `--pseudo`. Choose it to check real translations.
- **[Zenbreak](https://github.com/Flxyzz/zenbreak)** does similar stress tests in a browser extension, for exploring by hand.
- **[pseudo-localization](https://github.com/tryggvigy/pseudo-localization)** changes the text and leaves the looking to you.

espicha is for one question we did not find answered in their documentation: how much longer can this label get before it breaks?

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). This project was built with AI assistance.

## License

[MIT](LICENSE)
