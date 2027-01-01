//! Output-state tracking for recoverable terminal writes.

const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;
const MAX_CSI_BYTES: usize = 16;

pub(crate) const RESET_STYLE: &[u8] = b"\x1b[0m";
/// CAN ends a control sequence cut short. A new one would too, but Kitty takes the byte that breaks
/// the old one off for a part of it, and prints what follows.
pub(crate) const CANCEL_SEQUENCE: &[u8] = &[CAN];
pub(crate) const END_SYNCHRONIZED_OUTPUT: &[u8] = b"\x1b[?2026l";
pub(crate) const SHOW_CURSOR: &[u8] = b"\x1b[?25h";
/// OSC 111: return the background to the colour the terminal is configured with.
pub(crate) const RESET_BACKGROUND_COLOR: &[u8] = b"\x1b]111\x1b\\";
/// OSC 112: return the terminal's cursor colour to its configured default.
pub(crate) const RESET_CURSOR_COLOR: &[u8] = b"\x1b]112\x1b\\";
/// DECSTBM without parameters: the scroll region is the whole screen again.
pub(crate) const RESET_SCROLL_REGION: &[u8] = b"\x1b[r";
/// DEC private mode 69 off: no left and right margins.
pub(crate) const RESET_SIDE_MARGINS: &[u8] = b"\x1b[?69l";
/// DEC private mode 7 on: text past the last column goes to the next row again.
pub(crate) const ENABLE_AUTOWRAP: &[u8] = b"\x1b[?7h";
pub(crate) const DISABLE_REVERSE_WRAP: &[u8] = b"\x1b[?45l";
pub(crate) const STRING_TERMINATOR: &[u8] = b"\x1b\\";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StringKind {
    Osc,
    Dcs,
    Apc,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CsiState {
    bytes: [u8; MAX_CSI_BYTES],
    len: u8,
    overflow: bool,
}

impl CsiState {
    const fn new() -> Self {
        Self { bytes: [0; MAX_CSI_BYTES], len: 0, overflow: false }
    }

    fn push(&mut self, byte: u8) {
        let index = usize::from(self.len);
        if index < self.bytes.len() {
            self.bytes[index] = byte;
            self.len = self.len.saturating_add(1);
        } else {
            self.overflow = true;
        }
    }

    fn starts_with(self, prefix: &[u8]) -> bool {
        !self.overflow
            && usize::from(self.len) <= prefix.len()
            && prefix.starts_with(&self.bytes[..usize::from(self.len)])
    }

    fn is(self, value: &[u8]) -> bool {
        !self.overflow && self.bytes[..usize::from(self.len)] == *value
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
enum ControlState {
    #[default]
    Ground,
    Escape,
    Csi(CsiState),
    String {
        kind: StringKind,
        escaped: bool,
    },
}

/// Terminal controls observed on bytes accepted by the output adapter.
#[expect(
    clippy::struct_excessive_bools,
    reason = "Output cleanup tracks independent terminal controls and failure ownership."
)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct OutputState {
    control: ControlState,
    synchronized_output: bool,
    cursor_hidden: bool,
    /// An OSC 12 set the cursor colour and no OSC 112 has reset it.
    cursor_colored: bool,
    /// That colour as `#rrggbb`, when it was given in this form.
    cursor_color: Option<[u8; 7]>,
    /// A DECSCUSR chose a cursor shape and no `CSI 0 SP q` has restored the default.
    cursor_shaped: bool,
    /// A DECSCUSR was written and the shape found at start is not written back yet: `CSI 0 SP q`
    /// gives the configured shape, which may be another one.
    cursor_reshaped: bool,
    /// A DECSTBM set a scroll region and no `CSI r` has reset it.
    scroll_region: bool,
    /// Left and right margins were switched on (DEC private mode 69) and not off again.
    side_margins: bool,
    /// Autowrap (DEC private mode 7) was switched off and not on again.
    autowrap_off: bool,
    /// Reverse wrap (DEC private mode 45) was switched on and not off again.
    reverse_wrap: bool,
    /// An OSC 11 set the terminal's background and no OSC 111 has reset it.
    background_colored: bool,
    /// The first bytes of the OSC string being read: enough for `12;#rrggbb` and to see that more
    /// follows.
    osc_head: [u8; 11],
    osc_len: u8,
    style_dirty: bool,
    cleanup_required: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PendingControl {
    Escape,
    Csi,
    String,
}

impl OutputState {
    pub(crate) fn observe(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.observe_byte(byte);
        }
    }

    pub(crate) fn retain_cleanup_ownership(&mut self) {
        self.cleanup_required = true;
        if let ControlState::Csi(csi) = self.control {
            // `?2` is shared by synchronized-output and cursor controls; do
            // not close either mode until the next byte disambiguates it.
            if csi.len > 2 && csi.starts_with(b"?2026") {
                self.synchronized_output = true;
            }
            if csi.len > 2 && csi.starts_with(b"?25") {
                self.cursor_hidden = true;
            }
        }
    }

    pub(crate) fn retain_pending_control(&mut self, pending: PendingControl) {
        self.cleanup_required = true;
        self.control = match pending {
            PendingControl::Escape => ControlState::Escape,
            PendingControl::Csi => ControlState::Csi(CsiState::new()),
            PendingControl::String => ControlState::String { kind: StringKind::Apc, escaped: true },
        };
    }

    pub(crate) const fn pending_control(self) -> Option<PendingControl> {
        match self.control {
            ControlState::Ground => None,
            ControlState::Escape => Some(PendingControl::Escape),
            ControlState::Csi(_) => Some(PendingControl::Csi),
            ControlState::String { .. } => Some(PendingControl::String),
        }
    }

    pub(crate) const fn synchronized_output(self) -> bool {
        self.synchronized_output
    }

    pub(crate) const fn cursor_hidden(self) -> bool {
        self.cursor_hidden
    }

    pub(crate) const fn cursor_colored(self) -> bool {
        self.cursor_colored
    }

    pub(crate) const fn cursor_color(self) -> Option<[u8; 7]> {
        self.cursor_color
    }

    pub(crate) const fn cursor_shaped(self) -> bool {
        self.cursor_shaped
    }

    pub(crate) const fn cursor_reshaped(self) -> bool {
        self.cursor_reshaped
    }

    /// The shape the terminal showed before was written back.
    pub(crate) const fn cursor_shape_restored(&mut self) {
        self.cursor_shaped = false;
        self.cursor_reshaped = false;
    }

    /// The background the terminal showed before was written back.
    pub(crate) const fn background_restored(&mut self) {
        self.background_colored = false;
    }

    pub(crate) const fn background_colored(self) -> bool {
        self.background_colored
    }

    pub(crate) const fn scroll_region(self) -> bool {
        self.scroll_region
    }

    pub(crate) const fn side_margins(self) -> bool {
        self.side_margins
    }

    pub(crate) const fn style_dirty(self) -> bool {
        self.style_dirty
    }

    pub(crate) const fn cleanup_required(self) -> bool {
        self.cleanup_required
    }

    pub(crate) const fn autowrap_off(self) -> bool {
        self.autowrap_off
    }

    pub(crate) const fn reverse_wrap(self) -> bool {
        self.reverse_wrap
    }

    pub(crate) const fn needs_cleanup(self) -> bool {
        self.pending_control().is_some()
            || self.synchronized_output
            || self.cursor_hidden
            || self.cursor_colored
            || self.cursor_shaped
            || self.background_colored
            || self.scroll_region
            || self.side_margins
            || self.autowrap_off
            || self.reverse_wrap
            || self.style_dirty
            || self.cleanup_required
    }

    pub(crate) fn mark_cleanup_complete(&mut self) {
        if self.pending_control().is_none()
            && !self.synchronized_output
            && !self.cursor_hidden
            && !self.cursor_colored
            && !self.cursor_shaped
            && !self.background_colored
            && !self.scroll_region
            && !self.side_margins
            && !self.autowrap_off
            && !self.reverse_wrap
            && !self.style_dirty
        {
            self.cleanup_required = false;
        }
    }

    fn observe_byte(&mut self, byte: u8) {
        let state = self.control;
        match state {
            ControlState::Ground => {
                if byte == ESC {
                    self.control = ControlState::Escape;
                }
            }
            ControlState::Escape => {
                self.control = match byte {
                    b'[' => ControlState::Csi(CsiState::new()),
                    b']' => {
                        self.osc_len = 0;
                        ControlState::String { kind: StringKind::Osc, escaped: false }
                    }
                    b'P' => ControlState::String { kind: StringKind::Dcs, escaped: false },
                    b'_' => ControlState::String { kind: StringKind::Apc, escaped: false },
                    ESC => ControlState::Escape,
                    _ => ControlState::Ground,
                };
            }
            ControlState::Csi(mut csi) => {
                if matches!(byte, CAN | SUB) {
                    self.control = ControlState::Ground;
                } else if byte == ESC {
                    self.control = ControlState::Escape;
                } else if (0x40..=0x7e).contains(&byte) {
                    self.finish_csi(csi, byte);
                    self.control = ControlState::Ground;
                } else {
                    csi.push(byte);
                    self.control = ControlState::Csi(csi);
                }
            }
            ControlState::String { kind, escaped } => {
                if matches!(byte, CAN | SUB) {
                    self.control = ControlState::Ground;
                } else if (kind == StringKind::Osc && byte == BEL) || (escaped && byte == b'\\') {
                    if kind == StringKind::Osc {
                        self.finish_osc();
                    }
                    self.control = ControlState::Ground;
                } else {
                    if kind == StringKind::Osc && usize::from(self.osc_len) < self.osc_head.len() {
                        self.osc_head[usize::from(self.osc_len)] = byte;
                        self.osc_len += 1;
                    }
                    self.control = ControlState::String { kind, escaped: byte == ESC };
                }
            }
        }
    }

    fn finish_osc(&mut self) {
        let head = &self.osc_head[..usize::from(self.osc_len)];
        // An `ESC \` leaves its ESC behind the value.
        let head = head.strip_suffix(&[ESC]).unwrap_or(head);
        if let Some(color) = head.strip_prefix(b"12;") {
            self.cursor_colored = true;
            self.cursor_color = color.try_into().ok().filter(|color: &[u8; 7]| {
                color[0] == b'#' && color[1..].iter().all(u8::is_ascii_hexdigit)
            });
        } else if head.starts_with(b"112") {
            self.cursor_colored = false;
            self.cursor_color = None;
        } else if head.starts_with(b"11;#") {
            self.background_colored = true;
        } else if head.starts_with(b"111") {
            self.background_colored = false;
        }
    }

    fn finish_csi(&mut self, csi: CsiState, final_byte: u8) {
        if csi.is(b"?2026") && matches!(final_byte, b'h' | b'l') {
            self.synchronized_output = final_byte == b'h';
        } else if csi.is(b"?25") && matches!(final_byte, b'h' | b'l') {
            self.cursor_hidden = final_byte == b'l';
        } else if csi.is(b"?69") && matches!(final_byte, b'h' | b'l') {
            self.side_margins = final_byte == b'h';
        } else if csi.is(b"?7") && matches!(final_byte, b'h' | b'l') {
            self.autowrap_off = final_byte == b'l';
        } else if csi.is(b"?45") && matches!(final_byte, b'h' | b'l') {
            self.reverse_wrap = final_byte == b'h';
        }

        // `CSI > 4 ; 1 m` and its kin set keyboard modes, not colors.
        if final_byte == b'm' && !matches!(csi.bytes[0], b'<'..=b'?') {
            self.style_dirty = !csi.is(b"0") && !csi.is(b"");
        }

        // `CSI ? Pm r` restores private modes; only the plain form sets the scroll region.
        if final_byte == b'r' && !matches!(csi.bytes[0], b'<'..=b'?') {
            self.scroll_region = !csi.is(b"");
        }

        if final_byte == b'q' {
            if csi.is(b" ") || csi.is(b"0 ") {
                self.cursor_shaped = false;
                self.cursor_reshaped = true;
            } else if (b'1'..=b'6').any(|digit| csi.is(&[digit, b' '])) {
                self.cursor_shaped = true;
                self.cursor_reshaped = true;
            }
        }
    }
}
