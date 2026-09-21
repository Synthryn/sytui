use sytui_terminal::TerminalSession;

use super::io::{
    DirectPhysicalIo, InjectedTerminalIo, InjectedTerminalPlatform, PhysicalSessionPlatform,
};

pub(super) enum NativeTerminalBackend {
    Physical {
        session: TerminalSession<DirectPhysicalIo, PhysicalSessionPlatform>,
        maximum_output: usize,
    },
    Injected {
        session: TerminalSession<InjectedTerminalIo, InjectedTerminalPlatform>,
        io: InjectedTerminalIo,
        platform: InjectedTerminalPlatform,
    },
}

impl std::fmt::Debug for NativeTerminalBackend {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Physical { .. } => "NativeTerminalBackend::Physical",
            Self::Injected { .. } => "NativeTerminalBackend::Injected",
        })
    }
}
