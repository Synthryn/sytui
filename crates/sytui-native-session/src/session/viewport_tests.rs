use std::sync::{
    Arc, Barrier,
    atomic::{AtomicBool, Ordering},
};

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod color_read_back;
mod commit_acceptance;
mod cursor_challenge;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod early_input;
mod fixtures;
mod headless_output;
mod motion_and_frames;
mod mouse_mode;
mod physical_child;
mod released_terminal;
mod resize_probes;
mod scroll_after_failure;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod stalled_control_pty;
mod startup_resize;
mod style_evidence;
mod suspend_pty;
mod tmux_pty;
mod worker_failures;
use commit_acceptance::*;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use cursor_challenge::*;
use fixtures::*;
use motion_and_frames::*;
use style_evidence::*;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use tmux_pty::*;

#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::NativeMouseModeLeaseCommand;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::OutputDelayHook;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::types::COMPLETION_WAIT_TIMEOUT;
use super::{
    CommitContext, NativeHostRouteWitness, NativeSession, NativeTerminalModes, OutputFailureHook,
    OutputProfileKind, ParsedOutputProfile, PendingWork, RenderDelayHook, ansi_color_depth,
    effective_color_depth,
};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::{WakeDispatchHook, WorkerOperationKind, WorkerPanicHook, WorkerPanicPoint};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use crate::terminal::NativeMouseModeRestoreStatus;
use crate::terminal::NativeTerminalMode;
use crate::{
    BindingErrorKind, NativeCapabilityEvidence, NativeCapabilitySnapshot, NativeCommitContext,
    NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
    NativeMotionTransitionTrack, NativeMotionValue, NativeOutputProfile, NativeStyleDataState,
    NativeStyleStateEvidence, TestValueExt,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};
use sytui_terminal::ProbeGeneration;
