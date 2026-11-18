import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import dialogDoc from "../../../../showcase/src/docs/dialog/dialog.doc.tsx";
import modalDoc from "../../../../showcase/src/docs/modal/modal.doc.tsx";
import modalOverlayDoc from "../../../../showcase/src/docs/modal/modal-overlay.doc.tsx";
import dialogTriggerDoc from "../../../../showcase/src/docs/popover/dialog-trigger.doc.tsx";
import sheetDoc from "../../../../showcase/src/docs/sheet/sheet.doc.tsx";
import toastDoc from "../../../../showcase/src/docs/toast/toast.doc.tsx";
import toastRegionDoc from "../../../../showcase/src/docs/toast/toast-region.doc.tsx";
import tooltipDoc from "../../../../showcase/src/docs/tooltip/tooltip.doc.tsx";
import tooltipTriggerDoc from "../../../../showcase/src/docs/tooltip/tooltip-trigger.doc.tsx";
import type { ComponentDoc } from "../../../../showcase/src/docs/shared/doc.ts";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const CASES: readonly (readonly [ComponentDoc, string])[] = [
  [dialogDoc, "dialog/dialog.doc.tsx"],
  [modalDoc, "modal/modal.doc.tsx"],
  [modalOverlayDoc, "modal/modal-overlay.doc.tsx"],
  [dialogTriggerDoc, "popover/dialog-trigger.doc.tsx"],
  [sheetDoc, "sheet/sheet.doc.tsx"],
  [toastDoc, "toast/toast.doc.tsx"],
  [toastRegionDoc, "toast/toast-region.doc.tsx"],
  [tooltipDoc, "tooltip/tooltip.doc.tsx"],
  [tooltipTriggerDoc, "tooltip/tooltip-trigger.doc.tsx"],
];

describe("overlay doc modules", () => {
  afterEach(unmountAll);
  it.each(CASES)(
    "%s matches its files",
    async (doc, path) => {
      const file = new URL(`../../../../showcase/src/docs/${path}`, import.meta.url).pathname;
      await checkDoc(doc, file);
      expect(doc.name).not.toBe("");
    },
    DOC_TIMEOUT,
  );
});

describe("dialog footer", () => {
  afterEach(unmountAll);
  it("closes with a one-row button that does not stretch", async () => {
    const view = await mount(h(dialogDoc.Demo), { columns: 60, rows: 16 });
    await view.user.press(view.getByText("Discard"));
    const button = view.getByRole("button", { name: "Keep editing" });
    expect(button).toBeDefined();
    expect(boxOf("button").height).toBeLessThanOrEqual(3);
  });
});
