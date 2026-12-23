/**
 * - `clipped`: text is cut off by something that hides its overflow.
 * - `truncated`: text ends in an ellipsis or line clamp, and the full text is not offered in a tooltip.
 * - `overlap`: text runs over other text, an icon or a form control.
 * - `spill`: text leaves the visible box it belongs to, such as a button.
 * - `page-overflow`: the page scrolls sideways.
 */
export type Kind = 'clipped' | 'truncated' | 'overlap' | 'spill' | 'page-overflow';

export interface StretchOptions {
  /** Multiplies how much text grows. Default 1. See `growthFor` for the table. */
  growth?: number;
  /** Also join neighbouring words, as German compounds do. Default false. */
  longWords?: boolean;
  /** Also lay the page out from right to left. Default false. */
  rtl?: boolean;
  /** Selectors for parts that are neither stretched nor checked. */
  ignore?: string[];
  /** Take a before and after picture of at most this many findings. Default 0. */
  pictures?: number;
}

export interface Finding {
  kind: Kind;
  selector: string;
  /** The text as it is on the page, before stretching. */
  text: string;
  /** Characters in `text`. */
  length: number;
  /** The longest tried length that still worked. */
  fits: number;
  /** The shortest tried length that broke. Equal to `length` when the text broke because its neighbours grew, or because of `rtl`. */
  breaksAt: number;
  /** What cut the text off, what it left, or what it ran into. */
  against?: { selector: string; text?: string };
  /** How far it went over, in CSS pixels, at the shortest length that broke. */
  pixels: number;
  /** How many more elements of the same kind broke in the same way. */
  similar: number;
  /** PNG with the element before and after, when `pictures` allows it. */
  picture?: Buffer;
}

export interface Report {
  url: string;
  viewport: { width: number; height: number } | null;
  /** How many texts were made longer. */
  stretched: number;
  /** How many texts kept their length: code, names marked `translate="no"`, icon fonts. */
  leftAlone: number;
  /** How many texts the page itself changed back or removed, so they were not checked. */
  lost: number;
  /** Problems that were there before stretching. They are not findings. */
  alreadyBroken: number;
  /** Iframes in the page. They are not checked. */
  iframes: number;
  findings: Finding[];
}
