import { describe, expect, it } from "vitest";

import { ACCESSIBILITY_BRIDGE_REVISION } from "../../src/core/index.ts";
import { ACCESSIBILITY_REVISION } from "../../src/spec/index.ts";
import {
  ACCESSIBILITY_LINE_PROTOCOL,
  ACCESSIBILITY_LINE_PROTOCOL_REVISION,
  createLineAccessibilityTransport,
} from "../../src/host/index.ts";

function peerHello(
  bridgeRevisions: readonly string[],
  accessibilityContractRevisions: readonly string[],
): string {
  return JSON.stringify({
    protocol: ACCESSIBILITY_LINE_PROTOCOL,
    protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
    kind: "hello",
    bridgeRevisions,
    accessibilityContractRevisions,
  });
}

describe("line accessibility current contract revision", () => {
  it.each([
    { name: "the default", options: {} },
    {
      name: "an explicit current option",
      options: { accessibilityContractRevision: ACCESSIBILITY_REVISION },
    },
  ] as const)("accepts the current revision through $name", async ({ options }) => {
    const lines: string[] = [];
    const writeLine = (line: string): void => {
      lines.push(line);
    };
    const transport = createLineAccessibilityTransport({ ...options, writeLine });

    expect(transport.accessibilityContractRevision).toBe(ACCESSIBILITY_REVISION);
    await transport.announce();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`"accessibilityContractRevisions":["${ACCESSIBILITY_REVISION}"]`);
    expect(
      transport.receiveLine(peerHello([ACCESSIBILITY_BRIDGE_REVISION], [ACCESSIBILITY_REVISION])),
    ).toMatchObject({ ok: true, value: { kind: "hello" } });
    expect(transport.negotiation).toBe("accepted");
    await transport.close?.();
  });

  it("negotiates an explicitly selected legacy 0.5 peer", async () => {
    const transport = createLineAccessibilityTransport({
      accessibilityContractRevision: "0.5",
      writeLine: () => undefined,
    });
    expect(
      transport.receiveLine(peerHello([ACCESSIBILITY_BRIDGE_REVISION], ["0.5"])),
    ).toMatchObject({
      ok: true,
      value: { kind: "hello" },
    });
    expect(transport.negotiation).toBe("accepted");
    await transport.close?.();
  });

  it("keeps unknown peer revisions malformed", async () => {
    const transport = createLineAccessibilityTransport({ writeLine: () => undefined });

    expect(
      transport.receiveLine(peerHello([ACCESSIBILITY_BRIDGE_REVISION], ["0.9"])),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_PROTOCOL_MALFORMED" },
    });
    expect(transport.negotiation).toBe("rejected");
    await transport.close?.();
  });

  it("reports a valid current peer with an unsupported bridge as incompatible", async () => {
    const transport = createLineAccessibilityTransport({ writeLine: () => undefined });

    expect(transport.receiveLine(peerHello(["0.2"], [ACCESSIBILITY_REVISION]))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    expect(transport.negotiation).toBe("rejected");
    await transport.close?.();
  });
});
