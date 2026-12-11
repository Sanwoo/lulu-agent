use crate::{HostError, native};
use jni::{
    JNIEnv,
    objects::{JClass, JString},
    sys::{jint, jstring},
};
use std::path::Path;

fn argument(
    env: &mut JNIEnv<'_>,
    value: &JString<'_>,
    stage: &'static str,
) -> Result<String, HostError> {
    env.get_string(value)
        .map(String::from)
        .map_err(|error| HostError::new(stage, error))
}

fn response(env: &mut JNIEnv<'_>, result: Result<Option<String>, HostError>) -> jstring {
    match env.new_string(native::response(result)) {
        Ok(response) => response.into_raw(),
        Err(error) => {
            if !env.exception_check().unwrap_or(true) {
                let _ = env.throw_new(
                    "java/lang/IllegalStateException",
                    format!("host.response.encode: {error}"),
                );
            }
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluHostBridge_start(
    mut env: JNIEnv<'_>,
    class: JClass<'_>,
    files: JString<'_>,
    libraries: JString<'_>,
    bundle: JString<'_>,
) -> jstring {
    let result = (|| {
        native::credential_store::register_vm(&env)
            .map_err(|error| HostError::new("vault.jni.register", error))?;
        crate::fetch::transport::platform::register(&mut env)?;
        #[cfg(target_arch = "aarch64")]
        native::linux_shell::register_android_shell(&mut env, &class, &libraries)
            .map_err(|error| HostError::new("linux.guest.jni.register", error))?;
        #[cfg(not(target_arch = "aarch64"))]
        let _ = (class, libraries);
        let files = argument(&mut env, &files, "host.data_path")?;
        native::start(Path::new(&files), || {
            argument(&mut env, &bundle, "business.bundle.decode")
        })
    })();
    response(&mut env, result)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluHostBridge_request(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    input: JString<'_>,
) -> jstring {
    let result = argument(&mut env, &input, "host.request.decode")
        .and_then(|command| native::request(&command));
    response(&mut env, result)
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluHostBridge_close(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
) -> jstring {
    response(&mut env, native::close())
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluHostBridge_setPhase(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    phase: jint,
) -> jstring {
    response(&mut env, native::set_phase(phase))
}
