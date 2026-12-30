import type { ReactElement } from "react";
import { LookContext } from "../src/chrome.tsx";
import { DocTable } from "../src/page.tsx";

/** A props table alone on the pixel route, at the top of the window. */
export function App(): ReactElement {
  return (
    <LookContext.Provider value={{ pixels: true, width: 90 }}>
      <div className="flex flex-col w-full">
        <DocTable
          rows={["first", "second", "third"].map((name) => ({ name, description: "Short." }))}
        />
      </div>
    </LookContext.Provider>
  );
}
