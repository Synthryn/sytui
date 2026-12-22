//! The host handle every contract test addresses its nodes with.

use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

pub(crate) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}
