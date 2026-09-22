use super::CustomSurfaceResourceError;
use crate::CustomPaintCapability;

#[test]
fn resource_error_codes_remain_stable() {
    let cases = [
        (CustomSurfaceResourceError::InvalidInput(String::new()), "custom_surface.invalid_input"),
        (CustomSurfaceResourceError::LimitExceeded(String::new()), "custom_surface.limit_exceeded"),
        (CustomSurfaceResourceError::StaleGeometry(String::new()), "custom_surface.stale_identity"),
        (
            CustomSurfaceResourceError::UnsupportedCapability {
                required: CustomPaintCapability::KittyGraphics,
            },
            "custom_surface.unsupported_capability",
        ),
        (
            CustomSurfaceResourceError::UpdateRateExceeded {
                frame: 0,
                maximum: 1,
                window_frames: 1,
            },
            "custom_surface.update_rate",
        ),
    ];

    for (error, expected) in cases {
        assert_eq!(error.code(), expected);
    }
}
