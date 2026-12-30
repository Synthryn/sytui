/** @jsxImportSource @synthryn/sytui */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../../src/testing.ts";
import chrome from "./data/login.json" with { type: "json" };
import { LOGIN_PAGE } from "./data/login-page.tsx";

/** The page's `.dark` variables, as its stylesheet gives them. */
const DARK: Readonly<Record<string, string>> = {
  background: "oklch(0.145 0 0)",
  foreground: "oklch(0.985 0 0)",
  card: "oklch(0.205 0 0)",
  "card-foreground": "oklch(0.985 0 0)",
  primary: "oklch(0.922 0 0)",
  "primary-foreground": "oklch(0.205 0 0)",
  "muted-foreground": "oklch(0.708 0 0)",
  border: "oklch(1 0 0 / 10%)",
  input: "oklch(1 0 0 / 15%)",
  ring: "oklch(0.556 0 0)",
};
const THEME = `@theme { ${Object.entries(DARK)
  .map(([name, value]) => `--color-${name}: ${value};`)
  .join(" ")} }`;

/** How much taller than Chrome's the card may be: every gap and line rounds up to a whole row. */
const HEIGHT_TOLERANCE = 1.3;

describe("the shadcn login page with the web preset, on the cell route", () => {
  let page: RenderResult;

  beforeAll(async () => {
    page = await render(LOGIN_PAGE, {
      columns: 100,
      rows: 40,
      tailwind: { preset: "web", theme: THEME },
      styleEnvironment: { colorDepth: "truecolor", colorScheme: "dark" },
    });
  });
  afterAll(() => page.unmount());

  const boundsOf = (text: string) => {
    const bounds = page.screen.getByText(text, { exact: false }).bounds;
    if (bounds === null) throw new Error(`${text} is not painted:\n${page.frame()}`);
    return bounds;
  };
  const fill = (column: number, row: number) => page.screen.cellAt(column, row).background;
  const lineOf = (row: number) => page.frame().split("\n")[row] ?? "";
  /** The first row at or below `from` that matches, so a missing one fails the measurement. */
  const rowWhere = (matches: (line: string) => boolean, from = 0) =>
    page
      .frame()
      .split("\n")
      .findIndex((line, row) => row >= from && matches(line));

  it("gives the card Chrome's width, about its height and its fills", () => {
    const top = rowWhere((line) => line.includes("╭"));
    const left = lineOf(top).indexOf("╭");
    const width = lineOf(top).indexOf("╮") - left + 1;
    const bottom = rowWhere((line) => line[left] === "╰", top + 1);
    expect(width * chrome.cell.width).toBe(chrome.card.width);
    const height = (bottom - top + 1) * chrome.cell.height;
    expect(height).toBeGreaterThanOrEqual(chrome.card.height);
    expect(height).toBeLessThanOrEqual(chrome.card.height * HEIGHT_TOLERANCE);

    const email = boundsOf("m@example.com");
    const google = boundsOf("Login with Google");
    // The primary button's row is the one that holds only its label.
    const login = rowWhere((line) => /│\s+Login\s+│/u.test(line));
    expect({
      page: fill(0, 0),
      card: fill(left + 2, top + 1),
      input: fill(email.column, email.row),
      primaryButton: fill(email.column, login),
      outlineButton: fill(google.column, google.row),
    }).toEqual(chrome.fills);
  });

  it("centres the last line and keeps the muted text muted", () => {
    const account = boundsOf("Don't have an account?");
    const card = boundsOf("Email");
    const inner = 48 - 2 * (card.column - lineOf(account.row).indexOf("│"));
    const slack = inner - "Don't have an account? Sign up".length;
    expect(Math.abs(account.column - card.column - slack / 2)).toBeLessThanOrEqual(1);
    const muted = page.screen.cellAt(account.column, account.row).foreground;
    expect(muted).not.toBe(page.screen.cellAt(card.column, card.row).foreground);
  });

  it("shows dots for the password", async () => {
    await page.user.press(page.screen.getByText("m@example.com"));
    await page.user.keyboard("me@example.com{Tab}{Tab}hunter2");
    const frame = page.frame();
    expect(frame).toContain("me@example.com");
    expect(frame).toContain("•".repeat(7));
    expect(frame).not.toContain("hunter2");
  });
});
