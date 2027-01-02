import type { MarkdownNode } from "../../jsx/index.ts";
import { append } from "../../runtime/append.ts";

interface Lifted {
  /** The block without the footnotes inside it, or none for a footnote. */
  readonly body: MarkdownNode | undefined;
  /** The labels `body` refers to, in source order. */
  readonly marks: readonly string[];
  readonly notes: readonly Note[];
}

interface Note {
  readonly node: MarkdownNode;
  readonly marks: readonly string[];
}

/** The rule between the text and its footnotes. */
const RULE: MarkdownNode = Object.freeze({
  kind: "thematicBreak",
  text: "",
  info: "",
  level: 0,
  flag: false,
  start: 0,
  end: 0,
  children: Object.freeze([]),
});

/** What a label is matched by: the parser compares labels without regard to case. */
export const noteKey = (label: string): string => label.toUpperCase();

/**
 * Puts the footnotes of a document behind its text: the used ones, in the order of their first
 * references. A block is read once for as long as it lives, so a growing document costs its new
 * blocks.
 */
export class Footnotes {
  readonly #lifted = new WeakMap<MarkdownNode, Lifted>();

  settle(blocks: readonly MarkdownNode[]): readonly MarkdownNode[] {
    const lifted = blocks.map((block) => this.#lift(block));
    const defined = new Map<string, Note>();
    for (const note of lifted.flatMap(({ notes }) => notes)) {
      const key = noteKey(note.node.info);
      // The first definition of a label holds.
      if (!defined.has(key)) defined.set(key, note);
    }
    if (defined.size === 0) return blocks;
    const body = lifted.flatMap((block) => block.body ?? []);
    const used: MarkdownNode[] = [];
    // A reference inside a note counts once the note itself is used: the list grows as it is read.
    const marks = lifted.flatMap((block) => block.marks);
    for (const mark of marks) {
      const note = defined.get(mark);
      if (note === undefined) continue;
      defined.delete(mark);
      used.push(note.node);
      append(marks, note.marks);
    }
    return used.length === 0 ? body : [...body, RULE, ...used];
  }

  #lift(block: MarkdownNode): Lifted {
    let lifted = this.#lifted.get(block);
    if (lifted === undefined) {
      lifted = lift(block);
      this.#lifted.set(block, lifted);
    }
    return lifted;
  }
}

function lift(node: MarkdownNode): Lifted {
  if (node.kind === "text") {
    return { body: node, marks: node.info === "" ? [] : [noteKey(node.info)], notes: [] };
  }
  const parts = node.children.map(lift);
  const marks = parts.flatMap((part) => part.marks);
  const inner = parts.flatMap((part) => part.notes);
  const body =
    inner.length === 0 ? node : { ...node, children: parts.flatMap((part) => part.body ?? []) };
  return node.kind === "footnote"
    ? { body: undefined, marks: [], notes: [{ node: body, marks }, ...inner] }
    : { body, marks, notes: inner };
}
