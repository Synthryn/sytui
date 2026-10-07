/** @jsxImportSource sytui */
import { createElement, type UIElement, type UIKey } from "@sytui/jsx";

type ProbeProps = Readonly<Record<string, unknown>>;

let calls = 0;
let receivedProps: ProbeProps = {};

export function Probe(props: ProbeProps): UIElement {
  calls += 1;
  receivedProps = props;
  return createElement("text", { text: "probe" });
}

export function beforeSpread(spread: ProbeProps): UIElement {
  return <Probe key="before" {...spread} />;
}

export function afterSpread(spread: ProbeProps): UIElement {
  return <Probe {...spread} key="after" />;
}

export function spreadOnly(spread: ProbeProps): UIElement {
  return <Probe {...spread} />;
}

export function explicitKey(key: UIKey | undefined): UIElement {
  return <Probe key={key} />;
}

export function withChild(): UIElement {
  return <Probe key="child">child</Probe>;
}

export function fragment(): UIElement {
  return (
    <>
      <text text="first" />
      <text text="second" />
    </>
  );
}

export function reset(): void {
  calls = 0;
  receivedProps = {};
}

export function snapshot(): Readonly<{ calls: number; props: ProbeProps }> {
  return { calls, props: receivedProps };
}
