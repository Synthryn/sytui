// What the cards scenario must show when its surfaces stay on cells: the title and each card's
// hand-written text, inside a viewport of the right size.
const CARD_TEXT = [
  "SyTUI qualification",
  "Sessions",
  "Models",
  "Usage",
  "12 active, 3 queued",
  "claude-opus",
  "41% of budget",
];

/** The card texts missing from `rows` (rendered cells), plus any row-count mismatch. */
export function cardsCellProblems(rows, viewport) {
  const problems = CARD_TEXT.filter((text) => !rows.some((row) => row.includes(text))).map(
    (text) => `missing "${text}"`,
  );
  if (rows.length !== viewport.rows) problems.push(`${String(rows.length)} rows`);
  return problems;
}
