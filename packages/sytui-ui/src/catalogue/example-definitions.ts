import { DialogController, TextInputController } from "@sytui/controllers";
import { Text, Button, Input } from "../controls.ts";
import { Panel } from "../layout.ts";
import { Composer } from "../composer.ts";
import { AppShell } from "./shell.ts";
import { deferredComponent, definition, example } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";

const sampleText = Text({ text: "Example" });
const layoutStates = ["default", "focused", "narrow"];
const interactiveStates = ["default", "focused", "disabled"];
const composerProps = ["value", "status", "loading", "partStyles"];
const dialogImplementation = deferredComponent("Dialog");

export const APP_SHELL_DEFINITION: CatalogueDefinition = definition(
  AppShell,
  "AppShell",
  "layout",
  "AppShell component.",
  ["columns", "rows", "navbar", "sidebar", "children"],
  layoutStates,
  [
    example(
      AppShell,
      "AppShell",
      `<AppShell className="bg-canvas" columns={80} label="build dashboard" rows={24}>
  Build dashboard
</AppShell>`,
      {
        children: "Build dashboard",
        className: "bg-canvas",
        columns: 80,
        label: "build dashboard",
        rows: 24,
      },
      {
        children: sampleText,
        className: "bg-canvas",
        columns: 80,
        label: "build dashboard",
        rows: 24,
      },
    ),
  ],
);

export const PANEL_DEFINITION: CatalogueDefinition = definition(
  Panel,
  "Panel",
  "layout",
  "Panel component.",
  ["children", "label"],
  layoutStates,
  [
    example(
      Panel,
      "Panel",
      `<Panel className="col gap-1 p-1 bg-surface border-border" label="build overview">
  Build overview
</Panel>`,
      {
        children: "Build overview",
        className: "col gap-1 p-1 bg-surface border-border",
        label: "build overview",
      },
      {
        children: sampleText,
        className: "col gap-1 p-1 bg-surface border-border",
        label: "build overview",
      },
    ),
  ],
);

export const BUTTON_DEFINITION: CatalogueDefinition = definition(
  Button,
  "Button",
  "forms",
  "Button component.",
  ["children", "label", "disabled", "partStyles"],
  interactiveStates,
  [
    example(
      Button,
      "Button",
      `<Button
  className="focus:underline"
  commandId="build.run"
  label="run build"
  partStyles={{ content: { className: "bold" } }}
>
  Run build
</Button>`,
      {
        children: "Run build",
        className: "focus:underline",
        commandId: "build.run",
        label: "run build",
        partStyles: { content: { className: "bold" } },
      },
      {
        children: sampleText,
        className: "focus:underline",
        commandId: "build.run",
        label: "run build",
        partStyles: { content: { className: "bold" } },
      },
    ),
  ],
);

export const INPUT_DEFINITION: CatalogueDefinition = definition(
  Input,
  "Input",
  "forms",
  "Input component.",
  [
    "value",
    "placeholder",
    "multiline",
    "cursor",
    "selectionStart",
    "selectionEnd",
    "selection",
    "label",
    "disabled",
    "readOnly",
    "error",
    "invalid",
    "controller",
    "partStyles",
  ],
  interactiveStates,
  [
    example(
      Input,
      "Input",
      `import { TextInputController } from "sytui/ui";

const controller = new TextInputController({ value: "release" });

const inputExample = [
  <Input
    className="bg-surface border-border"
    controller={controller}
    label="search query"
    partStyles={{ input: { className: "focus:underline" } }}
    placeholder="Search builds"
    value="release"
  />,
];`,
      {
        className: "bg-surface border-border",
        controller: "TextInputController",
        label: "search query",
        partStyles: { input: { className: "focus:underline" } },
        placeholder: "Search builds",
        value: "release",
      },
      {
        className: "bg-surface border-border",
        controller: new TextInputController({ value: "release" }),
        label: "search query",
        partStyles: { input: { className: "focus:underline" } },
        placeholder: "Search builds",
      },
    ),
  ],
);

export const COMPOSER_DEFINITION: CatalogueDefinition = definition(
  Composer,
  "Composer",
  "forms",
  "Composer component.",
  composerProps,
  interactiveStates,
  [
    example(
      Composer,
      "Composer",
      `import { TextInputController } from "sytui/ui";

const controller = new TextInputController({ value: "Review the latest build" });

const composerExample = [
  <Composer
    className="bg-surface border-border"
    controller={controller}
    label="assistant message"
    partStyles={{ editor: { className: "focus:underline" } }}
    placeholder="Ask about this build"
    submitCommandId="message.send"
    value="Review the latest build"
  />,
];`,
      {
        className: "bg-surface border-border",
        controller: "TextInputController",
        label: "assistant message",
        partStyles: { editor: { className: "focus:underline" } },
        placeholder: "Ask about this build",
        submitCommandId: "message.send",
        value: "Review the latest build",
      },
      {
        className: "bg-surface border-border",
        columns: 80,
        controller: new TextInputController({ value: "Review the latest build" }),
        label: "assistant message",
        partStyles: { editor: { className: "focus:underline" } },
        placeholder: "Ask about this build",
        submitCommandId: "message.send",
      },
    ),
  ],
);

export const DIALOG_DEFINITION: CatalogueDefinition = definition(
  dialogImplementation,
  "Dialog",
  "overlays",
  "Dialog component.",
  [
    "children",
    "open",
    "modal",
    "dismissible",
    "closeOnEscape",
    "closeOnOutsideClick",
    "title",
    "descriptionContent",
    "close",
    "partStyles",
  ],
  interactiveStates,
  [
    example(
      dialogImplementation,
      "Dialog",
      `import { DialogController } from "sytui/ui";

const controller = new DialogController({ open: true });

const dialogExample = [
  <Dialog
    className="bg-surface border-border"
    closeCommandId="dialog.close"
    controller={controller}
    description="Review the latest build before publishing."
    label="build details"
    partStyles={{ content: { className: "p-1" } }}
    title="Build details"
  />,
];`,
      {
        className: "bg-surface border-border",
        closeCommandId: "dialog.close",
        controller: "DialogController",
        description: "Review the latest build before publishing.",
        label: "build details",
        partStyles: { content: { className: "p-1" } },
        title: "Build details",
      },
      {
        className: "bg-surface border-border",
        closeCommandId: "dialog.close",
        controller: new DialogController({ open: true }),
        description: "Review the latest build before publishing.",
        label: "build details",
        open: true,
        partStyles: { content: { className: "p-1" } },
        title: "Build details",
      },
    ),
  ],
);
