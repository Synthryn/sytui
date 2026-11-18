/** Pure statistics, burst measurement and budget parsing for the PTY latency harness. */

/** Nearest-rank-by-interpolated-index percentile over an ascending array. */
export function percentile(sorted, fraction) {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.round(fraction * (sorted.length - 1)))];
}

/** `{n, p50, p95, max}` of the numbers, or `null` when there are none. */
export function summarize(values) {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  return {
    n: sorted.length,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1],
  };
}

/**
 * Per-send latency. `chunks` are `{ms, bytes}` in arrival order; `sends` are the
 * send times in ms. A send owns the chunks up to the next send. First-byte is the
 * first owned chunk; burst end is the last chunk before a gap of `gapMs` or more.
 */
export function measureBursts(chunks, sends, gapMs = 50) {
  return sends.map((sentMs, index) => {
    const until = index + 1 < sends.length ? sends[index + 1] : Infinity;
    const owned = chunks.filter((chunk) => chunk.ms >= sentMs && chunk.ms < until);
    if (owned.length === 0) return { firstMs: null, burstEndMs: null, bytes: 0 };
    let last = owned[0];
    let bytes = owned[0].bytes;
    for (const chunk of owned.slice(1)) {
      if (chunk.ms - last.ms >= gapMs) break;
      last = chunk;
      bytes += chunk.bytes;
    }
    return { firstMs: owned[0].ms - sentMs, burstEndMs: last.ms - sentMs, bytes };
  });
}

/**
 * Frame time of each key- or pointer-triggered `sytui.profile.frame` record in a `SYTUI_PROFILE` JSONL
 * file: `total_ms` is state change (input, React render and commit, JS lowering) to the applied
 * native commit (apply, style, layout, composition, damage, output). Frames whose native commit
 * never reported (`total_ms: null`) and malformed lines are skipped.
 */
export function inputFrameTotals(jsonl) {
  const totals = [];
  for (const line of jsonl.split("\n")) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      record?.event === "sytui.profile.frame" &&
      (record.trigger === "key" || record.trigger === "pointer") &&
      typeof record.total_ms === "number"
    )
      totals.push(record.total_ms);
  }
  return totals;
}

const METRICS = new Set(["firstByte", "burstEnd", "frame", "frameInterval"]);
const LIMITS = new Set(["p50", "p95", "max"]);

/**
 * `p50=33,p95=50` limits first-byte latency; `burstEnd.p95=80` or `frame.p95=16` limits
 * another metric. Returns `[{metric, limit, max}]` and throws on anything else.
 */
export function parseBudget(text) {
  return text.split(",").map((entry) => {
    const match = /^(?:([A-Za-z]+)\.)?([a-z0-9]+)=(\d+(?:\.\d+)?)$/u.exec(entry.trim());
    if (match === null) throw new Error(`malformed budget entry: ${entry}`);
    const metric = match[1] ?? "firstByte";
    if (!METRICS.has(metric)) throw new Error(`unknown budget metric: ${metric}`);
    if (!LIMITS.has(match[2])) throw new Error(`unknown budget limit: ${match[2]}`);
    return { metric, limit: match[2], max: Number(match[3]) };
  });
}

/** Human-readable violations; an unmeasured metric (no responses) violates every limit on it. */
export function checkBudget(report, budget) {
  const violations = [];
  for (const { metric, limit, max } of budget) {
    const value = report[metric]?.[limit];
    if (value === undefined || value === null) violations.push(`${metric}.${limit}: no samples`);
    else if (value > max) violations.push(`${metric}.${limit}: ${value} ms > ${max} ms`);
  }
  return violations;
}
