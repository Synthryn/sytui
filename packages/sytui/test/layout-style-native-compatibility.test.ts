import { afterEach, describe, expect, it } from "vitest";

import {
  createNativeSession,
  type NativeAppliedCommit,
  type NativeSessionHandle,
} from "../src/host/index.ts";
import { HostIdentityReconciler, Text, View, jsx } from "../src/jsx/index.ts";

const sessions: NativeSessionHandle[] = [];
const NATIVE_RUNTIME_SUPPORTED = /^2[2-4]\./u.test(process.versions.node);

function required<Value>(value: Value | undefined | null, label: string): Value {
  if (value === undefined || value === null) throw new Error(`${label} is missing`);
  return value;
}

function appliedCommit(session: NativeSessionHandle, transaction: string): NativeAppliedCommit {
  const waitForCommit = required(session.waitForCommit, "native commit wait");
  expect(waitForCommit.call(session, transaction)).toBe(true);
  const applied = session.lastAppliedCommit?.call(session);
  return required(applied, "native applied commit");
}

describe("TS mutation to native layout compatibility", () => {
  afterEach(() => {
    for (const session of sessions.splice(0)) session.dispose();
  });

  it.skipIf(!NATIVE_RUNTIME_SUPPORTED)(
    "feeds retained JSX text and styles through the Rust layout and hit seams",
    () => {
      const source = View({
        style: {
          layout: {
            direction: "row",
            width: { kind: "cells", value: 20 },
            height: { kind: "cells", value: 4 },
            padding: 1,
            gap: 1,
            overflow: "clip",
            overflowX: "clip",
            overflowY: "clip",
            scrollbarWidth: 0,
          },
        },
        children: [
          jsx(
            Text,
            {
              text: "A😀\nB",
              style: {
                layout: {
                  width: { kind: "percent", basisPoints: 5_000 },
                  height: { kind: "auto" },
                },
              },
            },
            "percent",
          ),
          jsx(
            Text,
            {
              text: "grow",
              style: {
                layout: {
                  width: { kind: "fraction", weight: 1 },
                  height: { kind: "cells", value: 2 },
                },
              },
            },
            "fraction",
          ),
        ],
      });
      const reconciler = new HostIdentityReconciler();
      const mutation = reconciler.reconcile(source);
      expect(mutation.batch.operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "create-text", text: "A😀\nB" }),
          expect.objectContaining({
            kind: "set-style",
            name: "width",
            value: { kind: "text", value: "percent:5000" },
          }),
          expect.objectContaining({
            kind: "set-style",
            name: "width",
            value: { kind: "text", value: "fraction:1" },
          }),
          expect.objectContaining({ kind: "set-style", name: "padding" }),
          expect.objectContaining({ kind: "set-style", name: "gap" }),
          expect.objectContaining({
            kind: "set-style",
            name: "overflow",
            value: { kind: "text", value: "clip" },
          }),
          expect.objectContaining({
            kind: "set-style",
            name: "overflowX",
            value: { kind: "text", value: "clip" },
          }),
          expect.objectContaining({
            kind: "set-style",
            name: "overflowY",
            value: { kind: "text", value: "clip" },
          }),
          expect.objectContaining({
            kind: "set-style",
            name: "scrollbarWidth",
            value: { kind: "integer", value: 0n },
          }),
        ]),
      );
      const root = required(reconciler.handleFor("root"), "retained root");
      const percent = required(reconciler.handleFor("root/key:percent"), "percent text");
      const fraction = required(reconciler.handleFor("root/key:fraction"), "fraction text");
      const bindings = [root, percent, fraction].map((handle, index) => ({
        publicNode: String(index + 1),
        nativeNode: handle.node.toString(10),
        generation: handle.generation.toString(10),
      }));
      const session = createNativeSession({ headless: true });
      sessions.push(session);
      const commitWithContext = required(session.commitWithContext, "native context commit");
      const acknowledgement = commitWithContext.call(session, mutation.encoded, {
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 20,
        rows: 4,
        targetBindings: bindings,
      });
      expect(acknowledgement.accepted).toBe(true);

      const applied = appliedCommit(session, acknowledgement.transaction);
      const geometry = required(applied.geometry, "native geometry");
      expect(geometry.witness).toMatchObject({ columns: 20, rows: 4, sceneRevision: "1" });
      const percentPlacement = required(
        geometry.placements.find((placement) => placement.nativeNode === percent.node.toString(10)),
        "percent geometry",
      );
      const fractionPlacement = required(
        geometry.placements.find(
          (placement) => placement.nativeNode === fraction.node.toString(10),
        ),
        "fraction geometry",
      );
      expect(percentPlacement).toMatchObject({
        node: "2",
        rect: { column: 1, row: 1, width: 9, height: 2 },
        clippedRect: { column: 1, row: 1, width: 9, height: 2 },
        visible: true,
        isOverlay: false,
      });
      expect(fractionPlacement).toMatchObject({
        node: "3",
        rect: { column: 11, row: 1, width: 8, height: 2 },
        clippedRect: { column: 11, row: 1, width: 8, height: 2 },
        visible: true,
        isOverlay: false,
      });
      const percentHit = required(
        geometry.hitRegions?.find(
          (region) => region.target.nativeNode === percent.node.toString(10),
        ),
        "percent hit geometry",
      );
      expect(percentHit).toMatchObject({
        target: { node: "2", nativeNode: "2" },
        owner: { node: "1", nativeNode: "1" },
        rect: { column: 1, row: 1, width: 9, height: 2 },
        clipRect: { column: 1, row: 1, width: 9, height: 2 },
        visible: true,
      });
    },
  );

  it.skipIf(!NATIVE_RUNTIME_SUPPORTED)(
    "submits semantic rich paint through the retained mutation and native frame",
    () => {
      const source = View({
        style: {
          paint: {
            gradient: {
              stops: [
                { position: 0, color: "surface" },
                { position: 10_000, color: "accent" },
              ],
            },
            shadow: {
              offset: { x: 1, y: -1 },
              blurRadius: 0,
              spread: 0,
              color: "accent",
            },
          },
        },
      });
      const reconciler = new HostIdentityReconciler();
      const mutation = reconciler.reconcile(source);
      expect(mutation.batch.operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "set-style",
            name: "gradient",
            value: {
              kind: "gradient",
              value: {
                stops: [
                  { position: 0, color: { kind: "ansi16", index: 0 } },
                  { position: 10000, color: { kind: "ansi16", index: 6 } },
                ],
              },
            },
          }),
          expect.objectContaining({
            kind: "set-style",
            name: "shadow",
            value: {
              kind: "shadow",
              value: {
                offset: { x: 1, y: -1 },
                blurRadius: 0,
                spread: 0,
                color: { kind: "ansi16", index: 6 },
              },
            },
          }),
        ]),
      );
      const root = required(reconciler.handleFor("root"), "rich paint root");
      const session = createNativeSession({ headless: true });
      sessions.push(session);
      const commitWithContext = required(session.commitWithContext, "native context commit");
      const acknowledgement = commitWithContext.call(session, mutation.encoded, {
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 20,
        rows: 4,
        targetBindings: [
          {
            publicNode: "1",
            nativeNode: root.node.toString(10),
            generation: root.generation.toString(10),
          },
        ],
      });
      expect(acknowledgement.accepted).toBe(true);
      const applied = appliedCommit(session, acknowledgement.transaction);
      expect(applied.nativeFrame).toBeDefined();
    },
  );
});
