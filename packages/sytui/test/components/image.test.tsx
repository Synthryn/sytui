import { createElement as h, Profiler } from "react";
import { describe, expect, it, vi } from "vitest";
import { Image } from "../../src/components/index.ts";
import doc from "../../../../showcase/src/docs/image/image.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { PNG, bytesProp, mountedInstances, textInBox, withProp } from "./media-support.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount } from "./support.ts";
import type * as NativeMarkup from "../../src/host/native-markup.ts";

// Each picture the component asks the native decoder about.
const decoded = vi.hoisted((): Uint8Array[] => []);
vi.mock("../../src/host/native-markup.ts", async (importOriginal) => {
  const original = await importOriginal<typeof NativeMarkup>();
  return {
    ...original,
    nativeMarkupProvider: (...args: Parameters<typeof original.nativeMarkupProvider>) => {
      const provider = original.nativeMarkupProvider(...args);
      return {
        ...provider,
        imageError: (data: Uint8Array): string | undefined => {
          decoded.push(data);
          return provider.imageError?.(data);
        },
      };
    },
  };
});

const source = { mimeType: "image/png", data: PNG, width: 8, height: 4 } as const;
const bounds = { columns: 16, rows: 3 };

describe("Image", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/image/image.doc.tsx", import.meta.url).pathname,
    element: h(Image, { alt: "Swatch", bounds, source, cellFallback: "FALLIMG" }),
    text: "FALLIMG",
    token: null,
  });

  it("retains the decoded bytes, fit and box as native properties of a view", async () => {
    await mount(
      h(Image, {
        alt: "Swatch",
        bounds,
        source,
        fit: "cover",
        crop: { x: 1, y: 0, width: 4, height: 4 },
      }),
    );
    const image = withProp("image.source");
    expect(image.kind).toBe("view");
    expect([...bytesProp(image, "image.source").subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(image.props["image.fit"]).toBe("cover");
    expect(image.props["image.alt"]).toBe("Swatch");
    expect(image.props["image.crop"]).toBeInstanceOf(Uint8Array);
    expect(image.props.style).toMatchObject({ width: "16ch", height: "3lh" });
  });

  it("retains nearest-neighbour scaling only when asked for pixelated rendering", async () => {
    await mount(h(Image, { alt: "Swatch", bounds, source, rendering: "pixelated" }));
    expect(withProp("image.source").props["image.rendering"]).toBe("pixelated");
  });

  it("draws the author fallback on the cell route, and the picture as blocks without one", async () => {
    const authored = await mount(
      h(Image, { alt: "Swatch", bounds, source, cellFallback: "FALLIMG" }),
    );
    expect(authored.frame()).toContain("FALLIMG");
    expect(authored.frame()).not.toContain("Swatch");
    expect(authored.frame()).not.toContain("Image");
    await authored.unmount();
    const plain = await mount(h(Image, { alt: "Swatch", bounds, source }), { painted: true });
    expect(plain.frame()).not.toContain("Swatch");
    // The 2:1 picture is contained in columns 2 to 13: a red half, a blue half, empty sides.
    const red = plain.cellAt(1, 4).background;
    const blue = plain.cellAt(1, 11).background;
    expect(red).not.toBeNull();
    expect(blue).not.toBeNull();
    expect(red).not.toBe(blue);
    expect(plain.cellAt(1, 0).background).toBeNull();
  });

  it("publishes a named region and shows loading and error text without pixels", async () => {
    const view = await mount(h(Image, { alt: "Avatar", bounds, source, loading: true }));
    view.getByRole("region", { name: "Avatar" });
    expect(view.frame()).toContain("loading: Avatar");
    expect(withProp("image.alt").props["image.source"]).toBeUndefined();
    expect(mountedInstances().some((instance) => instance.props["data-pending"] === "true")).toBe(
      true,
    );
    await view.rerender(h(Image, { alt: "Avatar", bounds, source, error: "404" }));
    expect(view.frame()).toContain("error: 404");
    expect(withProp("image.alt").props["image.source"]).toBeUndefined();
  });

  it("draws refused source bytes as the image's error instead of throwing", async () => {
    await mount(h(Image, { alt: "x", bounds, source: { mimeType: "image/png", data: "!!" } }));
    expect(withProp("image.alt").props["image.source"]).toBeUndefined();
    expect(withProp("image.alt").props["image.alt"]).toBe("x");
  });

  it("tells onError once per source that cannot be drawn", async () => {
    const reasons: string[] = [];
    const onError = (reason: string): void => {
      reasons.push(reason);
    };
    const broken = { mimeType: "image/png", data: "!!" } as const;
    const view = await mount(h(Image, { alt: "x", bounds, source: broken, onError }));
    await view.rerender(h(Image, { alt: "y", bounds, source: broken, onError }));
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).not.toBe("");
  });

  it("says a file of another kind is not that picture, not that it is cut short", async () => {
    const reasons: string[] = [];
    await mount(
      h(Image, {
        alt: "x",
        bounds,
        source: { mimeType: "image/png", data: btoa("not a picture at all") },
        onError: (reason: string) => void reasons.push(reason),
      }),
    );
    expect(reasons).toEqual([expect.stringContaining("not a PNG picture")]);
  });

  it("says a truncated file is cut short instead of showing only its alt text", async () => {
    const data = btoa(atob(PNG).slice(0, -20));
    const view = await mount(
      h(Image, { alt: "Swatch", bounds, source: { mimeType: "image/png", data } }),
    );
    expect(view.frame()).toContain("cut short");
  });

  it("renders a picture that draws once, and leaves decoding it to the engine", async () => {
    decoded.length = 0;
    let renders = 0;
    const view = await mount(
      h(
        Profiler,
        { id: "image", onRender: () => void (renders += 1) },
        h(Image, { alt: "Swatch", bounds, source, onError: () => undefined }),
      ),
      { painted: true },
    );
    expect(view.cellAt(1, 4).background).not.toBeNull();
    expect(renders).toBe(1);
    expect(decoded).toHaveLength(0);
  });

  it("says why a complete file cannot be decoded, beside its alt text", async () => {
    const bytes = atob(PNG);
    // One byte of the pixel data is wrong: the header and the end marker are whole.
    const at = bytes.indexOf("IDAT") + 6;
    const data = btoa(
      `${bytes.slice(0, at)}${String.fromCodePoint(bytes.charCodeAt(at) ^ 0xff)}${bytes.slice(at + 1)}`,
    );
    decoded.length = 0;
    const reasons: string[] = [];
    const view = await mount(
      h(Image, {
        alt: "Swatch",
        bounds: { columns: 60, rows: 6 },
        source: { mimeType: "image/png", data },
        onError: (reason: string) => void reasons.push(reason),
      }),
      { columns: 80, rows: 12 },
    );
    expect(view.frame()).toContain("error:");
    expect(view.frame()).toContain("(Swatch)");
    expect(reasons).toHaveLength(1);
    expect(decoded).toHaveLength(1);
    expect(withProp("image.alt").props["image.source"]).toBeUndefined();
  });

  it("keeps the sibling and says why when a 2049 x 2048 picture is refused", async () => {
    const view = await mount(
      h(
        "div",
        { className: "flex flex-col" },
        h(Image, {
          alt: "Shot",
          bounds: { columns: 60, rows: 6 },
          source: { mimeType: "image/png", data: PNG, width: 2049, height: 2048 },
        }),
        h("span", null, "still here"),
      ),
      { columns: 80, rows: 12 },
    );
    expect(view.frame()).toContain("error:");
    expect(view.frame()).toContain("still here");
  });

  it("rejects bounds, fit, crop and source that the engine would refuse", () => {
    expect(() => Image({ alt: "x", bounds: { columns: 0, rows: 1 } })).toThrow("bounds");
    expect(
      () => void Reflect.apply(Image, undefined, [{ alt: "x", bounds, fit: "stretch" }]),
    ).toThrow("fit");
    expect(
      () => void Reflect.apply(Image, undefined, [{ alt: "x", bounds, fit: ["cover"] }]),
    ).toThrow("fit");
    expect(() => void Reflect.apply(Image, undefined, [{ alt: "x", bounds, crop: null }])).toThrow(
      "crop",
    );
    expect(() =>
      Image({ alt: "x", bounds, source, crop: { x: 0, y: 0, width: 99, height: 1 } }),
    ).toThrow("crop");
  });

  it("centres a text fallback in its box on both axes", async () => {
    const box: { current: DirectHandle | null } = { current: null };
    const view = await mount(
      h(Image, {
        alt: "Swatch",
        bounds,
        source,
        cellFallback: "MID",
        ref: (next: DirectHandle | null) => {
          box.current = next;
        },
      }),
      { columns: 40, rows: 12 },
    );
    const at = textInBox(view, box, "MID");
    expect(at.row).toBe(1);
    expect(at.column).toBe(Math.round((at.width - 3) / 2));
  });
});
