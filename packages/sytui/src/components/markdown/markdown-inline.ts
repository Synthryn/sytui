import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";
import { isSafeAppLinkUri, isSafeHyperlinkUri } from "../../core/link-policy.ts";
import type { MarkdownNode } from "../../jsx/index.ts";
import { useOpenLinks } from "../../react/root-context.ts";
import { isOpenable } from "../../terminal-services/open-address.ts";
import { terminalSafe } from "../../terminal-services/terminal-safe.ts";
import type { MarkdownClasses } from "./markdown-defaults.ts";
import { createParent } from "../shared/create-parent.ts";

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
  readonly children?: ReactNode;
}

/** A link element; it reads the open handler from context so a new handler never redraws a document. */
export function MarkdownAnchor({
  href,
  title,
  className,
  kind,
  children,
}: AnchorProps): ReactElement {
  const open = useContext(OpenLinkContext);
  const opens = useOpenLinks() && isOpenable(href);
  return createElement(
    "a",
    {
      className,
      href,
      ...(title === "" ? {} : { title }),
      // Without a handler a press opens a web or mail address; Tab skips a link it cannot open.
      ...(open === undefined ? { tabIndex: opens ? 0 : -1 } : { onClick: () => open(href) }),
      "data-markdown": kind,
    },
    children,
  );
}

/**
 * The text of inline nodes without any markup. With `appLinkSchemes` a refused link keeps its
 * address beside its label, as it is drawn.
 */
export function plainText(
  nodes: readonly MarkdownNode[],
  appLinkSchemes?: readonly string[],
): string {
  return nodes
    .map((node) => {
      if (node.kind === "text" || node.kind === "inlineCode") return node.text;
      if (node.kind === "softBreak") return " ";
      if (node.kind === "hardBreak") return "\n";
      const label = plainText(node.children, appLinkSchemes);
      const address =
        appLinkSchemes !== undefined &&
        (node.kind === "link" || node.kind === "image") &&
        isRefused(node, appLinkSchemes)
          ? refusedAddress(node)
          : "";
      return address === "" ? label : `${label} (${address})`;
    })
    .join("");
}

/** Only addresses the terminal-safe link policy admits become links; anything else stays text. */
const isRefused = (node: MarkdownNode, appLinkSchemes: readonly string[]): boolean =>
  !isSafeHyperlinkUri(node.text) && !isSafeAppLinkUri(node.text, appLinkSchemes);

/** A `data:` address can be a whole file; this much of it says what it is. */
const MAX_SHOWN_ADDRESS = 200;

/** The address of a refused link as text to draw; `""` where there is none beyond the label. */
function refusedAddress(node: MarkdownNode): string {
  if (node.text === plainText(node.children)) return "";
  const address = terminalSafe(node.text.slice(0, MAX_SHOWN_ADDRESS + 1)).replace(/\s/gu, " ");
  return node.text.length > MAX_SHOWN_ADDRESS ? `${address.slice(0, MAX_SHOWN_ADDRESS)}…` : address;
}

function link(
  node: MarkdownNode,
  key: number,
  options: MarkdownInlineOptions,
  content: readonly ReactNode[],
): ReactElement {
  const { classes } = options;
  const className = node.kind === "image" ? classes.image : classes.link;
  // A refused address is shown beside the label so that the reader sees where it leads.
  if (isRefused(node, options.appLinkSchemes ?? [])) {
    const address = refusedAddress(node);
    return createParent("span", { key, className, "data-markdown": node.kind }, [
      ...content,
      ...(address === "" ? [] : [run(` (${address})`, content.length)]),
    ]);
  }
  return createParent(
    MarkdownAnchor,
    { key, href: node.text, title: node.info, className, kind: node.kind },
    content,
  );
}

const run = (text: string, key: number): ReactElement =>
  createElement("span", { key, selectable: true }, text);

/** The element tag and class of a node that styles the text inside it. */
function styled(node: MarkdownNode, classes: MarkdownClasses): readonly [string, string] | null {
  const styles: Partial<Record<string, readonly [string, string]>> = {
    strong: ["strong", classes.strong],
    emphasis: ["em", classes.emphasis],
    strikethrough: ["s", classes.strikethrough],
  };
  return styles[node.kind] ?? null;
}

// Each element is one level of the adapter's depth limit; deeper ones repeat a style anyway.
const MAX_NESTED = 4;

/** The inline nodes as the children of a block; `depth` is how many elements are around them. */
export function inline(
  nodes: readonly MarkdownNode[],
  options: MarkdownInlineOptions,
  depth = 0,
): ReactElement[] {
  const { classes } = options;
  const children: ReactElement[] = [];
  let text = "";
  const flush = (): void => {
    if (text !== "") children.push(run(text, children.length));
    text = "";
  };
  for (const node of nodes) {
    const style = styled(node, classes);
    if (node.kind === "text") {
      text += node.text;
      continue;
    }
    if (node.kind === "softBreak") {
      text += " ";
      continue;
    }
    flush();
    const key = children.length;
    if (node.kind === "hardBreak") {
      children.push(createElement("br", { key }));
    } else if (node.kind === "inlineCode") {
      children.push(
        createElement(
          "span",
          {
            key,
            className: classes.inlineCode,
            selectable: true,
            "data-markdown": "inlineCode",
          },
          node.text,
        ),
      );
    } else if (node.kind === "image") {
      children.push(
        link(node, key, options, [run(options.imageLabel(plainText(node.children)), 0)]),
      );
    } else if (depth < MAX_NESTED && node.kind === "link") {
      children.push(link(node, key, options, inline(node.children, options, depth + 1)));
    } else if (depth < MAX_NESTED && style !== null) {
      const [tag, className] = style;
      children.push(
        createParent(
          tag,
          { key, className, "data-markdown": node.kind },
          inline(node.children, options, depth + 1),
        ),
      );
    } else {
      // Nested too deep, or a block node, which cannot occur inside inline content.
      text += plainText([node]);
    }
  }
  flush();
  return children;
}
