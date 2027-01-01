import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { FieldError, FieldErrorContext } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/field-error/field-error.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

interface Validation {
  isInvalid: boolean;
  validationErrors: string[];
}

const invalid = (...errors: string[]): Validation => ({
  isInvalid: true,
  validationErrors: errors,
});
const withError = (value: Validation, error: ReactElement = h(FieldError)): ReactElement =>
  h(FieldErrorContext.Provider, { value }, error);

describe("FieldError", () => {
  defineLeafCells({
    doc,
    docFile: new URL(
      "../../../../showcase/src/docs/field-error/field-error.doc.tsx",
      import.meta.url,
    ).pathname,
    element: withError(invalid("Bad value")),
    text: "Bad value",
    token: "destructive",
    long: withError(invalid("x".repeat(1000))),
  });

  it("renders the joined errors as a polite status while invalid", async () => {
    const view = await mount(withError({ isInvalid: false, validationErrors: [] }));
    await view.rerender(withError(invalid("Too short", "No digit")));
    expect(view.getByRole("status").text).toBe("Too short No digit");
    expect(view.accessibility().liveUpdates.some((update) => update.politeness === "polite")).toBe(
      true,
    );
  });

  it("renders nothing while valid", async () => {
    const view = await mount(withError({ isInvalid: false, validationErrors: ["hidden"] }));
    expect(view.queryByRole("status")).toBeNull();
  });

  it("renders nothing outside a field", async () => {
    const view = await mount(h(FieldError));
    expect(view.queryByRole("status")).toBeNull();
  });

  it("gives className and children functions the render values", async () => {
    const seen: unknown[] = [];
    const view = await mount(
      withError(
        invalid("Bad"),
        h(FieldError, {
          className: (values) => {
            seen.push(values);
            return "text-destructive";
          },
          children: (values) => `Errors: ${values.validationErrors.length}`,
        }),
      ),
    );
    view.getByText("Errors: 1");
    expect(seen[0]).toMatchObject({ isInvalid: true });
  });
});
