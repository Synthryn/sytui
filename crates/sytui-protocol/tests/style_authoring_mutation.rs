use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Limits, Mutation, MutationBatch, NodeGeneration, NodeId,
    OwnedStyleAuthoring, Revision, SessionId, TransactionId,
};

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error>>;

fn bytes(hex: &str) -> TestResult<Vec<u8>> {
    (0..hex.len())
        .step_by(2)
        .map(|index| Ok(u8::from_str_radix(hex.get(index..index + 2).ok_or("hex pair")?, 16)?))
        .collect()
}

fn source(id: &str) -> TestResult<OwnedStyleAuthoring> {
    let hex = include_str!("style_authoring_native_vectors.tsv")
        .lines()
        .find_map(|line| {
            let mut fields = line.split('\t');
            if fields.next()? == id { fields.next() } else { None }
        })
        .ok_or("named source")?;
    Ok(OwnedStyleAuthoring::try_from_bytes(&bytes(hex)?)?)
}

fn vector(id: &str) -> TestResult<Vec<u8>> {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../spec/sytui/native-slice-manifest.json"))?;
    bytes(
        manifest["vectors"]
            .as_array()
            .ok_or("vectors")?
            .iter()
            .find(|entry| entry["id"] == id)
            .ok_or("named vector")?["hex"]
            .as_str()
            .ok_or("hex")?,
    )
}

fn handle() -> TestResult<HostHandle> {
    Ok(HostHandle::new(SessionId::new(1)?, NodeId::new(2)?, NodeGeneration::new(1)?))
}

fn batch(
    revision: Revision,
    operation: Mutation,
) -> Result<MutationBatch, sytui_protocol::ProtocolError> {
    MutationBatch::new(
        revision,
        vec![operation, Mutation::Commit { transaction: TransactionId::new(1)? }],
    )
}

#[test]
fn source_records_match_independent_vectors_and_charge_backing_before_decode() -> TestResult {
    for (id, operation, payload_bytes) in [
        (
            "mutation-style-authoring",
            Mutation::SetStyleAuthoring { handle: handle()?, source: Some(source("red-layout")?) },
            source("red-layout")?.as_bytes().len(),
        ),
        (
            "mutation-style-authoring-none",
            Mutation::SetStyleAuthoring { handle: handle()?, source: None },
            0,
        ),
        (
            "mutation-style-authoring-theme",
            Mutation::SetStyleAuthoringTheme {
                session: SessionId::new(1)?,
                source: Some(source("red-theme")?),
                light: true,
                ascii: true,
            },
            source("red-theme")?.as_bytes().len(),
        ),
        (
            "mutation-style-authoring-theme-none",
            Mutation::SetStyleAuthoringTheme {
                session: SessionId::new(1)?,
                source: None,
                light: false,
                ascii: false,
            },
            0,
        ),
    ] {
        assert!(batch(Revision::new(0, 6), operation.clone()).is_err());
        let expected = batch(CURRENT_PROTOCOL_REVISION, operation)?;
        let wire = vector(id)?;
        assert_eq!(expected.encode()?, wire);
        let scan = MutationBatch::scan_with_limits(&wire, Limits::default())?;
        if payload_bytes == 0 {
            assert_eq!(scan.rich_queue_bytes(), 0);
        } else {
            assert!(
                scan.rich_queue_bytes()
                    >= payload_bytes + 2 * core::mem::size_of::<core::sync::atomic::AtomicUsize>()
            );
        }
        assert_eq!(scan.decode()?, expected);
        let mut old = wire;
        old[6] = 6;
        assert!(MutationBatch::scan_with_limits(&old, Limits::default()).is_err());
    }
    Ok(())
}

#[test]
fn wrong_root_and_noncanonical_removal_preferences_refuse_in_the_borrowed_scan() -> TestResult {
    let wrong =
        Mutation::SetStyleAuthoring { handle: handle()?, source: Some(source("red-theme")?) };
    assert!(batch(CURRENT_PROTOCOL_REVISION, wrong).is_err());
    let packet = source("red-theme")?;
    let mut wire = b"SYTM\x00\x00\x07\x00\x02\x00\x14".to_vec();
    for value in [1_u64, 2, 1] {
        wire.extend_from_slice(&value.to_le_bytes());
    }
    wire.push(1);
    wire.extend_from_slice(&u32::try_from(packet.as_bytes().len())?.to_le_bytes());
    wire.extend_from_slice(packet.as_bytes());
    wire.push(7);
    wire.extend_from_slice(&1_u64.to_le_bytes());
    assert!(MutationBatch::scan_with_limits(&wire, Limits::default()).is_err());
    for flags in [1, 4, 255] {
        let mut absent = vector("mutation-style-authoring-theme-none")?;
        absent[19] = flags;
        assert!(MutationBatch::scan_with_limits(&absent, Limits::default()).is_err());
    }
    assert!(
        batch(
            CURRENT_PROTOCOL_REVISION,
            Mutation::SetStyleAuthoringTheme {
                session: SessionId::new(1)?,
                source: None,
                light: true,
                ascii: false,
            }
        )
        .is_err()
    );
    Ok(())
}

#[test]
fn source_presence_lengths_and_late_utf8_are_validated_before_ownership() -> TestResult {
    let original = vector("mutation-style-authoring")?;
    let mut presence = original.clone();
    presence[35] = 2;
    assert!(MutationBatch::scan_with_limits(&presence, Limits::default()).is_err());
    let mut length = original.clone();
    length[36..40].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(MutationBatch::scan_with_limits(&length, Limits::default()).is_err());
    let mut invalid_text = original;
    let text = b"w-8 h-2 bg-red";
    let index =
        invalid_text.windows(text.len()).position(|value| value == text).ok_or("authored value")?;
    invalid_text[index] = 255;
    assert!(MutationBatch::scan_with_limits(&invalid_text, Limits::default()).is_err());
    let empty = batch(
        CURRENT_PROTOCOL_REVISION,
        Mutation::SetStyleAuthoring { handle: handle()?, source: Some(source("empty-node")?) },
    )?;
    let decoded = MutationBatch::decode(&empty.encode()?)?;
    assert!(
        matches!(&decoded.operations()[0], Mutation::SetStyleAuthoring { source: Some(value), .. }
        if value.view()?.root().len() == 0)
    );
    Ok(())
}
