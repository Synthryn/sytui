// Page 3: Progress, Spinner, Gauge, Meter, Sparkline.
import { Gauge, Meter, Progress, Sparkline, Spinner } from "sytui/ui";
import { caption, column, row } from "./util.mjs";

const VALUES = [3, 5, 4, 8, 6, 10, 9, 14, 12, 17, 15, 21];

export const indicatorsPage = {
  title: "3 Progress, Spinner, Gauge, Meter, Sparkline",
  render: () => [
    column([
      Progress({ label: "Upload", value: 64, width: 40, showValue: true }),
      Progress({ label: "Done", value: 100, width: 40, showValue: true }),
      Progress({ label: "Pending", indeterminate: true, width: 40, reducedMotion: true }),
    ]),
    row([
      Spinner({ active: true, frame: 3 }),
      caption("spinner"),
      Meter({ value: 40, min: 0, max: 100, width: 20, unit: "%", showValue: true }),
    ]),
    row(
      [
        Gauge({
          label: "Memory",
          value: 38,
          min: 0,
          max: 100,
          width: 26,
          showValue: true,
          tone: "success",
        }),
        Gauge({
          label: "CPU",
          value: 72,
          min: 0,
          max: 100,
          width: 26,
          showValue: true,
          tone: "warning",
        }),
        Gauge({
          label: "Disk",
          value: 91,
          min: 0,
          max: 100,
          width: 26,
          showValue: true,
          tone: "danger",
        }),
      ],
      2,
    ),
    row(
      [
        caption("sparkline"),
        Sparkline({ values: VALUES, alt: "Throughput", columns: 24 }),
        Sparkline({ values: VALUES, alt: "Throughput", columns: 24, mode: "braille" }),
      ],
      3,
    ),
  ],
};
