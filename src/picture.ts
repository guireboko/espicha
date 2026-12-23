import type { Page } from 'playwright';
import type { Box } from './probe.js';

export interface Shot {
  image: Buffer;
  width: number;
  height: number;
  /** The elements to outline, relative to the image. */
  marks: Box[];
}

const MARGIN = 48;

/** Photographs the first box and what fits around it. */
export async function crop(page: Page, boxes: Box[]): Promise<Shot | null> {
  const size = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  const main = boxes[0]!;
  // Include the other element too, unless it is something like the whole page.
  const shown = boxes.filter((b) => b === main || (b.width <= main.width + 500 && b.height <= main.height + 300));
  const left = Math.max(0, Math.min(...shown.map((b) => b.x)) - MARGIN);
  const top = Math.max(0, Math.min(...shown.map((b) => b.y)) - MARGIN);
  const right = Math.min(size.width, Math.max(...shown.map((b) => b.x + b.width)) + MARGIN);
  const bottom = Math.min(size.height, Math.max(...shown.map((b) => b.y + b.height)) + MARGIN);
  const clip = { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right - left), height: Math.ceil(bottom - top) };
  if (clip.width < 1 || clip.height < 1) return null;
  // Hiding the caret would leave empty style attributes on every field.
  const image = await page.screenshot({ clip, scale: 'css', caret: 'initial' });
  const marks = shown.map((b) => ({ x: b.x - clip.x, y: b.y - clip.y, width: b.width, height: b.height }));
  return { image, width: clip.width, height: clip.height, marks };
}

/** Puts the two shots under each other in one PNG, in a page of its own. */
export async function compose(page: Page, before: Shot, after: Shot): Promise<Buffer> {
  const figure = (title: string, shot: Shot): string => {
    const marks = shot.marks
      .map((m, i) => {
        const color = i === 0 ? '#d4145a' : '#0b6bcb';
        return `<i style="left:${m.x - 2}px;top:${m.y - 2}px;width:${m.width}px;height:${m.height}px;border-color:${color}"></i>`;
      })
      .join('');
    const source = `data:image/png;base64,${shot.image.toString('base64')}`;
    return `<p>${title}</p><div style="width:${shot.width}px;height:${shot.height}px"><img src="${source}">${marks}</div>`;
  };
  const width = Math.max(before.width, after.width, 160) + 32;
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width, height: before.height + after.height + 120 });
    await sheet.setContent(`<!doctype html><style>
      html { background: #fff; color: #222; font: 600 13px/20px system-ui, sans-serif }
      body { margin: 0; padding: 4px 16px 16px; width: max-content }
      p { margin: 8px 0 4px }
      div { position: relative; overflow: hidden; box-shadow: 0 0 0 1px #ccc }
      img { display: block }
      i { position: absolute; border: 2px solid; box-sizing: content-box }
    </style>${figure('Before', before)}${figure('Longer text', after)}`);
    return await sheet.screenshot({ fullPage: true, scale: 'css' });
  } finally {
    await sheet.close();
  }
}
