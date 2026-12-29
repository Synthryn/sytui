import assert from "node:assert/strict";
import test from "node:test";
import { render } from "@synthryn/sytui/testing";
import { type Settings, SettingsForm } from "./app.js";

void test("settings form hands over what was entered", async () => {
  const saved: Settings[] = [];
  const app = await render(<SettingsForm onSave={(settings) => void saved.push(settings)} />, {
    columns: 60,
    rows: 20,
    strictUtilities: true,
  });
  try {
    await app.user.type("Ada");
    await app.user.press(app.getByRole("checkbox", { name: "Send notifications" }));
    await app.user.press(app.getByRole("button", { name: "Save" }));
    await app.screen.findByText("Saved for Ada");
    assert.deepEqual(saved, [{ name: "Ada", notify: false }]);
  } finally {
    await app.unmount();
  }
});
