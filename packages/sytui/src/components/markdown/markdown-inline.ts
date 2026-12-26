import {
  cloneElement,
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { isSafeAppLinkUri, isSafeHyperlinkUri } from "../../core/link-policy.ts";
import type { MarkdownNode } from "../../jsx/index.ts";
import type { MarkdownClasses } from "./markdown-defaults.ts";

/** What the inline renderer needs besides the tree. */
export interface MarkdownInlineOptions {
  readonly classes: MarkdownClasses;
  readonly imageLabel: (alt: string) => string;
  /** Normalized schemes handled in-app: pressable links the terminal never receives. */
  readonly appLinkSchemes?: readonly string[];
}

/** Called with the destination of a pressed link; `undefined` leaves links unpressable. */
export const OpenLinkContext = createContext<((uri: string) => void) | undefined>(undefined);

interface AnchorProps {
  readonly href: string;
  readonly title: string;
  readonly className: string;
  readonly kind: string;
  readonly tabIndex?: number;
  readonly children?: ReactNode;
}

/** A link element; it reads the open handler from context so a new handler never redraws a document. */
function MarkdownAnchor({
  href,
  title,
  className,
  kind,
  tabIndex,
  children,
}: AnchorProps): ReactElement {
  const open = useContext(OpenLinkContext);
  // Without a handler a link does nothing from the keyboard, so Tab skips it.
  const order = open === undefined ? -1 : tabIndex;
  return createElement(
    "a",
    {
      className,
      href,
      ...(title === "" ? {} : { title }),
      ...(order === undefined ? {} : { tabIndex: order }),
      ...(open === undefined ? {} : { onClick: () => open(href) }),
      "data-markdown": kind,
    },
    children,
  );
}

/** The text of inline nodes without any markup. */
export function plainText(nodes: readonly MarkdownNode[]): string {
  return nodes
    .map((node) => {
      if (node.kind === "text" || node.kind === "inlineCode") return node.text;
      if (node.kind === "softBreak") return " ";
      if (node.kind === "hardBreak") return "\n";
      return plainText(node.children);
    })
    .join("");
}

function link(
  node: MarkdownNode,
  key: number,
  options: MarkdownInlineOptions,
  content: ReactNode[],
  tabIndex?: number,
): ReactElement {
  const { classes } = options;
  // `min-w-0` on every wrapper: one that cannot shrink keeps the word inside it from breaking.
  const className = `${node.kind === "image" ? classes.image : classes.link} min-w-0`;
  // Only addresses the terminal-safe link policy admits become links; anything else stays text.
  // A view, not a text leaf: what it holds is an element.
  if (
    !isSafeHyperlinkUri(node.text) &&
    !isSafeAppLinkUri(node.text, options.appLinkSchemes ?? [])
  ) {
    return createElement("div", { key, className, "data-markdown": node.kind }, ...content);
  }
  return createElement(
    MarkdownAnchor,
    {
      key,
      href: node.text,
      title: node.info,
      className,
      kind: node.kind,
      ...(tabIndex === undefined ? {} : { tabIndex }),
    },
    ...content,
  );
}

/** Puts one element around what is inside it. */
type Wrap = (child: ReactElement) => ReactElement;

/** A piece of a flattened inline run: a drawable atom, a space with the wrappers it sits in, or a line break. */
type Piece =
  | {
      readonly kind: "atom";
      readonly draw: () => ReactElement;
      /** Set for plain text: a space after it can join its element. */
      readonly text: string | null;
      readonly wraps: readonly Wrap[];
    }
  | { readonly kind: "space"; readonly wraps: readonly Wrap[] }
  | { readonly kind: "break" };

/** A drawn atom of a word; `text` and `wraps` let a following space join the same element. */
interface Part {
  readonly element: ReactElement;
  readonly text: string | null;
  readonly wraps: readonly Wrap[];
}

// Each style is one element level of the adapter's depth limit; deeper ones repeat a style anyway.
const MAX_STYLE_WRAPS = 3;

// `min-w-0`: a flex item never shrinks below its longest word, so without it a word wider than
// the line (a long code span, with `break-words` below) overflows instead of breaking.
const WORD = "flex flex-row min-w-0";
export const BREAKABLE = "min-w-0 break-words";
// A word keeps the space joined to it; one wider than the line (a path, a URL, a hash) still breaks.
const LITERAL = `whitespace-pre-wrap ${BREAKABLE}`;

const literal = (text: string): ReactElement =>
  createElement("span", { className: LITERAL, selectable: true }, text);

const around = (wraps: readonly Wrap[], leaf: ReactElement): ReactElement =>
  wraps.reduceRight((child, wrap) => wrap(child), leaf);

/** The element tag and class of a node that styles the text inside it. */
function styled(node: MarkdownNode, classes: MarkdownClasses): readonly [string, string] | null {
  const styles: Partial<Record<string, readonly [string, string]>> = {
    strong: ["strong", classes.strong],
    emphasis: ["em", classes.emphasis],
    strikethrough: ["s", classes.strikethrough],
  };
  return styles[node.kind] ?? null;
}

/** The nodes of an inline run as pieces; each word of a link or of emphasis is wrapped on its own. */
function flatten(
  nodes: readonly MarkdownNode[],
  wraps: readonly Wrap[],
  options: MarkdownInlineOptions,
  pressed: Set<MarkdownNode>,
  out: Piece[],
): void {
  const { classes } = options;
  for (const node of nodes) {
    const style = styled(node, classes);
    if (node.kind === "text") {
      for (const token of node.text.split(/(\s+)/u)) {
        if (token === "") continue;
        if (/^\s+$/u.test(token)) out.push({ kind: "space", wraps });
        else {
          out.push({ kind: "atom", draw: () => around(wraps, literal(token)), text: token, wraps });
        }
      }
    } else if (node.kind === "softBreak") {
      out.push({ kind: "space", wraps });
    } else if (node.kind === "hardBreak") {
      out.push({ kind: "break" });
    } else if (node.kind === "inlineCode") {
      out.push({
        kind: "atom",
        draw: () =>
          around(
            wraps,
            // A text node of its own: `font-mono` on a wrapping box would not reach the text, which
            // then draws proportional and leaves a slack of cells inside the chip. As cell text a
            // chip is its characters plus its padding, the same width on both routes. A span wider
            // than the line is the only one that breaks, at `/`, `-`, `_` or `.`, each line a chip.
            createElement(
              "span",
              {
                className: `${classes.inlineCode} ${BREAKABLE}`,
                selectable: true,
                "data-markdown": "inlineCode",
              },
              node.text,
            ),
          ),
        text: null,
        wraps,
      });
    } else if (node.kind === "image") {
      out.push({
        kind: "atom",
        draw: () =>
          around(
            wraps,
            link(node, 0, options, [literal(options.imageLabel(plainText(node.children)))]),
          ),
        text: null,
        wraps,
      });
    } else if (node.kind === "link") {
      // Only the first drawn word is a tab stop; the others stay pressable with the pointer.
      const wrap: Wrap = (child) => {
        const first = !pressed.has(node);
        pressed.add(node);
        return link(node, 0, options, [child], first ? undefined : -1);
      };
      flatten(node.children, [...wraps, wrap], options, pressed, out);
    } else if (style !== null && wraps.length < MAX_STYLE_WRAPS) {
      const [tag, className] = style;
      const wrap: Wrap = (child) =>
        createElement(
          tag,
          { className: `${className} min-w-0`, "data-markdown": node.kind },
          child,
        );
      flatten(node.children, [...wraps, wrap], options, pressed, out);
    } else if (style !== null) {
      flatten(node.children, wraps, options, pressed, out);
    } else {
      // A block node cannot occur inside inline content; its text still shows.
      out.push({
        kind: "atom",
        draw: () => around(wraps, literal(plainText([node]))),
        text: null,
        wraps,
      });
    }
  }
}

/** Adds `space` to the end of a word: into the last element when it is text in the same wrappers. */
function spaced(word: Part[], wraps: readonly Wrap[]): void {
  const last = word.at(-1);
  if (last?.text !== undefined && last.text !== null && last.wraps === wraps) {
    word[word.length - 1] = {
      element: around(wraps, literal(`${last.text} `)),
      text: `${last.text} `,
      wraps,
    };
  } else {
    word.push({ element: around(wraps, literal(" ")), text: null, wraps });
  }
}

/**
 * The inline nodes as children of a flowing row. Text alone is one run the row wraps inside;
 * once a code span, link or emphasis is mixed in, every word is a flex item of its own (parts that
 * touch, like a chip and a comma, are one unbreakable row), so the text after a chip or a link
 * continues on the same line instead of starting a new one.
 */
export function inline(
  nodes: readonly MarkdownNode[],
  options: MarkdownInlineOptions,
): ReactNode[] {
  if (nodes.every((node) => node.kind === "text" || node.kind === "softBreak")) {
    const text = nodes.map((node) => (node.kind === "text" ? node.text : " ")).join("");
    return [createElement("span", { key: 0, selectable: true }, text)];
  }
  const pieces: Piece[] = [];
  flatten(nodes, [], options, new Set(), pieces);
  const children: ReactNode[] = [];
  let word: Part[] = [];
  const flush = (): void => {
    if (word.length === 0) return;
    const key = children.length;
    const [only] = word;
    children.push(
      only !== undefined && word.length === 1
        ? cloneElement(only.element, { key })
        : createElement(
            "div",
            { key, className: WORD },
            ...word.map((part, index) => cloneElement(part.element, { key: index })),
          ),
    );
    word = [];
  };
  for (const piece of pieces) {
    if (piece.kind === "break") {
      flush();
      children.push(createElement("br", { key: children.length }));
    } else if (piece.kind === "space") {
      spaced(word, piece.wraps);
      flush();
    } else {
      word.push({ element: piece.draw(), text: piece.text, wraps: piece.wraps });
    }
  }
  flush();
  return children;
}
