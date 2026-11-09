use alloc::{vec, vec::Vec};

use crate::*;

fn handle() -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(2).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn packet(body: &[u8]) -> Vec<u8> {
    let mut bytes = b"SYTP\0\0\x01\0".to_vec();
    bytes.extend_from_slice(body);
    bytes
}

fn commit() -> Mutation {
    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }
}

fn batch(operation: Mutation) -> Result<MutationBatch, ProtocolError> {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![operation, commit()])
}

fn round_trip(operation: Mutation) {
    let batch = batch(operation).expect("valid batch");
    let encoded = batch.encode().expect("encode");
    assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
}

#[test]
fn program_operations_round_trip() {
    round_trip(Mutation::RegisterPrograms { packets: vec![packet(b"a"), packet(b"bc")] });
    round_trip(Mutation::AttachPrograms {
        handle: handle(),
        program_ids: vec![3, 1, 2],
        theme_scope_id: 7,
    });
    round_trip(Mutation::AttachPrograms {
        handle: handle(),
        program_ids: Vec::new(),
        theme_scope_id: 0,
    });
    round_trip(Mutation::RetirePrograms { program_ids: vec![4, 5] });
    round_trip(Mutation::SetThemeScope {
        scope_id: 7,
        parent_scope_id: 0,
        variables: vec![(text("--color-red-500"), text("#f00")), (text("--spacing"), text(""))],
    });
    round_trip(Mutation::SetThemeScope { scope_id: 0, parent_scope_id: 0, variables: Vec::new() });
    round_trip(Mutation::RemoveThemeScope { scope_id: 7 });
}

#[test]
fn program_operations_keep_the_published_tags() {
    assert_eq!(
        [
            MUTATION_TAG_REGISTER_PROGRAMS,
            MUTATION_TAG_ATTACH_PROGRAMS,
            MUTATION_TAG_RETIRE_PROGRAMS,
            MUTATION_TAG_SET_THEME_SCOPE,
            MUTATION_TAG_REMOVE_THEME_SCOPE
        ],
        [22, 23, 24, 25, 26]
    );
    let encoded =
        batch(Mutation::RemoveThemeScope { scope_id: 9 }).expect("batch").encode().expect("encode");
    assert_eq!(&encoded[MUTATION_HEADER_BYTES..MUTATION_HEADER_BYTES + 5], &[26, 9, 0, 0, 0]);
}

#[test]
fn invalid_program_operations_are_refused() {
    let invalid = |operation| {
        assert!(matches!(
            batch(operation),
            Err(ProtocolError::Codec(CodecError::InvalidOperation { .. }))
        ));
    };
    invalid(Mutation::RegisterPrograms { packets: Vec::new() });
    invalid(Mutation::RegisterPrograms { packets: vec![b"nope".to_vec()] });
    invalid(Mutation::AttachPrograms {
        handle: handle(),
        program_ids: vec![1, 1],
        theme_scope_id: 0,
    });
    invalid(Mutation::AttachPrograms { handle: handle(), program_ids: vec![0], theme_scope_id: 0 });
    invalid(Mutation::RetirePrograms { program_ids: Vec::new() });
    invalid(Mutation::RetirePrograms { program_ids: vec![2, 2] });
    invalid(Mutation::SetThemeScope { scope_id: 0, parent_scope_id: 1, variables: Vec::new() });
    invalid(Mutation::SetThemeScope {
        scope_id: 1,
        parent_scope_id: 0,
        variables: vec![(text(""), text("x"))],
    });
    invalid(Mutation::RemoveThemeScope { scope_id: 0 });
}

#[test]
fn program_counts_and_packets_are_bounded_before_allocation() {
    let too_many = vec![packet(b""); MAX_PROGRAM_OPERATION_ITEMS + 1];
    assert!(batch(Mutation::RegisterPrograms { packets: too_many }).is_err());
    assert!(
        batch(Mutation::RegisterPrograms {
            packets: vec![packet(&vec![0; MAX_PROGRAM_PACKET_BYTES])]
        })
        .is_err()
    );

    // A hostile count with no payload fails during the scan, not by reserving memory.
    let mut encoded = batch(Mutation::RetirePrograms { program_ids: vec![1] })
        .expect("batch")
        .encode()
        .expect("encode");
    encoded[MUTATION_HEADER_BYTES + 1..MUTATION_HEADER_BYTES + 5]
        .copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(MutationBatch::decode(&encoded).is_err());
}

#[test]
fn truncated_program_operation_is_refused() {
    let encoded = batch(Mutation::RegisterPrograms { packets: vec![packet(b"abc")] })
        .expect("batch")
        .encode()
        .expect("encode");
    let cut = &encoded[..MUTATION_HEADER_BYTES + 8];
    assert!(MutationBatch::decode(cut).is_err());
}

#[test]
fn program_operations_require_the_style_wire_revision() {
    let old = Revision::new(0, 6);
    assert!(
        MutationBatch::new(old, vec![Mutation::RemoveThemeScope { scope_id: 1 }, commit()])
            .is_err()
    );
}
