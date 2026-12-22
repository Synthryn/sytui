fn validate_probe_encoding(encoding: GraphicsEncoding) -> Result<(), KittyProbeError> {
    if matches!(encoding, GraphicsEncoding::RawRgb | GraphicsEncoding::RawRgba) {
        Ok(())
    } else {
        Err(KittyProbeError::UnsupportedEncoding { encoding })
    }
}
