use super::*;

pub(super) fn batch(session: SessionId) -> Vec<u8> {
    let root = HostHandle::new(
        session,
        NodeId::new(1).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText {
                handle: HostHandle::new(
                    session,
                    NodeId::new(2).unwrap_or_else(|_| unreachable!()),
                    NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
                ),
                parent: root,
                text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                    .unwrap_or_else(|_| unreachable!()),
            },
            Mutation::Append {
                parent: root,
                child: HostHandle::new(
                    session,
                    NodeId::new(2).unwrap_or_else(|_| unreachable!()),
                    NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
                ),
            },
            Mutation::Commit {
                transaction: TransactionId::new(1).unwrap_or_else(|_| unreachable!()),
            },
        ],
    )
    .unwrap_or_else(|_| unreachable!())
    .encode()
    .unwrap_or_else(|_| unreachable!())
}

pub(super) fn observability_batch(session: SessionId) -> Vec<u8> {
    let root = HostHandle::new(
        session,
        NodeId::new(1).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    let status = HostHandle::new(
        session,
        NodeId::new(2).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    let text = |value: &str| {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .unwrap_or_else(|_| unreachable!())
    };
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: status, parent: root, text: text("ready") },
            Mutation::SetStyle {
                handle: status,
                name: text("focusable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("semanticRole"),
                value: PropertyValue::Text(text("button")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("semanticName"),
                value: PropertyValue::Text(text("ready")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("semanticValue"),
                value: PropertyValue::Text(text("ready")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("commandId"),
                value: PropertyValue::Text(text("shell.activate")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("actionId"),
                value: PropertyValue::Text(text("1")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("inputKey"),
                value: PropertyValue::Text(text("Enter")),
            },
            Mutation::SetProperty {
                handle: status,
                name: text("inputRoute"),
                value: PropertyValue::Text(text("keyboard")),
            },
            Mutation::CallbackToken {
                handle: status,
                token: sytui_protocol::CallbackToken::new(1).unwrap_or_else(|_| unreachable!()),
            },
            Mutation::Append { parent: root, child: status },
            Mutation::Commit {
                transaction: TransactionId::new(1).unwrap_or_else(|_| unreachable!()),
            },
        ],
    )
    .unwrap_or_else(|_| unreachable!())
    .encode()
    .unwrap_or_else(|_| unreachable!())
}

pub(super) fn remove_status_batch(session: SessionId) -> Vec<u8> {
    let status = HostHandle::new(
        session,
        NodeId::new(2).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Delete { handle: status },
            Mutation::Commit {
                transaction: TransactionId::new(3).unwrap_or_else(|_| unreachable!()),
            },
        ],
    )
    .unwrap_or_else(|_| unreachable!())
    .encode()
    .unwrap_or_else(|_| unreachable!())
}

pub(super) fn add_second_status_batch(session: SessionId) -> Vec<u8> {
    let root = HostHandle::new(
        session,
        NodeId::new(1).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    let second = HostHandle::new(
        session,
        NodeId::new(3).unwrap_or_else(|_| unreachable!()),
        NodeGeneration::new(1).unwrap_or_else(|_| unreachable!()),
    );
    let text = |value: &str| {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .unwrap_or_else(|_| unreachable!())
    };
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText { handle: second, parent: root, text: text("second") },
            Mutation::SetStyle {
                handle: second,
                name: text("focusable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::SetProperty {
                handle: second,
                name: text("semanticRole"),
                value: PropertyValue::Text(text("button")),
            },
            Mutation::CallbackToken {
                handle: second,
                token: sytui_protocol::CallbackToken::new(2).unwrap_or_else(|_| unreachable!()),
            },
            Mutation::Append { parent: root, child: second },
            Mutation::Commit {
                transaction: TransactionId::new(2).unwrap_or_else(|_| unreachable!()),
            },
        ],
    )
    .unwrap_or_else(|_| unreachable!())
    .encode()
    .unwrap_or_else(|_| unreachable!())
}

pub(super) fn cell_frame(transaction: u64) -> Vec<u8> {
    cell_frame_with_profile(
        transaction,
        DEFAULT_UNICODE_PROFILE.hash.as_bytes(),
        1,
        1,
        &[(0, 1, b" ")],
    )
}

pub(super) fn cell_frame_with_profile(
    transaction: u64,
    profile_hash: &[u8],
    columns: u16,
    rows: u16,
    cells: &[(u8, u8, &[u8])],
) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(CELL_FRAME_HEADER_BYTES);
    bytes.extend_from_slice(b"SYTC");
    bytes.extend_from_slice(&0_u16.to_le_bytes());
    bytes.extend_from_slice(&CELL_FRAME_REVISION_MINOR.to_le_bytes());
    bytes.extend_from_slice(&transaction.to_le_bytes());
    bytes.extend_from_slice(&0_u64.to_le_bytes());
    bytes.extend_from_slice(&columns.to_le_bytes());
    bytes.extend_from_slice(&rows.to_le_bytes());
    bytes.extend_from_slice(&[0, 0, 0, 0, 0, 0, 1, 0]);
    bytes.extend_from_slice(profile_hash);
    bytes.extend_from_slice(
        &u32::try_from(cells.len()).unwrap_or_else(|_| unreachable!()).to_le_bytes(),
    );
    for &(kind, width, text) in cells {
        bytes.extend_from_slice(&[kind, width]);
        bytes.extend_from_slice(&0_u64.to_le_bytes());
        bytes.extend_from_slice(&0_u64.to_le_bytes());
        bytes.extend_from_slice(&0_u64.to_le_bytes());
        bytes.extend_from_slice(
            &u32::try_from(text.len()).unwrap_or_else(|_| unreachable!()).to_le_bytes(),
        );
        bytes.extend_from_slice(text);
    }
    bytes
}
