import { useState } from "react";
import { Button, run } from "@synthryn/sytui";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button
        className="w-fit px-2 bg-muted text-foreground data-[hovered]:bg-border data-[focus-visible]:underline"
        onPress={() => setCount((value) => value + 1)}
      >
        Add one
      </Button>
    </div>
  );
}

await run(<Counter />).waitUntilExit();
