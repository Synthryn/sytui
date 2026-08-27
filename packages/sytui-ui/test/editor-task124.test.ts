import { describe, expect, it } from "vitest";

import { inputControllerMetadataFor } from "@sytui/jsx";
import { TextInputController } from "@sytui/controllers";
import { Editor } from "../src/index.ts";
import { projectUi } from "./helpers.ts";

describe("TASK-124 editor view contract", () => {
  it("retains a headless controller and exposes bounded error feedback", () => {
    const controller = new TextInputController({
      value: "draft",
      viewport: { width: 20, height: 2 },
    });
    const error = "x".repeat(8_192);
    const editor = Editor({
      columns: 20,
      controller,
      label: "Release notes",
      error,
      semantics: { description: "compose notes", role: "region" },
    });

    expect(inputControllerMetadataFor(editor)).toMatchObject({ controller, multiline: true });
    expect(editor.props).toMatchObject({
      style: {
        layout: { width: { kind: "cells", value: 20 } },
        interaction: { disabled: false, focusable: true },
      },
      semantics: { live: "assertive" },
    });
    const inputNode = projectUi(editor).nodes.find((node) => node.props.kind === "input");
    expect(inputNode?.semantics?.description).toContain("compose notes; error: ");
    expect(inputNode?.semantics?.description).toMatch(/^.{0,4199}$/u);
  });

  it("disables editing while loading and keeps lifecycle feedback actionable", () => {
    const editor = Editor({
      value: "draft",
      loading: true,
      statusMessage: "saving draft",
      bindings: [{ commandId: "editor.save", keyboardRoutes: [{ keys: ["Control+S"] }] }],
    });

    expect(editor.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: true } },
      semantics: { live: "polite" },
      bindings: [{ commandId: "editor.save", disabled: true }],
    });
    const inputNode = projectUi(editor).nodes.find((node) => node.props.kind === "input");
    expect(inputNode?.semantics?.description).toContain("saving draft");
  });
});
