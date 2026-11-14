//! Node-API projection of [`NativeGeometryPacked`]: each record table is one typed array.

use napi::bindgen_prelude::{Object, ToNapiValue, Uint8Array, Uint32Array};
use napi::{Env, sys};

use super::NativeGeometryPacked;

#[expect(unsafe_code, reason = "`ToNapiValue` is an unsafe Node-API trait.")]
impl ToNapiValue for NativeGeometryPacked {
    unsafe fn to_napi_value(env: sys::napi_env, value: Self) -> napi::Result<sys::napi_value> {
        let mut object = Object::new(&Env::from_raw(env))?;
        object.set("delta", value.delta)?;
        object.set("placements", Uint32Array::new(value.placements))?;
        object.set("hitRegions", Uint32Array::new(value.hit_regions))?;
        object.set("masks", Uint8Array::new(value.masks))?;
        object.set("removedPlacements", Uint32Array::new(value.removed_placements))?;
        object.set("removedHitRegions", Uint32Array::new(value.removed_hit_regions))?;
        // SAFETY: `env` is the live environment this trait method was called with and `object` was created in it.
        unsafe { Object::to_napi_value(env, object) }
    }
}
