#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
        CellDimensions, CompositionCapabilities, GraphicsCapabilityProfile, InputCapabilities,
        KeyboardCapabilities, TerminalCapabilities, TerminalColorDepth, TerminalRouteCapabilities,
        TerminalRouteStack, TerminalTextGeometryCapabilities, TransferCapabilities, TransferMedia,
        TransferRoute, TransferRouteEvidence, WindowPixels,
    };

    fn record(generation: u64) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            generation,
            1,
        )
    }

    fn route(generation: u64, images: bool) -> TerminalRouteCapabilities {
        let mut route = TerminalRouteCapabilities::from_terminal_for(
            generation,
            TerminalCapabilities::supported(),
        );
        route.graphics.images = if images {
            crate::TerminalGraphicsCapabilities::supported_for(generation).images
        } else {
            CapabilityEvidenceRecord::unknown(generation)
        };
        route
    }

    fn evidence(generation: u64, images: bool) -> TierEvidence {
        let input = full_input(generation);
        let geometry = full_geometry(generation);
        let encoding = GraphicsCapabilityProfile::supported(generation);
        let transfer = full_transfer(generation);
        TierEvidence::new(
            input,
            geometry,
            encoding,
            transfer,
            CompositionCapabilities::supported(generation),
            route(generation, images),
        )
    }

    fn full_input(generation: u64) -> InputCapabilities {
        let keyboard = KeyboardCapabilities::kitty_for_session(generation)
            .with_trusted_route()
            .with_modifier_evidence(record(generation))
            .unwrap_or_else(|_| KeyboardCapabilities::unknown(generation));
        let mouse = crate::MouseCapabilities::pixel_for_session(generation)
            .with_motion_evidence(record(generation))
            .unwrap_or_else(|_| crate::MouseCapabilities::unknown(generation));
        InputCapabilities::classic_for_session(generation)
            .with_keyboard(keyboard)
            .and_then(|input| input.with_focus(record(generation)))
            .and_then(|input| input.with_bracketed_paste(record(generation)))
            .and_then(|input| input.with_mouse(mouse))
            .unwrap_or_else(|_| InputCapabilities::new(generation))
    }

    fn full_geometry(generation: u64) -> TerminalTextGeometryCapabilities {
        let mut geometry = TerminalTextGeometryCapabilities::new(generation);
        geometry.declare_color_depth(TerminalColorDepth::TrueColor);
        geometry.declare_synchronized_output(true);
        geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        geometry.observe_window_pixels(WindowPixels::new(640, 384));
        geometry
    }

    fn alignment_record(generation: u64, state: CapabilityEvidence) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::Capture,
            CapabilityConfidence::Observed,
            generation,
            0,
        )
    }

    fn full_transfer(generation: u64) -> TransferCapabilities {
        let evidence = record(generation);
        let route = TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let observations = TransferMedia::ALL.map(|media| {
            crate::TransferCapabilityObservation::new(
                media,
                evidence,
                match media {
                    TransferMedia::Direct => crate::TransferReplyExpectation::None,
                    TransferMedia::Chunked => crate::TransferReplyExpectation::Ack,
                    TransferMedia::File | TransferMedia::TemporaryFile => {
                        crate::TransferReplyExpectation::Completion
                    }
                    TransferMedia::SharedMemory => crate::TransferReplyExpectation::Release,
                },
                crate::TransferLimits::default_for(media),
            )
        });
        TransferCapabilities::from_observations(route, &observations)
    }

    #[test]
    fn complete_evidence_selects_the_strongest_tier() {
        let decision = TierPolicy::evaluate(&evidence(7, true));
        assert_eq!(decision.tier, Some(CapabilityTier::Media));
        assert_eq!(
            decision.reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
    }

    #[test]
    fn capture_correlated_alignment_allows_composition_after_geometry() {
        let mut profile = evidence(7, true);
        assert!(
            profile.geometry.observe_native_text_alignment(
                1,
                alignment_record(7, CapabilityEvidence::Supported,)
            )
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::InteractiveGraphics));
    }

    #[test]
    fn unknown_evidence_has_no_tier_and_has_stable_reason() {
        let evidence = TierEvidence::unknown(7);
        let decision = TierPolicy::evaluate(&evidence);
        assert_eq!(decision.tier, None);
        assert_eq!(
            decision.reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteRawMode)
        );
        for code in DowngradeReasonCode::ALL {
            assert!(!code.as_str().is_empty());
            assert!(!code.explanation().is_empty());
            assert!(code.explanation().len() <= 128);
        }
    }

    #[test]
    fn classic_fallback_without_protocol_evidence_does_not_enable_cell() {
        let mut profile = evidence(7, true);
        profile.input = InputCapabilities::new(7);

        assert_eq!(
            CapabilityTier::Cell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, None);
    }

    #[test]
    fn keyboard_protocol_unknown_unsupported_and_conflicting_evidence_fail_closed() {
        let mut unknown = evidence(7, true);
        unknown.input = InputCapabilities::new(7);
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&unknown).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );

        let mut unsupported = evidence(7, true);
        unsupported.input.keyboard.protocol_evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&unsupported).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );

        let mut ledger = crate::CapabilityLedger::new(7);
        let _ = ledger.observe(
            crate::INPUT_KEYBOARD_CLASSIC,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let _ = ledger.observe(
            crate::INPUT_KEYBOARD_CLASSIC,
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let mut conflicting = evidence(7, true);
        conflicting.input = InputCapabilities::from_ledger(&ledger);
        assert_eq!(conflicting.input.keyboard.protocol_evidence.state, CapabilityEvidence::Unknown);
        assert_eq!(
            CapabilityTier::Cell.failure_reason(&conflicting).map(DowngradeReason::code),
            Some(DowngradeReasonCode::InputKeyboard)
        );
    }

    #[test]
    fn enhanced_cell_requires_route_bracketed_paste_preservation() {
        let mut profile = evidence(7, true);
        let _ = profile.route.terminal.observe(
            "bracketed-paste",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
        );

        assert_eq!(
            CapabilityTier::EnhancedCell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteBracketedPaste)
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::Media));
    }

    #[test]
    fn route_qualified_predicates_have_stable_failure_codes() {
        let cases = [
            (CapabilityTier::Cell, "raw-mode", DowngradeReasonCode::RouteRawMode),
            (CapabilityTier::Cell, "alternate-screen", DowngradeReasonCode::RouteAlternateScreen),
            (CapabilityTier::Cell, "cursor", DowngradeReasonCode::RouteCursor),
            (CapabilityTier::Cell, "unicode", DowngradeReasonCode::RouteUnicode),
            (CapabilityTier::Cell, "keyboard", DowngradeReasonCode::RouteKeyboard),
            (CapabilityTier::EnhancedCell, "color", DowngradeReasonCode::RouteColor),
            (
                CapabilityTier::EnhancedCell,
                "synchronized-output",
                DowngradeReasonCode::RouteSynchronizedOutput,
            ),
            (
                CapabilityTier::EnhancedCell,
                "bracketed-paste",
                DowngradeReasonCode::RouteBracketedPaste,
            ),
            (CapabilityTier::EnhancedCell, "mouse", DowngradeReasonCode::RouteMouse),
            (CapabilityTier::Media, crate::CAPABILITY_IMAGES, DowngradeReasonCode::RouteImages),
        ];

        let states = [
            ("unknown", CapabilityEvidence::Unknown, CapabilityEvidenceSource::RouteObservation),
            (
                "unsupported",
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
            ),
            ("conflict", CapabilityEvidence::Unsupported, CapabilityEvidenceSource::Platform),
        ];
        for (tier, capability, expected) in cases {
            for (state_name, state, source) in states {
                let mut profile = evidence(7, true);
                if capability == crate::CAPABILITY_IMAGES {
                    profile.route.graphics.images = if state_name == "unsupported" {
                        CapabilityEvidenceRecord::new(
                            state,
                            source,
                            CapabilityConfidence::Confirmed,
                            7,
                            1,
                        )
                    } else {
                        CapabilityEvidenceRecord::unknown(7)
                    };
                } else if state_name == "unknown" {
                    let _ = profile.route.terminal.clear(capability);
                } else {
                    let _ = profile.route.terminal.observe(
                        capability,
                        state,
                        source,
                        CapabilityConfidence::Confirmed,
                    );
                }
                assert_eq!(
                    tier.failure_reason(&profile).map(DowngradeReason::code),
                    Some(expected),
                    "{capability} {state_name} should have a stable route reason"
                );
            }
        }
    }

    #[test]
    fn conflicting_route_bracketed_paste_evidence_stays_disabled() {
        let mut profile = evidence(7, true);
        let _ = profile.route.terminal.observe(
            "bracketed-paste",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Platform,
            CapabilityConfidence::Confirmed,
        );
        assert_eq!(profile.route.record("bracketed-paste").state, CapabilityEvidence::Unknown);
        assert_eq!(
            CapabilityTier::EnhancedCell.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteBracketedPaste)
        );
    }

    #[test]
    fn every_reason_is_canonical_and_cannot_carry_custom_text() {
        for code in DowngradeReasonCode::ALL {
            let reason = DowngradeReason::new(code);
            assert_eq!(reason.code(), code);
            assert_eq!(reason.explanation(), code.explanation());
            assert_eq!(reason.explanation_text(), code.explanation());
            assert_eq!(reason.to_string(), format!("{}: {}", code.as_str(), code.explanation()));
        }
    }

    #[test]
    fn representative_partial_profiles_lower_at_the_first_missing_feature() {
        let cases = [
            (CapabilityTier::Cell, DowngradeReasonCode::RouteRawMode),
            (CapabilityTier::EnhancedCell, DowngradeReasonCode::InputEnhancedKeyboard),
            (CapabilityTier::Media, DowngradeReasonCode::RouteImages),
            (CapabilityTier::CompositedMedia, DowngradeReasonCode::GeometryPixels),
            (
                CapabilityTier::InteractiveGraphics,
                DowngradeReasonCode::GraphicsInteractivePlacement,
            ),
        ];
        for (tier, expected) in cases {
            let mut profile = evidence(7, true);
            match tier {
                CapabilityTier::Cell => {
                    profile.route = TerminalRouteCapabilities::unavailable_for(7);
                }
                CapabilityTier::EnhancedCell => {
                    profile.input = InputCapabilities::classic_for_session(7);
                }
                CapabilityTier::Media => {
                    profile.route.graphics.images = CapabilityEvidenceRecord::unknown(7);
                }
                CapabilityTier::CompositedMedia => {
                    profile.geometry.resize();
                }
                CapabilityTier::InteractiveGraphics => {
                    profile.geometry.observe_native_text_alignment(
                        1,
                        alignment_record(7, CapabilityEvidence::Supported),
                    );
                    profile.composition.interactive_placement =
                        CapabilityEvidenceRecord::unknown(7);
                }
            }
            assert_eq!(tier.failure_reason(&profile).map(DowngradeReason::code), Some(expected));
            assert!(tier.resolve(&profile).tier.is_none_or(|selected| selected < tier));
        }
    }

    #[test]
    fn route_intersection_can_only_lower_graphics() {
        let left = route(7, true);
        let mut right = route(7, true);
        right.graphics.images = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        let intersection = left.intersect(&right, 7);
        let mut profile = evidence(7, true);
        profile.route = intersection;
        assert_eq!(TierPolicy::evaluate(&profile).tier, Some(CapabilityTier::EnhancedCell));
        assert_eq!(
            CapabilityTier::Media.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::RouteImages)
        );
    }

    #[test]
    fn identity_only_route_metadata_never_enables_a_tier() {
        let hinted =
            crate::TerminalRouteHop::hinted(crate::TerminalRouteHopKind::Terminal, "kitty")
                .with_metadata(crate::TerminalRouteMetadata {
                    terminal_name: Some(String::from("kitty")),
                    process_name: None,
                    environment: None,
                });
        let stack = TerminalRouteStack::new(7, vec![hinted]).unwrap_or_else(|_| {
            TerminalRouteStack::new(
                7,
                vec![crate::TerminalRouteHop::local_pty(
                    TerminalRouteCapabilities::unavailable_for(7),
                )],
            )
            .unwrap_or_else(|_| unreachable!())
        });
        let profile = TierEvidence::from_route_stack(
            InputCapabilities::classic_for_session(7),
            TerminalTextGeometryCapabilities::new(7),
            GraphicsCapabilityProfile::unknown(7),
            TransferCapabilities::unknown(),
            CompositionCapabilities::unknown(7),
            &stack,
        );
        assert_eq!(TierPolicy::evaluate(&profile).tier, None);
    }

    #[test]
    fn all_component_generations_are_checked_before_rich_predicates() {
        let mut profile = evidence(7, true);
        profile.encoding = GraphicsCapabilityProfile::unknown(8);
        let reason = CapabilityTier::Media.failure_reason(&profile);
        assert_eq!(
            reason.map(DowngradeReason::code),
            Some(DowngradeReasonCode::GenerationMismatch)
        );
    }

    #[test]
    fn requested_tier_does_not_upgrade_above_the_request() {
        let profile = evidence(7, true);
        assert_eq!(
            TierPolicy::resolve(CapabilityTier::Media, &profile).tier,
            Some(CapabilityTier::Media)
        );
    }

    #[test]
    fn stable_property_route_restrictions_never_increase_a_tier() {
        let base = evidence(7, true);
        let route_caps = [
            "raw-mode",
            "alternate-screen",
            "cursor",
            "unicode",
            "keyboard",
            "color",
            "synchronized-output",
            "mouse",
            crate::CAPABILITY_IMAGES,
        ];
        for (index, capability) in route_caps.into_iter().enumerate() {
            let mut reduced = base.route.clone();
            let _ = reduced.terminal.observe(
                capability,
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
            );
            if capability == crate::CAPABILITY_IMAGES {
                reduced.graphics.images = CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Unsupported,
                    CapabilityEvidenceSource::RouteObservation,
                    CapabilityConfidence::Confirmed,
                    7,
                    index as u64,
                );
            }
            let mut profile = base.clone();
            profile.route = reduced;
            let original = TierPolicy::evaluate(&base).tier;
            let lowered = TierPolicy::evaluate(&profile).tier;
            assert!(lowered <= original);
        }
    }

    #[test]
    fn pixel_geometry_requires_both_observed_dimensions() {
        let mut profile = evidence(7, true);
        profile.geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        profile.geometry.observe_window_pixels(WindowPixels::new(640, 384));
        profile
            .geometry
            .observe_native_text_alignment(1, alignment_record(7, CapabilityEvidence::Supported));
        assert!(profile.geometry.supports_compositing());
        assert!(CapabilityTier::CompositedMedia.is_supported(&profile));

        profile.geometry.resize();
        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryPixels)
        );
    }

    #[test]
    fn composited_media_requires_measured_native_text_alignment() {
        let mut profile = evidence(7, true);
        profile
            .geometry
            .observe_native_text_alignment(1, alignment_record(7, CapabilityEvidence::Unsupported));

        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
        assert_eq!(
            TierPolicy::evaluate(&profile).tier,
            Some(CapabilityTier::Media),
            "alignment failure lowers only the composited tier"
        );
    }

    #[test]
    fn stale_alignment_evidence_lowers_composition_but_not_cell_or_media() {
        let mut profile = evidence(7, true);
        profile.geometry.resize();
        profile.geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
        profile.geometry.observe_window_pixels(WindowPixels::new(640, 384));
        assert!(
            !profile.geometry.observe_native_text_alignment(
                1,
                alignment_record(8, CapabilityEvidence::Supported,)
            )
        );

        assert!(CapabilityTier::EnhancedCell.is_supported(&profile));
        assert!(CapabilityTier::Media.is_supported(&profile));
        assert_eq!(
            CapabilityTier::CompositedMedia.failure_reason(&profile).map(DowngradeReason::code),
            Some(DowngradeReasonCode::GeometryTextAlignment)
        );
    }
}
