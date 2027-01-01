use sytui_protocol::{KeyPhase, Modifiers};

use super::encoding::ParsedCsi;

/// The modifiers of an arrow, Home, End, `~` or function key. xterm's Meta and Kitty's Super are
/// the same bit there, so that bit counts only from a terminal whose use of the Kitty protocol is
/// `confirmed`.
pub(super) fn functional_modifiers(
    parsed: &ParsedCsi,
    confirmed: bool,
) -> Option<(Modifiers, KeyPhase)> {
    if confirmed {
        kitty_modifiers(parsed)
    } else if has_ambiguous_kitty_super_modifier(parsed) {
        None
    } else {
        csi_modifiers(parsed)
    }
}

pub(super) fn csi_modifiers(parsed: &ParsedCsi) -> Option<(Modifiers, KeyPhase)> {
    let Some(field) = parsed.subparameters.get(1) else {
        return Some((Modifiers::empty(), KeyPhase::Press));
    };
    if field.len() > 2 {
        return None;
    }
    if field.first().is_some_and(Option::is_none) {
        return (field.len() == 1).then_some((Modifiers::empty(), KeyPhase::Press));
    }
    let code = field.first().copied().flatten().unwrap_or(1);
    let event_code = field.get(1).copied().flatten().unwrap_or(1);
    if !(1..=256).contains(&code) || !(1..=3).contains(&event_code) {
        return None;
    }
    // A Kitty-protocol terminal adds the lock bits (64 = Caps Lock, 128 = Num Lock)
    // to functional keys that keep their legacy CSI form (arrows, Home/End, PageUp/PageDown, F-keys).
    // xterm's own modifier parameter never exceeds 16, so masking them cannot change a classic report.
    let modifier_bits = code.saturating_sub(1) & !(64 | 128);
    // Legacy CSI/SS3 modifiers use the xterm four-bit shape. Kitty's
    // CSI-u reports use a different mask and are decoded separately below.
    if modifier_bits & !0x0f != 0 {
        return None;
    }
    let modifiers = Modifiers::new(u16::try_from(modifier_bits).ok()?).ok()?;
    let phase = match event_code {
        2 => KeyPhase::Repeat,
        3 => KeyPhase::Release,
        _ => KeyPhase::Press,
    };
    Some((modifiers, phase))
}

fn has_ambiguous_kitty_super_modifier(parsed: &ParsedCsi) -> bool {
    let Some(field) = parsed.subparameters.get(1) else { return false };
    let Some(Some(code)) = field.first().copied() else { return false };
    (1..=256).contains(&code) && code.saturating_sub(1) & 0b1000 != 0
}

pub(super) fn kitty_modifiers(parsed: &ParsedCsi) -> Option<(Modifiers, KeyPhase)> {
    let Some(field) = parsed.subparameters.get(1) else {
        return Some((Modifiers::empty(), KeyPhase::Press));
    };
    if field.len() > 2 {
        return None;
    }
    if field.len() == 2 && field.iter().any(Option::is_none) {
        return None;
    }
    let code = field.first().copied().flatten().unwrap_or(1);
    let event_code = field.get(1).copied().flatten().unwrap_or(1);
    if !(1..=256).contains(&code) || !(1..=3).contains(&event_code) {
        return None;
    }
    // Mask out Kitty lock bits (64 = Caps Lock, 128 = Num Lock) so active lock
    // states never drop keystrokes; map Shift/Alt/Ctrl (bits 0..=2) and
    // Super/Hyper/Meta (bits 3..=5) into `Modifiers`.
    let kitty_bits = code.saturating_sub(1) & !(64 | 128);
    let mut bits = u16::try_from(kitty_bits & 0b111).ok()?;
    if kitty_bits & 0b1000 != 0 {
        bits |= Modifiers::SUPER;
    }
    if kitty_bits & 0b1_0000 != 0 {
        bits |= Modifiers::HYPER;
    }
    if kitty_bits & 0b10_0000 != 0 {
        bits |= Modifiers::META;
    }
    let modifiers = Modifiers::new(bits).ok()?;
    let phase = match event_code {
        2 => KeyPhase::Repeat,
        3 => KeyPhase::Release,
        _ => KeyPhase::Press,
    };
    Some((modifiers, phase))
}

pub(super) fn mouse_modifiers(code: u32) -> Modifiers {
    let mut bits = 0;
    if code & 4 != 0 {
        bits |= Modifiers::SHIFT;
    }
    if code & 8 != 0 {
        bits |= Modifiers::ALT;
    }
    if code & 16 != 0 {
        bits |= Modifiers::CONTROL;
    }
    Modifiers::new(bits).unwrap_or_else(|_| Modifiers::empty())
}
