import {
  PAIRED_OPENTUI_SCENARIO_REVISION,
  type PairedScenario,
  type PairedScenarioId,
} from "./types.ts";

export { PAIRED_OPENTUI_SCENARIO_REVISION };

const COMMON_SCENARIOS: readonly PairedScenario[] = Object.freeze([
  Object.freeze({
    description: "Lay out a small dashboard stack with text regions.",
    expected: Object.freeze({
      input: Object.freeze([]),
      layout: Object.freeze([
        Object.freeze({ id: "root", label: "dashboard", role: "root" as const }),
        Object.freeze({ id: "header", label: "header", role: "region" as const }),
        Object.freeze({ id: "content", label: "content", role: "region" as const }),
        Object.freeze({ id: "footer", label: "footer", role: "region" as const }),
      ]),
      minimumNonEmptyRenderLines: 2,
      renderIncludes: Object.freeze(["Dashboard", "Ready"]),
      text: Object.freeze([
        Object.freeze({ id: "title", value: "Dashboard" }),
        Object.freeze({ id: "status", value: "Ready" }),
      ]),
    }),
    fixture: Object.freeze({
      children: Object.freeze([
        Object.freeze({ height: 2, id: "header", label: "header" }),
        Object.freeze({ height: 7, id: "content", label: "content" }),
        Object.freeze({ height: 3, id: "footer", label: "footer" }),
      ]),
      kind: "column-stack",
      title: "Dashboard",
    }),
    id: "stack-layout" as const,
    steps: Object.freeze([{ kind: "render" as const }]),
    viewport: Object.freeze({ columns: 40, rows: 12 }),
  }),
  Object.freeze({
    description: "Render one long paragraph and wrap it in a narrow viewport.",
    expected: Object.freeze({
      input: Object.freeze([]),
      layout: Object.freeze([
        Object.freeze({ id: "root", label: "text sample", role: "root" as const }),
        Object.freeze({ id: "paragraph", label: "paragraph", role: "paragraph" as const }),
      ]),
      minimumNonEmptyRenderLines: 3,
      renderIncludes: Object.freeze(["Common text", "wraps", "viewport"]),
      text: Object.freeze([
        Object.freeze({
          id: "body",
          value: "Common text wraps at the viewport edge without losing content.",
        }),
      ]),
    }),
    fixture: Object.freeze({
      kind: "wrapped-text",
      text: "Common text wraps at the viewport edge without losing content.",
    }),
    id: "wrapped-text" as const,
    steps: Object.freeze([{ kind: "render" as const }]),
    viewport: Object.freeze({ columns: 24, rows: 8 }),
  }),
  Object.freeze({
    description: "Move focus through two controls and activate each with the keyboard.",
    expected: Object.freeze({
      input: Object.freeze([
        Object.freeze({ accepted: true, focusId: "first", key: "Tab" as const, targetId: "first" }),
        Object.freeze({
          accepted: true,
          focusId: "first",
          key: "Enter" as const,
          targetId: "first",
        }),
        Object.freeze({
          accepted: true,
          focusId: "second",
          key: "Tab" as const,
          targetId: "second",
        }),
        Object.freeze({
          accepted: true,
          focusId: "second",
          key: "Enter" as const,
          targetId: "second",
        }),
      ]),
      layout: Object.freeze([
        Object.freeze({ id: "root", label: "controls", role: "root" as const }),
        Object.freeze({ id: "first", label: "First", role: "button" as const }),
        Object.freeze({ id: "second", label: "Second", role: "button" as const }),
      ]),
      minimumNonEmptyRenderLines: 2,
      renderIncludes: Object.freeze(["First", "Second"]),
      text: Object.freeze([
        Object.freeze({ id: "first-label", value: "First" }),
        Object.freeze({ id: "second-label", value: "Second" }),
      ]),
    }),
    fixture: Object.freeze({
      controls: Object.freeze([
        Object.freeze({ id: "first", label: "First" }),
        Object.freeze({ id: "second", label: "Second" }),
      ]),
      kind: "focusable-controls",
    }),
    id: "focus-input" as const,
    steps: Object.freeze([
      Object.freeze({ key: "Tab" as const, kind: "key" as const }),
      Object.freeze({ key: "Enter" as const, kind: "key" as const }),
      Object.freeze({ key: "Tab" as const, kind: "key" as const }),
      Object.freeze({ key: "Enter" as const, kind: "key" as const }),
    ]),
    viewport: Object.freeze({ columns: 32, rows: 8 }),
  }),
]);

export const PAIRED_COMMON_SCENARIOS = COMMON_SCENARIOS;

export function scenarioById(id: PairedScenarioId): PairedScenario {
  const scenario = COMMON_SCENARIOS.find((candidate) => candidate.id === id);
  if (scenario === undefined) throw new Error(`unknown paired scenario ${id}`);
  return scenario;
}

export function selectPairedScenarios(ids: readonly PairedScenarioId[]): readonly PairedScenario[] {
  if (ids.length === 0) return COMMON_SCENARIOS;
  const selected = ids.map((id) => scenarioById(id));
  if (new Set(selected.map((scenario) => scenario.id)).size !== selected.length) {
    throw new Error("paired scenario IDs must be unique");
  }
  return Object.freeze(selected);
}
