use super::{
    HostError, complete, receive_data, receive_failure, receive_head, receive_native_failure,
    with_code,
};
use jni::{
    JNIEnv, JavaVM,
    objects::{GlobalRef, JByteArray, JClass, JObject, JString, JValue},
    sys::{JNI_FALSE, JNI_TRUE, jboolean, jlong},
};
use std::sync::OnceLock;

struct Android {
    vm: JavaVM,
    bridge: GlobalRef,
}

static ANDROID: OnceLock<Android> = OnceLock::new();

pub(crate) fn register(env: &mut JNIEnv<'_>) -> Result<(), HostError> {
    const STAGE: &str = "network.fetch.jni.register";
    if ANDROID.get().is_some() {
        return Ok(());
    }
    let registered = (|| {
        let class = env.find_class("com/lulu/mobile/host/LuluFetch")?;
        let bridge = env.new_global_ref(class)?;
        let vm = env.get_java_vm()?;
        Ok(Android { vm, bridge })
    })()
    .map_err(|error| jni_error(env, STAGE, error))?;
    let _ = ANDROID.set(registered);
    Ok(())
}

fn with_bridge(
    stage: &'static str,
    operation: impl FnOnce(&mut JNIEnv<'_>, &JClass<'_>) -> jni::errors::Result<()>,
) -> Result<(), HostError> {
    let android = ANDROID.get().ok_or_else(|| {
        with_code(
            stage,
            "ERR_JNI_UNINITIALIZED",
            "Android HTTP bridge was not registered",
        )
    })?;
    let mut env = android
        .vm
        .attach_current_thread()
        .map_err(|error| HostError::new(stage, error))?;
    env.with_local_frame(16, |env| operation(env, android.bridge.as_obj().into()))
        .map_err(|error| jni_error(&mut env, stage, error))
}

fn jni_error(env: &mut JNIEnv<'_>, stage: &'static str, error: jni::errors::Error) -> HostError {
    let mut failure = HostError::new(stage, &error);
    if matches!(error, jni::errors::Error::JavaException) {
        let exception = env.exception_occurred();
        let _ = env.exception_clear();
        if let Ok(exception) = exception {
            let reason = env
                .call_method(&exception, "toString", "()Ljava/lang/String;", &[])
                .and_then(|value| value.l())
                .and_then(|value| env.get_string(&JString::from(value)).map(String::from));
            if let Ok(reason) = reason {
                failure.cause = Some(Box::new(HostError::new(stage, reason)));
            }
            let _ = env.exception_clear();
        }
    }
    failure
}

pub(super) struct Task(jlong);

impl Task {
    pub(super) fn start(
        id: i64,
        method: &str,
        url: &str,
        headers: &str,
        body: Option<&[u8]>,
    ) -> Result<Self, HostError> {
        with_bridge("network.fetch.jni.start", |env, class| {
            let method = env.new_string(method)?;
            let url = env.new_string(url)?;
            let headers = env.new_string(headers)?;
            let body = match body {
                Some(bytes) => JObject::from(env.byte_array_from_slice(bytes)?),
                None => JObject::null(),
            };
            env.call_static_method(
                class,
                "start",
                "(JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;[B)V",
                &[
                    JValue::Long(id),
                    JValue::Object(&method),
                    JValue::Object(&url),
                    JValue::Object(&headers),
                    JValue::Object(&body),
                ],
            )?;
            Ok(())
        })?;
        Ok(Self(id))
    }

    pub(super) fn cancel(&self) {
        if let Err(error) = with_bridge("network.fetch.jni.cancel", |env, class| {
            env.call_static_method(class, "cancel", "(J)V", &[JValue::Long(self.0)])?;
            Ok(())
        }) {
            eprintln!("{error}");
        }
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluFetch_receiveHead(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    raw: JString<'_>,
) -> jboolean {
    match env.get_string(&raw).map(String::from) {
        Ok(raw) if receive_head(id, &raw) => JNI_TRUE,
        Ok(_) => JNI_FALSE,
        Err(error) => {
            receive_failure(id, jni_error(&mut env, "network.fetch.headers", error));
            JNI_FALSE
        }
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluFetch_receiveData(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    raw: JByteArray<'_>,
) -> jboolean {
    match env.convert_byte_array(raw) {
        Ok(data) => receive_data(id, data).into(),
        Err(error) => {
            receive_failure(id, jni_error(&mut env, "network.fetch.read", error));
            JNI_FALSE
        }
    }
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluFetch_complete(
    _: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
) {
    complete(id);
}

#[unsafe(no_mangle)]
extern "system" fn Java_com_lulu_mobile_host_LuluFetch_failure(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    received_head: jboolean,
    raw: JString<'_>,
) {
    match env.get_string(&raw).map(String::from) {
        Ok(raw) => receive_native_failure(id, received_head == JNI_TRUE, &raw),
        Err(error) => receive_failure(id, jni_error(&mut env, "network.fetch.error.decode", error)),
    }
}
