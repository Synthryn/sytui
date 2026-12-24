use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use sytui_engine::{
    Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};
use sytui_terminal::TerminalIoError;

use super::super::runtime_protocol::runtime_kitty_reply_expectations;
use super::super::{
    CommittedFrameError, MAX_RUNTIME_KITTY_REPLIES, NativeGraphicsRoute, NativeTerminal,
    NativeTerminalBackend, RUNTIME_KITTY_GIVE_UP_MS, RUNTIME_KITTY_REPLY_DEADLINE_MS,
};
use super::support::*;
use crate::NativeHostRouteWitness;

mod fallback_matrix;
mod kitty_failures;
mod placeholders;
mod route_evidence;
pub(super) use placeholders::commit_title_frame;
use placeholders::*;
