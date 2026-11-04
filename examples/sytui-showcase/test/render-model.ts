import { createRoot } from "@sytui/react";
import { testRender } from "@sytui/testing";
import type { ShowcaseModel } from "../src/index.tsx";

type RenderOptions = Omit<
  NonNullable<Parameters<typeof testRender>[1]>,
  "actions" | "actionRegistry"
>;

/** Render the showcase model's React element in a test root that owns its actions. */
export function renderModel(model: ShowcaseModel, options: RenderOptions = {}) {
  const root = createRoot({ actions: model.actions });
  root.render(model.element);
  return testRender(root, { ...options, actionRegistry: root.actionRegistry });
}
