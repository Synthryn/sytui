# Running programs from your app

A child process that writes straight to the terminal draws over the app. Pick one of three ways.

## Show its output

Pipe it and keep the text in state:

```tsx
import { spawn } from "node:child_process";
import { useState } from "react";
import { Button, ScrollPanel } from "@synthryn/sytui";

export function Build() {
  const [output, setOutput] = useState("");
  const start = () => {
    const child = spawn("npm", ["run", "build"], { stdio: ["ignore", "pipe", "pipe"] });
    const append = (chunk: Buffer) => setOutput((text) => (text + chunk.toString()).slice(-20_000));
    child.stdout.on("data", append);
    child.stderr.on("data", append);
  };
  return (
    <div className="flex flex-col gap-1 h-full">
      <Button onPress={start}>Build</Button>
      <ScrollPanel contentKey="build" className="flex-1">
        <span>{output}</span>
      </ScrollPanel>
    </div>
  );
}
```

The text of one element is limited, so keep a tail of long output. Colour codes in it are not
interpreted here: use `TerminalSurface` for that.

## Give it a box

`TerminalSurface` runs the program on its own pseudo-terminal and draws it inside the app, with
colours and keys, on macOS, Linux and Windows 10 version 1809 or newer. See
[the product guide](product-guide.md#images-charts-and-the-cell-fallback).

## Give it the whole terminal

For an editor or a pager, `useApp().withTerminal(work)` hands the terminal over until `work` settles.
Start the program with `stdio: "inherit"` inside `work`. Not available on Windows. See
[the lifecycle section](api.md#application-lifecycle).
