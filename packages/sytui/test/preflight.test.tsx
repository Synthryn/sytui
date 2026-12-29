/** @jsxImportSource @synthryn/sytui */
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";
import type { VirtualCell } from "../src/testing-virtual-screen.ts";

const mounted: RenderResult[] = [];

/** The login block of a common component kit, as its users write it. */
const LOGIN = (
  <div className="flex w-full flex-col items-center p-2">
    <div className="flex w-48 flex-col rounded-lg border p-2">
      <h2 className="font-semibold">Login</h2>
      <p className="text-muted-foreground">Enter your email</p>
      <form className="flex flex-col gap-4">
        <label>Email</label>
        <input className="border" placeholder="m@example.com" />
        <a href="#">Forgot?</a>
        <button type="submit" className="bg-primary text-primary-foreground">
          Sign in
        </button>
        <ul>
          <li>Terms</li>
        </ul>
        <kbd>esc</kbd>
      </form>
    </div>
    <div className="border border-destructive">own</div>
    <div className="bg-background">page</div>
    <div className="text-foreground">ink</div>
    <div className="border-border border">token</div>
  </div>
);

async function screen(preflight: boolean) {
  const result = await render(LOGIN, {
    columns: 60,
    rows: 40,
    styleEnvironment: { colorDepth: "truecolor" },
    tailwind: { preflight },
  });
  mounted.push(result);
  const at = (text: string): { row: number; column: number; cell: VirtualCell } => {
    // A handle's own column is the middle of the text; its bounds start where the text does.
    const { bounds } = result.screen.getByText(text, { exact: false });
    if (bounds === null) {
      throw new Error(`${text} is not painted:\n${result.frame()}`);
    }
    const { row, column } = bounds;
    return { row, column, cell: result.screen.cellAt(column, row) };
  };
  /** The colour of the left border glyph of the box holding `text`. */
  const borderOf = (text: string): VirtualCell["foreground"] => {
    const { row, column } = at(text);
    for (let left = column - 1; left >= 0; left -= 1) {
      const cell = result.screen.cellAt(left, row);
      if (cell.text === "│") return cell.foreground;
    }
    throw new Error(`no border before ${text}:\n${result.frame()}`);
  };
  return { at, borderOf };
}

describe("preflight", () => {
  afterEach(async () => {
    await Promise.all(mounted.splice(0).map((result) => result.unmount()));
  });

  it("leaves plain tags without a default look, as under Tailwind's reset", async () => {
    const reset = await screen(true);
    expect(reset.at("Forgot?").cell.underline).toBe(false);
    // The list item is not indented and the key has no box.
    expect(reset.at("Terms").column).toBe(reset.at("Forgot?").column);
    expect(reset.at("esc").column).toBe(reset.at("Forgot?").column);
    const plain = await screen(false);
    expect(plain.at("Forgot?").cell.underline).toBe(true);
    expect(plain.at("Terms").column).toBeGreaterThan(plain.at("Forgot?").column);
    expect(plain.at("esc").column).toBeGreaterThan(plain.at("Forgot?").column);
  });

  it("colours borders and the page from the theme, under the author's own classes", async () => {
    const reset = await screen(true);
    const token = reset.borderOf("token");
    // A bare `border` takes the border token, as `border-border` does.
    expect(reset.borderOf("Login")).toBe(token);
    expect(reset.borderOf("own")).not.toBe(token);
    // Cells outside every box, and their text, take the page colours.
    const page = reset.at("page").cell;
    expect(reset.at("Sign in").cell.background).not.toBe(page.background);
    expect(reset.at("Email").cell.background).toBe(page.background);
    expect(reset.at("Email").cell.foreground).toBe(reset.at("ink").cell.foreground);
    expect(page.background).not.toBeNull();
    const plain = await screen(false);
    expect(plain.borderOf("Login")).not.toBe(plain.borderOf("token"));
  });
});
