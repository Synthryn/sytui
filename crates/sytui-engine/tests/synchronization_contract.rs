use std::sync::mpsc::{TrySendError, sync_channel};

#[test]
fn bounded_standard_channel_provides_backpressure_without_a_new_crate() {
    let (sender, receiver) = sync_channel(1);

    sender.send(1).expect("the one-slot queue accepts its first item");
    assert_eq!(sender.try_send(2), Err(TrySendError::Full(2)));
    assert_eq!(receiver.recv().expect("the queued item is available"), 1);
}
