import { describe, expect, it, vi } from "vitest";
import type { UIElement } from "@sytui/jsx";

import {
  Image,
  MEDIA_SURFACE_PROTOCOL,
  MAX_MEDIA_PAYLOAD_BYTES,
  MAX_MEDIA_RELEASE_ATTEMPTS,
  MediaCleanupError,
  MediaInputError,
  createMediaCapabilityHandoff,
  createMediaSource,
  type MediaLease,
} from "../src/index.ts";
import {
  MAX_MEDIA_ALT_LENGTH,
  MAX_MEDIA_RESOURCE_DIMENSION,
  MAX_MEDIA_RESOURCE_PIXELS,
} from "../src/media-contract.ts";
import { normalizeImageFit, selectMedia } from "../src/media.ts";
import { childAt } from "./helpers.ts";

const SOURCE = Object.freeze({ mimeType: "image/png" as const, data: "iVBORw0KGgo=" });
const BOUNDS = Object.freeze({ columns: 12, rows: 6 });

describe("media surfaces", () => {
  it("renders readable text when host media capability is absent", () => {
    const media = Image({
      alt: "architecture\u001b[31m diagram",
      source: SOURCE,
      bounds: BOUNDS,
    });

    expect(media).toMatchObject({
      kind: "view",
      props: {
        style: {
          layout: { width: { kind: "cells", value: 12 }, height: { kind: "cells", value: 6 } },
        },
        semantics: {
          role: "region",
          name: "architecture[31m diagram",
          description: "image unavailable",
          value: "architecture[31m diagram",
        },
      },
    });
    expect(imageVisual(media)).toMatchObject({
      kind: "text",
      props: { selectable: true, text: "architecture[31m diagram" },
    });
  });

  it("selects one deterministic rich or cell outcome and honors forced cell policy", () => {
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire: () => ({ id: "media/selection", release() {} }),
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "11"));
    const intent = { alt: "preview", bounds: BOUNDS, source: SOURCE } as const;

    expect(
      selectMedia(intent, {
        capabilities: handoff.capabilities,
        generation: "11",
        lease,
      }),
    ).toBe("media");
    expect(
      selectMedia(
        { ...intent, forceCell: true },
        { capabilities: handoff.capabilities, generation: "11", lease },
      ),
    ).toBe("cell");
    expect(
      selectMedia(
        { ...intent, profile: "cell" },
        { capabilities: handoff.capabilities, generation: "11", lease },
      ),
    ).toBe("cell");

    const forced = Image({
      ...intent,
      capabilities: handoff.capabilities,
      forceCell: true,
      generation: "11",
      lease,
    });
    expect(imageVisual(forced)).toMatchObject({ kind: "text", props: { text: "preview" } });
    lease.release();
    handoff.dispose();
  });

  it("keeps a cell-profile host from acquiring or emitting rich output", () => {
    let acquisitions = 0;
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true, profile: "cell" },
      acquire: () => {
        acquisitions += 1;
        return { id: "media/forced-cell", release() {} };
      },
    });

    expect(handoff.acquire(SOURCE, BOUNDS, "12")).toBeNull();
    expect(acquisitions).toBe(0);
    expect(
      imageVisual(
        Image({
          alt: "cell fallback",
          bounds: BOUNDS,
          capabilities: handoff.capabilities,
          profile: "media",
          source: SOURCE,
        }),
      ),
    ).toMatchObject({ kind: "text", props: { text: "cell fallback" } });
    handoff.dispose();
  });

  it("bounds intrinsic resource metadata and host pixel limits", () => {
    const sized = createMediaSource({
      data: SOURCE.data,
      height: 3,
      mimeType: SOURCE.mimeType,
      width: 2,
    });
    expect(sized).toMatchObject({ width: 2, height: 3 });
    expect(() =>
      createMediaSource({
        data: SOURCE.data,
        height: MAX_MEDIA_RESOURCE_DIMENSION,
        mimeType: SOURCE.mimeType,
        width: MAX_MEDIA_RESOURCE_DIMENSION + 1,
      }),
    ).toThrow(MediaInputError);
    expect(() =>
      createMediaSource({
        data: SOURCE.data,
        height: MAX_MEDIA_RESOURCE_PIXELS,
        mimeType: SOURCE.mimeType,
        width: 2,
      }),
    ).toThrow(MediaInputError);

    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true, maxPixels: 5 },
      acquire: () => ({ id: "media/pixels", release() {} }),
    });
    expect(() => handoff.acquire(sized, BOUNDS, "13")).toThrow(MediaInputError);
    handoff.dispose();
  });

  it("uses bounded readable alt and fallback text in a tiny cell surface", () => {
    const media = Image({
      alt: " ",
      bounds: { columns: 1, rows: 1 },
      cellFallback: " ",
    });

    expect(media.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 }, height: { kind: "cells", value: 1 } },
    });
    expect(imageVisual(media)).toMatchObject({ kind: "text", props: { text: "image" } });
    expect(media.props.semantics).toMatchObject({
      name: "image",
      value: "image",
    });
    expect(MAX_MEDIA_ALT_LENGTH).toBe(16_384);
  });

  it("keeps a capabilities-only surface readable without a host lease", () => {
    const media = Image({
      alt: "architecture diagram",
      source: SOURCE,
      bounds: BOUNDS,
      capabilities: { images: true },
    });

    expect(imageVisual(media)).toMatchObject({
      kind: "text",
      props: { text: "architecture diagram" },
    });
    expect(JSON.stringify(media)).not.toContain("\u001b");
  });

  it("keeps fit and crop metadata bounded on the content part", () => {
    const source = createMediaSource({
      data: SOURCE.data,
      height: 50,
      mimeType: SOURCE.mimeType,
      width: 100,
    });
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire: () => ({ id: "media/crop", release() {} }),
    });
    const lease = requireLease(handoff.acquire(source, BOUNDS, "14"));
    const image = Image({
      alt: "cropped preview",
      bounds: BOUNDS,
      capabilities: handoff.capabilities,
      crop: { height: 20, width: 30, x: 10, y: 5 },
      fit: "cover",
      generation: "14",
      lease,
      partStyles: {
        content: { className: "fg-accent" },
        root: { className: "bg-surface" },
      },
      source,
    });

    expect(image.props.className).toBe("bg-surface");
    expect(imageVisual(image)).toMatchObject({
      kind: "custom-surface",
      props: {
        className: "fg-accent",
        crop: { height: 20, width: 30, x: 10, y: 5 },
        fit: "cover",
      },
    });
    expect(childAt(image, 1)).toMatchObject({
      kind: "view",
      props: { cellFallback: true },
      children: [{ kind: "text", props: { text: "cropped preview" } }],
    });
    lease.release();
    handoff.dispose();
  });

  it("renders loading and error placeholders with live readable semantics", () => {
    const loading = Image({
      alt: "preview",
      bounds: BOUNDS,
      loading: true,
      loadingLabel: "fetching preview",
      partStyles: { placeholder: { className: "fg-muted" } },
    });
    expect(imageVisual(loading)).toMatchObject({
      kind: "text",
      props: { className: "fg-muted", text: "fetching preview" },
    });
    expect(loading.props.semantics).toMatchObject({
      description: "image loading",
      live: "polite",
      name: "preview",
    });

    const failure = Image({
      alt: "preview",
      bounds: BOUNDS,
      error: "network\u001b[31m unavailable",
      errorLabel: "preview unavailable",
    });
    expect(imageVisual(failure)).toMatchObject({
      kind: "text",
      props: { text: "preview unavailable" },
    });
    expect(failure.props.semantics).toMatchObject({
      description: "image error: network[31m unavailable",
      live: "assertive",
    });
    expect(JSON.stringify(failure)).not.toContain("\u001b");
  });

  it("falls back when fit or crop input is malformed or outside the resource", () => {
    const source = createMediaSource({
      data: SOURCE.data,
      height: 50,
      mimeType: SOURCE.mimeType,
      width: 100,
    });
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire: () => ({ id: "media/invalid-presentation", release() {} }),
    });
    const lease = requireLease(handoff.acquire(source, BOUNDS, "15"));
    const intent = {
      alt: "preview",
      bounds: BOUNDS,
      source,
    } as const;

    expect(normalizeImageFit("stretch")).toBeUndefined();
    expect(
      selectMedia(
        { ...intent, crop: { height: 20, width: 90, x: 20, y: 0 } },
        { capabilities: handoff.capabilities, generation: "15", lease },
      ),
    ).toBe("cell");
    expect(
      imageVisual(
        Image({
          ...intent,
          capabilities: handoff.capabilities,
          crop: { height: 20, width: 90, x: 20, y: 0 },
          generation: "15",
          lease,
        }),
      ),
    ).toMatchObject({ kind: "text", props: { text: "preview" } });
    lease.release();
    handoff.dispose();
  });

  it("renders a native surface only for a matching active host lease", () => {
    const requests: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        requests.push(`${request.generation}:${request.protocol}`);
        return { id: "media/matching", release() {} };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "7");
    const activeLease = requireLease(lease);

    expect(requests).toEqual([`7:${MEDIA_SURFACE_PROTOCOL}`]);
    expect(
      imageVisual(
        Image({
          alt: "architecture diagram",
          source: SOURCE,
          bounds: BOUNDS,
          generation: "7",
          capabilities: handoff.capabilities,
          lease: activeLease,
        }),
      ),
    ).toMatchObject({
      kind: "custom-surface",
      props: {
        protocol: MEDIA_SURFACE_PROTOCOL,
        alt: "architecture diagram",
        id: "media/matching",
      },
    });
  });

  it("does not acquire a lease without a valid session generation", () => {
    let acquisitions = 0;
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        acquisitions += 1;
        return { id: "media/missing-generation", release() {} };
      },
    });

    expect(handoff.acquire(SOURCE, BOUNDS)).toBeNull();
    expect(handoff.acquire(SOURCE, BOUNDS, "generation-1")).toBeNull();
    expect(acquisitions).toBe(0);
  });

  it("falls back for inactive, reused, and mismatched leases", () => {
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        return { id: `media/${request.generation}`, release() {} };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "8");
    const activeLease = requireLease(lease);

    const render = (overrides: Partial<Parameters<typeof Image>[0]> = {}) =>
      imageVisual(
        Image({
          alt: "architecture diagram",
          source: SOURCE,
          bounds: BOUNDS,
          generation: "8",
          capabilities: handoff.capabilities,
          lease: activeLease,
          ...overrides,
        }),
      );

    expect(render()).toMatchObject({ kind: "custom-surface" });
    expect(render({ generation: "9" })).toMatchObject({ kind: "text" });
    expect(render({ bounds: { columns: 10, rows: 6 } })).toMatchObject({ kind: "text" });
    expect(render({ source: { mimeType: "image/png", data: "AAAA" } })).toMatchObject({
      kind: "text",
    });

    activeLease.release();
    expect(render()).toMatchObject({ kind: "text" });
    expect(render()).toMatchObject({ kind: "text" });
  });

  it("rejects a host lease advertising another protocol", () => {
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return { id: "media/wrong-protocol", protocol: "other.media/1", release() {} };
      },
    });

    expect(() => handoff.acquire(SOURCE, BOUNDS, "1")).toThrow(MediaInputError);
  });

  it("rejects malformed or oversized public payloads", () => {
    expect(() => createMediaSource({ mimeType: "image/png", data: "not base64" })).toThrow(
      MediaInputError,
    );
    expect(() => createMediaSource({ mimeType: "image/png", data: "AB==" })).toThrow(
      MediaInputError,
    );
    expect(() => createMediaSource({ mimeType: "image/png", data: "A".repeat(4) })).not.toThrow();
    expect(() =>
      createMediaSource({
        mimeType: "image/png",
        data: "A".repeat(Math.ceil((MAX_MEDIA_PAYLOAD_BYTES * 4) / 3) + 4),
      }),
    ).toThrow(MediaInputError);
    expect(
      imageVisual(
        Image({
          alt: "unsafe payload",
          source: { mimeType: "image/png", data: "\u001b[31m" },
          bounds: BOUNDS,
          capabilities: { images: true },
        }),
      ),
    ).toMatchObject({ kind: "text" });
  });

  it("sanitizes hostile semantic metadata without changing the visible fallback", () => {
    const media = Image({
      alt: "safe preview",
      bounds: BOUNDS,
      cellFallback: "fallback\u001b]8;;https://evil.example\u0007text",
      semantics: {
        description: "description\u001b[31m",
        name: "name\u202Ehidden",
        role: "region",
        value: "value\u2066hidden\u2069",
      },
    });

    expect(imageVisual(media)).toMatchObject({
      kind: "text",
      props: { text: "fallback]8;;https://evil.exampletext" },
    });
    expect(media.props.semantics).toMatchObject({
      description: "description[31m",
      name: "namehidden",
      value: "valuehidden",
    });
    expect(hasUnsafeTerminalCharacter(JSON.stringify(media))).toBe(false);
  });

  it("fails closed for malformed capability metadata", () => {
    const malformedCapabilities = { images: true };
    Object.defineProperty(malformedCapabilities, "images", { configurable: true, value: "yes" });
    expect(() =>
      createMediaCapabilityHandoff({
        capabilities: malformedCapabilities,
        acquire: () => ({ id: "media/malformed", release() {} }),
      }),
    ).toThrow(MediaInputError);

    const media = Image({
      alt: "unsupported decoder",
      bounds: BOUNDS,
      capabilities: {
        images: true,
        maxPixels: 0,
      },
      source: SOURCE,
    });
    expect(imageVisual(media)).toMatchObject({ kind: "text" });
  });

  it("cancels before acquisition and releases after caller cancellation", () => {
    const beforeController = new AbortController();
    beforeController.abort();
    let acquisitions = 0;
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        acquisitions += 1;
        return { id: "media/should-not-acquire", release() {} };
      },
    });
    expect(handoff.acquire(SOURCE, BOUNDS, "4", beforeController.signal)).toBeNull();
    expect(acquisitions).toBe(0);

    const callerController = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const release = vi.fn<() => void>();
    const cancellable = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        requestSignal = request.signal;
        return { id: "media/cancellable", release };
      },
    });
    const lease = requireLease(cancellable.acquire(SOURCE, BOUNDS, "4", callerController.signal));
    expect(requestSignal?.aborted).toBe(false);

    callerController.abort();
    expect(requestSignal?.aborted).toBe(true);
    expect(lease.active).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    expect(() => lease.release()).not.toThrow();
    cancellable.dispose();
  });

  it("aborts host decoding before explicit release and rejects malformed signals", () => {
    let requestSignal: AbortSignal | undefined;
    const release = vi.fn<() => void>();
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire(request) {
        requestSignal = request.signal;
        return { id: "media/release-cancel", release };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "5"));
    lease.release();
    expect(requestSignal?.aborted).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);

    const malformedSignal = new AbortController().signal;
    Object.defineProperty(malformedSignal, "addEventListener", {
      configurable: true,
      value: null,
    });
    expect(() => handoff.acquire(SOURCE, BOUNDS, "5", malformedSignal)).toThrow(MediaInputError);
    handoff.dispose();
  });

  it("rejects duplicate active host identities and releases the rejected resource", () => {
    const releases: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/duplicate",
          release() {
            releases.push("duplicate");
          },
        };
      },
    });
    const first = requireLease(handoff.acquire(SOURCE, BOUNDS, "6"));
    expect(() => handoff.acquire(SOURCE, BOUNDS, "6")).toThrow(MediaInputError);
    expect(releases).toEqual(["duplicate"]);
    first.release();
    expect(releases).toEqual(["duplicate", "duplicate"]);
    handoff.dispose();
  });

  it("tracks host leases and releases each resource exactly once", () => {
    const releases: string[] = [];
    const requests: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true, maxPayloadBytes: 128, maxPixels: 256 },
      acquire(request) {
        requests.push(`${request.bounds.columns}x${request.bounds.rows}`);
        return {
          id: "media/one",
          release() {
            releases.push("media/one");
          },
        };
      },
    });
    const lease = handoff.acquire(SOURCE, BOUNDS, "1");
    const activeLease = requireLease(lease);

    expect(requests).toEqual(["12x6"]);
    activeLease.release();
    activeLease.release();
    expect(releases).toEqual(["media/one"]);
    handoff.dispose();
    expect(releases).toEqual(["media/one"]);
    expect(handoff.acquire(SOURCE, BOUNDS, "1")).toBeNull();
  });

  it("disposes outstanding host leases and fails closed when disabled", () => {
    const releases: string[] = [];
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: false },
      acquire() {
        throw new Error("must not acquire while disabled");
      },
    });

    expect(handoff.acquire(SOURCE, BOUNDS)).toBeNull();
    expect(releases).toEqual([]);
    handoff.dispose();
  });

  it("retains a lease after a failed host release and retries to acknowledgement", () => {
    const release = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error("host is busy");
      })
      .mockImplementation(() => undefined);
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/retry",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "1"));

    expect(() => lease.release()).toThrow("host is busy");
    expect(lease.active).toBe(true);
    expect(lease.releaseState).toBe("release-failed");
    expect(lease.releaseAttempts).toBe(1);

    expect(() => lease.release()).not.toThrow();
    expect(lease.active).toBe(false);
    expect(lease.releaseState).toBe("released");
    expect(lease.releaseAttempts).toBe(2);
    lease.release();
    expect(release).toHaveBeenCalledTimes(2);
    handoff.dispose();
  });

  it("reports unresolved leases from disposal and permits bounded recovery", () => {
    const release = vi
      .fn<() => void>()
      .mockImplementationOnce(() => {
        throw new Error("decoder still busy");
      })
      .mockImplementation(() => undefined);
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/disposal-retry",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "2"));

    let failure: unknown;
    try {
      handoff.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(MediaCleanupError);
    expect(failure).toMatchObject({
      name: "MediaCleanupError",
      receipt: {
        released: [],
        unresolved: [{ id: "media/disposal-retry", attempts: 1, state: "release-failed" }],
      },
    });
    expect(lease.active).toBe(true);

    expect(() => handoff.dispose()).not.toThrow();
    expect(lease.releaseState).toBe("released");
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("stops retrying a terminal release failure while retaining its receipt", () => {
    const release = vi.fn<() => void>().mockImplementation(() => {
      throw new Error("decoder cannot release");
    });
    const handoff = createMediaCapabilityHandoff({
      capabilities: { images: true },
      acquire() {
        return {
          id: "media/terminal",
          release,
        };
      },
    });
    const lease = requireLease(handoff.acquire(SOURCE, BOUNDS, "3"));

    for (let index = 0; index < MAX_MEDIA_RELEASE_ATTEMPTS; index += 1) {
      expect(() => lease.release()).toThrow("decoder cannot release");
    }
    expect(lease.releaseState).toBe("release-terminal");
    expect(lease.releaseAttempts).toBe(MAX_MEDIA_RELEASE_ATTEMPTS);
    expect(lease.active).toBe(true);
    expect(() => lease.release()).toThrow("decoder cannot release");
    expect(release).toHaveBeenCalledTimes(MAX_MEDIA_RELEASE_ATTEMPTS);

    let failure: unknown;
    try {
      handoff.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(failure).toBeInstanceOf(MediaCleanupError);
    expect(failure).toMatchObject({
      name: "MediaCleanupError",
      unresolved: [
        { id: "media/terminal", attempts: MAX_MEDIA_RELEASE_ATTEMPTS, state: "release-terminal" },
      ],
    });
    expect(release).toHaveBeenCalledTimes(MAX_MEDIA_RELEASE_ATTEMPTS);
  });
});

function hasUnsafeTerminalCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint < 0x20 ||
      codePoint === 0x7f ||
      codePoint === 0x061c ||
      codePoint === 0x200e ||
      codePoint === 0x200f ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

function requireLease(lease: MediaLease | null): MediaLease {
  if (lease === null) throw new Error("expected a host media lease");
  return lease;
}

function imageVisual(image: UIElement): UIElement {
  const visual = childAt(image, 0);
  if (visual.kind === "custom-surface") return visual;
  expect(visual).toMatchObject({ kind: "view", props: { cellFallback: true } });
  return childAt(visual, 0);
}
