use std::path::Path;

fn main() -> Result<(), String> {
    pyo3_build_config::add_extension_module_link_args();

    if !target_is_windows() {
        if let Some(lib_dir) = pyo3_build_config::get().lib_dir() {
            if !Path::new(lib_dir).is_dir() {
                return Err(format!(
                    "sytui-pyo3: PyO3 selected Python runtime directory does not exist: {lib_dir}; set PYO3_PYTHON to a valid interpreter or PYO3_CONFIG_FILE to a valid config"
                ));
            }
            println!("cargo:rustc-link-arg-tests=-Wl,-rpath,{lib_dir}");
            let loader_env =
                if target_is_macos() { "DYLD_LIBRARY_PATH" } else { "LD_LIBRARY_PATH" };
            println!("cargo:rustc-env={loader_env}={lib_dir}");
        }
    }
    Ok(())
}

#[expect(
    clippy::disallowed_methods,
    reason = "Cargo exposes the target OS only through this build-script environment."
)]
fn target_is_windows() -> bool {
    std::env::var_os("CARGO_CFG_TARGET_OS").is_some_and(|value| value == "windows")
}

#[expect(
    clippy::disallowed_methods,
    reason = "Cargo exposes the target OS only through this build-script environment."
)]
fn target_is_macos() -> bool {
    std::env::var_os("CARGO_CFG_TARGET_OS").is_some_and(|value| value == "macos")
}
