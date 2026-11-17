// Reads what a real terminal answered to SyTUI's startup probes out of a raw `script -k`
// transcript (app output and terminal replies interleaved on one byte stream).
//
// A Kitty graphics command from the app carries an `a=` action key; a terminal reply is
// `ESC _ G i=<id>[,p=<placement>] ; <OK|ERROR> ESC \` with no action. The static-composition
// proof in sytui-terminal sends placement commands (`a=p`) that expect a reply; a terminal
// that stays silent leaves composition unproven, so the cell route stays authoritative.

const ESC = "\u001b";
const APC = new RegExp(`${ESC}_G([^;${ESC}]*)(?:;([^${ESC}]*))?${ESC}\\\\`, "gu");

function parseKeys(control) {
  const keys = {};
  for (const pair of control.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) {
      keys[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }
  return keys;
}

const describe = (query) =>
  `a=${query.action} i=${query.image}${query.placement ? ` p=${query.placement}` : ""}`;

/**
 * @param {Uint8Array} bytes
 * @returns {{
 *   queries: { image: string, placement: string | undefined, action: string, reply: string | null }[],
 *   unmatchedReplies: string[],
 *   geometryReplies: { windowPixels: boolean, cellPixels: boolean },
 *   summary: string,
 * }}
 */
export function summarizeProbeReplies(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  const commands = [];
  const replies = [];
  for (const match of text.matchAll(APC)) {
    const keys = parseKeys(match[1]);
    if (keys.a === undefined) {
      replies.push({ keys, message: match[2] ?? "", offset: match.index });
    } else {
      commands.push({ keys, offset: match.index });
    }
  }
  // Commands the app expects an answer to: queries and placements not silenced with q=2.
  const expecting = commands.filter(
    ({ keys }) => keys.q !== "2" && (keys.a === "q" || keys.a === "p"),
  );
  const used = new Set();
  const queries = expecting.map(({ keys, offset }) => {
    const index = replies.findIndex(
      (reply, at) =>
        !used.has(at) &&
        reply.offset > offset &&
        reply.keys.i === keys.i &&
        (keys.a === "q" || reply.keys.p === keys.p),
    );
    if (index >= 0) {
      used.add(index);
    }
    return {
      image: keys.i,
      placement: keys.p,
      action: keys.a,
      reply: index >= 0 ? replies[index].message : null,
    };
  });
  const unmatchedReplies = replies
    .filter((_, at) => !used.has(at))
    .map(
      (reply) => `i=${reply.keys.i}${reply.keys.p ? `,p=${reply.keys.p}` : ""};${reply.message}`,
    );
  const answered = queries.filter((query) => query.reply !== null).length;
  const silent = queries.filter((query) => query.reply === null);
  return {
    queries,
    unmatchedReplies,
    geometryReplies: {
      windowPixels: new RegExp(`${ESC}\\[4;\\d+;\\d+t`, "u").test(text),
      cellPixels: new RegExp(`${ESC}\\[6;\\d+;\\d+t`, "u").test(text),
    },
    summary: `${answered}/${queries.length} Kitty probe commands answered${
      silent.length > 0 ? `; silent: ${silent.map(describe).join(", ")}` : ""
    }`,
  };
}
