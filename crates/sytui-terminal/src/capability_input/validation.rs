use crate::CapabilityEvidenceRecord;

use super::{
    InputCapabilities, InputCapabilityError, KeyboardCapabilities, MouseCapabilities, MouseProtocol,
};

const fn check_generation(
    expected: u64,
    record: CapabilityEvidenceRecord,
) -> Result<(), InputCapabilityError> {
    if record.session_generation == expected {
        Ok(())
    } else {
        Err(InputCapabilityError::StaleGeneration { expected, actual: record.session_generation })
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
        if let Err(error) = check_generation(self.classic.session_generation, record) {
            return Err(error);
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
        if let Err(error) = check_generation(self.classic.session_generation, record) {
            return Err(error);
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
        keyboard.records().into_iter().try_for_each(|record| self.validate(record))?;
        self.keyboard = keyboard;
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

    /// Replaces mouse capabilities after checking their session generation.
    ///
    /// # Errors
    ///
    /// Returns [`InputCapabilityError::StaleGeneration`] when any mouse record
    /// belongs to another session generation.
    pub fn set_mouse(&mut self, mouse: MouseCapabilities) -> Result<(), InputCapabilityError> {
        mouse.records().into_iter().try_for_each(|record| self.validate(record))?;
        self.mouse = mouse;
        Ok(())
    }

    const fn validate(&self, record: CapabilityEvidenceRecord) -> Result<(), InputCapabilityError> {
        check_generation(self.session_generation, record)
    }
}
