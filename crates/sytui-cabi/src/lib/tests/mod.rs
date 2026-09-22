#![allow(
    clippy::undocumented_unsafe_blocks,
    reason = "Tests call unsafe C exports with validated local storage and live owners."
)]

use crate::*;
use std::ptr;
use sytui_engine::{CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, Engine};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};

mod abi;
mod cell_frame;
mod common;
mod handles;
mod observability;
