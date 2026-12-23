import type { Kind } from './types.js';

export interface ProbeOptions {
  growth: number;
  longWords: boolean;
  rtl: boolean;
  ignore: string[];
  /** The rows of `growthFor`, sampled for lengths 0 to 71, because functions cannot cross into the page. */
  growthTable: number[];
}

export interface RawFinding {
  key: string;
  kind: Kind;
  /** Findings with the same signature are shown as one. */
  signature: string;
  selector: string;
  text: string;
  against?: { selector: string; text?: string };
  pixels: number;
  length: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Probe {
  /** Texts that are visible and will be made longer. */
  readonly count: number;
  /** Texts with letters that are visible but keep their length, such as code. */
  readonly leftAlone: number;
  readonly iframes: number;
  stretch(fraction: number): void;
  restore(): void;
  settle(): Promise<void>;
  /** What is wrong with the page right now, and the length of each text involved. */
  measure(): RawFinding[];
  /** Texts the page has changed or removed since `stretch`. */
  lost(): number;
  lengthAt(key: string, fraction: number): number;
  /** Scrolls the finding into view and returns the part of the window to photograph. */
  show(key: string): Box[] | null;
  dispose(): void;
}

/**
 * Runs inside the page, so it must be self-contained. It returns an object that
 * stays there: it remembers the original texts and does all the measuring.
 */
export function createProbe(root: Element | Document, options: ProbeOptions): Probe {
  interface Item {
    id: number;
    el: Element;
    /** The text node, or null for text that lives in an attribute. */
    node: Text | null;
    attribute: 'placeholder' | 'value' | null;
    original: string;
    grows: boolean;
    unitLength: number;
  }
  interface Rect {
    l: number;
    t: number;
    r: number;
    b: number;
  }
  interface Style {
    display: string;
    position: string;
    overflowX: string;
    overflowY: string;
    ellipsis: boolean;
    clamp: boolean;
    holdsAbsolute: boolean;
    holdsFixed: boolean;
    fontSize: number;
    /** The background, or null when it lets what is behind it through. */
    background: string | null;
    image: boolean;
    shadow: boolean;
    sideBorders: boolean;
  }
  interface Clip {
    el: Element | null;
    rect: Rect;
    x: 'hide' | 'scroll' | null;
    y: 'hide' | 'scroll' | null;
  }
  interface Piece extends Rect {
    item: Item | null;
    el: Element;
    size: number;
  }
  interface Entry {
    raw: RawFinding;
    els: Element[];
  }

  const win = window;
  const docEl = document.documentElement;
  const LETTER = /\p{L}/u;
  // Nobody translates these, so making them longer would report problems that cannot happen.
  const FIXED_TEXT = 'code, pre, kbd, samp, var, [contenteditable=""], [contenteditable="true"]';
  const BRAND = '[translate="no"], .notranslate';
  const SKIP = ['script, style, noscript, template, svg, canvas, iframe, textarea', '[data-espicha-ignore]', ...options.ignore].join(', ');
  const SHADOW = ' >>> ';

  const parentOf = (el: Element): Element | null => {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const parent = el.parentNode;
    return parent instanceof ShadowRoot ? parent.host : null;
  };
  const contains = (outer: Element, inner: Element): boolean => {
    for (let el: Element | null = inner; el; el = parentOf(el)) if (el === outer) return true;
    return false;
  };
  const closest = (el: Element, selector: string): Element | null => {
    for (let at: Element | null = el; at; at = parentOf(at)) if (at.matches(selector)) return at;
    return null;
  };
  const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const lengthOf = (text: string): number => [...clean(text)].length;

  // ---------------------------------------------------------------- styles

  let styles = new Map<Element, Style>();
  let clips = new Map<Element, Clip[]>();

  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const alphas = new Map<string, number>();
  const alphaOf = (color: string): number => {
    let alpha = alphas.get(color);
    if (alpha === undefined) {
      alpha = 1;
      if (color === 'transparent' || /,\s*0\)$|\/\s*0\)$/.test(color)) alpha = 0;
      else if (paint) {
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        alpha = paint.getImageData(0, 0, 1, 1).data[3]! / 255;
      }
      alphas.set(color, alpha);
    }
    return alpha;
  };

  const styleOf = (el: Element): Style => {
    let style = styles.get(el);
    if (style) return style;
    const css = getComputedStyle(el);
    const some = (value: string): boolean => value !== '' && value !== 'none';
    const holdsFixed =
      some(css.transform) || some(css.translate) || some(css.rotate) || some(css.scale) || some(css.perspective) ||
      some(css.filter) || some(css.backdropFilter) || /paint|layout|strict|content/.test(css.contain) ||
      /transform|perspective|filter/.test(css.willChange) || (css.containerType !== '' && css.containerType !== 'normal');
    const line = (width: string, kind: string, color: string): boolean =>
      parseFloat(width) > 0 && kind !== 'none' && kind !== 'hidden' && alphaOf(color) > 0.05;
    style = {
      display: css.display,
      position: css.position,
      overflowX: css.overflowX,
      overflowY: css.overflowY,
      ellipsis: css.textOverflow !== 'clip' && css.textOverflow !== '',
      clamp: css.webkitLineClamp !== 'none' && css.webkitLineClamp !== '',
      holdsFixed,
      holdsAbsolute: holdsFixed || css.position !== 'static',
      fontSize: parseFloat(css.fontSize) || 16,
      background: alphaOf(css.backgroundColor) > 0.05 ? css.backgroundColor : null,
      image: some(css.backgroundImage),
      shadow: some(css.boxShadow),
      sideBorders:
        line(css.borderLeftWidth, css.borderLeftStyle, css.borderLeftColor) &&
        line(css.borderRightWidth, css.borderRightStyle, css.borderRightColor),
    };
    styles.set(el, style);
    return style;
  };

  const rectOf = (r: DOMRect): Rect => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const meet = (a: Rect, b: Rect): Rect => ({
    l: Math.max(a.l, b.l),
    t: Math.max(a.t, b.t),
    r: Math.min(a.r, b.r),
    b: Math.min(a.b, b.b),
  });
  const within = (r: Rect, clip: Clip): Rect =>
    meet(r, {
      l: clip.x ? clip.rect.l : -Infinity,
      r: clip.x ? clip.rect.r : Infinity,
      t: clip.y ? clip.rect.t : -Infinity,
      b: clip.y ? clip.rect.b : Infinity,
    });
  const empty = (r: Rect): boolean => r.r - r.l <= 0.5 || r.b - r.t <= 0.5;
  const mode = (overflow: string): 'hide' | 'scroll' | null =>
    overflow === 'visible' ? null : overflow === 'auto' || overflow === 'scroll' ? 'scroll' : 'hide';

  /** The overflow of <html>, or of <body> when <html> has none, belongs to the window. */
  const windowOverflow = (): { x: string; y: string; from: Element | null } => {
    const html = styleOf(docEl);
    if (html.overflowX !== 'visible' || html.overflowY !== 'visible') return { x: html.overflowX, y: html.overflowY, from: docEl };
    if (!document.body) return { x: 'visible', y: 'visible', from: null };
    const body = styleOf(document.body);
    return { x: body.overflowX, y: body.overflowY, from: document.body };
  };

  const isRtl = (): boolean => getComputedStyle(document.body ?? docEl).direction === 'rtl';

  /** Everything that limits where the content of `start` can be seen, from the inside out. */
  const clipsOf = (start: Element): Clip[] => {
    let list = clips.get(start);
    if (list) return list;
    list = [];
    const page = windowOverflow();
    let waitingFor: 'absolute' | 'fixed' | null = null;
    for (let el: Element | null = start; el; el = parentOf(el)) {
      const style = styleOf(el);
      if (waitingFor) {
        if (!(waitingFor === 'fixed' ? style.holdsFixed : style.holdsAbsolute)) continue;
        waitingFor = null;
      }
      if (el !== docEl && el !== page.from && style.display !== 'inline' && style.display !== 'contents') {
        const x = mode(style.overflowX);
        const y = mode(style.overflowY);
        if (x || y) {
          const outer = el.getBoundingClientRect();
          const l = outer.left + el.clientLeft;
          const t = outer.top + el.clientTop;
          // clientWidth ignores transforms, so scale it like the border box.
          const scale = el instanceof HTMLElement && el.offsetWidth > 0 ? outer.width / el.offsetWidth : 1;
          list.push({ el, x, y, rect: { l, t, r: l + el.clientWidth * scale, b: t + el.clientHeight * scale } });
        }
      }
      if (style.position === 'fixed') waitingFor = 'fixed';
      else if (style.position === 'absolute') waitingFor = 'absolute';
    }
    const fixed = waitingFor === 'fixed';
    const rtl = isRtl();
    const hideX = fixed || mode(page.x) === 'hide';
    const hideY = fixed || mode(page.y) === 'hide';
    // A page never scrolls past its start, so what sticks out there is gone.
    list.push({
      el: null,
      x: 'hide',
      y: 'hide',
      rect: {
        l: hideX ? 0 : rtl ? -Infinity : -win.scrollX,
        r: hideX || rtl ? docEl.clientWidth - (hideX ? 0 : win.scrollX) : Infinity,
        t: fixed ? 0 : -win.scrollY,
        b: hideY ? docEl.clientHeight : Infinity,
      },
    });
    clips.set(start, list);
    return list;
  };

  // ---------------------------------------------------------------- texts

  const visible = (el: Element): boolean => {
    const target = styleOf(el).display === 'contents' ? parentOf(el) : el;
    return !!target && target.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };

  const range = document.createRange();
  const rectsOf = (item: Item): Rect[] => {
    if (!item.node) return [rectOf(item.el.getBoundingClientRect())];
    range.selectNodeContents(item.node);
    return [...range.getClientRects()].map(rectOf).filter((r) => !empty(r));
  };

  /** A link inside a sentence grows like the sentence, not like a label of its own. */
  const unitOf = (el: Element): Element => {
    let at = el;
    for (;;) {
      const parent = parentOf(at);
      if (!parent || !styleOf(at).display.startsWith('inline')) return at;
      const inSentence = [...parent.childNodes].some((n) => n instanceof Text && LETTER.test(n.data));
      if (!inSentence) return at;
      at = parent;
    }
  };

  const items: Item[] = [];
  const boxes: Element[] = [];
  const roots: (Document | ShadowRoot)[] = [document];
  let iframes = 0;

  const add = (el: Element, node: Text | null, attribute: Item['attribute'], original: string, unitLength: number) => {
    if (!clean(original)) return;
    // Icon fonts turn words into pictures: "arrow_back" is not text. Look at the first family
    // only, because many plain font stacks end with "Segoe UI Symbol".
    const icon = /icon|symbol|awesome|glyph/i.test(getComputedStyle(el).fontFamily.split(',')[0]!);
    const brand = closest(el, BRAND);
    // On a name it means "never translate". Around a whole application it only tells the
    // browser to keep out, because the application translates itself.
    const fixed = !!closest(el, FIXED_TEXT) || (!!brand && lengthOf(brand.textContent ?? '') <= 40);
    const grows = LETTER.test(original) && !icon && !fixed;
    items.push({ id: items.length, el, node, attribute, original, grows, unitLength });
  };

  const collect = (node: Node): void => {
    if (node instanceof Text) {
      const el = node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
      if (!el || !clean(node.data)) return;
      add(el, node, null, node.data, lengthOf(unitOf(el).textContent ?? ''));
      return;
    }
    if (node instanceof Element) {
      if (node.matches('iframe')) iframes++;
      if (node.matches('svg, img, input:not([type="hidden"]), select, textarea') && !node.matches('[data-espicha-ignore]')) {
        if (!options.ignore.length || !node.matches(options.ignore.join(', '))) boxes.push(node);
      }
      if (node.matches(SKIP)) return;
      if (node instanceof HTMLInputElement) {
        if (/^(button|submit|reset)$/.test(node.type)) add(node, null, 'value', node.value, lengthOf(node.value));
        else if (node.placeholder && !node.value) add(node, null, 'placeholder', node.placeholder, lengthOf(node.placeholder));
      }
      if (node.shadowRoot) {
        roots.push(node.shadowRoot);
        node.shadowRoot.childNodes.forEach(collect);
      }
    }
    node.childNodes.forEach(collect);
  };

  // Movement would make two measurements differ for no reason.
  const still = new CSSStyleSheet();
  still.replaceSync(
    '*, *::before, *::after { transition: none !important; scroll-behavior: auto !important; caret-color: transparent !important; }',
  );
  const paused = new Set<Animation>();
  const freeze = (): void => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // An endless animation cannot finish. Hold it at its first frame.
        if (animation.playState === 'running') paused.add(animation);
        animation.pause();
        animation.currentTime = 0;
      }
    }
  };

  const firstDir = docEl.getAttribute('dir');
  const startScroll = { x: win.scrollX, y: win.scrollY };

  // ---------------------------------------------------------------- stretching

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

  /** Repeats letters evenly: "Save" becomes "Saavvee", in the same font and with the same word breaks. */
  const longer = (item: Item, fraction: number): string => {
    if (!item.grows || fraction === 0) return item.original;
    let text = item.original;
    if (options.longWords) {
      const short = item.unitLength <= 30;
      let run = 0;
      let words = 0;
      text = text.replace(/(\p{L}+)([ \u00a0]+)(?=\p{Ll})/gu, (all, word: string) => {
        run += word.length;
        words++;
        // Labels become one compound. Sentences get one every ten words or so.
        if ((short && run < 20) || (!short && words % 10 < 3)) return word;
        run = 0;
        return all;
      });
    }
    const table = options.growthTable;
    const rate = table[Math.min(item.unitLength, table.length - 1)]! * options.growth * fraction;
    const parts = text.split(/(\s+)/);
    // E-mail addresses, URLs, versions and numbers stay as they are.
    const isWord = (part: string): boolean => LETTER.test(part) && !/[\d@/\\_]|\p{L}\.\p{L}/u.test(part);
    const letters = parts.filter(isWord).reduce((sum, part) => sum + [...segmenter.segment(part)].length, 0);
    const extra = Math.max(fraction === 1 && letters > 0 && options.growth > 0 ? 1 : 0, Math.round(letters * rate));
    let index = 0;
    return parts
      .map((part) => {
        if (!isWord(part)) return part;
        const graphemes = [...segmenter.segment(part)].map((s) => s.segment);
        return graphemes
          .map((grapheme, i) => {
            const copies = Math.floor(((index + 1) * extra) / letters) - Math.floor((index * extra) / letters);
            index++;
            const next = graphemes[i + 1];
            const lower = next !== undefined && next !== next.toUpperCase();
            return grapheme + (lower ? grapheme.toLowerCase() : grapheme).repeat(copies);
          })
          .join('');
      })
      .join('');
  };

  const read = (item: Item): string =>
    item.node ? item.node.data : ((item.el as HTMLInputElement)[item.attribute!] ?? '');
  const write = (item: Item, text: string): void => {
    if (read(item) === text) return;
    if (item.node) item.node.data = text;
    else (item.el as HTMLInputElement)[item.attribute!] = text;
  };
  const written = new Map<Item, string>();

  // ---------------------------------------------------------------- measuring

  const names = new Map<Element, string>();
  const nameOf = (el: Element): string => {
    const known = names.get(el);
    if (known) return known;
    const scope = el.getRootNode() as Document | ShadowRoot;
    const unique = (selector: string): boolean => {
      try {
        return scope.querySelectorAll(selector).length === 1;
      } catch {
        return false;
      }
    };
    const own = (at: Element): string => {
      if (at.id && !/\d{3}|:|«|_r_/.test(at.id)) return `#${CSS.escape(at.id)}`;
      const test = at.getAttribute('data-testid');
      if (test) return `[data-testid="${CSS.escape(test)}"]`;
      const classes = [...at.classList].filter((c) => !/[:[\]/!@]/.test(c)).slice(0, 3);
      return at.localName + classes.map((c) => `.${CSS.escape(c)}`).join('');
    };
    let selector = own(el);
    let at: Element = el;
    while (!unique(selector)) {
      const parent = at.parentElement;
      const head = own(at);
      const rest = selector.slice(head.length);
      if (parent) {
        const twins = [...parent.children].filter((c) => c.matches(head));
        if (twins.length > 1) {
          const same = [...parent.children].filter((c) => c.localName === at.localName);
          selector = `${head}:nth-of-type(${same.indexOf(at) + 1})${rest}`;
          if (unique(selector)) break;
        }
      }
      if (!parent || parent === document.body || parent === docEl) break;
      at = parent;
      selector = `${own(at)} > ${selector}`;
    }
    if (scope instanceof ShadowRoot) selector = nameOf(scope.host) + SHADOW + selector;
    names.set(el, selector);
    return selector;
  };
  const shape = (el: Element): string => `${el.localName}.${[...el.classList].sort().join('.')}`;

  /** Whether hovering, or a screen reader, still gives the whole text. */
  const offersFullText = (item: Item, by: Element | null): boolean => {
    const wanted = clean(item.original).toLowerCase();
    let steps = 0;
    for (let el: Element | null = item.el; el && steps < 6; el = parentOf(el), steps++) {
      for (const { name, value } of [...el.attributes]) {
        if (!/^(title|aria-label|aria-description|data-.*(tip|title|full|original).*)$/.test(name)) continue;
        if (clean(value).toLowerCase().includes(wanted)) return true;
      }
      if (by && el === parentOf(by)) break;
    }
    return false;
  };

  const canvas = document.createElement('canvas').getContext('2d');
  const fieldOverflow = (item: Item): number => {
    const el = item.el as HTMLInputElement;
    const css = getComputedStyle(el);
    if (!canvas) return 0;
    canvas.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    const text = read(item);
    const spacing = (parseFloat(css.letterSpacing) || 0) * text.length;
    const shown = css.textTransform === 'uppercase' ? text.toUpperCase() : text;
    return canvas.measureText(shown).width + spacing - (el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight));
  };

  /** The nearest box around the text that a person can see, such as a button or a card. */
  const paintedBox = (el: Element): Element | null => {
    for (let at: Element | null = el; at && at !== document.body && at !== docEl; at = parentOf(at)) {
      const style = styleOf(at);
      if (style.display === 'contents') continue;
      if (style.image || style.shadow || style.sideBorders) return at;
      if (style.background) {
        let behind = 'rgb(255, 255, 255)';
        for (let up = parentOf(at); up; up = parentOf(up)) {
          const color = styleOf(up).background;
          if (color) {
            behind = color;
            break;
          }
        }
        if (style.background !== behind) return at;
      }
    }
    return null;
  };

  /** Fixed and sticky parts float over the rest, so only compare texts that scroll together. */
  const layerOf = (el: Element): Element | 'fixed' | null => {
    for (let at: Element | null = el; at; at = parentOf(at)) {
      const { position } = styleOf(at);
      if (position === 'fixed') return 'fixed';
      if (position === 'sticky') return at;
    }
    return null;
  };
  /** An open menu or dialog that covers the page around it. */
  const coverOf = (el: Element): Element | null => {
    let floating = false;
    let cover: Element | null = null;
    for (let at: Element | null = el; at; at = parentOf(at)) {
      const style = styleOf(at);
      if (style.background || style.image) cover = at;
      if (style.position === 'absolute' || style.position === 'fixed') {
        floating = true;
        if (cover) return cover;
      }
    }
    return floating ? cover : null;
  };
  const coversByDesign = new Set<Element>();
  let first = true;

  const hiddenAtStart = new Set<Item>();
  let entries = new Map<string, Entry>();

  const snapshot = (): Map<string, Entry> => {
    styles = new Map();
    clips = new Map();
    const found = new Map<string, Entry>();
    const pieces: Piece[] = [];

    for (const item of items) {
      if (hiddenAtStart.has(item)) continue;
      const { el } = item;
      if (!(item.node ?? el).isConnected || !visible(el)) {
        if (first) hiddenAtStart.add(item);
        continue;
      }
      const style = styleOf(el);
      const slack = Math.max(2, style.fontSize * 0.25);
      const report = (kind: Kind, by: Element | null, pixels: number): void => {
        const key = `${kind === 'spill' ? 'spill' : 'cut'}:${item.id}`;
        found.set(key, {
          els: by ? [el, by] : [el],
          raw: {
            key,
            kind,
            signature: `${kind}|${shape(el)}|${by ? shape(by) : 'page'}`,
            selector: nameOf(el),
            text: clean(item.original),
            against: by ? { selector: nameOf(by) } : { selector: 'the edge of the page' },
            pixels: Math.round(pixels),
            length: lengthOf(read(item)),
          },
        });
      };

      let cut = 0;
      let cutBy: Element | null = null;
      let truncated = false;
      let seen = false;
      const shown: Rect[] = [];
      for (const rect of rectsOf(item)) {
        let part = rect;
        const height = rect.b - rect.t;
        const chain = clipsOf(el);
        for (const [index, clip] of chain.entries()) {
          if (item.attribute && clip.el === el) continue;
          const limit: Rect = {
            l: clip.x ? clip.rect.l : -Infinity,
            r: clip.x ? clip.rect.r : Infinity,
            t: clip.y ? clip.rect.t : -Infinity,
            b: clip.y ? clip.rect.b : Infinity,
          };
          const overX = clip.x === 'hide' ? Math.max(limit.l - part.l, part.r - limit.r) : 0;
          const overY = clip.y === 'hide' ? Math.max(limit.t - part.t, part.b - limit.b) : 0;
          const over = Math.max(overX > slack ? overX : 0, overY > height * 0.35 ? overY : 0);
          if (over > cut) {
            cut = over;
            cutBy = clip.el;
            const by = clip.el && styleOf(clip.el);
            truncated = !!by && (by.clamp || (by.ellipsis && overX > slack));
          }
          const rest = meet(part, limit);
          if (empty(rest)) {
            const scrolledAway =
              (clip.x === 'scroll' && (part.l >= limit.r || part.r <= limit.l)) ||
              (clip.y === 'scroll' && (part.t >= limit.b || part.b <= limit.t));
            // Out of sight in a scroll area is still within reach, if the area itself is in sight.
            if (scrolledAway && !empty(chain.slice(index + 1).reduce((area, next) => within(area, next), clip.rect))) seen = true;
            part = rest;
            break;
          }
          part = rest;
        }
        if (!empty(part)) {
          // Text for screen readers is often kept in a box of one pixel.
          if (part.r - part.l > 2 && part.b - part.t > 2) seen = true;
          shown.push(part);
        }
      }
      if (item.attribute) {
        const over = fieldOverflow(item);
        if (over > slack && cut === 0) {
          cut = over;
          cutBy = el;
          truncated = item.attribute === 'placeholder';
        }
      }
      if (first && !seen) {
        hiddenAtStart.add(item);
        continue;
      }
      if (cut > 0) {
        if (!truncated || !offersFullText(item, cutBy)) report(truncated ? 'truncated' : 'clipped', cutBy, cut);
      } else if (item.node) {
        const box = paintedBox(el);
        if (box) {
          const edge = box.getBoundingClientRect();
          let over = 0;
          for (const part of shown) {
            const x = Math.max(edge.left - part.l, part.r - edge.right);
            const y = Math.max(edge.top - part.t, part.b - edge.bottom);
            over = Math.max(over, x > slack ? x : 0, y > (part.b - part.t) * 0.35 ? y : 0);
          }
          if (over > 0) report('spill', box, over);
        }
      }
      if (item.node) {
        for (const part of shown) {
          // Letters fill only the middle of a line box. Tight lines may touch without harm.
          const height = part.b - part.t;
          pieces.push({ l: part.l, r: part.r, t: part.t + height * 0.2, b: part.b - height * 0.2, item, el, size: style.fontSize });
        }
      }
    }

    for (const el of boxes) {
      if (!el.isConnected || !visible(el)) continue;
      const rect = el.getBoundingClientRect();
      const small = rect.width <= 64 && rect.height <= 64;
      if (!small && !el.matches('input, select, textarea')) continue;
      const pad = el.matches('input, select, textarea') ? 1 : Math.min(rect.width, rect.height) * 0.15;
      let part: Rect = { l: rect.left + pad, r: rect.right - pad, t: rect.top + pad, b: rect.bottom - pad };
      for (const clip of clipsOf(el)) part = within(part, clip);
      if (!empty(part)) pieces.push({ ...part, item: null, el, size: 16 });
    }

    pieces.sort((a, b) => a.t - b.t);
    const covered = (a: Piece, b: Piece): boolean => {
      for (const [upper, lower] of [[a, b], [b, a]] as const) {
        const cover = coverOf(upper.el);
        if (!cover || contains(cover, lower.el)) continue;
        if (first) coversByDesign.add(cover);
        if (coversByDesign.has(cover)) return true;
      }
      return false;
    };
    for (let i = 0; i < pieces.length; i++) {
      const a = pieces[i]!;
      for (let j = i + 1; j < pieces.length; j++) {
        const b = pieces[j]!;
        if (b.t >= a.b) break;
        if (a.item === b.item || a.el === b.el) continue;
        const width = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const height = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        const small = Math.min(a.size, b.size);
        if (width <= Math.max(3, small * 0.25) || height <= Math.max(2, small * 0.2)) continue;
        if (layerOf(a.el) !== layerOf(b.el) || covered(a, b)) continue;
        // Name the text that grew first, then what it ran into.
        const [one, two] = b.item && (!a.item || (b.item.grows && !a.item.grows)) ? [b, a] : [a, b];
        const id = (piece: Piece): string => (piece.item ? `t${piece.item.id}` : `b${boxes.indexOf(piece.el)}`);
        const key = `overlap:${[id(a), id(b)].sort().join(':')}`;
        const known = found.get(key);
        if (known) {
          known.raw.pixels = Math.max(known.raw.pixels, Math.round(width));
          continue;
        }
        found.set(key, {
          els: [one.el, two.el],
          raw: {
            key,
            kind: 'overlap',
            signature: `overlap|${[shape(one.el), shape(two.el)].sort().join('|')}`,
            selector: nameOf(one.el),
            text: clean(one.item!.original),
            against: { selector: nameOf(two.el), ...(two.item ? { text: clean(two.item.original) } : {}) },
            pixels: Math.round(width),
            length: lengthOf(read(one.item!)),
          },
        });
      }
    }

    const extra = docEl.scrollWidth - docEl.clientWidth;
    if (extra > 1 && mode(windowOverflow().x) !== 'hide') {
      const culprit = widest();
      const item = culprit && items.find((i) => i.grows && !hiddenAtStart.has(i) && contains(culprit, i.el));
      found.set('page', {
        els: culprit ? [culprit] : [],
        raw: {
          key: 'page',
          kind: 'page-overflow',
          signature: 'page-overflow',
          selector: culprit ? nameOf(culprit) : 'html',
          text: item ? clean(item.original) : '',
          pixels: extra,
          length: item ? lengthOf(read(item)) : 0,
        },
      });
      if (item && !entries.has('page')) pageItem = item;
    }
    first = false;
    return found;
  };

  let pageItem: Item | null = null;

  /** The innermost element that reaches furthest past the side of the window. */
  const widest = (): Element | null => {
    const rtl = isRtl();
    const width = docEl.clientWidth;
    const past = (r: Rect): number => (rtl ? -(r.l + win.scrollX) : r.r + win.scrollX - width);
    let best: Element | null = null;
    let most = 1;
    const consider = (el: Element, whole: Rect): void => {
      let rect = whole;
      for (const clip of clipsOf(el)) if (clip.el) rect = within(rect, clip);
      if (empty(rect)) return;
      const over = past(rect);
      if (over > most + 0.5 || (best && over > most - 0.5 && over > 1 && contains(best, el))) {
        best = el;
        most = Math.max(most, over);
      }
    };
    for (const item of items) {
      if (!item.node?.isConnected || hiddenAtStart.has(item)) continue;
      for (const rect of rectsOf(item)) consider(item.el, rect);
    }
    if (best) return best;
    for (const scope of roots) {
      for (const el of scope.querySelectorAll('body *')) {
        if (el.checkVisibility()) consider(el, rectOf(el.getBoundingClientRect()));
      }
    }
    return best;
  };

  const itemOf = (key: string): Item | null => {
    if (key === 'page') return pageItem;
    const ids = [...key.matchAll(/(?:cut:|spill:|t)(\d+)/g)].map((m) => items[Number(m[1])]!);
    const named = entries.get(key)?.els[0];
    return ids.find((i) => i.el === named) ?? ids[0] ?? null;
  };

  // ---------------------------------------------------------------- start

  collect(root instanceof Document ? root.documentElement : root);
  for (const scope of roots) scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, still];
  win.scrollTo(0, 0);
  freeze();
  snapshot();
  const growing = items.filter((item) => item.grows && !hiddenAtStart.has(item));

  return {
    count: growing.length,
    leftAlone: items.filter((item) => !item.grows && !hiddenAtStart.has(item) && LETTER.test(item.original)).length,
    iframes,
    stretch(fraction) {
      if (options.rtl) docEl.setAttribute('dir', 'rtl');
      written.clear();
      for (const item of growing) {
        const text = longer(item, fraction);
        write(item, text);
        written.set(item, text);
      }
    },
    restore() {
      // Leave alone what the page itself has changed in the meantime.
      for (const [item, text] of written) if (read(item) === text) write(item, item.original);
      written.clear();
      if (firstDir === null) docEl.removeAttribute('dir');
      else docEl.setAttribute('dir', firstDir);
    },
    async settle() {
      const frame = (): Promise<void> =>
        new Promise((done) => {
          const timer = setTimeout(done, 100);
          requestAnimationFrame(() => {
            clearTimeout(timer);
            done();
          });
        });
      await frame();
      await frame();
      // Scripts that answer a resize are often debounced.
      await new Promise((done) => setTimeout(done, 60));
      freeze();
      win.scrollTo(0, 0);
      await frame();
    },
    measure() {
      const found = snapshot();
      for (const [key, entry] of found) if (!entries.has(key)) entries.set(key, entry);
      return [...found.values()].map((entry) => entry.raw);
    },
    lost() {
      let count = 0;
      for (const [item, text] of written) if (!(item.node ?? item.el).isConnected || read(item) !== text) count++;
      return count;
    },
    lengthAt(key, fraction) {
      const item = itemOf(key);
      return item ? lengthOf(longer(item, fraction)) : 0;
    },
    show(key) {
      const els = (entries.get(key)?.els ?? []).filter((el) => el.isConnected);
      if (!els[0]) return null;
      els[0].scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      return els.map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      });
    },
    dispose() {
      this.restore();
      for (const scope of roots) scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter((sheet) => sheet !== still);
      for (const animation of paused) animation.play();
      win.scrollTo(startScroll.x, startScroll.y);
    },
  };
}
