import { describe, expect, it } from "vitest";

import { Avatar, MAX_AVATAR_SIZE } from "../src/avatar.ts";
import { getElementByText, projectUi } from "./helpers.ts";

const SOURCE = Object.freeze({ mimeType: "image/png" as const, data: "iVBORw0KGgo=" });

describe("avatar surfaces", () => {
  it("keeps the fallback inside deterministic cell bounds when an image is absent", () => {
    const avatar = Avatar({
      alt: "Jane Doe",
      initials: "JD",
      noColor: true,
      size: 3,
      status: "online",
    });

    expect(avatar.props.style).toMatchObject({
      layout: {
        // A cell is about twice as tall as wide: `size` rows take `2 * size` columns.
        width: { kind: "cells", value: 6 },
        height: { kind: "cells", value: 3 },
        overflow: "clip",
      },
    });
    expect(avatar.props.className).toContain("row");
    expect(getElementByText(avatar, "JD")).toMatchObject({ kind: "text", props: { text: "JD" } });
    expect(getElementByText(avatar, "+")).toMatchObject({ kind: "text", props: { text: "+" } });
    expect(avatar.props.semantics).toMatchObject({
      role: "region",
      name: "Jane Doe",
      description: "image unavailable; online",
    });
    expect(() => projectUi(avatar)).not.toThrow();
  });

  it("composes retained image intent without changing the avatar shape", () => {
    const avatar = Avatar({
      alt: "Jane Doe",
      badge: "3",
      shape: "circle",
      size: 4,
      source: SOURCE,
      status: "busy",
      partStyles: {
        badge: { className: "fg-danger" },
        image: { className: "border-border" },
        status: { className: "bold" },
      },
    });

    expect(avatar.props.className).toContain("row");
    expect(avatar.children[0]?.props).toMatchObject({
      className: "border-border",
      "image.source": Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    });
    expect(getElementByText(avatar, "×")).toMatchObject({
      kind: "text",
      props: { className: "bold", text: "×" },
    });
    expect(getElementByText(avatar, "3")).toMatchObject({
      kind: "text",
      props: { className: "fg-danger", text: "3" },
    });
  });

  it("uses square cell degradation and keeps initials bounded", () => {
    const avatar = Avatar({
      alt: "A very long identity label",
      fallback: "fallback",
      initials: "ABCDE",
      shape: "square",
      size: 1,
    });

    expect(avatar.props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 2 },
        height: { kind: "cells", value: 1 },
      },
    });
    // Two columns hold two initials; the fallback text is capped at both columns and length.
    expect(getElementByText(avatar, "AB")).toMatchObject({ kind: "text", props: { text: "AB" } });
  });

  it("replaces failed images with the caller icon without a layout shift", () => {
    const avatar = Avatar({
      alt: "Jane Doe",
      error: "decoder unavailable",
      icon: "?",
      size: 2,
    });

    expect(getElementByText(avatar, "?")).toMatchObject({ kind: "text", props: { text: "?" } });
    expect(avatar.props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: 4 },
        height: { kind: "cells", value: 2 },
      },
    });
    expect(avatar.props.semantics).toMatchObject({
      description: "image error: decoder unavailable",
    });
  });

  it("bounds malformed and oversized sizes", () => {
    expect(Avatar({ alt: "one", size: 0 }).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 2 }, height: { kind: "cells", value: 1 } },
    });
    expect(Avatar({ alt: "two", size: MAX_AVATAR_SIZE + 1 }).props.style).toMatchObject({
      layout: {
        width: { kind: "cells", value: MAX_AVATAR_SIZE * 2 },
        height: { kind: "cells", value: MAX_AVATAR_SIZE },
      },
    });
    expect(Avatar({ alt: "three", size: Number.NaN }).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 4 }, height: { kind: "cells", value: 2 } },
    });
  });

  it("sanitizes identity labels while preserving a readable fallback", () => {
    const avatar = Avatar({
      alt: "J\u001b[31mane",
      initials: "J\u001b[31mD",
      size: 2,
    });

    expect(avatar.props.semantics).toMatchObject({ name: "J[31mane" });
    expect(getElementByText(avatar, "J[")).toMatchObject({
      kind: "text",
      props: { text: "J[" },
    });
  });
});
