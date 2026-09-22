export {
  DEFAULT_DIFF_MAX_LINES,
  MAX_DIFF_LINES,
  MAX_DIFF_MATERIALIZED,
  MAX_DIFF_SOURCE_LENGTH,
  MAX_DIFF_LABEL_LENGTH,
  MAX_DIFF_SEMANTIC_PREVIEW_LENGTH,
  boundedText,
} from "./diff-validation.ts";
export { MAX_DIFF_INTRA_LINE_GRAPHEMES, MAX_DIFF_INTRA_LINE_WORK } from "./diff-intraline.ts";
export { MAX_DIFF_LINE_LENGTH, MAX_DIFF_SPANS_PER_LINE } from "./diff-spans.ts";
export { Diff } from "./diff-rendering.ts";
export type {
  DiffLineKind,
  DiffSpanKind,
  DiffSpan,
  DiffLine,
  DiffLineInput,
  DiffSource,
  DiffProps,
  NormalizedDiffLine,
} from "./diff-model.ts";
