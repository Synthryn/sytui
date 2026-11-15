use super::*;

pub(super) fn assert_rio_terminal_fixture(fixture: &Value) {
    let Some(terminal) = fixture.get("terminal").and_then(Value::as_object) else {
        assert!(fixture.get("terminal").is_some(), "Rio fixture terminal identity is missing");
        return;
    };
    let Some(executable) = terminal.get("executable").and_then(Value::as_object) else {
        assert!(terminal.get("executable").is_some(), "Rio fixture executable identity is missing");
        return;
    };
    assert_eq!(fixture.get("schema").and_then(Value::as_str), Some("sytui.rio.pty-evidence.v1"));
    assert_eq!(terminal.get("version").and_then(Value::as_str), Some(RIO_VERSION));
    assert_eq!(terminal.get("bundle_build").and_then(Value::as_str), Some(RIO_BUILD));
    assert_eq!(terminal.get("platform").and_then(Value::as_str), Some(RIO_PLATFORM));
    assert_eq!(terminal.get("route").and_then(Value::as_str), Some(RIO_ROUTE));
    assert_eq!(terminal.get("darwin_release").and_then(Value::as_str), Some("25.2.0"));
    assert_eq!(terminal.get("source_tag").and_then(Value::as_str), Some("v0.5.27"));
    assert_eq!(terminal.get("source_commit").and_then(Value::as_str), Some(RIO_TAG_COMMIT));
    assert_eq!(
        executable.get("path").and_then(Value::as_str),
        Some("/Applications/rio.app/Contents/MacOS/rio")
    );
    assert_eq!(executable.get("cli_path").and_then(Value::as_str), Some("/opt/homebrew/bin/rio"));
    assert_eq!(
        executable.get("sha256").and_then(Value::as_str),
        Some("951c9b510141b3ce33bcedb55de27bde4317c84df429a10d72a9c66811bfa6f2")
    );
}

pub(super) fn assert_rio_session_fixture(fixture: &Value) {
    let Some(session) = fixture.get("session").and_then(Value::as_object) else {
        assert!(fixture.get("session").is_some(), "Rio fixture session identity is missing");
        return;
    };
    assert_eq!(session.get("id").and_then(Value::as_str), Some("rio-0.5.27-macos-arm64-pty-7"));
    assert_eq!(session.get("generation").and_then(Value::as_u64), Some(7));
    assert_eq!(session.get("term").and_then(Value::as_str), Some("xterm-rio"));
    assert_eq!(session.get("term_program").and_then(Value::as_str), Some("rio"));
    assert_eq!(session.get("term_program_version").and_then(Value::as_str), Some(RIO_VERSION));
    assert_eq!(
        session.get("trace_sha256").and_then(Value::as_str),
        Some("cc4bb4018e467a47e8bb494732136a37ccb194043c76490906fbb4c913d83988")
    );
    assert_eq!(session["geometry"]["columns"].as_u64(), Some(99));
    assert_eq!(session["geometry"]["rows"].as_u64(), Some(26));
    assert_eq!(session["geometry_after_resize"]["columns"].as_u64(), Some(72));
    assert_eq!(session["geometry_after_resize"]["rows"].as_u64(), Some(18));
}

pub(super) fn assert_rio_visual_witnesses(fixture: &Value) {
    let Some(witnesses) = fixture.get("visual_witnesses").and_then(Value::as_object) else {
        assert!(fixture.get("visual_witnesses").is_some(), "Rio visual witnesses are missing");
        return;
    };
    for (name, file, hash, session_id, conclusive) in [
        (
            "general",
            "rio-visual-capture9-window.png",
            RIO_GENERAL_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-general-66057",
            false,
        ),
        (
            "crop",
            "rio-feature-crop.png",
            RIO_CROP_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-crop-83821",
            true,
        ),
        (
            "offset",
            "rio-feature-offset.png",
            RIO_OFFSET_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-offset-85261",
            true,
        ),
        (
            "z",
            "rio-feature-z.png",
            RIO_Z_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-z-85453",
            false,
        ),
        (
            "placeholder",
            "rio-feature-placeholder.png",
            RIO_PLACEHOLDER_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-placeholder-86153",
            false,
        ),
        (
            "replacement",
            "rio-feature-replacement3b.png",
            RIO_REPLACEMENT_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-replacement-2258",
            false,
        ),
    ] {
        let witness = witnesses.get(name).and_then(Value::as_object);
        assert!(witness.is_some(), "missing Rio visual witness {name}");
        if let Some(witness) = witness {
            assert_eq!(witness.get("file").and_then(Value::as_str), Some(file));
            assert_eq!(witness.get("sha256").and_then(Value::as_str), Some(hash));
            assert_eq!(witness.get("session_id").and_then(Value::as_str), Some(session_id));
            assert_eq!(witness.get("conclusive").and_then(Value::as_bool), Some(conclusive));
            assert!(witness.get("observation").and_then(Value::as_str).is_some());
        }
    }
}

pub(super) fn assert_rio_feature_fixture(fixture: &Value) {
    let Some(features) = fixture.get("features").and_then(Value::as_array) else {
        assert!(fixture.get("features").is_some(), "Rio feature vector is missing");
        return;
    };
    assert_eq!(features.len(), RIO_FEATURE_COUNT);
    let observed = RioProfileFixture::observed(7);
    for (index, feature) in RioFeature::ALL.into_iter().enumerate() {
        assert_eq!(features[index].get("name").and_then(Value::as_str), Some(feature.name()));
        let entry = rio_fixture_feature(fixture, feature);
        assert!(entry.is_some(), "missing Rio feature {}", feature.name());
        let Some(entry) = entry else { continue };
        assert_eq!(entry.get("name").and_then(Value::as_str), Some(feature.name()));
        assert_eq!(
            entry.get("protocol_session_id").and_then(Value::as_str),
            Some("rio-0.5.27-macos-arm64-pty-7")
        );
        assert_eq!(
            entry.get("visual_session_id").and_then(Value::as_str),
            Some(rio_visual_session_id(feature))
        );
        assert_eq!(entry.get("session_id").and_then(Value::as_str), None);
        assert_eq!(fixture_state(fixture, feature), Some(observed.state(feature)));
        let requests = entry.get("requests").and_then(Value::as_array);
        assert!(requests.is_some(), "{} has no request vector", feature.name());
        if let Some(requests) = requests {
            assert!(!requests.is_empty(), "{} has no protocol witness", feature.name());
            for request in requests {
                assert!(request.get("control").and_then(Value::as_str).is_some());
                assert!(request.get("response").and_then(Value::as_str).is_some());
                assert!(request.get("state").and_then(Value::as_str).is_some());
                assert!(request.get("payload").is_none(), "raw payload leaked into fixture");
            }
        }
        let visual = entry.get("visual").and_then(Value::as_object);
        assert!(visual.is_some(), "{} has no visual witness", feature.name());
        if let Some(visual) = visual {
            let hash = visual.get("capture_sha256").and_then(Value::as_str);
            assert_eq!(hash, Some(rio_visual_capture_hash(feature)));
            if let Some(hash) = hash {
                assert_eq!(hash.len(), 64);
                assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
            }
            assert!(visual.get("observation").and_then(Value::as_str).is_some());
            assert_eq!(
                visual.get("conclusive").and_then(Value::as_bool),
                Some(rio_visual_capture_is_conclusive(feature))
            );
        }
        if feature == RioFeature::RelativePlacement {
            let source = entry.get("source").and_then(Value::as_object);
            assert!(source.is_some(), "relative placement source witness is missing");
            if let Some(source) = source {
                assert_eq!(source.get("commit").and_then(Value::as_str), Some(RIO_TAG_COMMIT));
                assert_eq!(
                    source.get("path").and_then(Value::as_str),
                    Some("rio-vt/src/ansi/graphics.rs")
                );
                assert!(source.get("observation").and_then(Value::as_str).is_some());
            }
        }
        if feature == RioFeature::Deletion {
            assert_rio_deletion_fixture(entry);
        }
    }
}

pub(super) fn assert_rio_cleanup_fixture(fixture: &Value) {
    let Some(cleanup) = fixture.get("cleanup").and_then(Value::as_object) else {
        assert!(fixture.get("cleanup").is_some(), "Rio cleanup witness is missing");
        return;
    };
    assert_eq!(
        cleanup.get("trace_sha256").and_then(Value::as_str),
        Some("cc4bb4018e467a47e8bb494732136a37ccb194043c76490906fbb4c913d83988")
    );
    assert_eq!(cleanup["post_state"]["marker"].as_str(), Some("RIO-CLEANUP-COMPLETE"));
    assert_eq!(cleanup["post_state"]["stale_graphics"].as_bool(), Some(false));
    assert_eq!(cleanup["requests"][0]["control"].as_str(), Some("ESC[2J ESC[H"));
}

pub(super) fn assert_rio_deletion_fixture(feature: &Map<String, Value>) {
    assert_eq!(feature.get("state").and_then(Value::as_str), Some("unknown"));
    let requests = feature["requests"].as_array();
    assert!(requests.is_some(), "Rio deletion requests are missing");
    let Some(requests) = requests else { return };
    let mut saw_image_free = false;
    let mut saw_placement_delete = false;
    for request in requests {
        let control = request["control"].as_str();
        assert!(control.is_some(), "Rio deletion control is missing");
        let Some(control) = control else { return };
        if control.contains(",d=I") {
            saw_image_free = true;
            continue;
        }
        if control.starts_with("a=d,") {
            saw_placement_delete = true;
            assert!(control.contains("i=101"));
            assert!(control.contains("p="));
            assert!(control.ends_with(",d=i"));
            assert_eq!(request["state"].as_str(), Some("not-applicable"));
        }
    }
    assert!(saw_placement_delete);
    assert!(saw_image_free);
    let visual = feature["visual"].as_object();
    assert!(visual.is_some(), "Rio deletion visual witness is missing");
    let Some(visual) = visual else { return };
    assert_eq!(visual.get("conclusive").and_then(Value::as_bool), Some(false));
}
