import type { TailwindCompatibilityProfile } from "./tailwind-compatibility.ts";

export type TailwindCompatibilityColorRole = "color" | "background-color" | "border-color";

export interface TailwindCompatibilityColorWitness {
  readonly token: string;
  readonly property: TailwindCompatibilityColorRole;
  readonly truecolor: string;
  readonly ansi256: string;
}

/**
 * Independent literal witnesses for the 100 opaque Tailwind palette colors in the
 * pinned compatibility manifest. Values are transcribed from
 * spec/tailwind-compat-tailwind-theme.css and the standard xterm 256 RGB table
 * (indices 16-255).
 *
 * Keep this fixture literal: compatibility expectations must not call production
 * Tailwind conversion or quantization code at runtime.
 */
export const TAILWIND_COLOR_WITNESSES: readonly TailwindCompatibilityColorWitness[] = Object.freeze(
  [
    Object.freeze({
      token: "bg-black",
      property: "background-color",
      truecolor: "black",
      ansi256: "black",
    }),
    Object.freeze({
      token: "bg-white",
      property: "background-color",
      truecolor: "white",
      ansi256: "white",
    }),
    Object.freeze({
      token: "bg-gray-100",
      property: "background-color",
      truecolor: "truecolor:f3f4f6",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-gray-200",
      property: "background-color",
      truecolor: "truecolor:e5e7eb",
      ansi256: "ansi256:254",
    }),
    Object.freeze({
      token: "bg-gray-300",
      property: "background-color",
      truecolor: "truecolor:d1d5dc",
      ansi256: "ansi256:188",
    }),
    Object.freeze({
      token: "bg-gray-400",
      property: "background-color",
      truecolor: "truecolor:99a1af",
      ansi256: "ansi256:247",
    }),
    Object.freeze({
      token: "bg-gray-500",
      property: "background-color",
      truecolor: "truecolor:6a7282",
      ansi256: "ansi256:243",
    }),
    Object.freeze({
      token: "bg-gray-600",
      property: "background-color",
      truecolor: "truecolor:4a5565",
      ansi256: "ansi256:240",
    }),
    Object.freeze({
      token: "bg-gray-700",
      property: "background-color",
      truecolor: "truecolor:364153",
      ansi256: "ansi256:238",
    }),
    Object.freeze({
      token: "bg-gray-800",
      property: "background-color",
      truecolor: "truecolor:1e2939",
      ansi256: "ansi256:235",
    }),
    Object.freeze({
      token: "bg-gray-900",
      property: "background-color",
      truecolor: "truecolor:101828",
      ansi256: "ansi256:234",
    }),
    Object.freeze({
      token: "bg-red-100",
      property: "background-color",
      truecolor: "truecolor:ffe2e2",
      ansi256: "ansi256:224",
    }),
    Object.freeze({
      token: "bg-red-200",
      property: "background-color",
      truecolor: "truecolor:ffc9c9",
      ansi256: "ansi256:224",
    }),
    Object.freeze({
      token: "bg-red-300",
      property: "background-color",
      truecolor: "truecolor:ffa2a2",
      ansi256: "ansi256:217",
    }),
    Object.freeze({
      token: "bg-red-400",
      property: "background-color",
      truecolor: "truecolor:ff6467",
      ansi256: "ansi256:203",
    }),
    Object.freeze({
      token: "bg-red-500",
      property: "background-color",
      truecolor: "truecolor:fb2c36",
      ansi256: "ansi256:197",
    }),
    Object.freeze({
      token: "bg-red-600",
      property: "background-color",
      truecolor: "truecolor:e7000b",
      ansi256: "ansi256:160",
    }),
    Object.freeze({
      token: "bg-red-700",
      property: "background-color",
      truecolor: "truecolor:c10007",
      ansi256: "ansi256:124",
    }),
    Object.freeze({
      token: "bg-red-800",
      property: "background-color",
      truecolor: "truecolor:9f0712",
      ansi256: "ansi256:124",
    }),
    Object.freeze({
      token: "bg-red-900",
      property: "background-color",
      truecolor: "truecolor:82181a",
      ansi256: "ansi256:88",
    }),
    Object.freeze({
      token: "bg-orange-100",
      property: "background-color",
      truecolor: "truecolor:ffedd4",
      ansi256: "ansi256:230",
    }),
    Object.freeze({
      token: "bg-orange-200",
      property: "background-color",
      truecolor: "truecolor:ffd6a7",
      ansi256: "ansi256:223",
    }),
    Object.freeze({
      token: "bg-orange-300",
      property: "background-color",
      truecolor: "truecolor:ffb86a",
      ansi256: "ansi256:215",
    }),
    Object.freeze({
      token: "bg-orange-400",
      property: "background-color",
      truecolor: "truecolor:ff8904",
      ansi256: "ansi256:208",
    }),
    Object.freeze({
      token: "bg-orange-500",
      property: "background-color",
      truecolor: "truecolor:ff6900",
      ansi256: "ansi256:202",
    }),
    Object.freeze({
      token: "bg-orange-600",
      property: "background-color",
      truecolor: "truecolor:f54900",
      ansi256: "ansi256:202",
    }),
    Object.freeze({
      token: "bg-orange-700",
      property: "background-color",
      truecolor: "truecolor:ca3500",
      ansi256: "ansi256:166",
    }),
    Object.freeze({
      token: "bg-orange-800",
      property: "background-color",
      truecolor: "truecolor:9f2d00",
      ansi256: "ansi256:124",
    }),
    Object.freeze({
      token: "bg-orange-900",
      property: "background-color",
      truecolor: "truecolor:7e2a0c",
      ansi256: "ansi256:88",
    }),
    Object.freeze({
      token: "bg-yellow-100",
      property: "background-color",
      truecolor: "truecolor:fef9c2",
      ansi256: "ansi256:229",
    }),
    Object.freeze({
      token: "bg-yellow-200",
      property: "background-color",
      truecolor: "truecolor:fff085",
      ansi256: "ansi256:228",
    }),
    Object.freeze({
      token: "bg-yellow-300",
      property: "background-color",
      truecolor: "truecolor:ffdf20",
      ansi256: "ansi256:220",
    }),
    Object.freeze({
      token: "bg-yellow-400",
      property: "background-color",
      truecolor: "truecolor:fdc700",
      ansi256: "ansi256:220",
    }),
    Object.freeze({
      token: "bg-yellow-500",
      property: "background-color",
      truecolor: "truecolor:f0b100",
      ansi256: "ansi256:214",
    }),
    Object.freeze({
      token: "bg-yellow-600",
      property: "background-color",
      truecolor: "truecolor:d08700",
      ansi256: "ansi256:172",
    }),
    Object.freeze({
      token: "bg-yellow-700",
      property: "background-color",
      truecolor: "truecolor:a65f00",
      ansi256: "ansi256:130",
    }),
    Object.freeze({
      token: "bg-yellow-800",
      property: "background-color",
      truecolor: "truecolor:894b00",
      ansi256: "ansi256:94",
    }),
    Object.freeze({
      token: "bg-yellow-900",
      property: "background-color",
      truecolor: "truecolor:733e0a",
      ansi256: "ansi256:58",
    }),
    Object.freeze({
      token: "bg-green-100",
      property: "background-color",
      truecolor: "truecolor:dcfce7",
      ansi256: "ansi256:194",
    }),
    Object.freeze({
      token: "bg-green-200",
      property: "background-color",
      truecolor: "truecolor:b9f8cf",
      ansi256: "ansi256:158",
    }),
    Object.freeze({
      token: "bg-green-300",
      property: "background-color",
      truecolor: "truecolor:7bf1a8",
      ansi256: "ansi256:121",
    }),
    Object.freeze({
      token: "bg-green-400",
      property: "background-color",
      truecolor: "truecolor:05df72",
      ansi256: "ansi256:41",
    }),
    Object.freeze({
      token: "bg-green-500",
      property: "background-color",
      truecolor: "truecolor:00c950",
      ansi256: "ansi256:41",
    }),
    Object.freeze({
      token: "bg-green-600",
      property: "background-color",
      truecolor: "truecolor:00a63e",
      ansi256: "ansi256:35",
    }),
    Object.freeze({
      token: "bg-green-700",
      property: "background-color",
      truecolor: "truecolor:008236",
      ansi256: "ansi256:29",
    }),
    Object.freeze({
      token: "bg-green-800",
      property: "background-color",
      truecolor: "truecolor:016630",
      ansi256: "ansi256:23",
    }),
    Object.freeze({
      token: "bg-green-900",
      property: "background-color",
      truecolor: "truecolor:0d542b",
      ansi256: "ansi256:22",
    }),
    Object.freeze({
      token: "bg-teal-100",
      property: "background-color",
      truecolor: "truecolor:cbfbf1",
      ansi256: "ansi256:195",
    }),
    Object.freeze({
      token: "bg-teal-200",
      property: "background-color",
      truecolor: "truecolor:96f7e4",
      ansi256: "ansi256:122",
    }),
    Object.freeze({
      token: "bg-teal-300",
      property: "background-color",
      truecolor: "truecolor:46ecd5",
      ansi256: "ansi256:86",
    }),
    Object.freeze({
      token: "bg-teal-400",
      property: "background-color",
      truecolor: "truecolor:00d5be",
      ansi256: "ansi256:43",
    }),
    Object.freeze({
      token: "bg-teal-500",
      property: "background-color",
      truecolor: "truecolor:00bba7",
      ansi256: "ansi256:37",
    }),
    Object.freeze({
      token: "bg-teal-600",
      property: "background-color",
      truecolor: "truecolor:009689",
      ansi256: "ansi256:30",
    }),
    Object.freeze({
      token: "bg-teal-700",
      property: "background-color",
      truecolor: "truecolor:00786f",
      ansi256: "ansi256:29",
    }),
    Object.freeze({
      token: "bg-teal-800",
      property: "background-color",
      truecolor: "truecolor:005f5a",
      ansi256: "ansi256:23",
    }),
    Object.freeze({
      token: "bg-teal-900",
      property: "background-color",
      truecolor: "truecolor:0b4f4a",
      ansi256: "ansi256:23",
    }),
    Object.freeze({
      token: "bg-blue-100",
      property: "background-color",
      truecolor: "truecolor:dbeafe",
      ansi256: "ansi256:189",
    }),
    Object.freeze({
      token: "bg-blue-200",
      property: "background-color",
      truecolor: "truecolor:bedbff",
      ansi256: "ansi256:153",
    }),
    Object.freeze({
      token: "bg-blue-300",
      property: "background-color",
      truecolor: "truecolor:8ec5ff",
      ansi256: "ansi256:117",
    }),
    Object.freeze({
      token: "bg-blue-400",
      property: "background-color",
      truecolor: "truecolor:51a2ff",
      ansi256: "ansi256:75",
    }),
    Object.freeze({
      token: "bg-blue-500",
      property: "background-color",
      truecolor: "truecolor:2b7fff",
      ansi256: "ansi256:33",
    }),
    Object.freeze({
      token: "bg-blue-600",
      property: "background-color",
      truecolor: "truecolor:155dfc",
      ansi256: "ansi256:27",
    }),
    Object.freeze({
      token: "bg-blue-700",
      property: "background-color",
      truecolor: "truecolor:1447e6",
      ansi256: "ansi256:26",
    }),
    Object.freeze({
      token: "bg-blue-800",
      property: "background-color",
      truecolor: "truecolor:193cb8",
      ansi256: "ansi256:25",
    }),
    Object.freeze({
      token: "bg-blue-900",
      property: "background-color",
      truecolor: "truecolor:1c398e",
      ansi256: "ansi256:24",
    }),
    Object.freeze({
      token: "bg-indigo-100",
      property: "background-color",
      truecolor: "truecolor:e0e7ff",
      ansi256: "ansi256:189",
    }),
    Object.freeze({
      token: "bg-indigo-200",
      property: "background-color",
      truecolor: "truecolor:c6d2ff",
      ansi256: "ansi256:189",
    }),
    Object.freeze({
      token: "bg-indigo-300",
      property: "background-color",
      truecolor: "truecolor:a3b3ff",
      ansi256: "ansi256:147",
    }),
    Object.freeze({
      token: "bg-indigo-400",
      property: "background-color",
      truecolor: "truecolor:7c86ff",
      ansi256: "ansi256:105",
    }),
    Object.freeze({
      token: "bg-indigo-500",
      property: "background-color",
      truecolor: "truecolor:615fff",
      ansi256: "ansi256:63",
    }),
    Object.freeze({
      token: "bg-indigo-600",
      property: "background-color",
      truecolor: "truecolor:4f39f6",
      ansi256: "ansi256:63",
    }),
    Object.freeze({
      token: "bg-indigo-700",
      property: "background-color",
      truecolor: "truecolor:432dd7",
      ansi256: "ansi256:56",
    }),
    Object.freeze({
      token: "bg-indigo-800",
      property: "background-color",
      truecolor: "truecolor:372aac",
      ansi256: "ansi256:55",
    }),
    Object.freeze({
      token: "bg-indigo-900",
      property: "background-color",
      truecolor: "truecolor:312c85",
      ansi256: "ansi256:54",
    }),
    Object.freeze({
      token: "bg-purple-100",
      property: "background-color",
      truecolor: "truecolor:f3e8ff",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-purple-200",
      property: "background-color",
      truecolor: "truecolor:e9d4ff",
      ansi256: "ansi256:189",
    }),
    Object.freeze({
      token: "bg-purple-300",
      property: "background-color",
      truecolor: "truecolor:dab2ff",
      ansi256: "ansi256:183",
    }),
    Object.freeze({
      token: "bg-purple-400",
      property: "background-color",
      truecolor: "truecolor:c27aff",
      ansi256: "ansi256:141",
    }),
    Object.freeze({
      token: "bg-purple-500",
      property: "background-color",
      truecolor: "truecolor:ad46ff",
      ansi256: "ansi256:135",
    }),
    Object.freeze({
      token: "bg-purple-600",
      property: "background-color",
      truecolor: "truecolor:9810fa",
      ansi256: "ansi256:93",
    }),
    Object.freeze({
      token: "bg-purple-700",
      property: "background-color",
      truecolor: "truecolor:8200db",
      ansi256: "ansi256:92",
    }),
    Object.freeze({
      token: "bg-purple-800",
      property: "background-color",
      truecolor: "truecolor:6e11b0",
      ansi256: "ansi256:55",
    }),
    Object.freeze({
      token: "bg-purple-900",
      property: "background-color",
      truecolor: "truecolor:59168b",
      ansi256: "ansi256:54",
    }),
    Object.freeze({
      token: "bg-pink-100",
      property: "background-color",
      truecolor: "truecolor:fce7f3",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-pink-200",
      property: "background-color",
      truecolor: "truecolor:fccee8",
      ansi256: "ansi256:224",
    }),
    Object.freeze({
      token: "bg-pink-300",
      property: "background-color",
      truecolor: "truecolor:fda5d5",
      ansi256: "ansi256:218",
    }),
    Object.freeze({
      token: "bg-pink-400",
      property: "background-color",
      truecolor: "truecolor:fb64b6",
      ansi256: "ansi256:205",
    }),
    Object.freeze({
      token: "bg-pink-500",
      property: "background-color",
      truecolor: "truecolor:f6339a",
      ansi256: "ansi256:204",
    }),
    Object.freeze({
      token: "bg-pink-600",
      property: "background-color",
      truecolor: "truecolor:e60076",
      ansi256: "ansi256:162",
    }),
    Object.freeze({
      token: "bg-pink-700",
      property: "background-color",
      truecolor: "truecolor:c6005c",
      ansi256: "ansi256:161",
    }),
    Object.freeze({
      token: "bg-pink-800",
      property: "background-color",
      truecolor: "truecolor:a3004c",
      ansi256: "ansi256:125",
    }),
    Object.freeze({
      token: "bg-pink-900",
      property: "background-color",
      truecolor: "truecolor:861043",
      ansi256: "ansi256:89",
    }),
    Object.freeze({
      token: "bg-blue-50",
      property: "background-color",
      truecolor: "truecolor:eff6ff",
      ansi256: "ansi256:231",
    }),
    Object.freeze({
      token: "bg-gray-50",
      property: "background-color",
      truecolor: "truecolor:f9fafb",
      ansi256: "ansi256:231",
    }),
    Object.freeze({
      token: "bg-green-50",
      property: "background-color",
      truecolor: "truecolor:f0fdf4",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-indigo-50",
      property: "background-color",
      truecolor: "truecolor:eef2ff",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-pink-50",
      property: "background-color",
      truecolor: "truecolor:fdf2f8",
      ansi256: "ansi256:231",
    }),
    Object.freeze({
      token: "bg-purple-50",
      property: "background-color",
      truecolor: "truecolor:faf5ff",
      ansi256: "ansi256:231",
    }),
    Object.freeze({
      token: "bg-red-50",
      property: "background-color",
      truecolor: "truecolor:fef2f2",
      ansi256: "ansi256:255",
    }),
    Object.freeze({
      token: "bg-yellow-50",
      property: "background-color",
      truecolor: "truecolor:fefce8",
      ansi256: "ansi256:230",
    }),
  ],
);

const BY_BACKGROUND_TOKEN = new Map(
  TAILWIND_COLOR_WITNESSES.map((witness) => [witness.token, witness]),
);

export function colorWitnessFor(
  token: string,
  property: string | null,
): TailwindCompatibilityColorWitness | null {
  const body = token.split(":").at(-1) ?? token;
  const prefix = body.startsWith("text-")
    ? "text-"
    : body.startsWith("border-")
      ? "border-"
      : "bg-";
  const expectedProperty =
    prefix === "text-" ? "color" : prefix === "border-" ? "border-color" : "background-color";
  if (property !== expectedProperty) return null;
  const witness = BY_BACKGROUND_TOKEN.get(`bg-${body.slice(prefix.length)}`);
  return witness === undefined ? null : { ...witness, token: body, property: expectedProperty };
}

export function colorWitnessValue(
  token: string,
  property: string | null,
  profile: TailwindCompatibilityProfile,
): string | null {
  const witness = colorWitnessFor(token, property);
  return witness?.[profile === "cell" ? "ansi256" : "truecolor"] ?? null;
}
