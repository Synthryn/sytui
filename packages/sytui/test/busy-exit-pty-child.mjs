import process from "node:process";
import { createElement as h, useEffect, useState } from "react";
import { run, useApp } from "@synthryn/sytui";

// A screen whose every frame takes longer to draw than the time until the next change, so there is
// always a next frame. ENDING says how it ends, at FROM changes after its start.
const { ENDING } = process.env;
const FROM = Number(process.env.FROM);
const FRAME_MS = 20;
const CHANGE_MS = 4;
/** An app that still draws this many frames after it was told to end does not end. */
const GIVE_UP_AT = FROM + 150;

function Screen() {
  const app = useApp();
  const [tick, setTick] = useState(0);
  // Changes that came during one frame are drawn together, so a tick can be passed over.
  const told = tick >= FROM;
  const until = performance.now() + FRAME_MS;
  while (performance.now() < until);
  if (ENDING === "error" && told) throw new Error("boom in a frame");
  useEffect(() => {
    const timer = setInterval(() => setTick((count) => count + 1), CHANGE_MS);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (tick >= GIVE_UP_AT) process.kill(process.pid, "SIGKILL");
  }, [tick]);
  useEffect(() => {
    if (!told) return;
    if (ENDING === "exit") app.exit();
    if (ENDING.startsWith("SIG")) process.kill(process.pid, ENDING);
  }, [app, told]);
  return h(
    "div",
    { className: "flex flex-col" },
    h("div", null, `busy ${tick}.`),
    h("div", { className: "h-[1lh] w-[4ch] animate-pulse bg-[#3355ff]" }),
  );
}

run(
  h(Screen),
  process.env.SCREEN === "split-footer"
    ? { advanced: { screenMode: "split-footer", footerHeight: 3 } }
    : {},
);
