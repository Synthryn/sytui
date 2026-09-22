use super::*;

fn color() -> NativeCustomPaintColor {
    NativeCustomPaintColor { red: 1, green: 2, blue: 3, alpha: None }
}

fn path_payload() -> NativeCustomPaintPayload {
    NativeCustomPaintPayload {
        kind: String::from("path"),
        color: None,
        text: None,
        commands: Some(vec![
            NativeCustomPaintPathCommand {
                kind: String::from("move-to"),
                point: Some(NativeCustomPaintPoint { x: 0, y: 1 }),
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
            NativeCustomPaintPathCommand {
                kind: String::from("line-to"),
                point: Some(NativeCustomPaintPoint { x: 4, y: 0 }),
                control: None,
                control_a: None,
                control_b: None,
                to: None,
            },
        ]),
        fill: Some(color()),
    }
}

fn request(payload: NativeCustomPaintPayload) -> NativeCustomPaintNodeRequest {
    NativeCustomPaintNodeRequest {
        id: String::from("charts.sparkline"),
        revision: String::from("0.1"),
        payload,
        bounds: NativeCustomPaintRect { x: 0, y: 0, width: 8, height: 4 },
        clip: Some(NativeCustomPaintRect { x: 2, y: 1, width: 4, height: 2 }),
        damage: NativeCustomPaintRect { x: 0, y: 0, width: 8, height: 4 },
        semantics: NativeCustomPaintSemantics {
            role: String::from("graphic"),
            label: String::from("sparkline"),
            value: Some(String::from("42")),
            description: None,
        },
    }
}

fn registration() -> NativeCustomPaintRegistrationInput {
    NativeCustomPaintRegistrationInput {
        id: String::from("charts.sparkline"),
        revision: String::from("0.1"),
        payload: String::from("path"),
        fallback: Some(NativeCustomPaintFallback {
            kind: String::from("cell"),
            cell: Some(NativeCustomPaintCellFallback {
                kind: String::from("solid"),
                color: Some(color()),
                text: None,
                foreground: None,
                background: None,
            }),
            capability: None,
        }),
    }
}

#[test]
fn registration_and_node_are_engine_admitted() {
    let registry = NativeCustomPaintRegistry::new();
    let registered = registry.register_record(registration()).expect("registration");
    assert_eq!(registered.contract_id, "sytui.custom-paint");
    let node = registry.instantiate_record(request(path_payload()), false).expect("node");
    assert_eq!(node.id, "charts.sparkline");
    assert_eq!(node.revision, "0.1");
    assert_eq!(node.visible_bounds.map(|rect| (rect.x, rect.y)), Some((2, 1)));
    assert!(node.registered);
    assert_eq!(node.fallback.as_ref().map(|fallback| fallback.kind.as_str()), Some("cell"));
}

#[test]
fn malformed_revision_identity_payload_bounds_and_capability_fail_closed() {
    let registry = NativeCustomPaintRegistry::new();
    assert!(
        registry
            .register_record(NativeCustomPaintRegistrationInput {
                revision: String::from("0.2"),
                ..registration()
            })
            .is_err()
    );
    assert!(
        registry
            .register_record(NativeCustomPaintRegistrationInput {
                id: String::from("bad identity!"),
                ..registration()
            })
            .is_err()
    );
    assert!(
        registry
            .register_record(NativeCustomPaintRegistrationInput {
                fallback: Some(NativeCustomPaintFallback {
                    kind: String::from("unsupported"),
                    cell: None,
                    capability: Some(String::from("sixel")),
                }),
                ..registration()
            })
            .is_err()
    );
    registry.register_record(registration()).expect("registration");
    assert!(
        registry
            .instantiate_record(
                request(NativeCustomPaintPayload {
                    kind: String::from("text"),
                    color: None,
                    text: Some(String::from("wrong schema")),
                    commands: None,
                    fill: None,
                }),
                false
            )
            .is_err()
    );
    assert!(
        registry
            .instantiate_record(
                NativeCustomPaintNodeRequest {
                    bounds: NativeCustomPaintRect {
                        width: 0,
                        height: 0,
                        ..request(path_payload()).bounds
                    },
                    ..request(path_payload())
                },
                false
            )
            .is_err()
    );
}
