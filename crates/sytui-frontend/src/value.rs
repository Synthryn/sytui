use super::{
    BoundedBytes, BoundedText, MAX_BATCH_BYTES, PropertyValue, ProtocolError, UiError, bounded_text,
};

/// Values accepted by property and style authoring methods.
///
/// Existing protocol [`PropertyValue`] values are accepted directly. The
/// primitive implementations are convenience conversions that still apply
/// the protocol text and byte bounds before a mutation enters a transaction.
pub trait IntoPropertyValue {
    /// Convert this value into a bounded protocol property value.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the value cannot satisfy protocol bounds.
    fn into_property_value(self) -> Result<PropertyValue, UiError>;
}

impl IntoPropertyValue for PropertyValue {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(self)
    }
}

impl IntoPropertyValue for BoundedText {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Text(self))
    }
}

impl IntoPropertyValue for BoundedBytes {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Bytes(self))
    }
}

impl IntoPropertyValue for &str {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Text(bounded_text(self)?))
    }
}

impl IntoPropertyValue for String {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        self.as_str().into_property_value()
    }
}

impl IntoPropertyValue for &String {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        self.as_str().into_property_value()
    }
}

impl IntoPropertyValue for Vec<u8> {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        BoundedBytes::try_from_vec(self, MAX_BATCH_BYTES)
            .map(PropertyValue::Bytes)
            .map_err(ProtocolError::from)
            .map_err(UiError::from)
    }
}

impl IntoPropertyValue for &[u8] {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        BoundedBytes::try_from_slice(self, MAX_BATCH_BYTES)
            .map(PropertyValue::Bytes)
            .map_err(ProtocolError::from)
            .map_err(UiError::from)
    }
}

impl IntoPropertyValue for bool {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Bool(self))
    }
}

impl IntoPropertyValue for i64 {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Integer(self))
    }
}

impl IntoPropertyValue for u64 {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        i64::try_from(self)
            .map(PropertyValue::Integer)
            .map_err(|_| UiError::InvalidInput("integer value exceeds the protocol i64 range"))
    }
}

macro_rules! impl_small_integer_property_values {
    ($($type:ty),+ $(,)?) => {
        $(
            impl IntoPropertyValue for $type {
                fn into_property_value(self) -> Result<PropertyValue, UiError> {
                    Ok(PropertyValue::Integer(i64::from(self)))
                }
            }
        )+
    };
}

impl_small_integer_property_values!(i8, i16, i32, u8, u16, u32);
