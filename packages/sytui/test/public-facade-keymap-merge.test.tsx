import { describe, expect, it } from "vitest";

import { createApp, staticSource, type SytuiKeymapCommandSpec } from "../src/index.ts";
import {
  appOptions,
  responsiveSessionAction,
  TestInput,
  TestOutput,
} from "./public-facade-fixtures.tsx";

const restrictedKeymapCases: readonly (readonly [string, Partial<SytuiKeymapCommandSpec>])[] = [
  ["focus scope", { focusScopeId: "editor" }],
  [
    "argument schema",
    { argumentSchema: { fields: [{ name: "workspace", kind: "string", required: true }] } },
  ],
  ["context predicate", { contextPredicate: () => true }],
  ["disabled command", { disabled: true }],
];

describe("public facade keymap and scene command merging", () => {
  it.each(restrictedKeymapCases)(
    "fails closed for a same-ID scene command with a restricted keymap %s",
    async (_label, restrictions) => {
      const app = createApp({
        ...appOptions(new TestInput(), new TestOutput()),
        keymap: [
          {
            id: "session.new",
            title: "new session",
            source: "application",
            keys: "ctrl+n",
            ...restrictions,
          },
        ],
        source: staticSource(responsiveSessionAction()),
      });

      await expect(app.start()).rejects.toMatchObject({
        code: "SYTUI_APP_ARTIFACT_FAILURE",
      });
    },
  );
});
