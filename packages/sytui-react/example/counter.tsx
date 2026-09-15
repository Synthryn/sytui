/** @jsxImportSource @sytui/react */

import { useState } from "react";
import { createRoot } from "@sytui/react";

let updateCount: ((update: (current: number) => number) => void) | undefined;

function Counter() {
  const [count, setCount] = useState(0);
  updateCount = setCount;
  return (
    <view id="counter">
      <text>{String(count)}</text>
    </view>
  );
}

const root = createRoot();
root.render(<Counter />);
updateCount?.((current) => current + 1);
root.flush();
root.unmount();
