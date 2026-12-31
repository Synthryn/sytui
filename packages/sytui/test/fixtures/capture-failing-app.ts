// An app that fails while it draws: `testing-pixels.test.ts` expects `capture` to say why.
import { createElement as h, type ReactElement } from "react";
import { ThemeProvider } from "../../src/theme-provider/index.ts";

export const App = (): ReactElement =>
  h(ThemeProvider, { theme: { primary: "#ff0000" } }, "themed");
