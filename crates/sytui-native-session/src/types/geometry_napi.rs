use napi::bindgen_prelude::{
    FromNapiValue, Object, ToNapiValue, TypeName, Uint8Array, Uint32Array, ValidateNapiValue,
};
use napi::{Env, sys};

use super::{NativeGeometryPacked, geometry_model::NativeId};

#[expect(unsafe_code, reason = "`ToNapiValue` is an unsafe Node-API trait.")]
impl ToNapiValue for NativeGeometryPacked {
    unsafe fn to_napi_value(env: sys::napi_env, val: Self) -> napi::Result<sys::napi_value> {
        let mut object = Object::new(&Env::from_raw(env))?;
        object.set("header", Uint32Array::new(val.header))?;
        object.set("placements", Uint32Array::new(val.placements))?;
        object.set("frames", Uint32Array::new(val.frames))?;
        object.set("hitRegions", Uint32Array::new(val.hit_regions))?;
        object.set("inView", Uint32Array::new(val.in_view))?;
        object.set("masks", Uint8Array::new(val.masks))?;
        object.set("removedPlacements", Uint32Array::new(val.removed_placements))?;
        object.set("removedHitRegions", Uint32Array::new(val.removed_hit_regions))?;
        object.set("shifts", Uint32Array::new(val.shifts))?;
        for (name, words) in [
            ("hitRegionParts", val.hit_region_parts),
            ("halfRows", val.half_rows),
            ("scrollStyles", val.scroll_styles),
        ] {
            if !words.is_empty() {
                object.set(name, Uint32Array::new(words))?;
            }
        }
        // SAFETY: `env` is the live environment this trait method was called with and `object` was created in it.
        unsafe { Object::to_napi_value(env, object) }
    }
}

impl TypeName for NativeId {
    fn type_name() -> &'static str {
        String::type_name()
    }

    fn value_type() -> napi::ValueType {
        String::value_type()
    }
}

#[expect(unsafe_code, reason = "`ValidateNapiValue` is an unsafe Node-API trait.")]
impl ValidateNapiValue for NativeId {
    unsafe fn validate(
        env: sys::napi_env,
        napi_val: sys::napi_value,
    ) -> napi::Result<sys::napi_value> {
        // SAFETY: the arguments are the live environment and value this trait method received.
        unsafe { String::validate(env, napi_val) }
    }
}

#[expect(unsafe_code, reason = "`ToNapiValue` is an unsafe Node-API trait.")]
impl ToNapiValue for NativeId {
    unsafe fn to_napi_value(env: sys::napi_env, val: Self) -> napi::Result<sys::napi_value> {
        // SAFETY: `env` is the live environment this trait method was called with.
        unsafe { String::to_napi_value(env, val.0.to_string()) }
    }
}

#[expect(unsafe_code, reason = "`FromNapiValue` is an unsafe Node-API trait.")]
impl FromNapiValue for NativeId {
    unsafe fn from_napi_value(env: sys::napi_env, napi_val: sys::napi_value) -> napi::Result<Self> {
        // SAFETY: the arguments are the live environment and value this trait method received.
        let text = unsafe { String::from_napi_value(env, napi_val)? };
        text.parse::<u64>().map(Self).map_err(|cause| {
            napi::Error::new(
                napi::Status::InvalidArg,
                format!("geometry identity is not an unsigned 64-bit integer: {cause}"),
            )
        })
    }
}
