import { expectTypeOf, test } from "vitest";

import type { MediaSource } from "../../src/components/shared/media-contract.ts";

test("media sources accept only engine-decodable formats", () => {
  expectTypeOf<{ readonly mimeType: "image/png"; readonly data: string }>().toExtend<MediaSource>();
  expectTypeOf<{
    readonly mimeType: "image/gif";
    readonly data: string;
  }>().not.toExtend<MediaSource>();
  expectTypeOf<{
    readonly mimeType: "image/webp";
    readonly data: string;
  }>().not.toExtend<MediaSource>();
});
