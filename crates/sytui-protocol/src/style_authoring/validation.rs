use super::generated::{
    LIMIT_NESTING, LIMIT_VALUES, NODE_FIELDS, NODE_REQUIRED, THEME_FIELDS, THEME_REQUIRED,
};
use super::{
    Reader, Result, StyleAuthoringErrorKind as Kind, StyleAuthoringKind, StyleAuthoringRecord,
    StyleAuthoringValue,
};

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn root(kind: StyleAuthoringKind, mut root: StyleAuthoringRecord<'_>) -> Result<usize> {
    let (fields, required) = match kind {
        StyleAuthoringKind::Node => (NODE_FIELDS, NODE_REQUIRED),
        StyleAuthoringKind::Theme => (THEME_FIELDS, THEME_REQUIRED),
    };
    let mut count = 1;
    let mut seen = 0_u64;
    let mut previous = None;
    while let Some(entry) = root.next() {
        let entry = entry?;
        ordered_key(&mut previous, entry.key, root.reader)?;
        let (index, (_, shape)) = fields
            .iter()
            .enumerate()
            .find(|(_, (key, _))| *key == entry.key)
            .ok_or_else(|| root.reader.error(Kind::RootField))?;
        let shift = u32::try_from(index).map_err(|_| root.reader.error(Kind::Limit))?;
        seen |= 1_u64.checked_shl(shift).ok_or_else(|| root.reader.error(Kind::Limit))?;
        let strings = matches!(*shape, "text-list" | "text-or-text-list");
        let valid = match *shape {
            "text" => matches!(entry.value, StyleAuthoringValue::Text(_)),
            "record" => matches!(entry.value, StyleAuthoringValue::Record(_)),
            "text-list" => matches!(entry.value, StyleAuthoringValue::List(_)),
            "text-or-text-list" => {
                matches!(entry.value, StyleAuthoringValue::Text(_) | StyleAuthoringValue::List(_))
            }
            _ => false,
        };
        if !valid {
            return Err(root.reader.error(Kind::RootField));
        }
        value(&entry.value, 1, &mut count, root.reader, strings)?;
    }
    root.reader.finish()?;
    for name in required {
        let index = fields
            .iter()
            .position(|(key, _)| key == name)
            .ok_or_else(|| root.reader.error(Kind::RootField))?;
        let bit = 1_u64
            .checked_shl(u32::try_from(index).map_err(|_| root.reader.error(Kind::Limit))?)
            .ok_or_else(|| root.reader.error(Kind::Limit))?;
        if seen & bit == 0 {
            return Err(root.reader.error(Kind::RootField));
        }
    }
    Ok(count)
}

fn value(
    value: &StyleAuthoringValue<'_>,
    depth: usize,
    count: &mut usize,
    reader: Reader<'_>,
    strings_only: bool,
) -> Result<()> {
    if *count >= LIMIT_VALUES {
        return Err(reader.error(Kind::Limit));
    }
    *count += 1;
    match value {
        StyleAuthoringValue::Boolean(_)
        | StyleAuthoringValue::Number(_)
        | StyleAuthoringValue::Text(_) => Ok(()),
        StyleAuthoringValue::List(list) => {
            if depth >= LIMIT_NESTING {
                return Err(reader.error(Kind::Limit));
            }
            let mut list = list.clone();
            while let Some(item) = list.next() {
                let item = item?;
                if strings_only && !matches!(item, StyleAuthoringValue::Text(_)) {
                    return Err(list.reader.error(Kind::RootField));
                }
                self::value(&item, depth + 1, count, list.reader, false)?;
            }
            list.reader.finish()
        }
        StyleAuthoringValue::Record(record) => {
            if depth >= LIMIT_NESTING {
                return Err(reader.error(Kind::Limit));
            }
            let mut record = record.clone();
            let mut previous = None;
            while let Some(entry) = record.next() {
                let entry = entry?;
                ordered_key(&mut previous, entry.key, record.reader)?;
                self::value(&entry.value, depth + 1, count, record.reader, false)?;
            }
            record.reader.finish()
        }
    }
}

fn ordered_key<'a>(previous: &mut Option<&'a str>, key: &'a str, reader: Reader<'_>) -> Result<()> {
    if previous.is_some_and(|value| {
        value.encode_utf16().cmp(key.encode_utf16()) != core::cmp::Ordering::Less
    }) {
        return Err(reader.error(Kind::Order));
    }
    *previous = Some(key);
    Ok(())
}
