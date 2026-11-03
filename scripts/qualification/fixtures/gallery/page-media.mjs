// Page 10: Image, Canvas, Icon.
import { readFileSync } from "node:fs";
import { Canvas, Icon, Image, Text } from "sytui/ui";
import { caption, column, row } from "./util.mjs";

const HORIZON = new URL("../../../../examples/sytui-showcase/assets/horizon.png", import.meta.url);
const source = {
  mimeType: "image/png",
  data: readFileSync(HORIZON).toString("base64"),
  width: 192,
  height: 96,
};

export const mediaPage = {
  title: "10 Image, Canvas, Icon",
  render: () => [
    row(
      [
        column([
          caption("image cover, rounded"),
          Image({
            alt: "horizon",
            cellFallback: "[ horizon ]",
            bounds: { columns: 36, rows: 9 },
            columns: 36,
            source,
            fit: "cover",
            className: "rounded-xl",
          }),
        ]),
        column([
          caption("canvas"),
          Canvas({
            width: 36,
            height: 9,
            alt: "canvas shapes",
            cellFallback: Text({ text: "[ canvas ]" }),
            shapes: [
              {
                path: "M 8 8 L 240 8 L 240 140 L 8 140 Z",
                fill: "#1e293b",
                stroke: "#475569",
                strokeWidth: 2,
              },
              {
                path: "M 20 120 L 80 60 L 140 90 L 220 24",
                stroke: "#38bdf8",
                strokeWidth: 3,
                cap: "round",
                join: "round",
              },
            ],
          }),
        ]),
      ],
      4,
    ),
    row(
      [
        Icon({ name: "check", label: "check" }),
        Icon({ name: "alert", label: "alert" }),
        Icon({ name: "search", label: "search" }),
        Icon({ name: "settings", label: "settings", size: 2 }),
        Icon({ name: "folder", label: "folder" }),
      ],
      4,
    ),
  ],
};
