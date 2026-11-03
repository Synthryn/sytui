import { Avatar } from "../avatar.ts";
import { Combobox } from "../combobox.ts";
import { RadioGroup } from "../radio-group.ts";
import { MEDIA_DATA_ATTRIBUTES } from "./lifecycle-state-definitions.ts";
import { component, definition, example, withCatalogueStateMetadata } from "./registry-support.ts";
import type { CatalogueDefinition } from "./registry-types.ts";
import { AVATAR_PROPS, COMBOBOX_PROPS, RADIO_GROUP_PROPS } from "./s16-props.ts";

export function s16FollowupDefinitions(
  contentStates: readonly string[],
  collectionStates: readonly string[],
): readonly CatalogueDefinition[] {
  return [
    definition(
      Avatar,
      "Avatar",
      "content",
      AVATAR_PROPS,
      contentStates,
      [
        example(
          Avatar,
          "Avatar",
          '<Avatar alt="Alex Kim" initials="AK" size={2} shape="circle" />',
          { alt: "Alex Kim", initials: "AK", size: 2, shape: "circle" },
          undefined,
          undefined,
          "empty",
          "Fallback initials",
        ),
        example(
          Avatar,
          "Avatar",
          '<Avatar alt="Alex Kim" loading={true} loadingLabel="Loading profile..." size={2} />',
          { alt: "Alex Kim", loading: true, loadingLabel: "Loading profile...", size: 2 },
          undefined,
          undefined,
          "loading",
          "Loading profile",
        ),
        example(
          Avatar,
          "Avatar",
          '<Avatar alt="Alex Kim" error="image decoder unavailable" errorLabel="Profile image unavailable" size={2} />',
          {
            alt: "Alex Kim",
            error: "image decoder unavailable",
            errorLabel: "Profile image unavailable",
            size: 2,
          },
          undefined,
          undefined,
          "failure",
          "Unavailable profile",
        ),
      ],
      [],
      withCatalogueStateMetadata(
        "Avatar",
        "content",
        AVATAR_PROPS,
        contentStates,
        MEDIA_DATA_ATTRIBUTES,
      ),
    ),
    component(
      RadioGroup,
      "RadioGroup",
      "forms",
      RADIO_GROUP_PROPS,
      collectionStates,
      {
        items: [],
      },
      { items: [] },
    ),
    component(
      Combobox,
      "Combobox",
      "forms",
      COMBOBOX_PROPS,
      collectionStates,
      {
        items: [],
        columns: 80,
      },
      { items: [], columns: 80 },
    ),
  ];
}
