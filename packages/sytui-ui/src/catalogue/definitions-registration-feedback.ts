import { Alert, ConfirmDialog, Toast } from "../feedback.ts";
import { Gauge } from "../gauge.ts";
import { Progress } from "../progress.ts";
import { EmptyState, FailureState, LoadingState } from "../states.ts";
import { ToastStack } from "../toast-stack.ts";
import {
  Accordion,
  Badge,
  Divider,
  Meter,
  Pagination,
  Spinner,
  Tooltip,
} from "../catalogue-phase2.ts";
import { StatusBar } from "./status.ts";
import { component, withCatalogueStateMetadata } from "./registry-support.ts";
import { GAUGE_PROPS, PROGRESS_PROPS } from "./rich-content-props.ts";
import {
  METER_PROPS,
  PAGINATION_PROPS,
  SPINNER_PROPS,
  STATE_HELPER_PROPS,
} from "./public-props.ts";
import { STATUS_BAR_PROPS } from "./s16-props.ts";
import {
  collectionStates,
  feedbackStates,
  interactiveStates,
  sampleText,
} from "./definitions-model.ts";
import { STATUS_STATE_DEFINITION } from "./lifecycle-state-definitions.ts";
import type { CatalogueDefinition } from "./registry-types.ts";

const STATE_HELPER_DATA_ATTRIBUTES = [
  "data-part",
  "data-state",
  "data-loading",
  "data-failure",
] as const;
const EMPTY_STATE_CONTRACT = withCatalogueStateMetadata(
  "EmptyState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);
const LOADING_STATE_CONTRACT = withCatalogueStateMetadata(
  "LoadingState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);
const FAILURE_STATE_CONTRACT = withCatalogueStateMetadata(
  "FailureState",
  "feedback",
  STATE_HELPER_PROPS,
  feedbackStates,
  STATE_HELPER_DATA_ATTRIBUTES,
);

export const feedbackDefinitions: readonly CatalogueDefinition[] = [
  component(Alert, "Alert", "feedback", ["message", "tone", "label"], feedbackStates, {
    message: "Ready",
  }),
  component(
    ConfirmDialog,
    "ConfirmDialog",
    "feedback",
    ["message", "open", "severity"],
    feedbackStates,
    { message: "Continue?", open: true },
  ),
  component(
    Toast,
    "Toast",
    "feedback",
    ["message", "tone", "label", "open", "dismissible", "reducedMotion", "partStyles"],
    feedbackStates,
    { message: "Saved", columns: 80 },
  ),
  component(
    ToastStack,
    "ToastStack",
    "feedback",
    ["items", "columns", "emptyLabel", "reducedMotion", "partStyles"],
    feedbackStates,
    { items: [], columns: 80 },
  ),
  component(Progress, "Progress", "feedback", PROGRESS_PROPS, feedbackStates, {
    value: 50,
    columns: 80,
  }),
  component(Gauge, "Gauge", "feedback", GAUGE_PROPS, feedbackStates, { value: 50, columns: 80 }),
  component(StatusBar, "StatusBar", "feedback", STATUS_BAR_PROPS, feedbackStates, {
    items: [],
  }),
  STATUS_STATE_DEFINITION,
  component(
    EmptyState,
    "EmptyState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Nothing here" },
    { message: "Nothing here" },
    [],
    undefined,
    EMPTY_STATE_CONTRACT,
  ),
  component(
    LoadingState,
    "LoadingState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Loading" },
    { message: "Loading" },
    [],
    undefined,
    LOADING_STATE_CONTRACT,
  ),
  component(
    FailureState,
    "FailureState",
    "feedback",
    STATE_HELPER_PROPS,
    feedbackStates,
    { message: "Unavailable" },
    { message: "Unavailable" },
    [],
    undefined,
    FAILURE_STATE_CONTRACT,
  ),
  component(
    Badge,
    "Badge",
    "feedback",
    [
      "children",
      "label",
      "count",
      "maxCount",
      "tone",
      "status",
      "variant",
      "removable",
      "disabled",
      "focusable",
      "noColor",
      "partStyles",
    ],
    feedbackStates,
    { label: "New", columns: 80 },
  ),
  component(Divider, "Divider", "feedback", ["orientation", "length", "columns"], feedbackStates, {
    columns: 80,
  }),
  component(Spinner, "Spinner", "feedback", SPINNER_PROPS, feedbackStates, { label: "Loading" }),
  component(
    Meter,
    "Meter",
    "feedback",
    METER_PROPS,
    feedbackStates,
    {
      value: 0.5,
      columns: 80,
    },
    { value: 0.5, columns: 80 },
  ),
  component(
    Pagination,
    "Pagination",
    "feedback",
    PAGINATION_PROPS,
    collectionStates,
    {
      page: 1,
      pageCount: 1,
      columns: 80,
    },
    { page: 1, pageCount: 1, columns: 80 },
  ),
  component(
    Accordion,
    "Accordion",
    "feedback",
    ["items", "expandedIds"],
    collectionStates,
    {
      items: [],
    },
    { items: [] },
  ),
  component(
    Tooltip,
    "Tooltip",
    "feedback",
    ["content", "label", "open", "controller", "reducedMotion", "children"],
    interactiveStates,
    { id: "tooltip-example", content: "Help", open: true, children: sampleText },
    { id: "tooltip-example", content: "Help", open: true, children: "More details" },
    [],
    undefined,
    undefined,
    `<Tooltip id="tooltip-example" content="Help" open>
  More details
</Tooltip>`,
  ),
];
