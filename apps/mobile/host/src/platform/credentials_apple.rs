#[cfg(target_os = "ios")]
use security_framework::access_control::{ProtectionMode, SecAccessControl};
use security_framework::passwords::{self, PasswordOptions};
use std::path::Path;

const SERVICE: &str = "com.lulu.app.credentials.v1";
const NOT_FOUND: i32 = -25300;

pub fn get(_: &Path, key: &str) -> Result<String, String> {
    match passwords::generic_password(PasswordOptions::new_generic_password(SERVICE, key)) {
        Ok(bytes) => String::from_utf8(bytes)
            .map_err(|error| format!("Keychain decode failed: {}", error.utf8_error())),
        Err(error) if error.code() == NOT_FOUND => Ok(String::new()),
        Err(error) => Err(format!("Keychain read failed ({}): {error}", error.code())),
    }
}

pub fn set(_: &Path, key: &str, value: &[u8]) -> Result<(), String> {
    let options = PasswordOptions::new_generic_password(SERVICE, key);
    #[cfg(target_os = "ios")]
    let options = {
        let mut options = options;
        options.set_access_control(
            SecAccessControl::create_with_protection(
                Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly),
                0,
            )
            .map_err(|error| format!("Keychain access control failed ({}): {error}", error.code()))?,
        );
        options
    };
    passwords::set_generic_password_options(value, options)
        .map_err(|error| format!("Keychain write failed ({}): {error}", error.code()))
}

pub fn remove(_: &Path, key: &str) -> Result<(), String> {
    match passwords::delete_generic_password(SERVICE, key) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == NOT_FOUND => Ok(()),
        Err(error) => Err(format!("Keychain delete failed ({}): {error}", error.code())),
    }
}
