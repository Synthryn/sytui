import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "../../src/core/index.ts";
import {
  InputInteractionHost,
  type InputInteractionPublicationLease,
} from "../../src/host/interaction-host.ts";
import type { InputInteractionArtifactSnapshot } from "../../src/host/interaction-artifacts.ts";
import {
  createNativeInteractionRouteBridge,
  type NativeInteractionEvidence,
  type NativeInteractionRouteBridge,
} from "../../src/host/native-interaction-bridge.ts";
import { adoptRenderProjection } from "../../src/host/native-interaction-projection.ts";
import {
  beginNativeRenderLayout,
  observeNativeRootProjection,
  stageNativeRenderLayout,
} from "../../src/host/render-publication-private.ts";
import { render, type RenderResult } from "../../src/testing.ts";
import { artifacts, evidence } from "./native-interaction-fixtures.ts";

/** Whether each successful artifact replacement handed `host` the snapshot it had committed. */
function watchReplacements(host: InputInteractionHost): boolean[] {
  const republished: boolean[] = [];
  const replace = host.replaceArtifacts.bind(host);
  vi.spyOn(host, "replaceArtifacts").mockImplementation((next) => {
    const committed = host.artifacts;
    const result = replace(next);
    if (result.ok) republished.push(next === committed);
    return result;
  });
  return republished;
}

describe("a rendered frame's interaction geometry", () => {
  let mounted: RenderResult | null = null;
  afterEach(async () => {
    vi.restoreAllMocks();
    await mounted?.unmount();
    mounted = null;
  });

  const pressed: string[] = [];
  const list = (prefix: string): ReactElement =>
    createElement(
      "view",
      { className: "h-[64px] overflow-y-auto" },
      Array.from({ length: 12 }, (_, index) => {
        const label = `${prefix}${String(index).padStart(2, "0")}`;
        return createElement(
          "view",
          { key: label, onPress: () => void pressed.push(label) },
          createElement("text", null, label),
        );
      }),
    );

  /** A scrolling list of pressable rows, and the interaction host of the app that renders it. */
  async function mountList(prefix: string): Promise<[RenderResult, InputInteractionHost]> {
    const replaced = vi.spyOn(InputInteractionHost.prototype, "replaceArtifacts");
    mounted = await render(list(prefix), { columns: 30, rows: 10 });
    const host: unknown = replaced.mock.contexts.at(-1);
    replaced.mockRestore();
    if (!(host instanceof InputInteractionHost))
      throw new Error("the first frame published no interaction geometry");
    pressed.length = 0;
    return [mounted, host];
  }

  it("is committed once by a scroll frame, which then publishes nothing new", async () => {
    const [view, host] = await mountList("row");
    const republished = watchReplacements(host);

    await view.user.scroll(view.getByText("row00"), 2);

    expect(republished.length).toBeGreaterThan(0);
    expect(republished).not.toContain(false);
    await view.user.press(view.getByText("row04"));
    expect(pressed).toEqual(["row04"]);
  });

  it("is committed once by a frame of new elements, which then publishes nothing new", async () => {
    const [view, host] = await mountList("old");
    const republished = watchReplacements(host);

    await view.rerender(list("new"));

    expect(republished.length).toBeGreaterThan(0);
    expect(republished).not.toContain(false);
    await view.user.press(view.getByText("new02"));
    expect(pressed).toEqual(["new02"]);
  });
});

interface Frame {
  readonly host: InputInteractionHost;
  readonly bridge: NativeInteractionRouteBridge;
  readonly committed: InputInteractionArtifactSnapshot;
  /** The evidence publication builds for the same acknowledgement: a new record of the same arrays. */
  readonly published: NativeInteractionEvidence;
}

/** One render through native layout: prepare, stage, prepare the projection and commit it. */
async function renderedFrame(): Promise<Frame> {
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const bridge = createNativeInteractionRouteBridge({ interaction: host, sessionGeneration: "1" });
  const source = artifacts();
  const staged = evidence();
  const first = host.prepareArtifacts(source);
  if (!first.ok) throw new Error(first.error.remedy);
  const layout = beginNativeRenderLayout(
    host,
    {
      attempt: {},
      hostWriteTransactionId: "1",
      targetFrameId: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      viewport: { columns: 80, rows: 24 },
      sourceArtifacts: source,
    },
    first.value.artifacts,
  );
  if (layout === null) throw new Error("no native render layout");
  const staging = stageNativeRenderLayout(
    host,
    {
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
      frame: "1",
    },
    source,
    staged,
  );
  const projected = await layout.projected;
  const second = host.prepareArtifacts(projected);
  if (!second.ok) throw new Error(second.error.remedy);
  adoptRenderProjection(host, projected, second.value.artifacts);
  expect(host.commitArtifacts(second.value)).toEqual({ ok: true, value: true });
  const finished = layout.finish(false);
  (await staging)?.complete();
  await finished;
  layout.retire();
  const committed = host.artifacts;
  if (committed === null) throw new Error("nothing committed");
  return { host, bridge, committed, published: { ...staged, commit: { ...staged.commit } } };
}

function leased(host: InputInteractionHost): InputInteractionPublicationLease {
  const lease = host.acquirePublicationLease();
  if (!lease.ok) throw new Error(lease.error.remedy);
  return lease.value;
}

describe("publishing evidence its render already projected", () => {
  afterEach(() => vi.restoreAllMocks());

  it("leaves the committed snapshot and the registries as the frame set them", async () => {
    const { host, bridge, committed, published } = await renderedFrame();
    const republished = watchReplacements(host);
    const regions = vi.spyOn(HitTester.prototype, "replace");
    const targets = vi.spyOn(EventDispatcher.prototype, "replaceTargets");

    expect(bridge.publish(published)).toEqual({ ok: true, value: true });

    expect(republished).toEqual([true]);
    expect(regions).not.toHaveBeenCalled();
    expect(targets).not.toHaveBeenCalled();
    expect(host.artifacts?.hitRegions).toBe(committed.hitRegions);
    expect(committed.hitRegions[0]?.rect).toEqual({ column: 1, row: 1, width: 5, height: 3 });
    expect(bridge.evidenceRevision).toBe("1");
  });

  it("still hands out the root projection receipt", async () => {
    const { host, bridge, committed, published } = await renderedFrame();
    const observation = observeNativeRootProjection(bridge, published);

    expect(bridge.publish(published).ok).toBe(true);

    const receipt = observation.finish();
    expect(receipt?.before).toBe(committed);
    expect(receipt?.installed).toBe(host.artifacts);
    expect(receipt?.current()).toBe(true);
  });

  it("still refuses a commit that was published before", async () => {
    const { bridge, published } = await renderedFrame();
    expect(bridge.publish(published).ok).toBe(true);

    expect(bridge.publish({ ...published })).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid", received: ["1"] },
    });
  });

  it("still waits for a renderer that holds the publication lease", async () => {
    const { host, bridge, published } = await renderedFrame();
    const lease = leased(host);

    expect(bridge.publish(published)).toMatchObject({
      ok: false,
      error: { received: ["renderer publication is in progress"] },
    });
    expect(bridge.evidenceRevision).toBeNull();
    expect(host.releasePublicationLease(lease).ok).toBe(true);
    expect(bridge.publish(published).ok).toBe(true);
  });

  it("projects evidence whose native arrays are not the ones the frame projected", async () => {
    const { host, bridge, published } = await renderedFrame();
    const moved = evidence().hitRegions?.map((region) => ({
      ...region,
      rect: { ...region.rect, row: region.rect.row + 4 },
    }));

    expect(bridge.publish({ ...published, hitRegions: moved })).toEqual({ ok: true, value: true });

    expect(host.artifacts?.hitRegions.map((region) => region.rect.row)).toEqual([5, 5]);
  });
});
