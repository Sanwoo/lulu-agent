use super::{
    HostError, complete, receive_data, receive_failure, receive_head, receive_native_failure,
    with_code,
};
use std::ffi::{CStr, CString, c_char, c_void};
use std::ptr::NonNull;

unsafe extern "C" {
    fn lulu_fetch_start(
        id: i64,
        method: *const c_char,
        url: *const c_char,
        headers: *const c_char,
        body: *const u8,
        length: usize,
    ) -> *mut c_void;
    fn lulu_fetch_stop(task: *mut c_void);
    fn lulu_fetch_release(task: *mut c_void);
}

pub(super) struct Task(NonNull<c_void>);

impl Task {
    pub(super) fn start(
        id: i64,
        method: &str,
        url: &str,
        headers: &str,
        body: Option<&[u8]>,
    ) -> Result<Self, HostError> {
        let method =
            CString::new(method).map_err(|error| HostError::new("network.fetch.method", error))?;
        let url = CString::new(url).map_err(|error| HostError::new("network.fetch.url", error))?;
        let headers =
            CString::new(headers).map_err(|error| HostError::new("network.fetch.header", error))?;
        let (body, length) =
            body.map_or((std::ptr::null(), 0), |bytes| (bytes.as_ptr(), bytes.len()));
        // The native side copies the inputs and returns one retained NSURLSessionTask.
        let task = unsafe {
            lulu_fetch_start(
                id,
                method.as_ptr(),
                url.as_ptr(),
                headers.as_ptr(),
                body,
                length,
            )
        };
        NonNull::new(task).map(Self).ok_or_else(|| {
            with_code(
                "network.fetch.send",
                "ERR_NSURL_REQUEST",
                "NSURLSession could not create the HTTP request",
            )
        })
    }

    pub(super) fn cancel(&self) {
        unsafe { lulu_fetch_stop(self.0.as_ptr()) };
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        unsafe { lulu_fetch_release(self.0.as_ptr()) };
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_fetch_receive_head(id: i64, raw: *const c_char) -> bool {
    let json = unsafe { CStr::from_ptr(raw) };
    match json.to_str() {
        Ok(json) => receive_head(id, json),
        Err(error) => {
            receive_failure(id, HostError::new("network.fetch.headers", error));
            false
        }
    }
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_fetch_receive_data(id: i64, data: *const u8, length: usize) -> bool {
    // NSURLSession keeps the NSData alive for this delegate callback.
    receive_data(
        id,
        unsafe { std::slice::from_raw_parts(data, length) }.to_vec(),
    )
}

#[unsafe(no_mangle)]
extern "C" fn lulu_fetch_complete(id: i64) {
    complete(id);
}

#[unsafe(no_mangle)]
unsafe extern "C" fn lulu_fetch_failure(id: i64, received_head: bool, raw: *const c_char) {
    let json = unsafe { CStr::from_ptr(raw) }.to_string_lossy();
    receive_native_failure(id, received_head, &json);
}
