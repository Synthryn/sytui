//! Validation and replacement of input capability evidence.

use crate::CapabilityEvidenceRecord;
use sytui_protocol::KeyPhase;

use super::{
    InputCapabilities, InputCapabilityError, KeyboardCapabilities, MouseCapabilities, MouseProtocol,
};

impl KeyboardCapabilities {
    /// Returns a copy with one phase's evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this keyboard capability's session.
    pub const fn with_phase_evidence(
        mut self,
        phase: KeyPhase,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        match phase {
            KeyPhase::Press => self.phases.press = record,
            KeyPhase::Repeat => self.phases.repeat = record,
            KeyPhase::Release => self.phases.release = record,
        }
        Ok(self)
    }

    /// Returns a copy with modifier evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_modifier_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.modifiers = record;
        Ok(self)
    }

    /// Returns a copy with super-modifier evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError`] when the input or the current state is rejected.
    pub const fn with_super_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.super_modifier = record;
        Ok(self)
    }

    /// Returns a copy with hyper-modifier evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError`] when the input or the current state is rejected.
    pub const fn with_hyper_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.hyper_modifier = record;
        Ok(self)
    }

    /// Returns a copy with alternate-key evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_alternate_key_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.alternate_keys = record;
        Ok(self)
    }

    /// Returns a copy with base-layout key-code evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError`] when the input or the current state is rejected.
    pub const fn with_base_layout_key_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.base_layout_key = record;
        Ok(self)
    }

    /// Returns a copy with associated-text evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is
    /// from another keyboard capability session.
    pub const fn with_associated_text_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.protocol_evidence.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.associated_text = record;
        Ok(self)
    }
}

impl MouseCapabilities {
    /// Returns a copy with one capability record replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this mouse capability's session.
    pub const fn with_evidence(
        mut self,
        protocol: MouseProtocol,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.classic.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        match protocol {
            MouseProtocol::Classic => self.classic = record,
            MouseProtocol::Cell => self.cell = record,
            MouseProtocol::Pixel => self.pixel = record,
        }
        Ok(self)
    }

    /// Returns a copy with motion evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `record` is not
    /// from this mouse capability's session.
    pub const fn with_motion_evidence(
        mut self,
        record: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        let expected = self.classic.session_generation;
        if record.session_generation != expected {
            return Err(InputCapabilityError::StaleGeneration {
                expected,
                actual: record.session_generation,
            });
        }
        self.motion = record;
        Ok(self)
    }
}

impl InputCapabilities {
    /// Returns a copy with keyboard capabilities replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any keyboard
    /// record belongs to another session generation.
    pub fn with_keyboard(
        mut self,
        keyboard: KeyboardCapabilities,
    ) -> Result<Self, InputCapabilityError> {
        self.validate_keyboard(keyboard)?;
        self.keyboard = keyboard;
        Ok(self)
    }

    /// Replaces keyboard capabilities after checking their session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any keyboard
    /// record belongs to another session generation.
    pub fn set_keyboard(
        &mut self,
        keyboard: KeyboardCapabilities,
    ) -> Result<(), InputCapabilityError> {
        self.validate_keyboard(keyboard)?;
        self.keyboard = keyboard;
        Ok(())
    }

    /// Returns a copy with focus evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `focus` belongs
    /// to another session generation.
    pub fn with_focus(
        mut self,
        focus: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        self.validate(focus)?;
        self.focus = focus;
        Ok(self)
    }

    /// Replaces focus evidence after checking its session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `focus` belongs
    /// to another session generation.
    pub fn set_focus(
        &mut self,
        focus: CapabilityEvidenceRecord,
    ) -> Result<(), InputCapabilityError> {
        self.validate(focus)?;
        self.focus = focus;
        Ok(())
    }

    /// Returns a copy with bracketed-paste evidence replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `paste` belongs
    /// to another session generation.
    pub fn with_bracketed_paste(
        mut self,
        paste: CapabilityEvidenceRecord,
    ) -> Result<Self, InputCapabilityError> {
        self.validate(paste)?;
        self.bracketed_paste = paste;
        Ok(self)
    }

    /// Replaces bracketed-paste evidence after checking its session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when `paste` belongs
    /// to another session generation.
    pub fn set_bracketed_paste(
        &mut self,
        paste: CapabilityEvidenceRecord,
    ) -> Result<(), InputCapabilityError> {
        self.validate(paste)?;
        self.bracketed_paste = paste;
        Ok(())
    }

    /// Returns a copy with mouse capabilities replaced.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any mouse record
    /// belongs to another session generation.
    pub fn with_mouse(mut self, mouse: MouseCapabilities) -> Result<Self, InputCapabilityError> {
        self.validate_mouse(mouse)?;
        self.mouse = mouse;
        Ok(self)
    }

    /// Replaces mouse capabilities after checking their session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any mouse record
    /// belongs to another session generation.
    pub fn set_mouse(&mut self, mouse: MouseCapabilities) -> Result<(), InputCapabilityError> {
        self.validate_mouse(mouse)?;
        self.mouse = mouse;
        Ok(())
    }

    fn validate(&self, record: CapabilityEvidenceRecord) -> Result<(), InputCapabilityError> {
        if self.accepts(record) {
            Ok(())
        } else {
            Err(InputCapabilityError::StaleGeneration {
                expected: self.session_generation,
                actual: record.session_generation,
            })
        }
    }

    fn validate_keyboard(
        &self,
        keyboard: KeyboardCapabilities,
    ) -> Result<(), InputCapabilityError> {
        if self.accepts_keyboard(keyboard) {
            Ok(())
        } else {
            let record = [
                keyboard.protocol_evidence,
                keyboard.phases.press,
                keyboard.phases.repeat,
                keyboard.phases.release,
                keyboard.modifiers,
                keyboard.super_modifier,
                keyboard.hyper_modifier,
                keyboard.alternate_keys,
                keyboard.base_layout_key,
                keyboard.associated_text,
            ]
            .into_iter()
            .find(|record| !self.accepts(*record))
            .unwrap_or(keyboard.protocol_evidence);
            self.validate(record)
        }
    }

    fn validate_mouse(&self, mouse: MouseCapabilities) -> Result<(), InputCapabilityError> {
        if self.accepts_mouse(mouse) {
            Ok(())
        } else {
            let record = [mouse.classic, mouse.cell, mouse.motion, mouse.pixel]
                .into_iter()
                .find(|record| !self.accepts(*record))
                .unwrap_or(mouse.classic);
            self.validate(record)
        }
    }
}
