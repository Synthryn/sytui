use serde_json::Value;
use sytui_protocol::{
    COMPONENT_CATALOGUE, COMPONENT_CATALOGUE_CONTRACT_ID, COMPONENT_CATALOGUE_HASH,
    COMPONENT_CATALOGUE_REVISION,
};

const ARTIFACT: &str = include_str!("../../../spec/sytui/component-catalogue.json");

#[test]
fn generated_metadata_matches_the_canonical_manifest() {
    let artifact: Value = serde_json::from_str(ARTIFACT).expect("component catalogue JSON");
    assert_eq!(artifact["contractId"], COMPONENT_CATALOGUE_CONTRACT_ID);
    assert_eq!(artifact["revision"], COMPONENT_CATALOGUE_REVISION);
    assert_eq!(artifact["hash"], COMPONENT_CATALOGUE_HASH);

    let components = artifact["components"].as_array().expect("component metadata");
    assert_eq!(components.len(), COMPONENT_CATALOGUE.len());
    for (value, generated) in components.iter().zip(COMPONENT_CATALOGUE) {
        assert_eq!(value["name"], generated.name);
        assert_eq!(value["aliases"], json_strings(generated.aliases));
        assert_eq!(value["group"], generated.group);
        assert_eq!(value["props"], json_strings(generated.props));
        assert_eq!(value["states"], json_strings(generated.states));
        assert_eq!(value["parts"], json_strings(generated.parts));
        assert_eq!(value["dataAttributes"], json_strings(generated.data_attributes));
        assert_eq!(value["events"], json_strings(generated.events));
        assert_eq!(value["semantics"], json_strings(generated.semantics));
        assert_eq!(
            value["recipes"]["default"],
            serde_json::to_value(generated.recipes.default).expect("recipe is JSON-compatible")
        );
        assert_eq!(value["recipes"]["precedence"], json_strings(generated.recipes.precedence));
    }
}

#[test]
fn generated_lookup_accepts_names_and_aliases() {
    for entry in COMPONENT_CATALOGUE {
        assert_eq!(sytui_protocol::component_catalogue_entry(entry.name), Some(entry));
        for alias in entry.aliases {
            assert_eq!(sytui_protocol::component_catalogue_entry(alias), Some(entry));
        }
    }
}

fn json_strings(values: &[&str]) -> Value {
    serde_json::to_value(values).expect("metadata strings are JSON-compatible")
}
