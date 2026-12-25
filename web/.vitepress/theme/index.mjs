import "@fontsource/kode-mono/400.css";
import "@fontsource/kode-mono/500.css";
import "@fontsource/kode-mono/600.css";
import "@fontsource/kode-mono/700.css";
import DefaultTheme from "vitepress/theme-without-fonts";
import "./synthryn.css";
import { showCrystal } from "./crystal.ts";

export default {
  extends: DefaultTheme,
  enhanceApp() {
    // The build also runs this on the server, where there is no page to draw on.
    if (typeof document !== "undefined") showCrystal({ seed: 19, coral: 7 });
  },
};
