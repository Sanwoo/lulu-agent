use crate::{HostError, native};
use std::{
    ffi::{CStr, CString, c_char, c_void},
    path::Path,
    ptr,
    sync::{Arc, atomic::Ordering},
};

fn argument<'a>(value: &'a CStr, stage: &'static str) -> Result<&'a str, HostError> {
    value.to_str().map_err(|error| HostError::new(stage, error))
}

fn response(result: Result<Option<String>, HostError>) -> *mut c_char {
    CString::new(native::response(result))
        .expect("JSON escapes NUL bytes")
        .into_raw()
}

// Swift keeps the arguments alive for the call. The result is independently owned.
#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_host_start(support: *const c_char, bundle: *const c_char) -> *mut c_char {
    response((|| {
        let support = argument(unsafe { CStr::from_ptr(support) }, "host.data_path")?;
        let bundle = argument(unsafe { CStr::from_ptr(bundle) }, "host.bundle_path")?;
        native::start(Path::new(support), || {
            std::fs::read_to_string(bundle)
                .map_err(|error| HostError::io("business.bundle.read", error))
        })
    })())
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_host_request(input: *const c_char) -> *mut c_char {
    response(
        argument(unsafe { CStr::from_ptr(input) }, "host.request.decode").and_then(native::request),
    )
}

#[unsafe(no_mangle)]
extern "C" fn lulu_host_close() -> *mut c_char {
    response(native::close())
}

#[unsafe(no_mangle)]
extern "C" fn lulu_host_set_phase(phase: i32) -> *mut c_char {
    if let (Some(main), Some(current)) = (
        objc2::MainThreadMarker::new(),
        crate::AppPhase::from_native(phase),
    ) {
        crate::application_lifecycle::set_main_thread_active(
            main,
            current == crate::AppPhase::Active,
        );
        if current == crate::AppPhase::Active {
            crate::device_camera::lulu_device_camera_foreground();
            crate::camera::lulu_camera_foreground();
        } else {
            crate::device_camera::lulu_device_camera_background();
            crate::camera::lulu_camera_background();
        }
    }
    response(native::set_phase(phase))
}

#[unsafe(no_mangle)]
extern "C" fn lulu_host_install_schedule() {
    crate::schedule_native::ios::install();
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_host_device_camera_poll(
    view: *mut c_void,
    id: *const c_char,
    previous_session: &mut usize,
    previous_sample: &mut u64,
) -> *mut c_char {
    use crate::device_camera::{SessionBackend, ios::*, lookup_session};
    let id = unsafe { CStr::from_ptr(id) }.to_str().unwrap_or_default();
    let session = lookup_session(id);
    let active = session.as_ref().filter(|session| !session.closed.load(Ordering::Acquire));
    let session_ptr = active.map_or(0, |session| Arc::as_ptr(session) as usize);
    if session_ptr != *previous_session {
        let handle = match active.map(|session| &session.backend) {
            Some(SessionBackend::Platform(handle)) => handle.0,
            _ => ptr::null_mut(),
        };
        unsafe { lulu_device_camera_view_bind(view, handle) };
        *previous_session = session_ptr;
        *previous_sample = u64::MAX;
    }
    let Some(session) = session else { return ptr::null_mut() };
    if let Some((facing, sequence, face)) = session.sample_preview_snapshot() {
        if sequence != *previous_sample {
            let (x, y, width, height) = face.map_or((0., 0., 0., 0.), |face| {
                (face.offset_x as f32, face.offset_y as f32, face.width as f32, face.height as f32)
            });
            unsafe { lulu_device_camera_view_present_sample(view, facing, sequence, x, y, width, height) };
            *previous_sample = sequence;
        }
    }
    CString::new(session.status_json().to_string()).expect("JSON escapes NUL bytes").into_raw()
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_host_xiaomi_camera_poll(
    view: *mut c_void,
    id: *const c_char,
    previous_session: &mut usize,
) -> *mut c_char {
    use crate::camera::{media::ios::lulu_camera_view_bind, sessions};
    let id = unsafe { CStr::from_ptr(id) }.to_str().unwrap_or_default();
    let session = sessions().lock().unwrap().get(id).and_then(std::sync::Weak::upgrade);
    let session_ptr = session.as_ref().map_or(0, |session| Arc::as_ptr(session) as usize);
    if session_ptr != *previous_session {
        let handle = session.as_ref().map_or(ptr::null_mut(), |session| session.decoder.0);
        unsafe { lulu_camera_view_bind(view, handle) };
        *previous_session = session_ptr;
    }
    session.map_or(ptr::null_mut(), |session| {
        CString::new(session.status().to_string()).expect("JSON escapes NUL bytes").into_raw()
    })
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_host_free_response(response: *mut c_char) {
    drop(unsafe { CString::from_raw(response) });
}
