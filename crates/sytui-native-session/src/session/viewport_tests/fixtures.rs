use super::*;

pub(super) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).assert_value("session"),
        NodeId::new(node).assert_value("node"),
        NodeGeneration::new(1).assert_value("generation"),
    )
}

pub(super) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).assert_value("text")
}

#[expect(
    clippy::expect_used,
    reason = "The test helper exercises the scheduler with a synthetic physical observation."
)]
pub(super) fn mark_test_terminal_physical(session: &NativeSession) -> ProbeGeneration {
    let mut state = session.state.lock().expect("session state");
    {
        let observation = state.terminal_observation.as_mut().expect("terminal observation");
        observation.headless = false;
        observation.input_is_terminal = true;
        observation.output_is_terminal = true;
    };
    ProbeGeneration::new(
        state.input_parser.session_generation(),
        state.input_parser.route_generation().to_owned(),
    )
    .expect("current terminal generation")
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn session_with_worker_panic(
    operation: WorkerOperationKind,
    point: WorkerPanicPoint,
) -> (NativeSession, Arc<WorkerPanicHook>) {
    let worker_panic = WorkerPanicHook::new(operation, point);
    let wake_hook = Arc::new(WakeDispatchHook {
        armed: AtomicBool::new(false),
        entered: Arc::new(Barrier::new(2)),
        release: Arc::new(Barrier::new(2)),
        worker_panic: Some(Arc::clone(&worker_panic)),
    });
    (NativeSession::with_event_limit_and_wake_hook(8, wake_hook), worker_panic)
}

#[track_caller]
pub(super) fn wait_for_ready_input(session: &NativeSession) {
    let completed = crate::test_wait::wait_until(|| {
        session.pending_ready_input_events_handle().assert_value("ready input query") > 0
    });
    assert!(completed, "native worker did not publish resize completion");
    let _ = session
        .drain_input_events_with_provenance_handle(u32::MAX)
        .assert_value("ready input drain");
}

pub(super) fn root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("root batch")
    .encode()
    .assert_value("encoded root batch")
}

pub(super) fn dense_text_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: text("🙂abc") },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("dense text batch")
    .encode()
    .assert_value("encoded dense text batch")
}

pub(super) fn component_like_batch(transaction: u64, role: &str) -> Vec<u8> {
    let container = handle(2);
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: container, parent: handle(1) },
        Mutation::SetProperty {
            handle: container,
            name: text("role"),
            value: PropertyValue::Text(text(role)),
        },
        Mutation::Append { parent: handle(1), child: container },
    ];
    let mut next_node = 3;
    for index in 0..64 {
        if role == "grid" {
            let row = handle(next_node);
            next_node += 1;
            operations.extend([
                Mutation::CreateView { handle: row, parent: container },
                Mutation::SetProperty {
                    handle: row,
                    name: text("role"),
                    value: PropertyValue::Text(text("row")),
                },
                Mutation::SetStyle {
                    handle: row,
                    name: text("direction"),
                    value: PropertyValue::Text(text("row")),
                },
                Mutation::Append { parent: container, child: row },
            ]);
            for column in 0..3 {
                let cell = handle(next_node);
                next_node += 1;
                operations.extend([
                    Mutation::CreateText {
                        handle: cell,
                        parent: row,
                        text: text(&format!("R{index:02}C{column}:value")),
                    },
                    Mutation::SetProperty {
                        handle: cell,
                        name: text("role"),
                        value: PropertyValue::Text(text("cell")),
                    },
                    Mutation::SetProperty {
                        handle: cell,
                        name: text("selectable"),
                        value: PropertyValue::Bool(true),
                    },
                    Mutation::Append { parent: row, child: cell },
                ]);
            }
        } else {
            let item = handle(next_node);
            next_node += 1;
            let (item_role, label) = if role == "tree" {
                ("treeitem", format!("  Tree item {index:02}"))
            } else {
                ("listitem", format!("List item {index:02}"))
            };
            operations.extend([
                Mutation::CreateText { handle: item, parent: container, text: text(&label) },
                Mutation::SetProperty {
                    handle: item,
                    name: text("role"),
                    value: PropertyValue::Text(text(item_role)),
                },
                Mutation::SetProperty {
                    handle: item,
                    name: text("selectable"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::Append { parent: container, child: item },
            ]);
        }
    }
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("component-like batch")
        .encode()
        .assert_value("encoded component-like batch")
}

pub(super) fn incompressible_dense_batch(transaction: u64) -> Vec<u8> {
    let mut operations = Vec::new();
    let value =
        text("abcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrst");
    let mut next_node = 2;
    for _ in 0..512 {
        let item = handle(next_node);
        next_node += 1;
        operations.extend([
            Mutation::CreateText { handle: item, parent: handle(1), text: value.clone() },
            Mutation::SetStyle {
                handle: item,
                name: text("foreground"),
                value: PropertyValue::Text(text(&format!("truecolor:{next_node:06x}"))),
            },
            Mutation::Append { parent: handle(1), child: item },
        ]);
    }
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("incompressible dense batch")
        .encode()
        .assert_value("encoded incompressible dense batch")
}

pub(super) fn long_child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str(
                    "abcdefghijklmnopqrstuvwxyz",
                    sytui_protocol::MAX_TEXT_BYTES,
                )
                .assert_value("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("child batch")
    .encode()
    .assert_value("encoded child batch")
}

pub(super) fn geometry_heavy_batch(transaction: u64, node_count: u64) -> Vec<u8> {
    let text = BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES)
        .assert_value("geometry text");
    let mut operations = Vec::with_capacity(
        usize::try_from(node_count)
            .assert_value("geometry node count")
            .saturating_mul(2)
            .saturating_add(1),
    );
    for node in 2..=node_count.saturating_add(1) {
        operations.push(Mutation::CreateText {
            handle: handle(node),
            parent: handle(1),
            text: text.clone(),
        });
        operations.push(Mutation::Append { parent: handle(1), child: handle(node) });
    }
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("geometry-heavy batch")
        .encode()
        .assert_value("encoded geometry-heavy batch")
}

pub(super) fn ambiguous_root_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("·", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("ambiguous text"),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("text width style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("text width"),
                ),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("ambiguous root batch")
    .encode()
    .assert_value("encoded ambiguous root batch")
}

pub(super) fn styled_root_batch(transaction: u64) -> Vec<u8> {
    styled_root_batch_with_colors(transaction, "red", None)
}

pub(super) fn styled_root_batch_with_colors(
    transaction: u64,
    foreground: &str,
    background: Option<&str>,
) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText {
            handle: handle(2),
            parent: handle(1),
            text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                .assert_value("text"),
        },
        Mutation::SetStyle {
            handle: handle(2),
            name: BoundedText::try_from_str("foreground", sytui_protocol::MAX_TEXT_BYTES)
                .assert_value("foreground style"),
            value: PropertyValue::Text(
                BoundedText::try_from_str(foreground, sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("foreground value"),
            ),
        },
    ];
    if let Some(background) = background {
        operations.push(Mutation::SetStyle {
            handle: handle(2),
            name: BoundedText::try_from_str("background", sytui_protocol::MAX_TEXT_BYTES)
                .assert_value("background style"),
            value: PropertyValue::Text(
                BoundedText::try_from_str(background, sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("background value"),
            ),
        });
    }
    operations.extend([
        Mutation::Append { parent: handle(1), child: handle(2) },
        Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        },
    ]);
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("styled root batch")
        .encode()
        .assert_value("encoded styled root batch")
}

pub(super) fn class_root_batch(transaction: u64, source: &str) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("text"),
            },
            Mutation::SetStyleClasses {
                handle: handle(2),
                source: BoundedText::try_from_str(source, sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("class source"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("class root batch")
    .encode()
    .assert_value("encoded class root batch")
}

pub(super) fn style_state(
    node: u64,
    generation: u64,
    focus: Option<bool>,
) -> NativeStyleStateEvidence {
    NativeStyleStateEvidence {
        node: node.to_string(),
        generation: generation.to_string(),
        hover: None,
        focus,
        focus_visible: None,
        focus_within: None,
        active: None,
        selected: None,
        disabled: None,
        checked: None,
        expanded: None,
        data_states: None,
        aria: None,
        groups: None,
        peers: None,
        container: None,
        dir: None,
    }
}

pub(super) fn empty_commit_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        }],
    )
    .assert_value("empty commit batch")
    .encode()
    .assert_value("encoded empty commit batch")
}

pub(super) fn update_child_batch(transaction: u64) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText {
                handle: handle(2),
                text: BoundedText::try_from_str("updated-child", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("updated text"),
            },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ],
    )
    .assert_value("update batch")
    .encode()
    .assert_value("encoded update batch")
}
