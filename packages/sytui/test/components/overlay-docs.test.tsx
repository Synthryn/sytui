import { afterEach, describe, expect, it } from "vitest";
import dialogDoc from "../../src/components/dialog/dialog.doc.tsx";
import modalDoc from "../../src/components/modal/modal.doc.tsx";
import modalOverlayDoc from "../../src/components/modal/modal-overlay.doc.tsx";
import dialogTriggerDoc from "../../src/components/popover/dialog-trigger.doc.tsx";
import sheetDoc from "../../src/components/sheet/sheet.doc.tsx";
import toastDoc from "../../src/components/toast/toast.doc.tsx";
import toastRegionDoc from "../../src/components/toast/toast-region.doc.tsx";
import tooltipDoc from "../../src/components/tooltip/tooltip.doc.tsx";
import tooltipTriggerDoc from "../../src/components/tooltip/tooltip-trigger.doc.tsx";
import type { ComponentDoc } from "../../src/components/shared/doc.ts";
import { checkDoc, DOC_TIMEOUT } from "./check-doc.ts";
import { unmountAll } from "./support.ts";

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
      const file = new URL(`../../src/components/${path}`, import.meta.url).pathname;
      await checkDoc(doc, file);
      expect(doc.name).not.toBe("");
    },
    DOC_TIMEOUT,
  );
});
