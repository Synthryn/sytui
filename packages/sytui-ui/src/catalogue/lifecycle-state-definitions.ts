import { StatusState } from "../states.ts";
import { imageImplementation } from "./definitions-lookup.ts";
import { contentStates } from "./definitions-model.ts";
import { definition, example, withCatalogueStateMetadata } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { IMAGE_PROPS } from "./rich-content-props.ts";
import { STATUS_STATE_PROPS } from "./public-props.ts";

export const IMAGE_STATES = [...contentStates, "loading", "failure"] as const;
export const IMAGE_DATA_ATTRIBUTES = [
  "data-part",
  "data-state",
  "data-empty",
  "data-truncated",
  "data-loading",
  "data-failure",
] as const;

const IMAGE_CONTRACT = withCatalogueStateMetadata(
  "Image",
  "content",
  IMAGE_PROPS,
  IMAGE_STATES,
  IMAGE_DATA_ATTRIBUTES,
);

export const IMAGE_STATE_DEFINITIONS: readonly CatalogueDefinition[] = [
  definition(
    imageImplementation,
    "Image",
    "content",
    IMAGE_PROPS,
    IMAGE_STATES,
    [
      example(
        imageImplementation,
        "Image",
        '<Image alt="Build preview" bounds={{ columns: 8, rows: 3 }} cellFallback="No preview" />',
        { alt: "Build preview", bounds: { columns: 8, rows: 3 }, cellFallback: "No preview" },
        undefined,
        undefined,
        "empty",
        "Empty preview",
      ),
      example(
        imageImplementation,
        "Image",
        '<Image alt="Build preview" bounds={{ columns: 8, rows: 3 }} loading={true} loadingLabel="Loading preview..." />',
        {
          alt: "Build preview",
          bounds: { columns: 8, rows: 3 },
          loading: true,
          loadingLabel: "Loading preview...",
        },
        undefined,
        undefined,
        "loading",
        "Loading preview",
      ),
      example(
        imageImplementation,
        "Image",
        '<Image alt="Build preview" bounds={{ columns: 8, rows: 3 }} error="decoder unavailable" errorLabel="Preview unavailable" />',
        {
          alt: "Build preview",
          bounds: { columns: 8, rows: 3 },
          error: "decoder unavailable",
          errorLabel: "Preview unavailable",
        },
        undefined,
        undefined,
        "failure",
        "Failed preview",
      ),
    ],
    [],
    IMAGE_CONTRACT,
  ),
];

const STATUS_STATE_STATES = ["default", "empty", "loading", "failure"] as const;
const STATUS_STATE_CONTRACT = withCatalogueStateMetadata(
  "StatusState",
  "feedback",
  STATUS_STATE_PROPS,
  STATUS_STATE_STATES,
  ["data-part", "data-state", "data-empty", "data-loading", "data-failure"],
);

export const STATUS_STATE_DEFINITION: CatalogueDefinition = definition(
  StatusState,
  "StatusState",
  "feedback",
  STATUS_STATE_PROPS,
  STATUS_STATE_STATES,
  [
    example(
      StatusState,
      "StatusState",
      '<StatusState kind="empty" label="Job results" message="No matching jobs" description="Try removing filters" />',
      {
        kind: "empty",
        label: "Job results",
        message: "No matching jobs",
        description: "Try removing filters",
      },
      undefined,
      undefined,
      "empty",
      "Empty results",
    ),
    example(
      StatusState,
      "StatusState",
      '<StatusState kind="loading" label="Job results" message="Loading jobs..." />',
      { kind: "loading", label: "Job results", message: "Loading jobs..." },
      undefined,
      undefined,
      "loading",
      "Loading results",
    ),
    example(
      StatusState,
      "StatusState",
      '<StatusState kind="failure" label="Job results" message="Jobs unavailable" description="Retry the request" />',
      {
        kind: "failure",
        label: "Job results",
        message: "Jobs unavailable",
        description: "Retry the request",
      },
      undefined,
      undefined,
      "failure",
      "Failed results",
    ),
  ],
  [],
  STATUS_STATE_CONTRACT,
);
