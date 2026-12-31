/** This package's `engines.node`: `>=a <b` clauses joined by `||`, oldest first. */
export const NODE_RANGE = ">=22.22.1 <23 || >=24.15.0 <25 || >=26.0.0 <27";

/** Major, minor and patch of `version`, in one number that orders as the versions do. */
const order = (version: string): number => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => parseInt(part, 10));
  return major * 1e12 + minor * 1e6 + patch;
};

/** Whether Node `version` can run the app. One newer than the range runs too: the library only warns. */
export function supportsNode(version: string): boolean {
  const at = order(version);
  const clauses = NODE_RANGE.split("||").map((clause) => {
    const [from = "", below = ""] = clause.match(/\d[\d.]*/gu) ?? [];
    return { from: order(from), below: order(below) };
  });
  return (
    clauses.some(({ from, below }) => at >= from && at < below) ||
    at >= (clauses.at(-1)?.below ?? 0)
  );
}
