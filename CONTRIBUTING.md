# Contributing

You need Node.js 22 or later.

```sh
npm install
npm test
npm run typecheck
```

Tests run in the Edge (Windows) or Chrome (macOS, Linux) you already have. Set `ESPICHA_CHANNEL` to use another installed browser, or `CI=1` after `npx playwright install chromium` to use Playwright's own Chromium.

- `src/probe.ts` runs inside the page. It must be self-contained: it lengthens the text and measures the layout.
- `src/stretch.ts` walks through the steps and decides what the longer text caused.
- `src/grow.ts` says how much longer a text gets.
- `src/picture.ts` takes the before and after pictures.

The most useful thing to send is the smallest HTML that shows a false alarm or a missed break. Bug fixes should come with a test in `test/stretch.spec.ts` that fails without them. False alarms matter as much as missed breaks.
