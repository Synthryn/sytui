use serde_json::Value;
use sytui_protocol::{
    ACCESSIBILITY_CONTRACT_REVISION, SemanticRole, SemanticStateKey, SemanticStateSupport,
};

const ARTIFACT: &str = include_str!("../../../spec/sytui/semantic-contract.json");

fn policy_state(policy: sytui_protocol::SemanticRolePolicy, key: &str) -> SemanticStateSupport {
    match key {
        "checked" => policy.checked(),
        "disabled" => policy.disabled(),
        "expanded" => policy.expanded(),
        "selected" => policy.selected(),
        "invalid" => policy.invalid(),
        "pressed" => policy.pressed(),
        "readOnly" => policy.read_only(),
        "required" => policy.required(),
        _ => SemanticStateSupport::Unsupported,
    }
}

fn state_key(value: Option<&str>) -> Option<SemanticStateKey> {
    match value.unwrap_or("") {
        "checked" => Some(SemanticStateKey::Checked),
        "disabled" => Some(SemanticStateKey::Disabled),
        "expanded" => Some(SemanticStateKey::Expanded),
        "selected" => Some(SemanticStateKey::Selected),
        "invalid" => Some(SemanticStateKey::Invalid),
        "pressed" => Some(SemanticStateKey::Pressed),
        "readOnly" => Some(SemanticStateKey::ReadOnly),
        "required" => Some(SemanticStateKey::Required),
        _ => None,
    }
}

#[test]
fn generated_artifact_matches_the_rust_role_policy() {
    let artifact: Value = serde_json::from_str(ARTIFACT).expect("semantic artifact JSON");
    assert_eq!(artifact["authority"]["owner"], "sytui-protocol");
    assert_eq!(artifact["authority"]["revision"], ACCESSIBILITY_CONTRACT_REVISION);

    let roles = artifact["roles"].as_array().expect("semantic roles");
    assert_eq!(roles.len(), SemanticRole::ALL.len());
    for (role_value, expected_role) in roles.iter().zip(SemanticRole::ALL) {
        let role_name = role_value["role"].as_str().expect("semantic role name");
        assert_eq!(SemanticRole::parse(role_name), Some(expected_role));
        let policy = expected_role.policy();
        assert_eq!(policy.role(), expected_role);
        assert_eq!(state_key(role_value["primaryState"].as_str()), policy.primary_state());
        for key in [
            "checked", "disabled", "expanded", "invalid", "pressed", "readOnly", "required",
            "selected",
        ] {
            assert_eq!(
                role_value["state"][key],
                policy_state(policy, key).as_str(),
                "state support for {role_name}.{key}"
            );
        }
        assert_eq!(role_value["defaultLive"], policy.default_live().as_str());
    }

    for fixture in artifact["fixtures"].as_array().expect("semantic fixtures") {
        let role = fixture["semantic"]["role"].as_str().expect("fixture role");
        assert!(SemanticRole::parse(role).is_some(), "fixture role {role} is unsupported");
        assert!(!fixture["semantic"]["name"].as_str().unwrap_or("").trim().is_empty());
        assert!(fixture["disclosure"]["cell"].as_bool().unwrap_or(false));
        assert!(fixture["disclosure"]["nativeText"].as_bool().unwrap_or(false));
        assert!(fixture["disclosure"]["raster"].as_bool().unwrap_or(false));
    }
}
