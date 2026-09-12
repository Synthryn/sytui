import { childAt, projectUi, renderNative, requireRender } from "./helpers.ts";
import { describe, expect, it } from "vitest";
import type { UIElement, UIPropValue } from "@sytui/jsx";

import {
  Inspector,
  INSPECTOR_SENSITIVE_VALUE_DISCLOSURE,
  MAX_INSPECTOR_DESCRIPTION_LENGTH,
  MAX_INSPECTOR_DEPTH,
  MAX_INSPECTOR_ITEMS,
  MAX_INSPECTOR_LABEL_LENGTH,
  MAX_INSPECTOR_VALUE_LENGTH,
  type InspectorSection,
} from "../src/index.ts";

describe("@sytui/ui Inspector", () => {
  it("derives the empty semantic from admitted items and sections", () => {
    const empty = Inspector({ emptyLabel: "waiting for data" });
    expect(empty.props).toMatchObject({
      semantics: { role: "list", value: "waiting for data" },
    });
    expect(empty.children[0]?.props).toMatchObject({ text: "waiting for data" });
    expect(
      Inspector({
        emptyLabel: "waiting for data",
        semantics: { role: "list", value: "custom status" },
      }).props,
    ).toMatchObject({ semantics: { value: "custom status" } });
    expect(Inspector({}).props).toMatchObject({
      semantics: { role: "list", value: "no properties" },
    });
    expect(
      Inspector({ items: [{ id: "only", label: "only", value: "value" }] }).props,
    ).toMatchObject({ semantics: { value: "1 properties" } });
    expect(
      Inspector({
        sections: [{ id: "runtime", label: "runtime", expanded: false }],
      }).props,
    ).toMatchObject({ semantics: { value: "0 properties" } });
  });

  it("bounds indexed admission for large item and section proxies", () => {
    let itemIndexReads = 0;
    let sectionIndexReads = 0;
    const items = new Proxy(
      Array.from({ length: 1_000_000 }, (_, index) => ({
        id: `item-${String(index)}`,
        label: `item ${String(index)}`,
        value: index,
      })),
      {
        get(target, property, receiver) {
          itemIndexReads += Number(Number.isSafeInteger(Number(String(property))));
          return Reflect.get(target, property, receiver) as unknown;
        },
      },
    );
    const sections = new Proxy(
      Array.from({ length: 1_000_000 }, (_, index) => ({
        id: `section-${String(index)}`,
        label: `section ${String(index)}`,
      })),
      {
        get(target, property, receiver) {
          sectionIndexReads += Number(Number.isSafeInteger(Number(String(property))));
          return Reflect.get(target, property, receiver) as unknown;
        },
      },
    );

    const inspector = Inspector({ items, sections, maxItems: 4, maxSections: 3 });

    expect(itemIndexReads).toBe(4);
    expect(sectionIndexReads).toBe(3);
    expect(inspector.props).toMatchObject({ semantics: { value: "4 properties" } });
  });

  it("renders property values with conservative list semantics and an empty state", () => {
    const inspector = Inspector({
      items: [
        { id: "runtime", label: "runtime", value: "node", description: "host runtime" },
        { id: "empty", label: "empty" },
      ],
    });

    expect(inspector.props).toMatchObject({
      semantics: { role: "list", name: "inspector", value: "2 properties" },
    });
    expect(childAt(inspector, 0).props).toMatchObject({
      semantics: { role: "listitem", name: "runtime", value: "node" },
    });
    expect(childAt(inspector, 1).props).toMatchObject({
      semantics: { role: "listitem", name: "empty", value: "not set" },
    });
    expect(Inspector({}).children[0]?.props).toMatchObject({ text: "no properties" });
  });

  it("redacts sensitive values by default and only shows them with explicit policy", () => {
    const secret = "do-not-leak";
    const redacted = Inspector({
      items: [{ id: "token", label: "token", value: secret, sensitive: true }],
    });
    const shown = Inspector({
      sensitiveValuePolicy: "show",
      items: [{ id: "token", label: "token", value: secret, sensitive: true }],
    });

    expect(JSON.stringify(redacted)).not.toContain(secret);
    expect(projectUi(redacted).nodes.some((node) => node.semantics?.value === "[redacted]")).toBe(
      true,
    );
    expect(projectUi(shown).nodes.some((node) => node.semantics?.value === secret)).toBe(true);
  });

  it("keeps ordinary values selectable and discloses hidden sensitive values", () => {
    const inspector = Inspector({
      items: [
        { id: "runtime", label: "runtime", value: "node" },
        { id: "token", label: "token", value: "secret", sensitive: true },
      ],
    });
    const item = childAt(inspector, 1);
    const value = item.children[0]?.children[1];

    expect(value?.props).toMatchObject({ selectable: true, text: "[redacted]" });
    expect(item.props.semantics).toMatchObject({
      description: INSPECTOR_SENSITIVE_VALUE_DISCLOSURE,
      sensitive: true,
    });
    expect(inspector.props.semantics).toMatchObject({
      description: "1 sensitive value hidden by policy",
    });
  });

  it("strips terminal control and bidi characters from inspector disclosures", () => {
    const inspector = Inspector({
      items: [
        {
          id: "unsafe",
          label: "na\u009dme\u202E",
          value: "va\u009d\u2066lue",
          description: "desc\u0085ription",
        },
      ],
    });

    expect(JSON.stringify(inspector)).not.toMatch(
      /[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u,
    );
    expect(JSON.stringify(inspector)).toContain("name");
    expect(JSON.stringify(inspector)).toContain("value");
  });

  it("sanitizes and bounds caller-provided inspector semantics", () => {
    const inspector = Inspector({
      items: [{ id: "safe", label: "safe", value: "ready" }],
      semantics: {
        role: "list",
        name: `name\u009d${"x".repeat(MAX_INSPECTOR_LABEL_LENGTH + 10)}\u202E`,
        value: `value\u0085${"y".repeat(MAX_INSPECTOR_VALUE_LENGTH + 10)}\u2066`,
        description: `description\u009d${"z".repeat(MAX_INSPECTOR_DESCRIPTION_LENGTH + 10)}\u202E`,
      },
    });
    const semantics = semanticRecord(inspector);

    expect(semantics.name).toHaveLength(MAX_INSPECTOR_LABEL_LENGTH);
    expect(semantics.value).toHaveLength(MAX_INSPECTOR_VALUE_LENGTH);
    expect(semantics.description).toHaveLength(MAX_INSPECTOR_DESCRIPTION_LENGTH);
    expect(JSON.stringify(semantics)).not.toMatch(
      /[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u,
    );
  });

  it("bounds authored descriptions before the hidden-value disclosure", () => {
    const rootDisclosure = "1 sensitive value hidden by policy";
    const inspector = Inspector({
      items: [
        {
          id: "token",
          label: "token",
          value: "secret",
          sensitive: true,
          description: "👨‍👩‍👧‍👦".repeat(1_000),
        },
      ],
      semantics: {
        description: `${rootDisclosure};${"👨‍👩‍👧‍👦".repeat(1_000)}`,
        role: "list",
      },
    });
    const rootDescription = requireText(
      semanticRecord(inspector).description,
      "inspector disclosure is missing",
    );
    const itemDescription = requireText(
      semanticRecord(childAt(inspector, 0)).description,
      "item disclosure is missing",
    );

    for (const [description, disclosure] of [
      [rootDescription, rootDisclosure],
      [itemDescription, INSPECTOR_SENSITIVE_VALUE_DISCLOSURE],
    ]) {
      expect(description.length).toBeLessThanOrEqual(MAX_INSPECTOR_DESCRIPTION_LENGTH);
      expect(description.split(disclosure)).toHaveLength(2);
      const authoredEnd = description.lastIndexOf(`; ${disclosure}`);
      expect(authoredEnd).toBeGreaterThan(0);
      expect(description.slice(0, authoredEnd)).not.toMatch(/(?:\u200d|\p{Mark})$/u);
    }
  });

  it("deduplicates embedded hidden-value disclosures", () => {
    const inspector = Inspector({
      items: [
        {
          id: "token",
          label: "token",
          value: "secret",
          sensitive: true,
          description: `caller ${INSPECTOR_SENSITIVE_VALUE_DISCLOSURE} note`,
        },
      ],
      semantics: {
        description: `caller ${INSPECTOR_SENSITIVE_VALUE_DISCLOSURE} note`,
        role: "list",
      },
    });

    expect(semanticRecord(inspector).description).toBe(
      "caller note; 1 sensitive value hidden by policy",
    );
    expect(semanticRecord(childAt(inspector, 0)).description).toBe(
      `caller note; ${INSPECTOR_SENSITIVE_VALUE_DISCLOSURE}`,
    );
  });

  it("bounds nested sections and keeps essential items in the bounded projection", () => {
    const sections: InspectorSection[] = [];
    let nested: InspectorSection = { id: "deep", label: "deep", items: [] };
    for (let index = 0; index < MAX_INSPECTOR_DEPTH + 4; index += 1) {
      nested = {
        id: `section-${String(index)}`,
        label: `section ${String(index)}`,
        sections: [nested],
      };
    }
    sections.push(nested);
    const inspector = Inspector({
      maxItems: MAX_INSPECTOR_ITEMS,
      sections,
      items: [
        { id: "secondary", label: "secondary", value: "later" },
        { id: "required", label: "required", value: "visible", essential: true },
      ],
    });

    expect(inspector.children.length).toBeGreaterThan(0);
    expect(projectUi(inspector).nodes.some((node) => node.semantics?.value === "visible")).toBe(
      true,
    );
    expect(inspector.children.length).toBeLessThan(32);
  });

  it("skips cyclic sections without hiding later siblings", () => {
    const cyclic = {
      id: "cyclic",
      label: "cyclic",
      sections: [] as InspectorSection[],
    };
    cyclic.sections.push(cyclic, {
      id: "sibling",
      label: "sibling",
      items: [{ id: "value", label: "value", value: "visible" }],
    });

    const inspector = Inspector({ sections: [cyclic] });
    const scene = projectUi(inspector);

    expect(scene.nodes.some((node) => node.semantics?.name === "sibling")).toBe(true);
    expect(scene.nodes.some((node) => node.semantics?.value === "visible")).toBe(true);
  });

  it("keeps a later sibling within the section budget after repeated cycles", () => {
    const cyclic = {
      id: "repeated-cycle",
      label: "repeated-cycle",
      sections: [] as InspectorSection[],
    };
    cyclic.sections.push(cyclic, cyclic, {
      id: "budgeted-sibling",
      label: "budgeted-sibling",
      items: [{ id: "budgeted-value", label: "value", value: "visible" }],
    });

    const inspector = Inspector({ maxSections: 2, sections: [cyclic] });
    const scene = projectUi(inspector);

    expect(scene.nodes.some((node) => node.semantics?.name === "budgeted-sibling")).toBe(true);
    expect(scene.nodes.some((node) => node.semantics?.value === "visible")).toBe(true);
  });

  it("keeps every supported viewport bounded while preserving the value semantic", () => {
    for (const columns of [20, 40, 80, 120]) {
      const inspector = Inspector({
        columns,
        items: [{ id: "status", label: "status", value: "ready", essential: true }],
      });
      const rendered = requireRender(
        renderNative(inspector, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      expect(rendered.cellFrame.columns).toBe(columns);
      expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
      expect(rendered.scene.nodes.some((node) => node.semantics?.value === "ready")).toBe(true);
    }
  });
});

function semanticRecord(element: UIElement): Readonly<Record<string, UIPropValue>> {
  const semantics = element.props.semantics;
  if (semantics === undefined || !isPropRecord(semantics)) {
    throw new Error("missing semantic metadata");
  }
  return semantics;
}

function requireText(value: unknown, message: string): string {
  if (typeof value !== "string") throw new Error(message);
  return value;
}

function isPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
