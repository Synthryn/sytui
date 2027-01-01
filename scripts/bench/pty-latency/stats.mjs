function percentile(sorted, fraction) {
  return sorted[Math.round(fraction * (sorted.length - 1))];
}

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
 * A send owns the chunks up to the next send. Its burst ends at the last chunk before a gap of
 * `gapMs` or more.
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
 * Totals of the frames that answer a key or a pointer report. One without a total was replaced by a
 * newer frame before it reached the terminal; the next one that did reach it is the answer.
 */
export function inputFrameTotals(jsonl) {
  const totals = [];
  let awaited = false;
  for (const line of jsonl.split("\n")) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.event !== "sytui.profile.frame") continue;
    awaited ||= record.trigger === "key" || record.trigger === "pointer";
    if (!awaited || typeof record.total_ms !== "number") continue;
    totals.push(record.total_ms);
    awaited = false;
  }
  return totals;
}

const METRICS = new Set(["firstByte", "burstEnd", "frame", "frameInterval", "keyToScreen"]);
const LIMITS = new Set(["p50", "p95", "max"]);

// A bare `p50=33` limits first-byte latency; `frame.p95=16` names another metric.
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

// An unmeasured metric violates every limit on it.
export function checkBudget(report, budget) {
  const violations = [];
  for (const { metric, limit, max } of budget) {
    const value = report[metric]?.[limit];
    if (value === undefined || value === null) violations.push(`${metric}.${limit}: no samples`);
    else if (value > max) violations.push(`${metric}.${limit}: ${value} ms > ${max} ms`);
  }
  return violations;
}
