# Changelog

## 0.1.0

First version of espicha.

- `stretch` makes the text of a page longer in steps and reports what breaks: clipped text, overlaps, text outside its box, sideways scrolling, and truncation without a full text.
- Each finding says how long the text is, the longest length that worked and the shortest that broke.
- What was broken before, or is still broken with the original text, is not reported.
- `espicha <url>` for the command line, with before and after pictures.
- `espicha/test` adds `toFitLongerText` to Playwright's `expect`.
- Options for joined words and for right to left.
