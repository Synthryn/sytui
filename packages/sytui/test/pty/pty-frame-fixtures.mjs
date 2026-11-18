export const FRAME_MODEL_FIXTURES = Object.freeze([
  Object.freeze({
    name: "write overflow",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: `${"A".repeat(52)}B`,
    reason: "write",
  }),
  Object.freeze({
    name: "wide grapheme overflow",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[1;52H界",
    reason: "write",
  }),
  Object.freeze({
    name: "default dimensions are not substituted",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[24;80H",
    reason: "cursor",
  }),
  Object.freeze({
    name: "stale frame dimensions after resize",
    viewport: Object.freeze({ columns: 44, rows: 10 }),
    value: "\u001b[12;1H",
    reason: "cursor",
  }),
]);
export const FRAME_MODEL_VALID_FIXTURES = Object.freeze([
  Object.freeze({
    name: "combining grapheme fits the final cell",
    viewport: Object.freeze({ columns: 52, rows: 14 }),
    value: "\u001b[1;52He\u0301",
    expectedWidth: 1,
  }),
]);

export const CONPTY_EXIT_FIXTURES = Object.freeze([
  Object.freeze({ name: "absent signal", exitCode: 0, expected: true }),
  Object.freeze({ name: "zero signal", exitCode: 0, signal: 0, expected: true }),
  Object.freeze({ name: "nonzero signal", exitCode: 0, signal: 1, expected: false }),
  Object.freeze({ name: "nonzero exit code", exitCode: 1, expected: false }),
  Object.freeze({
    name: "nonzero exit code and zero signal",
    exitCode: 1,
    signal: 0,
    expected: false,
  }),
]);
