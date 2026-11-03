// Page 2: EmptyState, FailureState, LoadingState, Alert, Progress, Spinner, Gauge, Meter.
import { Alert, EmptyState, FailureState, LoadingState } from "sytui/ui";
import { column, row } from "./util.mjs";

export const surfacesPage = {
  title: "2 EmptyState, LoadingState, FailureState, Alert",
  render: () => [
    row([
      EmptyState({ message: "No results", description: "Try a different filter" }),
      LoadingState({ message: "Loading", description: "Fetching releases" }),
      FailureState({ message: "Request failed", description: "Retry in a moment" }),
    ]),
    column([
      Alert({ tone: "info", title: "Heads up", message: "A new version is available" }),
      Alert({ tone: "success", title: "Saved", message: "Changes were written" }),
      Alert({ tone: "warning", title: "Slow network", message: "Retrying in 5s" }),
      Alert({ tone: "danger", title: "Deploy failed", message: "Exit code 1", dismissible: true }),
    ]),
  ],
};
