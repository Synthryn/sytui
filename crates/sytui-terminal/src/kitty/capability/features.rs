// The Kitty feature questions: APC commands, which Apple Terminal prints as letters.

use super::{
    KittyFeatureAnswer, KittyQueryId, TerminalIdentity, allocate_process_kitty_query_id,
    release_active_kitty_probe_id, retain_active_kitty_probe_id,
};

/// One question, asked of an image id of its own.
#[derive(Debug, Default)]
pub(super) struct FeatureQuestion {
    image: Option<KittyQueryId>,
    /// `None` until one came, a refusal included.
    pub(super) answer: Option<KittyFeatureAnswer>,
}

const FEATURE_KEYS: [&str; 2] = ["e=T,U=1", "e=p,z=-1"];

impl TerminalIdentity {
    /// The graphics feature questions, once per identity query that allows them, and only after
    /// an answer has shown that this is not Apple Terminal: over SSH nothing else tells.
    ///
    /// The caller appends the device-attributes query.
    pub fn feature_query(&mut self) -> Option<Vec<u8>> {
        if !self.features_due || self.secondary_attributes.is_none() || self.prints_apc() {
            return None;
        }
        Some(self.write_features())
    }

    pub(super) fn write_features(&mut self) -> Vec<u8> {
        self.features_due = false;
        let mut query = Vec::new();
        for (question, keys) in self.features.iter_mut().zip(FEATURE_KEYS) {
            if question.image.is_none() {
                question.image = allocate_process_kitty_query_id()
                    .ok()
                    .filter(|image| retain_active_kitty_probe_id(*image));
            }
            if let Some(image) = question.image {
                query.extend_from_slice(
                    format!("\x1b_Ga=q,i={},{keys}\x1b\\", image.get()).as_bytes(),
                );
            }
        }
        query
    }

    pub(super) fn observe_feature(&mut self, command: &str, payload: &str) -> bool {
        let Some(keys) = command.strip_prefix("Gi=") else { return false };
        let (image, echoed) = keys.split_once(',').unwrap_or((keys, ""));
        let Ok(image) = image.parse::<u32>() else { return false };
        let Some(question) = self
            .features
            .iter_mut()
            .find(|question| question.image.is_some_and(|id| id.get() == image))
        else {
            return false;
        };
        question.answer = Some(if echoed.split(',').any(|key| key.starts_with("e=")) {
            KittyFeatureAnswer::Supported
        } else if payload.starts_with("ENOTSUP") {
            KittyFeatureAnswer::Unsupported
        } else {
            KittyFeatureAnswer::Unknown
        });
        true
    }

    /// What the two feature questions established together.
    #[must_use]
    pub fn kitty_features(&self) -> KittyFeatureAnswer {
        let answers = self.features.each_ref().map(|question| question.answer.unwrap_or_default());
        if answers.contains(&KittyFeatureAnswer::Unsupported) {
            KittyFeatureAnswer::Unsupported
        } else if answers == [KittyFeatureAnswer::Supported; 2] {
            KittyFeatureAnswer::Supported
        } else {
            KittyFeatureAnswer::Unknown
        }
    }

    pub(super) fn release_feature_images(&self) {
        for image in self.features.iter().filter_map(|question| question.image) {
            release_active_kitty_probe_id(image);
        }
    }
}
