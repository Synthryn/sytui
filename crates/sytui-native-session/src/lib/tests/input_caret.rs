use super::{prelude::*, support::*};

fn caret_input_batch(
    transaction: u64,
    displayed_value: &str,
    semantic_role: Option<&str>,
    semantic_value: Option<&str>,
    sensitive: bool,
    empty_input_width: Option<u32>,
) -> Vec<u8> {
    let bounded = |value: &str| {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).assert_value("input text")
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::SetStyle {
            handle: handle(1),
            name: bounded("width"),
            value: PropertyValue::Text(bounded("cells:12")),
        },
        Mutation::SetStyle {
            handle: handle(1),
            name: bounded("height"),
            value: PropertyValue::Integer(4),
        },
        Mutation::CreateText {
            handle: handle(2),
            parent: handle(1),
            text: bounded(displayed_value),
        },
    ];
    if let Some(width) = empty_input_width {
        mutations.push(Mutation::SetProperty {
            handle: handle(2),
            name: bounded("value"),
            value: PropertyValue::Text(bounded("")),
        });
        mutations.push(Mutation::SetStyle {
            handle: handle(2),
            name: bounded("width"),
            value: PropertyValue::Text(bounded(&format!("cells:{width}"))),
        });
        mutations.push(Mutation::SetStyle {
            handle: handle(2),
            name: bounded("padding"),
            value: PropertyValue::Integer(1),
        });
    }
    if let Some(role) = semantic_role {
        mutations.push(Mutation::SetProperty {
            handle: handle(2),
            name: bounded("semanticRole"),
            value: PropertyValue::Text(bounded(role)),
        });
    }
    if let Some(value) = semantic_value {
        mutations.push(Mutation::SetProperty {
            handle: handle(2),
            name: bounded("semanticValue"),
            value: PropertyValue::Text(bounded(value)),
        });
    }
    if sensitive {
        mutations.push(Mutation::SetProperty {
            handle: handle(2),
            name: bounded("semanticSensitive"),
            value: PropertyValue::Bool(true),
        });
    }
    mutations.extend([
        Mutation::Append { parent: handle(1), child: handle(2) },
        Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        },
    ]);
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("caret input batch")
        .encode()
        .assert_value("encoded caret input batch")
}

fn caret_input_context(scene_revision: &str) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("9"),
        scene_revision: String::from(scene_revision),
        root_epoch: String::from("2"),
        columns: 12,
        rows: 4,
        frame: None,
        style_states: None,
        target_bindings: Some(vec![crate::NativeTargetBinding {
            public_node: String::from("9002"),
            native_node: String::from("2"),
            generation: String::from("1"),
        }]),
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    }
}

fn caret_root_input_context() -> crate::NativeCommitContext {
    let mut context = caret_input_context("4");
    context.target_bindings = Some(vec![crate::NativeTargetBinding {
        public_node: String::from("9002"),
        native_node: String::from("1"),
        generation: String::from("1"),
    }]);
    context
}

fn caret_root_input_batch(transaction: u64, value: &str, with_child: bool) -> Vec<u8> {
    let bounded = |text: &str| {
        BoundedText::try_from_str(text, sytui_protocol::MAX_TEXT_BYTES).assert_value("input text")
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::SetText { handle: handle(1), text: bounded(value) },
        Mutation::SetStyle {
            handle: handle(1),
            name: bounded("width"),
            value: PropertyValue::Text(bounded("cells:12")),
        },
        Mutation::SetStyle {
            handle: handle(1),
            name: bounded("height"),
            value: PropertyValue::Text(bounded("cells:3")),
        },
        Mutation::SetStyle {
            handle: handle(1),
            name: bounded("padding"),
            value: PropertyValue::Integer(1),
        },
        Mutation::SetProperty {
            handle: handle(1),
            name: bounded("value"),
            value: PropertyValue::Text(bounded(value)),
        },
        Mutation::SetProperty {
            handle: handle(1),
            name: bounded("semanticRole"),
            value: PropertyValue::Text(bounded("textbox")),
        },
        Mutation::SetProperty {
            handle: handle(1),
            name: bounded("semanticValue"),
            value: PropertyValue::Text(bounded(value)),
        },
    ];
    if with_child {
        mutations.extend([
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded("") },
            Mutation::Append { parent: handle(1), child: handle(2) },
        ]);
    }
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations)
        .assert_value("root input batch")
        .encode()
        .assert_value("encoded root input batch")
}

fn caret_nonroot_view_input_batch(transaction: u64, value: &str) -> Vec<u8> {
    let bounded = |text: &str| {
        BoundedText::try_from_str(text, sytui_protocol::MAX_TEXT_BYTES).assert_value("input text")
    };
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded("width"),
                value: PropertyValue::Text(bounded("cells:12")),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded("height"),
                value: PropertyValue::Text(bounded("cells:4")),
            },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::SetText { handle: handle(2), text: bounded(value) },
            Mutation::SetStyle {
                handle: handle(2),
                name: bounded("width"),
                value: PropertyValue::Text(bounded("cells:12")),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: bounded("height"),
                value: PropertyValue::Text(bounded("cells:3")),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: bounded("padding"),
                value: PropertyValue::Integer(1),
            },
            Mutation::SetProperty {
                handle: handle(2),
                name: bounded("text"),
                value: PropertyValue::Text(bounded(value)),
            },
            Mutation::SetProperty {
                handle: handle(2),
                name: bounded("semanticRole"),
                value: PropertyValue::Text(bounded("textbox")),
            },
            Mutation::SetProperty {
                handle: handle(2),
                name: bounded("semanticValue"),
                value: PropertyValue::Text(bounded(value)),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("nonroot view input batch")
    .encode()
    .assert_value("encoded nonroot view input batch")
}

fn caret_equal_sibling_batch(transaction: u64, value: &str) -> Vec<u8> {
    let bounded = |text: &str| {
        BoundedText::try_from_str(text, sytui_protocol::MAX_TEXT_BYTES).assert_value("input text")
    };
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded("width"),
                value: PropertyValue::Text(bounded("cells:12")),
            },
            Mutation::SetStyle {
                handle: handle(1),
                name: bounded("height"),
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded(value) },
            Mutation::CreateText { handle: handle(3), parent: handle(1), text: bounded(value) },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded("semanticRole"),
                value: PropertyValue::Text(bounded("textbox")),
            },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded("semanticValue"),
                value: PropertyValue::Text(bounded(value)),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Append { parent: handle(1), child: handle(3) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("equal sibling input batch")
    .encode()
    .assert_value("encoded equal sibling input batch")
}

fn caret_query(
    hit_test: crate::NativeHitTestReceipt,
    expected_displayed_value: &str,
) -> crate::NativeInputCaretQuery {
    crate::NativeInputCaretQuery {
        expected_target: hit_test.target.clone(),
        hit_test,
        expected_displayed_value: String::from(expected_displayed_value),
    }
}

fn capture_caret_input(session: &NativeSession, pointer_id: &str) {
    let applied = session
        .last_applied_commit_handle()
        .assert_value("applied commit")
        .assert_value("current applied commit");
    let placement = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9002")
        .assert_value("input placement");
    let target = crate::NativeGeometryTarget {
        node: placement.node,
        generation: placement.generation,
        native_node: placement.native_node,
    };
    assert!(
        session
            .capture_pointer_handle(&crate::NativeHitTestCaptureRequest {
                pointer_id: String::from(pointer_id),
                transaction: applied.transaction,
                session_generation: applied.session_generation,
                scene_revision: applied.scene_revision,
                root_epoch: applied.root_epoch,
                columns: applied.columns,
                rows: applied.rows,
                geometry_hash: applied.geometry.geometry_hash,
                placement: target,
                target,
            })
            .assert_value("pointer capture")
    );
}

#[test]
fn structural_input_caret_uses_only_grapheme_endpoints_and_wide_cell_affinity() {
    let session = NativeSession::with_event_limit(2);
    let value = "A界e\u{301}😀";
    session
        .commit_with_context_handle(
            &caret_input_batch(1, value, Some("textbox"), Some(value), false, None),
            caret_input_context("4"),
        )
        .expect("input commit accepted");
    drain_ready_events(&session, 1);

    for (column, offset, affinity) in [
        (0, 0, "leading"),
        (1, 1, "leading"),
        (2, 2, "trailing"),
        (3, 2, "leading"),
        (4, 4, "leading"),
        (5, 6, "trailing"),
    ] {
        let receipt =
            session.hit_test_handle(column, 0, None).expect("hit test").expect("text cell receipt");
        let candidate = session
            .input_caret_at_handle(&caret_query(receipt, value))
            .expect("caret query")
            .expect("input caret candidate");
        assert_eq!(candidate.source_offset_utf16, offset);
        assert_eq!(candidate.affinity, affinity);
        assert_eq!(candidate.target.node, "9002");
        assert_eq!(candidate.transaction, "1");
        assert_eq!(candidate.scene_revision, "4");
    }
}

#[test]
fn a_blank_beside_the_text_gives_the_end_of_the_text_it_is_beside() {
    // Ten cells, and three letters at the left of them, in the order of the text.
    for value in ["abc", "\u{5d0}\u{5d1}\u{5d2}"] {
        let session = NativeSession::with_event_limit(2);
        let batch = caret_root_input_batch(1, value, false);
        session
            .commit_with_context_handle(&batch, caret_root_input_context())
            .expect("input commit accepted");
        drain_ready_events(&session, 1);
        let receipt = session.hit_test_handle(8, 1, None).expect("hit test").expect("receipt");
        let candidate = session
            .input_caret_at_handle(&caret_query(receipt, value))
            .expect("caret query")
            .expect("input caret candidate");
        let found = (candidate.source_offset_utf16, candidate.affinity.as_str());
        assert_eq!(found, (3, "trailing"), "{value}");
    }
}

#[test]
fn structural_input_caret_accepts_a_direct_semantic_textbox_root() {
    let session = NativeSession::with_event_limit(2);
    let value = "Profiles";
    session
        .commit_with_context_handle(
            &caret_root_input_batch(1, value, false),
            caret_root_input_context(),
        )
        .expect("root input commit accepted");
    drain_ready_events(&session, 1);

    let applied = session
        .last_applied_commit_handle()
        .assert_value("applied commit")
        .assert_value("current applied commit");
    let root = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.native_node == "1")
        .assert_value("root input placement");
    let snapshot = session
        .authority_snapshot_handle()
        .assert_value("authority snapshot")
        .assert_value("current authority snapshot");
    assert_eq!(snapshot.scene.root_id.as_deref(), Some("1"));
    let scene_root =
        snapshot.scene.nodes.iter().find(|node| node.id == "1").assert_value("root scene node");
    assert_eq!(scene_root.kind, "view");
    assert_eq!(scene_root.text.as_deref(), Some(value));
    assert_eq!(scene_root.children, [] as [std::string::String; 0]);
    let semantic_root = snapshot
        .semantic_snapshot
        .nodes
        .iter()
        .find(|node| node.id == "1")
        .assert_value("root semantic node");
    assert_eq!(semantic_root.role, "textbox");
    assert!(!semantic_root.redacted);
    assert_eq!(semantic_root.value.as_deref(), Some(value));
    assert!(
        applied.native_frame.spans.iter().any(|span| {
            span.source_node.as_deref() == Some("1") && span.source_start == Some(2)
        })
    );
    assert_eq!(root.node, "9002");

    let receipt = session
        .hit_test_handle(3, 1, None)
        .expect("root input hit test")
        .expect("root input receipt");
    let candidate = session
        .input_caret_at_handle(&caret_query(receipt, value))
        .expect("root input caret query")
        .expect("root input caret candidate");
    assert_eq!(candidate.source_offset_utf16, 2);
    assert_eq!(candidate.affinity, "leading");
    assert_eq!(candidate.target.node, "9002");
}

#[test]
fn structural_input_caret_rejects_nonroot_and_container_views() {
    let nested = NativeSession::with_event_limit(2);
    nested
        .commit_with_context_handle(
            &caret_nonroot_view_input_batch(1, "Profiles"),
            caret_input_context("4"),
        )
        .expect("nonroot view commit accepted");
    drain_ready_events(&nested, 1);
    let nested_receipt = nested
        .hit_test_handle(3, 1, None)
        .expect("nonroot view hit test")
        .expect("nonroot view receipt");
    assert_eq!(nested_receipt.target.node, "9002");
    assert!(
        nested
            .input_caret_at_handle(&caret_query(nested_receipt, "Profiles"))
            .expect("nonroot view caret query")
            .is_none()
    );

    let container = NativeSession::with_event_limit(2);
    container
        .commit_with_context_handle(
            &caret_root_input_batch(1, "Profiles", true),
            caret_root_input_context(),
        )
        .expect("root container commit accepted");
    drain_ready_events(&container, 1);
    let container_receipt = container
        .hit_test_handle(3, 1, None)
        .expect("root container hit test")
        .expect("root container receipt");
    assert!(
        container
            .input_caret_at_handle(&caret_query(container_receipt, "Profiles"))
            .expect("root container caret query")
            .is_none()
    );
}

#[test]
fn structural_input_caret_rejects_padding_and_returns_zero_inside_empty_content() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &caret_input_batch(1, "", Some("textbox"), Some(""), false, Some(8)),
            caret_input_context("4"),
        )
        .expect("empty input commit accepted");
    drain_ready_events(&session, 1);
    let padding = session
        .hit_test_handle(0, 0, None)
        .expect("hit test")
        .expect("empty input padding receipt");
    assert!(
        session
            .input_caret_at_handle(&caret_query(padding, ""))
            .expect("padding caret query")
            .is_none()
    );
    let content = session
        .hit_test_handle(1, 1, None)
        .expect("content hit test")
        .expect("empty input content receipt");
    let candidate = session
        .input_caret_at_handle(&caret_query(content, ""))
        .expect("caret query")
        .expect("empty input caret candidate");
    assert_eq!(candidate.source_offset_utf16, 0);
    assert_eq!(candidate.affinity, "leading");
}

#[test]
fn structural_input_caret_rejects_zero_content_area() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &caret_input_batch(1, "", Some("textbox"), Some(""), false, Some(2)),
            caret_input_context("4"),
        )
        .expect("zero-content input commit accepted");
    drain_ready_events(&session, 1);
    let applied = session
        .last_applied_commit_handle()
        .assert_value("applied commit")
        .assert_value("current applied commit");
    let placement = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9002")
        .assert_value("zero-content input placement");
    assert_eq!(placement.rect.width, 2);
    assert_eq!(placement.content_rect.width, 0);
    let padding = session
        .hit_test_handle(1, 0, None)
        .expect("zero-content hit test")
        .expect("zero-content padding receipt");
    assert!(
        session
            .input_caret_at_handle(&caret_query(padding, ""))
            .expect("zero-content caret query")
            .is_none()
    );
}

#[test]
fn structural_input_caret_rejects_capture_outside_the_frame() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &caret_input_batch(1, "", Some("textbox"), Some(""), false, Some(8)),
            caret_input_context("4"),
        )
        .expect("empty input commit accepted");
    drain_ready_events(&session, 1);
    capture_caret_input(&session, "77");
    let outside = session
        .hit_test_handle(12, 1, Some("77"))
        .expect("captured outside hit test")
        .expect("captured receipt outside the frame");
    assert!(outside.captured);
    assert!(
        session
            .input_caret_at_handle(&caret_query(outside, ""))
            .expect("outside caret query")
            .is_none()
    );
}

#[test]
fn structural_input_caret_resolves_visible_content_and_rejects_clipped_cells() {
    let session = NativeSession::with_event_limit(2);
    let value = "A界B";
    let mut context = caret_input_context("4");
    context.columns = 3;
    context.rows = 1;
    session
        .commit_with_context_handle(
            &caret_input_batch(1, value, Some("textbox"), Some(value), false, None),
            context,
        )
        .expect("clipped input commit accepted");
    drain_ready_events(&session, 1);

    let visible = session
        .hit_test_handle(2, 0, None)
        .expect("visible text hit test")
        .expect("visible text receipt");
    let candidate = session
        .input_caret_at_handle(&caret_query(visible, value))
        .expect("visible text caret query")
        .expect("visible text caret candidate");
    assert_eq!(candidate.source_offset_utf16, 2);
    assert_eq!(candidate.affinity, "trailing");
    assert!(session.hit_test_handle(3, 0, None).expect("clipped cell hit test").is_none());
}

#[test]
fn structural_input_caret_never_uses_an_equal_text_sibling() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(&caret_equal_sibling_batch(1, "same"), {
            let mut context = caret_input_context("4");
            context.target_bindings = Some(vec![
                crate::NativeTargetBinding {
                    public_node: String::from("9002"),
                    native_node: String::from("2"),
                    generation: String::from("1"),
                },
                crate::NativeTargetBinding {
                    public_node: String::from("9003"),
                    native_node: String::from("3"),
                    generation: String::from("1"),
                },
            ]);
            context
        })
        .expect("equal sibling commit accepted");
    drain_ready_events(&session, 1);

    let label =
        session.hit_test_handle(0, 0, None).expect("label hit test").expect("label receipt");
    assert_eq!(label.target.node, "9002");
    assert_eq!(
        session
            .input_caret_at_handle(&crate::NativeInputCaretQuery {
                hit_test: label,
                expected_target: crate::NativeInputTarget {
                    session: String::from("1"),
                    node: String::from("9003"),
                    generation: String::from("1"),
                },
                expected_displayed_value: String::from("same"),
            })
            .expect_err("label cannot satisfy the input target")
            .kind(),
        BindingErrorKind::InvalidInput,
    );

    let mut input_receipt = None;
    for row in 0..4 {
        for column in 0..12 {
            let Some(receipt) =
                session.hit_test_handle(column, row, None).expect("input target hit test")
            else {
                continue;
            };
            if receipt.target.node == "9003" {
                input_receipt = Some(receipt);
                break;
            }
        }
        if input_receipt.is_some() {
            break;
        }
    }
    let receipt = input_receipt.expect("equal-valued input receipt");
    let candidate = session
        .input_caret_at_handle(&caret_query(receipt, "same"))
        .expect("input caret query")
        .expect("input caret candidate");
    assert_eq!(candidate.source_offset_utf16, 0);
    assert_eq!(candidate.target.node, "9003");
}

#[test]
fn structural_input_caret_rejects_unwitnessed_semantics() {
    for (role, semantic_value, sensitive) in [
        (Some("button"), Some("same"), false),
        (Some("textbox"), None, false),
        (Some("textbox"), Some("different"), false),
        (Some("textbox"), Some("same"), true),
    ] {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &caret_input_batch(1, "same", role, semantic_value, sensitive, None),
                caret_input_context("4"),
            )
            .expect("input commit accepted");
        drain_ready_events(&session, 1);
        let receipt =
            session.hit_test_handle(0, 0, None).expect("hit test").expect("text cell receipt");
        assert!(
            session
                .input_caret_at_handle(&caret_query(receipt, "same"))
                .expect("caret query")
                .is_none()
        );
    }
}

#[test]
fn structural_input_caret_validates_receipts_before_reading_frame_content() {
    let session = NativeSession::with_event_limit(2);
    session
        .commit_with_context_handle(
            &caret_input_batch(1, "same", Some("textbox"), Some("same"), false, None),
            caret_input_context("4"),
        )
        .expect("input commit accepted");
    drain_ready_events(&session, 1);
    let receipt =
        session.hit_test_handle(0, 0, None).expect("hit test").expect("text cell receipt");

    let mut altered = receipt.clone();
    altered.visible_rect.width += 1;
    assert_eq!(
        session
            .input_caret_at_handle(&caret_query(altered, "same"))
            .expect_err("altered receipt rejected")
            .kind(),
        BindingErrorKind::InvalidInput,
    );
    let mut malformed = receipt.clone();
    malformed.sequence = String::from("01");
    assert_eq!(
        session
            .input_caret_at_handle(&caret_query(malformed, "same"))
            .expect_err("malformed receipt rejected")
            .kind(),
        BindingErrorKind::InvalidInput,
    );
    let mut foreign_target = receipt.clone();
    foreign_target.target.node = String::from("9003");
    assert_eq!(
        session
            .input_caret_at_handle(&caret_query(foreign_target, "same"))
            .expect_err("foreign target rejected")
            .kind(),
        BindingErrorKind::InvalidInput,
    );

    session
        .commit_with_context_handle(&set_child_text_batch(2, "changed"), caret_input_context("5"))
        .expect("successor commit accepted");
    drain_ready_events(&session, 1);
    assert_eq!(
        session
            .input_caret_at_handle(&caret_query(receipt, "same"))
            .expect_err("stale receipt rejected")
            .kind(),
        BindingErrorKind::InvalidState,
    );

    let disposed = NativeSession::with_event_limit(2);
    disposed
        .commit_with_context_handle(
            &caret_input_batch(1, "same", Some("textbox"), Some("same"), false, None),
            caret_input_context("4"),
        )
        .expect("input commit accepted");
    drain_ready_events(&disposed, 1);
    let disposed_receipt =
        disposed.hit_test_handle(0, 0, None).expect("hit test").expect("text cell receipt");
    disposed.dispose_handle().expect("dispose session");
    assert_eq!(
        disposed
            .input_caret_at_handle(&caret_query(disposed_receipt, "same"))
            .expect_err("disposed query rejected")
            .kind(),
        BindingErrorKind::InvalidState,
    );
}
