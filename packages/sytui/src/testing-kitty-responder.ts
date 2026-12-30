/** Terminal-probe replies of a scripted Kitty, for captures and the pseudo-terminal harnesses. */

const CSI = new RegExp(String.raw`\x1b\[([?>=]?)([0-9;]*)(\$?)([a-zA-Z])`, "gu");
const KITTY = new RegExp(String.raw`\x1b_G([^\x1b]*)\x1b\\`, "gu");
const OSC = new RegExp(String.raw`\x1b\](\d+);([^\x07\x1b]*)(\x07|\x1b\\)`, "gu");
const SAVE = new RegExp(String.raw`\x1b([78])`, "gu");

export interface ProbeResponderOptions {
  readonly cols: number;
  readonly rows: number;
  readonly cellPixelWidth: number;
  readonly cellPixelHeight: number;
  readonly statusAnswers?: boolean;
}

export interface ProbeResponder {
  /** The terminal changed size: later size queries report the new grid. */
  resize(columns: number, rows: number): void;
  /** The reply bytes for the complete queries in `text`. */
  feed(text: string): string;
}

interface Chunk {
  image: string;
  action: string;
  quiet: string;
  placement: string | undefined;
}

function controlPairs(control: string): Map<string, string> {
  return new Map(
    control
      .split(",")
      .filter((pair) => pair.includes("="))
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
  );
}

/**
 * A scripted Kitty-class terminal. `feed(text)` returns the reply bytes for every
 * complete query in stream order and keeps an unfinished APC for the next call.
 * It tracks the cursor through DECSC/DECRC/CUP so `CSI 6n` is answered with the
 * position the app moved to. `statusAnswers: false` leaves `CSI 5n` unanswered.
 */
export function createProbeResponder({
  cols,
  rows,
  cellPixelWidth,
  cellPixelHeight,
  statusAnswers = true,
}: ProbeResponderOptions): ProbeResponder {
  const images = new Set<string>();
  let pending = "";
  let cursor: [number, number] = [1, 1];
  let saved: [number, number] = [1, 1];
  let chunk: Chunk | null = null;
  const replies: string[] = [];

  const kitty = (control: string): void => {
    const pairs = controlPairs(control);
    let action = pairs.get("a") ?? "t";
    let image = pairs.get("i");
    let quiet = pairs.get("q") ?? "0";
    let placement = pairs.get("p");
    if (action === "d") {
      const target = pairs.get("d");
      if (target === "I" && image !== undefined) images.delete(image);
      else if (target === "A" || target === "a") images.clear();
      return;
    }
    if (pairs.has("m")) {
      if (image !== undefined) chunk = { image, action, quiet, placement };
      else if (chunk !== null) {
        if (pairs.get("m") === "1") return;
        ({ image, action, quiet, placement } = chunk);
        chunk = null;
      }
      if (pairs.get("m") === "1") return;
    }
    if (image === undefined) return;
    const ident = `i=${image}${placement !== undefined && action !== "q" ? `,p=${placement}` : ""}`;
    if (action === "f") {
      // An in-place edit of an uploaded image is answered under its frame number.
      if (quiet !== "2") {
        const verdict = images.has(image) ? "OK" : "ENOENT:Image not found";
        replies.push(`\x1b_G${ident},r=1;${verdict}\x1b\\`);
      }
      return;
    }
    if (pairs.get("t") === "t") {
      // This terminal shares no files with the app, so it refuses the temporary-file medium.
      if (quiet !== "2")
        replies.push(`\x1b_G${ident};EINVAL:unsupported transmission medium\x1b\\`);
      return;
    }
    if (action === "p" && !images.has(image)) {
      if (quiet !== "2") replies.push(`\x1b_G${ident};ENOENT:Image not found\x1b\\`);
      return;
    }
    if (action === "t" || action === "T") images.add(image);
    if ("qtTp".includes(action) && quiet === "0") replies.push(`\x1b_G${ident};OK\x1b\\`);
  };

  const csi = (prefix: string, params: string, dollar: string, final: string): void => {
    if (final === "H" && prefix === "") {
      const [row, column] = params.split(";");
      cursor = [Number(row || 1), Number(column || 1)];
    } else if (final === "t" && params === "14") {
      replies.push(`\x1b[4;${rows * cellPixelHeight};${cols * cellPixelWidth}t`);
    } else if (final === "t" && params === "16") {
      replies.push(`\x1b[6;${cellPixelHeight};${cellPixelWidth}t`);
    } else if (final === "c" && prefix === "" && (params === "" || params === "0")) {
      replies.push("\x1b[?62;22c");
    } else if (final === "p" && dollar === "$" && prefix === "?") {
      replies.push(`\x1b[?${params};2$y`);
    } else if (final === "u" && prefix === "?") {
      replies.push("\x1b[?0u");
    } else if (final === "n" && params === "5" && statusAnswers) {
      replies.push("\x1b[0n");
    } else if (final === "n" && params === "6") {
      replies.push(`\x1b[${cursor[0]};${cursor[1]}R`);
    }
  };

  return {
    /** The terminal changed size: later size queries report the new grid. */
    resize(nextCols, nextRows) {
      cols = nextCols;
      rows = nextRows;
    },
    feed(text) {
      const data = pending + text;
      const found: { at: number; kind: string; match: RegExpExecArray }[] = [];
      for (const [pattern, kind] of [
        [CSI, "csi"],
        [KITTY, "kitty"],
        [OSC, "osc"],
        [SAVE, "save"],
      ] as const) {
        for (const match of data.matchAll(pattern)) found.push({ at: match.index, kind, match });
      }
      found.sort((left, right) => left.at - right.at);
      let consumed = 0;
      replies.length = 0;
      for (const { at, kind, match } of found) {
        if (at < consumed) continue;
        consumed = at + match[0].length;
        const [, first = "", second = "", third = "", fourth = ""] = match;
        if (kind === "csi") csi(first, second, third, fourth);
        else if (kind === "kitty") kitty(first.split(";")[0] ?? "");
        else if (kind === "osc") {
          if (second.endsWith("?")) replies.push(`\x1b]${first};rgb:1e1e/1e1e/2e2e\x1b\\`);
        } else if (first === "7") saved = [...cursor];
        else cursor = [...saved];
      }
      const rest = data.slice(consumed);
      const open = rest.lastIndexOf("\x1b_");
      pending =
        open >= 0 && !rest.slice(open).includes("\x1b\\") ? rest.slice(open) : rest.slice(-64);
      return replies.join("");
    },
  };
}
