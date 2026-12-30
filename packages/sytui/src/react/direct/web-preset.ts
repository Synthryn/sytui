/**
 * The one rewrite `tailwind: { preset: "web" }` makes to HTML tags. A web page gives a button or a
 * field a fixed height of a few pixels more than its line of text; in whole terminal rows that
 * height cannot hold the padding or border the same element asks for, so both heights go and the
 * box takes the height of its content.
 */

/** What was taken off one element. */
export interface WebRewrite {
  readonly tag: string;
  readonly removed: string;
}

/** `h-12` is three rows; anything lower has no room for padding or a border around a line. */
const LOW_HEIGHT = /^h-(?:\d|1[01])(?:\.\d+)?$/u;
const VERTICAL_PADDING = /^p[ytb]-\d+(?:\.\d+)?$/u;
const BORDER = /^border(?:-[2-8]|-y(?:-\d)?)?$/u;

/**
 * The class list without a low fixed height and its vertical padding, or unchanged. Only plain
 * classes count: one behind a variant applies on a condition this cannot know. `holdsContent` is
 * false for an element with nothing inside, a bar or a placeholder block, whose height is its look.
 */
export function webClassName(
  tag: string,
  className: string,
  holdsContent: boolean,
  onRewrite: (rewrite: WebRewrite) => void,
): string {
  if (!holdsContent) return className;
  const classes = className.split(/\s+/u);
  if (!classes.some((name) => LOW_HEIGHT.test(name))) return className;
  if (!classes.some((name) => VERTICAL_PADDING.test(name) || BORDER.test(name))) return className;
  const kept: string[] = [];
  const removed: string[] = [];
  for (const name of classes) {
    (LOW_HEIGHT.test(name) || VERTICAL_PADDING.test(name) ? removed : kept).push(name);
  }
  onRewrite({ tag, removed: removed.join(" ") });
  return kept.join(" ");
}
