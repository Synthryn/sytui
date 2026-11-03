import { assert, describe, expect, it } from "vitest";
import { Image, Avatar, createMediaCapabilityHandoff } from "../src/index.ts";
import { renderNative, requireRender } from "./helpers.ts";

function render(element: Parameters<typeof renderNative>[0]) {
  return requireRender(
    renderNative(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    }),
  );
}

function painted(element: Parameters<typeof renderNative>[0]): string {
  return render(element)
    .cellFrame.spans.map((span) => span.text)
    .join("");
}

describe("Image cellFallback", () => {
  it("paints caller text on cells while retaining the accessible image name", () => {
    const output = render(
      <Image alt="Architecture" bounds={{ columns: 18, rows: 2 }} cellFallback="API -> worker" />,
    );
    expect(output.cellFrame.spans.map((span) => span.text).join("")).toContain("API -> worker");
    expect(
      output.scene.nodes.find((node) => node.semantics?.name === "Architecture")?.semantics,
    ).toMatchObject({ role: "region", value: "Architecture", description: "image unavailable" });
  });

  it("keeps loading and failure text ahead of the ordinary cell fallback", () => {
    expect(
      painted(
        <Image
          alt="Photo"
          bounds={{ columns: 20, rows: 2 }}
          cellFallback="No photo"
          loading
          loadingLabel="Fetching photo"
        />,
      ),
    ).toContain("Fetching photo");
    expect(
      painted(
        <Image
          alt="Photo"
          bounds={{ columns: 20, rows: 2 }}
          cellFallback="No photo"
          error="decode failed"
          errorLabel="Photo failed"
        />,
      ),
    ).toContain("Photo failed");
  });

  it("returns to cellFallback after releasing the matching host lease", () => {
    const source = { mimeType: "image/png", data: "iVBORw0KGgo=" } as const;
    const bounds = { columns: 18, rows: 2 };
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire: () => ({ id: "image/authoring", release() {} }),
    });
    const lease = handoff.acquire(source, bounds, "1");
    assert(lease !== null, "expected host lease");
    try {
      const props = {
        alt: "Photo",
        bounds,
        source,
        lease,
        generation: "1",
        columns: 20,
        capabilities: handoff.capabilities,
        cellFallback: "Photo unavailable",
      } as const;
      expect(Image(props).children.some((child) => child.kind === "custom-surface")).toBe(true);
      lease.release();
      expect(painted(<Image {...props} />)).toContain("Photo unavailable");
    } finally {
      handoff.dispose();
    }
  });
});

describe("Avatar shape", () => {
  it("paints round or square corners without changing the reserved cell rectangle", () => {
    const circle = render(
      <Avatar alt="Jane" initials="JD" size={6} shape="circle" className="border border-border" />,
    );
    const square = render(
      <Avatar alt="Jane" initials="JD" size={6} shape="square" className="border border-border" />,
    );
    const circleText = circle.cellFrame.spans.map((span) => span.text).join("");
    const squareText = square.cellFrame.spans.map((span) => span.text).join("");
    expect(circleText).toContain("╭");
    expect(squareText).toContain("┌");
    for (const output of [circle, square]) {
      expect(output.cellFrame.spans.map((span) => span.text).join("")).toContain("JD");
      const avatar = output.scene.nodes.find((node) => node.semantics?.name === "Jane");
      const placement = output.result.layout.placements.find((item) => item.id === avatar?.id);
      expect(placement?.rect).toMatchObject({ width: 6, height: 6 });
    }
  });
});
