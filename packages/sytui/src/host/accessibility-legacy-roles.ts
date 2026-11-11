import type { AccessibilitySnapshot } from "../spec/index.ts";

export const ACCESSIBILITY_REVISION_02_ROLES = [
  "application",
  "button",
  "chart",
  "dialog",
  "document",
  "grid",
  "heading",
  "link",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "progressbar",
  "region",
  "status",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "tree",
  "treeitem",
] as const satisfies readonly AccessibilitySnapshot["nodes"][number]["role"][];

/** Accessibility 0.8 added these roles; every other current role predates it. */
export const ACCESSIBILITY_ROLES_ADDED_08: ReadonlySet<string> = new Set([
  "menuitemcheckbox",
  "menuitemradio",
  "alertdialog",
  "navigation",
]);

export const ACCESSIBILITY_REVISION_04_ROLE_SET: ReadonlySet<string> = new Set(
  [
    "application alert button checkbox chart cell columnheader combobox dialog document form grid",
    "heading link listbox list listitem log menu menuitem option progressbar radio region row separator",
    "status switch tab tablist tabpanel textbox toolbar tree treeitem",
  ]
    .join(" ")
    .split(" "),
);
