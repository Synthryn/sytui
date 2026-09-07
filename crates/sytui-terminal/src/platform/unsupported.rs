//! Explicit fail-closed adapter for unsupported operating systems.

use super::{TerminalAdapterError, TerminalObservation};
use crate::{
    PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSize,
};

/// No physical IO is available on this target.
#[derive(Clone, Copy, Debug, Default)]
pub struct PhysicalTerminal;

/// No physical input/output is available on this target.
#[derive(Clone, Copy, Debug, Default)]
pub struct PhysicalTerminalIo;

/// No physical terminal platform is available on this target.
#[derive(Clone, Copy, Debug, Default)]
pub struct PhysicalTerminalPlatform;

impl PhysicalTerminal {
    /// Always fail closed rather than guessing a terminal implementation.
    pub fn open() -> Result<Self, TerminalAdapterError> {
        Err(TerminalAdapterError::UnsupportedPlatform)
    }

    /// Return the unreachable physical ownership epoch.
    #[must_use]
    pub const fn ownership_epoch(&self) -> u64 {
        0
    }

    /// Return the unsupported observation. This method is unreachable after a
    /// successful open and exists to keep the platform API uniform.
    #[must_use]
    pub const fn observation(&self) -> TerminalObservation {
        TerminalObservation {
            route: super::TerminalRoute::Unsupported,
            size: TerminalSize::new(0, 0),
            capabilities: TerminalCapabilities::unavailable(),
            input_is_terminal: false,
            output_is_terminal: false,
        }
    }

    /// Return fail-closed split handles.
    #[must_use]
    pub const fn split(&self) -> (PhysicalTerminalIo, PhysicalTerminalPlatform) {
        (PhysicalTerminalIo, PhysicalTerminalPlatform)
    }

    /// Return a fail-closed byte IO handle.
    #[must_use]
    pub const fn io(&self) -> PhysicalTerminalIo {
        PhysicalTerminalIo
    }

    /// Return a fail-closed platform handle.
    #[must_use]
    pub const fn platform(&self) -> PhysicalTerminalPlatform {
        PhysicalTerminalPlatform
    }
}

impl TerminalIo for PhysicalTerminalIo {
    fn read(&mut self, _bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::Closed)
    }

    fn write(&mut self, _bytes: &[u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::Closed)
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        Err(TerminalIoError::Closed)
    }
}

impl TerminalPlatform for PhysicalTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        TerminalCapabilities::unavailable()
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }
}
