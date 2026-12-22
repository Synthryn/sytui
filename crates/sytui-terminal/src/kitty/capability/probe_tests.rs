use std::sync::{Arc, Mutex};

use super::*;
use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
use crate::{
    CAPABILITY_IMAGES, CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource,
    InputParser, ProbeDispatcher, ProbeEventSink, ProbeLimits, ProbeReplyCoordinator,
    ProbeSubmission, TerminalIo, TransferRoute,
};

#[path = "probe_tests/passive.rs"]
mod passive;
#[path = "probe_tests/replies.rs"]
mod replies;
#[path = "probe_tests/static_probe.rs"]
mod static_probe;
use replies::*;
