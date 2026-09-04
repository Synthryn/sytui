import { Avatar } from "../avatar.ts";
import { Combobox } from "../combobox.ts";
import { RadioGroup } from "../radio-group.ts";
import { component } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { AVATAR_PROPS, COMBOBOX_PROPS, RADIO_GROUP_PROPS } from "./s16-props.ts";

export function s16FollowupDefinitions(
  contentStates: readonly string[],
  collectionStates: readonly string[],
): readonly CatalogueDefinition[] {
  return [
    component(Avatar, "Avatar", "content", AVATAR_PROPS, contentStates, {
      alt: "User",
      initials: "U",
      size: 2,
    }),
    component(RadioGroup, "RadioGroup", "forms", RADIO_GROUP_PROPS, collectionStates, {
      items: [],
    }),
    component(Combobox, "Combobox", "forms", COMBOBOX_PROPS, collectionStates, {
      items: [],
      columns: 80,
    }),
  ];
}
