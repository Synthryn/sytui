use super::super::{MAX_REQUEST_BYTES, RequestError, Value};

pub(crate) fn decode_bytes(value: &Value, maximum: usize) -> Result<Vec<u8>, RequestError> {
    let bytes = match value {
        Value::String(value) => {
            if value.len() > base64_encoded_len(maximum)? {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            decode_base64(value)?
        }
        Value::Array(values) => {
            if values.len() > maximum {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            values
                .iter()
                .map(|value| {
                    value.as_u64().and_then(|value| u8::try_from(value).ok()).ok_or_else(|| {
                        RequestError::invalid("byte array contains a non-byte value")
                    })
                })
                .collect::<Result<Vec<_>, _>>()?
        }
        _ => return Err(RequestError::invalid("bytes must be base64 text or an array of bytes")),
    };
    if bytes.len() > maximum {
        return Err(RequestError::invalid("byte payload exceeds its bound"));
    }
    Ok(bytes)
}

pub(crate) fn decode_base64(value: &str) -> Result<Vec<u8>, RequestError> {
    if value.len() > MAX_REQUEST_BYTES {
        return Err(RequestError::invalid("base64 payload exceeds its bound"));
    }
    let bytes = value.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return Err(RequestError::invalid("base64 payload has invalid padding"));
    }
    let mut result = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut index = 0;
    while index < bytes.len() {
        let a = base64_value(bytes[index])?;
        let b = base64_value(bytes[index + 1])?;
        let third_padding = bytes[index + 2] == b'=';
        let fourth_padding = bytes[index + 3] == b'=';
        if third_padding && !fourth_padding {
            return Err(RequestError::invalid("base64 payload has invalid padding"));
        }
        if (third_padding || fourth_padding) && index + 4 != bytes.len() {
            return Err(RequestError::invalid("base64 padding is only permitted at the end"));
        }
        let c = if third_padding { 0 } else { base64_value(bytes[index + 2])? };
        let d = if fourth_padding { 0 } else { base64_value(bytes[index + 3])? };
        if third_padding && b & 0x0f != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        if fourth_padding && !third_padding && c & 0x03 != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        result.push((a << 2) | (b >> 4));
        if !third_padding {
            result.push((b << 4) | (c >> 2));
        }
        if !fourth_padding {
            result.push((c << 6) | d);
        }
        index += 4;
    }
    Ok(result)
}

pub(crate) fn base64_value(value: u8) -> Result<u8, RequestError> {
    match value {
        b'A'..=b'Z' => Ok(value - b'A'),
        b'a'..=b'z' => Ok(value - b'a' + 26),
        b'0'..=b'9' => Ok(value - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(RequestError::invalid("base64 payload contains an invalid character")),
    }
}

pub(crate) fn encode_base64(value: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let capacity = value.len().div_ceil(3).saturating_mul(4);
    let mut output = String::with_capacity(capacity);
    for chunk in value.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied();
        let third = chunk.get(2).copied();
        output.push(char::from(TABLE[usize::from(first >> 2)]));
        output.push(char::from(
            TABLE[usize::from(((first & 0x03) << 4) | (second.unwrap_or(0) >> 4))],
        ));
        output.push(second.map_or('=', |second| {
            char::from(TABLE[usize::from(((second & 0x0f) << 2) | (third.unwrap_or(0) >> 6))])
        }));
        output.push(third.map_or('=', |third| char::from(TABLE[usize::from(third & 0x3f)])));
    }
    output
}

pub(crate) fn base64_encoded_len(length: usize) -> Result<usize, RequestError> {
    length
        .checked_add(2)
        .map(|value| value / 3)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| RequestError::state("base64 output size overflowed"))
}
