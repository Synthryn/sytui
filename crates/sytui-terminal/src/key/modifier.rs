use sytui_protocol::{KeyPhase, Modifiers};

use super::encoding::ParsedCsi;

pub(super) fn csi_modifiers(
    parsed: &ParsedCsi,
    reject_ambiguous_kitty_super: bool,
) -> Option<(Modifiers, KeyPhase)> {
    let Some(field) = parsed.subparameters.get(1) else {
        return Some((Modifiers::empty(), KeyPhase::Press));
    };
    if field.len() > 2 {
        return None;
    }
    if reject_ambiguous_kitty_super && has_ambiguous_kitty_super_modifier(parsed) {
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
    let modifier_bits = code.saturating_sub(1);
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

pub(super) fn has_ambiguous_kitty_super_modifier(parsed: &ParsedCsi) -> bool {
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
    let kitty_bits = code.saturating_sub(1);
    // Bits 6 and 7 are caps-lock and num-lock, which are not represented by
    // the public modifier set yet. Reject them instead of silently dropping
    // lock-state information. Super, hyper, and meta are bits 3, 4, and 5.
    if kitty_bits & (64 | 128) != 0 {
        return None;
    }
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

pub(super) fn without_shift(modifiers: Modifiers) -> Modifiers {
    Modifiers::new(modifiers.bits() & !Modifiers::SHIFT).unwrap_or_else(|_| Modifiers::empty())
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
