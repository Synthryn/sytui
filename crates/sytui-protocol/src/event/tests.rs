use alloc::{vec, vec::Vec};

use crate::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CodecError, CommandOutcome,
    DiagnosticSeverity, EVENT_HEADER_BYTES, EVENT_MAGIC, EVENT_TAG_KEY, EVENT_TAG_LIFECYCLE,
    EVENT_TAG_RESIZE, EventBatch, EventKind, EventSequence, HostHandle, KeyPhase, LifecycleOutcome,
    LimitKind, Limits, Modifiers, NodeId, PointerButton, PointerId, PointerPhase, ProtocolError,
    Revision, SemanticEvent, SessionId, ValueError, ValueKind,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(7).expect("session"),
        NodeId::new(node).expect("node"),
        crate::NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
}

fn sequence(value: u64) -> EventSequence {
    EventSequence::new(value).expect("sequence")
}

#[test]
fn canonical_event_vector_preserves_discriminants_and_handles() {
    let events = vec![
        SemanticEvent::Key {
            sequence: sequence(1),
            target: Some(handle(3)),
            token: Some(CallbackToken::new(4).expect("token")),
            key: text("Enter"),
            text: None,
            modifiers: Modifiers::new(Modifiers::CONTROL).expect("modifiers"),
            phase: KeyPhase::Press,
        },
        SemanticEvent::Pointer {
            sequence: sequence(2),
            target: Some(handle(3)),
            pointer: PointerId::new(9).expect("pointer"),
            phase: PointerPhase::Release,
            button: PointerButton::Primary,
            column: 4,
            row: 5,
            delta_column: 0,
            delta_row: -1,
            modifiers: Modifiers::empty(),
        },
        SemanticEvent::Resize { sequence: sequence(3), columns: 80, rows: 24 },
        SemanticEvent::Focus { sequence: sequence(4), target: Some(handle(3)), focused: true },
        SemanticEvent::Command {
            sequence: sequence(5),
            target: Some(handle(3)),
            token: CallbackToken::new(10).expect("token"),
            command: text("submit"),
            outcome: CommandOutcome::Accepted,
        },
        SemanticEvent::Diagnostic {
            sequence: sequence(6),
            target: None,
            severity: DiagnosticSeverity::Warning,
            code: text("SYTUI_LIMIT"),
            detail: text("bounded"),
        },
        SemanticEvent::Lifecycle {
            sequence: sequence(7),
            session: SessionId::new(7).expect("session"),
            outcome: LifecycleOutcome::OpenCompleted,
            detail: Some(text("ready")),
        },
    ];
    let batch = EventBatch::new(CURRENT_PROTOCOL_REVISION, events.clone()).expect("batch");

    assert_eq!(batch.revision(), CURRENT_PROTOCOL_REVISION);
    assert_eq!(batch.events(), events.as_slice());
    assert_eq!(batch.events()[0].kind().tag(), EVENT_TAG_KEY);
    assert_eq!(batch.events()[6].kind().tag(), EVENT_TAG_LIFECYCLE);
    assert!(batch.encoded_size() < usize::try_from(crate::MAX_EVENT_BYTES).unwrap_or(usize::MAX));

    let encoded = batch.encode().expect("encode");
    assert_eq!(&encoded[..EVENT_MAGIC.len()], &EVENT_MAGIC);
    assert_eq!(EventBatch::decode(&encoded).expect("decode"), batch);
    assert_eq!(batch.encoded_size(), encoded.len());
}

#[test]
fn event_codec_rejects_every_truncated_prefix() {
    let event = SemanticEvent::Lifecycle {
        sequence: sequence(1),
        session: SessionId::new(7).expect("session"),
        outcome: LifecycleOutcome::OpenCompleted,
        detail: Some(text("ready")),
    };
    let encoded = EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![event])
        .expect("batch")
        .encode()
        .expect("encode");

    for end in 0..encoded.len() {
        assert!(EventBatch::decode(&encoded[..end]).is_err(), "accepted prefix {end}");
    }
}

#[test]
fn event_codec_checks_little_endian_header_and_sequence() {
    let encoded = EventBatch::new(
        Revision::new(0, 5),
        vec![SemanticEvent::Resize { sequence: sequence(0x0102), columns: 0x0304, rows: 0x0506 }],
    )
    .expect("batch")
    .encode()
    .expect("encode");

    assert_eq!(&encoded[4..10], &[0, 0, 5, 0, 1, 0]);
    assert_eq!(encoded[10], EVENT_TAG_RESIZE);
    assert_eq!(&encoded[11..19], &0x0102_u64.to_le_bytes());
    assert_eq!(&encoded[19..21], &0x0304_u16.to_le_bytes());
    assert_eq!(&encoded[21..23], &0x0506_u16.to_le_bytes());
    assert_eq!(EventBatch::decode(&encoded).expect("decode").events().len(), 1);
}

#[test]
fn event_codec_rejects_unknown_tags_lengths_and_revisions() {
    let mut unknown = vec![0; EVENT_HEADER_BYTES + 1 + core::mem::size_of::<u64>()];
    unknown[..EVENT_MAGIC.len()].copy_from_slice(&EVENT_MAGIC);
    unknown[4..6].copy_from_slice(&0_u16.to_le_bytes());
    unknown[6..8].copy_from_slice(&1_u16.to_le_bytes());
    unknown[8..10].copy_from_slice(&1_u16.to_le_bytes());
    unknown[10] = 0xff;
    unknown[11..19].copy_from_slice(&1_u64.to_le_bytes());
    assert!(matches!(
        EventBatch::decode(&unknown),
        Err(ProtocolError::Codec(CodecError::UnknownEvent { tag: 0xff }))
    ));

    let mut huge_text = vec![0; EVENT_HEADER_BYTES + 1 + 8 + 1 + 1 + 4];
    huge_text[..EVENT_MAGIC.len()].copy_from_slice(&EVENT_MAGIC);
    huge_text[4..6].copy_from_slice(&0_u16.to_le_bytes());
    huge_text[6..8].copy_from_slice(&1_u16.to_le_bytes());
    huge_text[8..10].copy_from_slice(&1_u16.to_le_bytes());
    huge_text[10] = EVENT_TAG_KEY;
    huge_text[11..19].copy_from_slice(&1_u64.to_le_bytes());
    huge_text[19] = 0;
    huge_text[20] = 0;
    huge_text[21..25].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(matches!(
        EventBatch::decode(&huge_text),
        Err(ProtocolError::Limit(crate::LimitError::Exceeded { kind: LimitKind::TextBytes, .. }))
    ));

    huge_text[4..6].copy_from_slice(&1_u16.to_le_bytes());
    huge_text[6..8].copy_from_slice(&0_u16.to_le_bytes());
    assert!(matches!(EventBatch::decode(&huge_text), Err(ProtocolError::Revision(_))));
}

#[test]
fn future_revision_and_unknown_event_tag_fail_closed() {
    assert!(matches!(
        EventBatch::new(Revision::new(0, CURRENT_PROTOCOL_REVISION.minor() + 1), Vec::new()),
        Err(ProtocolError::Revision(_))
    ));
    assert!(matches!(
        EventKind::from_tag(0xff),
        Err(ProtocolError::Codec(CodecError::UnknownEvent { tag: 0xff }))
    ));
}

#[test]
fn hostile_events_are_rejected_before_queue_admission() {
    let key = SemanticEvent::Key {
        sequence: sequence(1),
        target: None,
        token: None,
        key: text(""),
        text: None,
        modifiers: Modifiers::empty(),
        phase: KeyPhase::Press,
    };
    assert!(matches!(
        EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![key]),
        Err(ProtocolError::Value(ValueError::Empty { kind: ValueKind::Text }))
    ));

    let pointer = SemanticEvent::Pointer {
        sequence: sequence(2),
        target: None,
        pointer: PointerId::new(9).expect("pointer"),
        phase: PointerPhase::Move,
        button: PointerButton::None,
        column: -1,
        row: 0,
        delta_column: 0,
        delta_row: 0,
        modifiers: Modifiers::empty(),
    };
    assert!(matches!(
        EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![pointer]),
        Err(ProtocolError::Value(ValueError::OutOfRange { kind: ValueKind::Coordinate, .. }))
    ));
}

#[test]
fn event_and_diagnostic_limits_are_independent() {
    let diagnostic = SemanticEvent::Diagnostic {
        sequence: sequence(1),
        target: Some(handle(1)),
        severity: DiagnosticSeverity::Error,
        code: text("code"),
        detail: text("detail"),
    };
    let limits = Limits::new(1024, 8, 4, 64, 1024, 4, 8).expect("limits");
    assert!(matches!(
        EventBatch::new_with_limits(CURRENT_PROTOCOL_REVISION, vec![diagnostic], limits),
        Err(ProtocolError::Limit(crate::LimitError::Exceeded {
            kind: LimitKind::DiagnosticBytes,
            ..
        }))
    ));

    let limits = Limits::new(1024, 8, 4, 64, 16, 64, 8).expect("limits");
    let event = SemanticEvent::Resize { sequence: sequence(2), columns: 80, rows: 24 };
    assert!(matches!(
        EventBatch::new_with_limits(CURRENT_PROTOCOL_REVISION, vec![event], limits),
        Err(ProtocolError::Limit(crate::LimitError::Exceeded { kind: LimitKind::EventBytes, .. }))
    ));
}

#[test]
fn modifiers_reject_unknown_bits() {
    assert!(matches!(
        Modifiers::new(0x8000),
        Err(ProtocolError::Value(ValueError::OutOfRange { kind: ValueKind::Modifiers, .. }))
    ));
    assert!(Modifiers::new(Modifiers::SHIFT | Modifiers::SUPER | Modifiers::HYPER).is_ok());
    assert_eq!(Modifiers::empty().bits(), 0);
}

#[test]
fn extended_modifier_bits_follow_event_protocol_revision() {
    let modifiers = Modifiers::new(Modifiers::SUPER | Modifiers::HYPER).expect("modifiers");
    assert!(Modifiers::new_for_revision(modifiers.bits(), Revision::new(0, 4)).is_err());
    assert!(Modifiers::new_for_revision(modifiers.bits(), Revision::new(0, 5)).is_ok());

    let key = SemanticEvent::Key {
        sequence: sequence(1),
        target: None,
        token: None,
        key: text("a"),
        text: None,
        modifiers,
        phase: KeyPhase::Press,
    };
    assert!(EventBatch::new(Revision::new(0, 4), vec![key.clone()]).is_err());
    let current = EventBatch::new(Revision::new(0, 5), vec![key]).expect("current batch");
    let encoded = current.encode().expect("encode");
    assert_eq!(EventBatch::decode(&encoded).expect("decode"), current);

    let mut legacy = encoded;
    legacy[6..8].copy_from_slice(&4_u16.to_le_bytes());
    assert!(EventBatch::decode(&legacy).is_err());
}
