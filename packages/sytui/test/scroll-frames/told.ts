import { vi } from "vitest";
import type { NativeAppliedCommit } from "../../src/host/index.ts";
import { nativeAppliedCommit } from "../../src/host/native-applied-commit.ts";
import { drainedWitnesses } from "../../src/host/native-applied-witness-reader.ts";
import { placementsOf } from "../../src/host/placement-list.ts";

type Geometry = NonNullable<NativeAppliedCommit["geometry"]>;

/** With the keys in order, which are not the same in the two forms. */
const text = (value: unknown): string =>
  JSON.stringify(value, (_, held: unknown) =>
    typeof held === "object" && held !== null && !Array.isArray(held)
      ? Object.fromEntries(Object.entries(held).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : held,
  );

/** The boxes and hit regions of `geometry`, with the lines of those regions that are in view. */
function told(geometry: Geometry, inView: ReadonlySet<string>): ReadonlyMap<string, string> {
  return new Map([
    ...geometry.placements.map((box) => [`box ${box.nativeNode}`, text(box)] as const),
    ...geometry.hitRegions.map((region) => {
      const { target, owner, parts } = region;
      const lines = inView.has(target.nativeNode) ? (parts ?? null) : null;
      const name = `region ${target.nativeNode}/${owner.nativeNode}`;
      return [name, text({ ...region, parts: lines })] as const;
    }),
  ]);
}

function geometryOf(session: object): NativeAppliedCommit | null {
  const read: unknown = Reflect.get(session, "lastAppliedCommit");
  if (typeof read !== "function") throw new TypeError("the session does not tell its commit");
  return nativeAppliedCommit(read.call(session), "", (message) => new Error(message));
}

/**
 * Tells what the host places otherwise than the engine. The host is sent boxes relative to their
 * scroll box and works out where they are; the engine, asked for all of a commit, says where it
 * has them. `lastAppliedCommit` of an open session would give back what the host worked out.
 */
export function watchPlaces(): () => readonly string[] {
  const drained = vi.spyOn(drainedWitnesses, "set");
  return () => {
    const last = drained.mock.lastCall;
    if (last === undefined) throw new Error("no commit came");
    const [session, host] = last;
    const engine = geometryOf(session);
    if (host.geometry === undefined || engine?.geometry === undefined) {
      throw new Error("a commit came without geometry");
    }
    if (engine.transaction !== host.transaction) throw new Error("another commit came");
    const inView = new Set(placementsOf(host.geometry).places.frames.view.inView);
    const [held, wanted] = [told(host.geometry, inView), told(engine.geometry, inView)];
    return [...new Set([...held.keys(), ...wanted.keys()])]
      .filter((name) => held.get(name) !== wanted.get(name))
      .map((name) => `${name}:\n  ${String(held.get(name))}\n  ${String(wanted.get(name))}`);
  };
}
