use super::generated::{
    LIMIT_ENTRIES, LIMIT_KEY_BYTES, LIMIT_PACKET_BYTES, LIMIT_TEXT_BYTES, VALUE_FALSE, VALUE_LIST,
    VALUE_NUMBER, VALUE_RECORD, VALUE_TEXT, VALUE_TRUE,
};
use super::{
    Result, StyleAuthoringEntry, StyleAuthoringError, StyleAuthoringErrorKind as Kind,
    StyleAuthoringList, StyleAuthoringRecord, StyleAuthoringValue,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct Reader<'a> {
    bytes: &'a [u8],
    position: usize,
    base: usize,
}
impl<'a> Reader<'a> {
    pub(super) const fn new(bytes: &'a [u8]) -> Self {
        Self::at(bytes, 0)
    }
    pub(super) const fn at(bytes: &'a [u8], base: usize) -> Self {
        Self { bytes, position: 0, base }
    }
    pub(super) const fn base(&self) -> usize {
        self.base
    }
    pub(super) fn error(self, kind: Kind) -> StyleAuthoringError {
        StyleAuthoringError { kind, offset: self.base + self.position }
    }
    pub(super) fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let end = self.position.checked_add(count).ok_or_else(|| self.error(Kind::Limit))?;
        let bytes =
            self.bytes.get(self.position..end).ok_or_else(|| self.error(Kind::Truncated))?;
        self.position = end;
        Ok(bytes)
    }
    pub(super) fn byte(&mut self) -> Result<u8> {
        self.take(1)?.first().copied().ok_or_else(|| self.error(Kind::Truncated))
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn u16(&mut self) -> Result<u16> {
        let bytes = self.take(2)?.try_into().map_err(|_| self.error(Kind::Truncated))?;
        Ok(u16::from_le_bytes(bytes))
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn count(&mut self, maximum: usize) -> Result<usize> {
        let bytes = self.take(4)?.try_into().map_err(|_| self.error(Kind::Truncated))?;
        let value =
            usize::try_from(u32::from_le_bytes(bytes)).map_err(|_| self.error(Kind::Limit))?;
        if value > maximum {
            return Err(self.error(Kind::Limit));
        }
        Ok(value)
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn text(&mut self, maximum: usize) -> Result<&'a str> {
        let bytes = self.count(maximum)?;
        core::str::from_utf8(self.take(bytes)?).map_err(|_| self.error(Kind::Utf8))
    }
    fn list(&mut self) -> Result<(Self, usize)> {
        let bytes = self.count(LIMIT_PACKET_BYTES)?;
        let count = self.count(LIMIT_ENTRIES)?;
        let base = self.base + self.position;
        Ok((Self { bytes: self.take(bytes)?, position: 0, base }, count))
    }
    pub(super) fn finish(self) -> Result<()> {
        if self.position != self.bytes.len() {
            return Err(self.error(Kind::Trailing));
        }
        Ok(())
    }
    pub(super) fn entry(&mut self) -> Result<StyleAuthoringEntry<'a>> {
        let key = self.text(LIMIT_KEY_BYTES)?;
        Ok(StyleAuthoringEntry { key, value: self.value()? })
    }
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn value(&mut self) -> Result<StyleAuthoringValue<'a>> {
        Ok(match self.byte()? {
            VALUE_FALSE => StyleAuthoringValue::Boolean(false),
            VALUE_TRUE => StyleAuthoringValue::Boolean(true),
            VALUE_NUMBER => {
                let bytes = self.take(8)?.try_into().map_err(|_| self.error(Kind::Truncated))?;
                let value = f64::from_le_bytes(bytes);
                if !value.is_finite() || (value == 0.0 && value.is_sign_negative()) {
                    return Err(self.error(Kind::Value));
                }
                StyleAuthoringValue::Number(value)
            }
            VALUE_TEXT => StyleAuthoringValue::Text(self.text(LIMIT_TEXT_BYTES)?),
            VALUE_LIST => {
                let (reader, remaining) = self.list()?;
                StyleAuthoringValue::List(StyleAuthoringList { reader, remaining })
            }
            VALUE_RECORD => {
                let (reader, remaining) = self.list()?;
                StyleAuthoringValue::Record(StyleAuthoringRecord { reader, remaining })
            }
            _ => return Err(self.error(Kind::Tag)),
        })
    }
}
