import { createElement as h } from "react";
import { run } from "@synthryn/sytui";

await run(h("a", { href: "https://a.example/" }, "go there"), { hyperlinks: true }).waitUntilExit();
