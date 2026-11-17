use super::{NativeWorkerCompletionReceipt, log_frame_commit};

fn receipt(layout_micros: u64, output_micros: u64) -> NativeWorkerCompletionReceipt {
    NativeWorkerCompletionReceipt {
        layout_micros,
        output_micros,
        ..NativeWorkerCompletionReceipt::default()
    }
}

#[test]
fn a_slow_frame_gets_its_own_record_and_a_fast_one_does_not() -> std::io::Result<()> {
    let fast = crate::test_log::records_at(tracing::Level::DEBUG, || {
        log_frame_commit(7, &receipt(9_000, 8_000));
    })?;
    assert_eq!(fast.len(), 1, "{fast:?}");
    assert!(fast[0].contains("\"event\":\"sytui.frame.commit\""), "{fast:?}");

    let slow = crate::test_log::records_at(tracing::Level::DEBUG, || {
        log_frame_commit(8, &receipt(20_000, 14_000));
    })?;
    assert_eq!(slow.len(), 2, "{slow:?}");
    assert!(slow[1].contains("\"event\":\"sytui.frame.slow\""), "{slow:?}");
    assert!(slow[1].contains("\"transaction\":8"), "{slow:?}");
    assert!(slow[1].contains("\"total_micros\":34000"), "{slow:?}");
    Ok(())
}
