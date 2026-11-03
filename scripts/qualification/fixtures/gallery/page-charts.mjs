// Page 9: Chart (blocks/braille/table), Sparkline, Gauge.
import { Chart, Gauge } from "sytui/ui";
import { caption, column, row } from "./util.mjs";

const POINTS = [
  { id: "mon", label: "Mon", value: 12 },
  { id: "tue", label: "Tue", value: 28 },
  { id: "wed", label: "Wed", value: 21 },
  { id: "thu", label: "Thu", value: 44 },
  { id: "fri", label: "Fri", value: 36 },
];

export const chartsPage = {
  title: "9 Chart, Sparkline, Gauge",
  render: () => [
    row(
      [
        column([
          caption("blocks"),
          Chart({
            label: "Weekly",
            points: POINTS,
            mode: "blocks",
            columns: 36,
            height: 6,
            showAxes: true,
          }),
        ]),
        column([
          caption("braille"),
          Chart({
            label: "Weekly",
            points: POINTS,
            mode: "braille",
            columns: 36,
            height: 6,
            showAxes: true,
          }),
        ]),
      ],
      4,
    ),
    row(
      [
        column([
          caption("paint"),
          Chart({ label: "Paint", points: POINTS, profile: "paint", columns: 36, height: 6 }),
        ]),
        column([
          caption("table"),
          Chart({ label: "Table", points: POINTS, mode: "table", columns: 36 }),
        ]),
      ],
      4,
    ),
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
          label: "Disk",
          value: 91,
          min: 0,
          max: 100,
          width: 26,
          showValue: true,
          tone: "danger",
        }),
      ],
      4,
    ),
  ],
};
