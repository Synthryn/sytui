import type { TableRow } from "@sytui/react";
import type { TableColumn } from "sytui/ui";

/** Synthetic fixtures: the showcase has no provider, network or credentials. */
export const JOB_COLUMNS: readonly TableColumn[] = Object.freeze([
  Object.freeze({ id: "name", label: "job", width: 14 }),
  Object.freeze({ id: "state", label: "state", width: 12 }),
  Object.freeze({ id: "age", label: "age", width: 8, align: "right" as const }),
]);

export const JOB_ROWS: readonly TableRow[] = Object.freeze([
  Object.freeze({ id: "compile", cells: ["compile", "ready", "12s"], commandId: "jobs.select" }),
  Object.freeze({ id: "tests", cells: ["tests", "running", "8s"], commandId: "jobs.select" }),
  Object.freeze({ id: "lint", cells: ["lint", "ready", "4s"], commandId: "jobs.select" }),
  Object.freeze({ id: "release", cells: ["release", "queued", "--"], commandId: "jobs.select" }),
]);

export const TAB_ITEMS = Object.freeze([
  Object.freeze({ id: "overview", label: "Overview", commandId: "tabs.select" }),
  Object.freeze({ id: "activity", label: "Activity", commandId: "tabs.select" }),
  Object.freeze({ id: "tokens", label: "Tokens", commandId: "tabs.select" }),
]);

export const TAB_PANELS: Readonly<Record<string, string>> = Object.freeze({
  overview: "Three jobs are green and one is queued.",
  activity: "Last deploy finished 12 minutes ago.",
  tokens: "Colors, radii and spacing come from the theme.",
});

export const PALETTE_ITEMS = Object.freeze([
  Object.freeze({ id: "palette.toast", label: "show toast", commandId: "palette.execute" }),
  Object.freeze({ id: "palette.dialog", label: "open dialog", commandId: "palette.execute" }),
  Object.freeze({
    id: "palette.progress",
    label: "advance progress",
    commandId: "palette.execute",
  }),
]);

export const SESSIONS = Object.freeze([
  Object.freeze({ id: "review", label: "Review changes" }),
  Object.freeze({ id: "flaky", label: "Fix test failure" }),
  Object.freeze({ id: "docs", label: "Update docs" }),
  Object.freeze({ id: "profiles", label: "Profile switching" }),
  Object.freeze({ id: "importer", label: "Refactor importer" }),
  Object.freeze({ id: "errors", label: "Improve error handling" }),
]);

export const SNIPPET_CODE = [
  "function switchProfile(next: Profile) {",
  "  const draft = getCurrentDraft();",
  "  drafts.set(activeProfile.id, draft);",
  "  restoreDraft(next.id);",
  "  setActiveProfile(next);",
  "}",
].join("\n");

export const DIFF_BEFORE = [
  "function switchProfile(next: Profile) {",
  "  const draft = getCurrentDraft();",
  "  clearDraft();",
  "  setActiveProfile(next);",
  "}",
  "",
].join("\n");

export const DIFF_AFTER = [
  "function switchProfile(next: Profile) {",
  "  const draft = getCurrentDraft();",
  "  drafts.set(activeProfile.id, draft);",
  "  restoreDraft(next.id);",
  "  setActiveProfile(next);",
  "}",
  "",
].join("\n");

export const FONT_SIZE_RANGE = Object.freeze({ min: 10, max: 24 });
export const SWATCHES = Object.freeze(["orange", "violet", "emerald", "sky"] as const);
export const THEME_CARDS = Object.freeze(["midnight", "paper", "mono"] as const);
export const DENSITIES = Object.freeze(["compact", "comfortable", "spacious"] as const);
export const TONES = Object.freeze(["primary", "success", "danger"] as const);
export const NAV_ITEMS = Object.freeze([
  {
    id: "inbox",
    commandId: "showcase.navlist.inbox",
    label: "Inbox",
    icon: "folder",
    iconFallback: "#",
    count: 12,
  },
  {
    id: "sessions",
    commandId: "showcase.navlist.sessions",
    label: "Sessions",
    icon: "play",
    iconFallback: ">",
    count: 3,
  },
  {
    id: "files",
    commandId: "showcase.navlist.files",
    label: "Files",
    icon: "file",
    iconFallback: "f",
  },
  {
    id: "settings",
    commandId: "showcase.navlist.settings",
    label: "Settings",
    icon: "settings",
    iconFallback: "*",
  },
] as const);
export const NAV_IDS = Object.freeze(NAV_ITEMS.map((item) => item.id));
export const STEPS = Object.freeze([
  { id: "profile", label: "Profile" },
  { id: "model", label: "Model" },
  { id: "review", label: "Review" },
] as const);
