/** Terminal-probe replies for the PTY latency harness. */

const CSI = new RegExp(String.raw`\x1b\[([?>=]?)([0-9;]*)(\$?)([a-zA-Z])`, "gu");
const KITTY = new RegExp(String.raw`\x1b_G([^\x1b]*)\x1b\\`, "gu");
const OSC = new RegExp(String.raw`\x1b\](\d+);([^\x07\x1b]*)(\x07|\x1b\\)`, "gu");
const SAVE = new RegExp(String.raw`\x1b([78])`, "gu");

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
}) {
  const images = new Set();
  let pending = "";
  let cursor = [1, 1];
  let saved = [1, 1];
  let chunk = null;
  const replies = [];

  const kitty = (control) => {
    const pairs = new Map(
      control
        .split(",")
        .filter((pair) => pair.includes("="))
        .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]),
    );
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

  const csi = (prefix, params, dollar, final) => {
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
      const found = [];
      for (const [pattern, kind] of [
        [CSI, "csi"],
        [KITTY, "kitty"],
        [OSC, "osc"],
        [SAVE, "save"],
      ]) {
        for (const match of data.matchAll(pattern)) found.push({ at: match.index, kind, match });
      }
      found.sort((left, right) => left.at - right.at);
      let consumed = 0;
      replies.length = 0;
      for (const { at, kind, match } of found) {
        if (at < consumed) continue;
        consumed = at + match[0].length;
        if (kind === "csi") csi(match[1], match[2], match[3], match[4]);
        else if (kind === "kitty") kitty(match[1].split(";")[0]);
        else if (kind === "osc") {
          if (match[2].endsWith("?")) replies.push(`\x1b]${match[1]};rgb:1e1e/1e1e/2e2e\x1b\\`);
        } else if (match[1] === "7") saved = [...cursor];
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
