import { useState, type ReactElement } from "react";
import {
  Button,
  Heading,
  detectEnvironment,
  type SytuiDetection,
  type SytuiEnvironment,
  type SytuiNotifyReceipt,
} from "@synthryn/sytui";
import type { AppPageProps } from "./app-page.ts";
import { ROLE } from "./page.tsx";
import { ICON } from "./icons.ts";
import { IconLabel } from "./icon-label.tsx";

const PROSE = "whitespace-normal text-muted-foreground";

interface Row {
  readonly field: string;
  readonly detection: SytuiDetection<boolean | string | null>;
}

function rows(environment: SytuiEnvironment): readonly Row[] {
  return [
    { field: "ssh", detection: environment.ssh },
    { field: "mosh", detection: environment.mosh },
    { field: "multiplexer", detection: environment.multiplexer },
    { field: "terminal", detection: environment.terminal },
    { field: "graphics route", detection: environment.graphics.route },
    { field: "graphics renderer", detection: environment.graphics.renderer },
    { field: "keyboard protocol", detection: environment.keyboardProtocol },
    { field: "super key", detection: environment.superKey },
    { field: "clipboard", detection: environment.clipboard },
    { field: "notifications", detection: environment.notifications },
  ];
}

const CONFIDENCE_TONE: Readonly<Record<SytuiDetection<unknown>["confidence"], string>> = {
  observed: "text-success",
  declared: "text-foreground",
  inferred: "text-muted-foreground",
  unknown: "text-warning",
};

function describeReceipt(receipt: SytuiNotifyReceipt): string {
  return receipt.emitted
    ? `Sent over ${receipt.route}${receipt.wrap === null ? "" : ` through ${receipt.wrap}`}; the terminal does not confirm it.`
    : `Not sent (${receipt.reason}): ${receipt.message}`;
}

export function TerminalEnvironment(props: AppPageProps): ReactElement {
  const environment = props.environment ?? detectEnvironment();
  const [status, setStatus] = useState("Nothing sent yet.");
  const report = [
    ...rows(environment).map(
      ({ field, detection }) =>
        `${field}: ${String(detection.value)} (${detection.confidence}, ${detection.source})`,
    ),
    ...Object.entries(environment.evidence.variables).map(([name, value]) => `${name}=${value}`),
    ...Object.entries(environment.evidence.replies ?? {}).map(
      ([question, answer]) => `reply ${question}: ${String(answer)}`,
    ),
  ].join("\n");
  const copy = async (): Promise<void> => {
    if (props.clipboard === undefined) {
      setStatus("Copy needs a terminal with clipboard access.");
      return;
    }
    const receipt = await props.clipboard.write(report);
    setStatus(
      receipt.ok
        ? `Copied the report over ${receipt.transport}.`
        : `Not copied: ${receipt.message}`,
    );
  };
  const notify = async (): Promise<void> => {
    if (props.notify === undefined) {
      setStatus("Notifications need a terminal.");
      return;
    }
    const receipt = await props.notify({
      title: "SyTUI",
      body: "A test notification from the showcase.",
    });
    setStatus(describeReceipt(receipt));
  };
  return (
    <div className="flex flex-col gap-1 w-full" {...ROLE.region} aria-label="Terminal environment">
      <section className="flex flex-col gap-1 bg-background rounded-xl border border-border px-4 py-[16px]">
        <Heading level={2} className="text-foreground font-bold">
          Detected environment
        </Heading>
        <span className={PROSE}>
          Each field is a value, how sure the detection is, and what it came from.
        </span>
        <div className="flex flex-row gap-2 text-muted-foreground" role="row">
          <span className="w-[20ch] shrink-0">Field</span>
          <span className="w-[14ch] shrink-0">Value</span>
          <span className="w-[10ch] shrink-0">Confidence</span>
          <span className="flex-1 min-w-0">Source</span>
        </div>
        {rows(environment).map(({ field, detection }) => (
          <div key={field} className="flex flex-row gap-2" role="row">
            <span className="w-[20ch] shrink-0 text-foreground font-bold">{field}</span>
            <span className="w-[14ch] shrink-0 text-foreground">{String(detection.value)}</span>
            <span className={`w-[10ch] shrink-0 ${CONFIDENCE_TONE[detection.confidence]}`}>
              {detection.confidence}
            </span>
            <span className="flex-1 min-w-0 whitespace-normal text-muted-foreground">
              {detection.source}
            </span>
          </div>
        ))}
      </section>
      <div className="flex flex-row gap-2 items-center">
        <Button onPress={() => void copy()} aria-label="Copy report">
          <IconLabel icon={ICON.copy} label="Copy report" />
        </Button>
        <Button
          variant="secondary"
          onPress={() => void notify()}
          aria-label="Send test notification"
        >
          <IconLabel icon={ICON.bell} label="Send test notification" />
        </Button>
        <span {...ROLE.status} className={`${PROSE} flex-1 min-w-0 px-2`}>
          {status}
        </span>
      </div>
    </div>
  );
}
