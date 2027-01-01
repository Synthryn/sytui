// The page docs/guides/from-web.md shows twice, as Chrome and as SyTUI draw it: plain tags and
// official Tailwind classes, nothing of SyTUI.
import { createElement as h } from "react";

export const PAGE = h(
  "div",
  { className: "flex h-full w-full items-center justify-center bg-zinc-950 text-zinc-100" },
  h(
    "div",
    {
      className:
        "flex w-96 flex-col gap-4 rounded-xl border border-zinc-700 bg-zinc-900 p-6 text-sm",
    },
    h(
      "div",
      { className: "flex flex-col gap-1" },
      h("div", { className: "text-xl font-semibold" }, "Sign in"),
      h("div", { className: "text-zinc-400" }, "Use the address of your account."),
    ),
    h(
      "div",
      { className: "flex flex-col gap-1" },
      h("div", { className: "font-medium" }, "Email"),
      h(
        "div",
        { className: "flex h-8 items-center rounded-md border border-zinc-600 px-3 text-zinc-400" },
        "ada@example.com",
      ),
    ),
    h(
      "div",
      {
        className:
          "flex h-8 items-center justify-center rounded-md bg-sky-700 font-medium text-white",
      },
      "Continue",
    ),
    h(
      "div",
      { className: "flex items-center justify-between text-zinc-400" },
      h("div", null, "New here?"),
      h("div", { className: "text-sky-400 underline" }, "Create an account"),
    ),
  ),
);
