import { describe, expect, it } from "vitest";

import {
  actionPointerForInvocation,
  createActionRegistry,
  type UIActionHandler,
  type UIActionRegistrationLease,
  type UIActionRegistry,
  type UIActionResult,
} from "../../src/jsx/index.ts";

function requireLease(
  result: UIActionResult<UIActionRegistrationLease>,
): UIActionRegistrationLease {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

// Method-style signatures are bivariant, so the registry is assignable to its untrusted-JS view.
interface UntrustedRegistry {
  register(commandId: unknown, handler: unknown): UIActionResult<null>;
  registerLease(commandId: unknown, handler: unknown): UIActionResult<UIActionRegistrationLease>;
}

function invokeUntrustedRegister(
  registry: UIActionRegistry,
  commandId: unknown,
  handler: unknown,
): UIActionResult<null> {
  const untrusted: UntrustedRegistry = registry;
  return untrusted.register(commandId, handler);
}

function invokeUntrustedRegisterLease(
  registry: UIActionRegistry,
  commandId: unknown,
  handler: unknown,
): UIActionResult<UIActionRegistrationLease> {
  const untrusted: UntrustedRegistry = registry;
  return untrusted.registerLease(commandId, handler);
}

const before: UIActionHandler = () => undefined;
const during: UIActionHandler = () => undefined;
const after: UIActionHandler = () => undefined;

describe("SyTUI action registry", () => {
  it.each([
    null,
    [],
    Object.freeze({
      toString(): string {
        throw new Error("command ID was coerced");
      },
    }),
    Symbol("action.command"),
  ])("fails closed for hostile command IDs in register: %j", (commandId) => {
    const registry = createActionRegistry({ maxHandlers: 1 });
    const result = invokeUntrustedRegister(registry, commandId, () => undefined);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input", operation: "action.register" },
    });
    expect(registry.register("valid.command", () => undefined)).toMatchObject({ ok: true });
  });

  it.each([null, [], Object.freeze({}), Symbol("action.handler")])(
    "fails closed for non-function handlers in register: %j",
    (handler) => {
      const registry = createActionRegistry({ maxHandlers: 1 });
      const result = invokeUntrustedRegister(registry, "valid.command", handler);

      expect(result).toMatchObject({
        ok: false,
        error: { code: "action-invalid-input", operation: "action.register" },
      });
      expect(registry.register("valid.command", () => undefined)).toMatchObject({ ok: true });
    },
  );

  it.each([
    null,
    [],
    Object.freeze({
      toString(): string {
        throw new Error("command ID was coerced");
      },
    }),
    Symbol("action.command"),
  ])("fails closed for hostile command IDs in registerLease: %j", (commandId) => {
    const registry = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
    const result = invokeUntrustedRegisterLease(registry, commandId, () => undefined);

    expect(result).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input", operation: "action.register" },
    });
    expect(requireLease(registry.registerLease("valid.command", () => undefined)).release()).toBe(
      true,
    );
  });

  it.each([null, [], Object.freeze({}), Symbol("action.handler")])(
    "fails closed for non-function handlers in registerLease: %j",
    (handler) => {
      const registry = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
      const result = invokeUntrustedRegisterLease(registry, "valid.command", handler);

      expect(result).toMatchObject({
        ok: false,
        error: { code: "action-invalid-input", operation: "action.register" },
      });
      expect(requireLease(registry.registerLease("valid.command", () => undefined)).release()).toBe(
        true,
      );
    },
  );

  it("rejects invalid lease registrations and enforces both registry bounds", () => {
    expect(() => createActionRegistry({ maxLeases: 0 })).toThrow(
      "lease limit must be a positive bounded integer",
    );
    expect(() => createActionRegistry({ maxLeases: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      "lease limit must be a positive bounded integer",
    );

    const invalid = createActionRegistry({ maxHandlers: 1, maxLeases: 1 });
    expect(invalid.registerLease("", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-invalid-input" },
    });
    expect(invalid.register("existing", () => undefined)).toMatchObject({ ok: true });
    expect(invalid.registerLease("another", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });
    const lease = requireLease(invalid.registerLease("existing", () => undefined));
    expect(invalid.registerLease("existing", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });
    expect(lease.release()).toBe(true);
    expect(requireLease(invalid.registerLease("existing", () => undefined)).release()).toBe(true);
  });

  it("preserves a newer external replacement and makes token release idempotent", () => {
    const registry = createActionRegistry();
    expect(registry.register("shared.command", before)).toMatchObject({ ok: true });
    const lease = requireLease(registry.registerLease("shared.command", during));
    expect(registry.getHandler("shared.command")).toBe(during);
    expect(registry.register("shared.command", after)).toMatchObject({ ok: true });

    expect(lease.release()).toBe(true);
    expect(lease.release()).toBe(false);
    expect(registry.getHandler("shared.command")).toBe(after);
  });

  it("bounds active lease chains without retaining released owners", () => {
    const registry = createActionRegistry({ maxLeases: 2 });
    const first = requireLease(registry.registerLease("shared.first", () => undefined));
    const second = requireLease(registry.registerLease("shared.first", () => undefined));
    expect(registry.registerLease("shared.first", () => undefined)).toMatchObject({
      ok: false,
      error: { code: "action-limit-exceeded" },
    });

    expect(first.release()).toBe(true);
    expect(requireLease(registry.registerLease("shared.first", () => undefined)).release()).toBe(
      true,
    );
    expect(second.release()).toBe(true);
  });

  it("normalizes pointer samples into immutable action metadata", () => {
    const pointer = actionPointerForInvocation({
      column: 14,
      contactCount: 1,
      contactPolicy: "single-primary",
      deltaColumn: 2,
      deltaRow: -1,
      device: "mouse",
      isPrimary: true,
      modifiers: ["control", "meta"],
      phase: "move",
      pointerId: 9,
      row: 2,
    });

    expect(pointer).toEqual({
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "mouse",
      dx: 2,
      dy: -1,
      isPrimary: true,
      modifiers: ["control", "meta"],
      phase: "move",
      pointerId: 9,
      x: 14,
      y: 2,
    });
    expect(Object.isFrozen(pointer)).toBe(true);
    expect(Object.isFrozen(pointer?.modifiers)).toBe(true);
  });
});
