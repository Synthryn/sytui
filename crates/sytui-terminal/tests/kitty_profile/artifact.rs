use super::*;

impl KittyCaptureArtifact {
    pub(super) fn captured() -> Self {
        Self {
            binding: CaptureBinding::captured(),
            query: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 31,
                response_id: 31,
            },
            da1: CorrelatedObservation::supported(),
            da1_payload: "62;52;",
            formats: [
                FormatObservation {
                    reply: ReplyObservation {
                        evidence: CorrelatedObservation::supported(),
                        expected_id: 101,
                        response_id: 101,
                    },
                    format: KittyFormat::Rgb,
                },
                FormatObservation {
                    reply: ReplyObservation {
                        evidence: CorrelatedObservation::supported(),
                        expected_id: 102,
                        response_id: 102,
                    },
                    format: KittyFormat::Rgba,
                },
            ],
            zlib: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 105,
                response_id: 105,
            },
            zlib_compression: GraphicsCompression::Zlib,
            chunking: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 104,
                response_id: 104,
            },
            chunk_count: 32,
            chunk_markers: true,
            commands: vec![
                CommandObservation::transmit(101),
                CommandObservation::transmit(102),
                CommandObservation::transmit(103),
                CommandObservation::transmit(105),
                CommandObservation::transmit(104),
                CommandObservation::transmit(1),
                CommandObservation::put(1, 1),
                CommandObservation::put(1, 2),
                CommandObservation::put(1, 1),
                CommandObservation::scoped_delete(1, 1),
                CommandObservation::scoped_delete(1, 2),
                CommandObservation::free_image(1),
            ],
            placement: CorrelatedObservation::supported(),
            placement_ids: [1, 2],
            crop: sytui_terminal::CropRect::new(2, 1, 10, 6),
            crop_evidence: CorrelatedObservation::supported(),
            offset: (3, 2),
            offset_evidence: CorrelatedObservation::supported(),
            alpha: [0, 128, 255],
            alpha_evidence: CorrelatedObservation::supported(),
            signed_z: [-1, 1],
            signed_z_evidence: CorrelatedObservation::supported(),
            resize_evidence: CorrelatedObservation::supported(),
            resize_before: WindowPixels::new(374, 1_924),
            resize_after: WindowPixels::new(459, 1_924),
            movement: CorrelatedObservation::supported(),
            movement_destination: sytui_protocol::ClipRect::new(100, 200, 13, 9),
            cleanup: CorrelatedObservation::supported(),
            cleanup_scope: [(1, 1), (1, 2)],
            cleanup_image: 1,
        }
    }

    pub(super) fn without_feature(mut self, feature: KittyFeature) -> Self {
        match feature {
            KittyFeature::Query => self.query.evidence.state = FixtureState::Unknown,
            KittyFeature::Da1 => {
                self.da1.state = FixtureState::Unknown;
                self.da1_payload = "";
            }
            KittyFeature::Formats => {
                for format in &mut self.formats {
                    format.reply.evidence.state = FixtureState::Unknown;
                }
            }
            KittyFeature::Zlib => {
                self.zlib.evidence.state = FixtureState::Unknown;
                self.zlib_compression = GraphicsCompression::Unknown;
            }
            KittyFeature::Chunking => {
                self.chunking.evidence.state = FixtureState::Unknown;
                self.chunk_markers = false;
            }
            KittyFeature::Ids => self.commands.clear(),
            KittyFeature::Placements => self.placement.state = FixtureState::Unknown,
            KittyFeature::Crop => {
                self.crop = sytui_terminal::CropRect::new(0, 0, 0, 0);
                self.crop_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Offset => {
                self.offset = (0, 0);
                self.offset_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Alpha => {
                self.alpha = [0, 0, 0];
                self.alpha_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::SignedZ => {
                self.signed_z = [0, 0];
                self.signed_z_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Cleanup => {
                self.cleanup.state = FixtureState::Unknown;
                self.cleanup_scope = [(0, 0), (0, 0)];
            }
            KittyFeature::Resize => {
                self.resize_after = self.resize_before;
                self.resize_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Movement => {
                self.movement.state = FixtureState::Unknown;
                self.movement_destination = sytui_protocol::ClipRect::new(0, 0, 0, 0);
            }
        }
        self
    }

    #[expect(clippy::too_many_lines, reason = "each capture feature has an explicit predicate")]
    pub(super) fn state(&self, feature: KittyFeature) -> FixtureState {
        if !self.binding.is_valid() {
            return FixtureState::Unknown;
        }
        match feature {
            KittyFeature::Query => self.query.resolve(&self.binding),
            KittyFeature::Da1 => {
                if self.da1_payload == "62;52;" {
                    self.da1.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Formats => {
                let states = self
                    .formats
                    .iter()
                    .zip([KittyFormat::Rgb, KittyFormat::Rgba])
                    .map(|(format, expected)| format.resolve(&self.binding, expected))
                    .collect::<Vec<_>>();
                all_states(&states)
            }
            KittyFeature::Zlib => {
                if self.zlib_compression == GraphicsCompression::Zlib {
                    self.zlib.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Chunking => {
                if self.chunk_count > 1 && self.chunk_markers {
                    self.chunking.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Ids => {
                if command_trace_valid(&self.commands, &self.binding) {
                    FixtureState::Supported
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Placements => {
                if self.placement_ids == [1, 2] {
                    self.placement.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Crop => {
                if self.crop == sytui_terminal::CropRect::new(2, 1, 10, 6) {
                    self.crop_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Offset => {
                if self.offset == (3, 2) {
                    self.offset_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Alpha => {
                if self.alpha == [0, 128, 255]
                    && self.formats[1].resolve(&self.binding, KittyFormat::Rgba)
                        == FixtureState::Supported
                {
                    self.alpha_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::SignedZ => {
                if self.signed_z == [-1, 1] {
                    self.signed_z_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Cleanup => {
                if self.cleanup_scope == [(1, 1), (1, 2)]
                    && self.cleanup_image == 1
                    && cleanup_trace_valid(&self.commands, &self.binding)
                {
                    self.cleanup.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Resize => {
                if self.resize_before == self.binding.window
                    && self.resize_before != self.resize_after
                    && self.resize_after.is_valid()
                    && self.resize_after.height == self.resize_before.height
                    && self.resize_evidence.resolve(&self.binding) == FixtureState::Supported
                {
                    FixtureState::Supported
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Movement => {
                if command_trace_valid(&self.commands, &self.binding)
                    && self
                        .commands
                        .iter()
                        .filter(|command| command.kind == CommandKind::Put)
                        .count()
                        >= 3
                    && self.movement_destination == sytui_protocol::ClipRect::new(100, 200, 13, 9)
                {
                    self.movement.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
        }
    }

    pub(super) fn certification(&self) -> KittyCertification {
        if KittyFeature::ALL.iter().all(|feature| self.state(*feature) == FixtureState::Supported) {
            KittyCertification::PhysicalCaptured
        } else {
            KittyCertification::PhysicalUnavailable
        }
    }
}

impl CommandObservation {
    pub(super) const fn transmit(image_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::Transmit,
            image_id: Some(image_id),
            placement_id: None,
        }
    }

    pub(super) const fn put(image_id: u32, placement_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::Put,
            image_id: Some(image_id),
            placement_id: Some(placement_id),
        }
    }

    pub(super) const fn scoped_delete(image_id: u32, placement_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::ScopedDelete,
            image_id: Some(image_id),
            placement_id: Some(placement_id),
        }
    }

    pub(super) const fn free_image(image_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::FreeImage,
            image_id: Some(image_id),
            placement_id: None,
        }
    }
}
