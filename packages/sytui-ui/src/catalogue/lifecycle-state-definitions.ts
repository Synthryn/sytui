import { StatusState } from "../states.ts";
import { imageImplementation, mediaImplementation } from "./definitions-lookup.ts";
import { contentStates } from "./definitions-model.ts";
import { definition, example, withCatalogueStateMetadata } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { MEDIA_PROPS } from "./rich-content-props.ts";
import { STATUS_STATE_PROPS } from "./public-props.ts";

export const MEDIA_STATES = [...contentStates, "loading", "failure"] as const;
export const MEDIA_DATA_ATTRIBUTES = [
  "data-part",
  "data-state",
  "data-empty",
  "data-truncated",
  "data-loading",
  "data-failure",
] as const;

const MEDIA_CONTRACT = withCatalogueStateMetadata(
  "Media",
  "content",
  MEDIA_PROPS,
  MEDIA_STATES,
  MEDIA_DATA_ATTRIBUTES,
);
const IMAGE_CONTRACT = withCatalogueStateMetadata(
  "Image",
  "content",
  MEDIA_PROPS,
  MEDIA_STATES,
  MEDIA_DATA_ATTRIBUTES,
);

export const MEDIA_STATE_DEFINITIONS: readonly CatalogueDefinition[] = [
  definition(
    mediaImplementation,
    "Media",
    "content",
    "Media component.",
    MEDIA_PROPS,
    MEDIA_STATES,
    [
      example(
        mediaImplementation,
        "Media",
        '<Media alt="Build preview" bounds={{ columns: 8, rows: 3 }} fallback="No preview" />',
        { alt: "Build preview", bounds: { columns: 8, rows: 3 }, fallback: "No preview" },
        undefined,
        undefined,
        "empty",
        "Empty preview",
      ),
      example(
        mediaImplementation,
        "Media",
        '<Media alt="Build preview" bounds={{ columns: 8, rows: 3 }} loading={true} loadingLabel="Loading preview..." />',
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
        mediaImplementation,
        "Media",
        '<Media alt="Build preview" bounds={{ columns: 8, rows: 3 }} error="decoder unavailable" errorLabel="Preview unavailable" />',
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
    MEDIA_CONTRACT,
  ),
  definition(
    imageImplementation,
    "Image",
    "content",
    "Image component.",
    MEDIA_PROPS,
    MEDIA_STATES,
    [
      example(
        imageImplementation,
        "Image",
        '<Image alt="Build preview" bounds={{ columns: 8, rows: 3 }} fallback="No preview" />',
        { alt: "Build preview", bounds: { columns: 8, rows: 3 }, fallback: "No preview" },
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
  "StatusState component.",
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
