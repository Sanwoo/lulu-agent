use super::{HostError, Method, Response, ResponseHead, StatusCode, Url, header, with_code};
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicI64, Ordering},
    },
};
use tokio::sync::mpsc;

#[cfg(target_os = "android")]
#[path = "android.rs"]
pub(crate) mod platform;
#[cfg(target_os = "ios")]
#[path = "apple.rs"]
mod platform;

static NEXT_REQUEST: AtomicI64 = AtomicI64::new(1);
static REQUESTS: LazyLock<Mutex<HashMap<i64, mpsc::Sender<Event>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone)]
pub(super) struct Client;

pub(super) struct Body {
    id: i64,
    events: mpsc::Receiver<Event>,
    task: platform::Task,
}

enum Event {
    Head(ResponseHead),
    Data(Vec<u8>),
    Finished(Result<(), HostError>),
}

impl Client {
    pub(super) fn new() -> Result<Self, HostError> {
        Ok(Self)
    }

    pub(super) async fn send(
        &self,
        method: &Method,
        url: &Url,
        headers: &header::HeaderMap,
        body: Option<&[u8]>,
    ) -> Result<Response, HostError> {
        let id = NEXT_REQUEST.fetch_add(1, Ordering::Relaxed);
        let headers: Vec<_> = headers
            .iter()
            .map(|(name, value)| {
                let value: String = value.as_bytes().iter().copied().map(char::from).collect();
                (name.as_str(), value)
            })
            .collect();
        let headers = serde_json::to_string(&headers)
            .map_err(|error| HostError::new("network.fetch.header", error))?;
        let (sender, events) = mpsc::channel(2);
        REQUESTS.lock().expect("HTTP requests").insert(id, sender);
        let task = platform::Task::start(id, method.as_str(), url.as_str(), &headers, body)
            .inspect_err(|_| {
                REQUESTS.lock().expect("HTTP requests").remove(&id);
            })?;
        let mut body = Body { id, events, task };
        match body.events.recv().await {
            Some(Event::Head(head)) => Ok(Response { head, body }),
            Some(Event::Finished(Err(error))) => Err(error),
            _ => Err(with_code(
                "network.fetch.send",
                "ERR_HTTP_NO_RESPONSE",
                "System HTTP request ended before the response headers",
            )),
        }
    }
}

impl Body {
    pub(super) async fn read(&mut self) -> Result<Option<Vec<u8>>, HostError> {
        match self.events.recv().await {
            Some(Event::Data(data)) => Ok(Some(data)),
            Some(Event::Finished(result)) => result.map(|_| None),
            _ => Err(with_code(
                "network.fetch.read",
                "ERR_HTTP_BODY_INTERRUPTED",
                "System HTTP stream ended without a completion receipt",
            )),
        }
    }
}

impl Drop for Body {
    fn drop(&mut self) {
        self.events.close();
        let task_active = REQUESTS
            .lock()
            .expect("HTTP requests")
            .remove(&self.id)
            .is_some();
        if task_active {
            self.task.cancel();
        }
    }
}

fn deliver(id: i64, event: Event) -> bool {
    let sender = {
        let mut requests = REQUESTS.lock().expect("HTTP requests");
        if matches!(event, Event::Finished(_)) {
            requests.remove(&id)
        } else {
            requests.get(&id).cloned()
        }
    };
    sender.is_some_and(|sender| sender.blocking_send(event).is_ok())
}

#[derive(Deserialize)]
struct NativeHead {
    status: u16,
    url: String,
    headers: Vec<(String, String)>,
}

fn receive_head(id: i64, json: &str) -> bool {
    let parsed = (|| -> Result<ResponseHead, HostError> {
        let raw: NativeHead = serde_json::from_str(json)
            .map_err(|error| HostError::new("network.fetch.headers", error))?;
        let status = StatusCode::from_u16(raw.status)
            .map_err(|error| HostError::new("network.fetch.status", error))?;
        let url =
            Url::parse(&raw.url).map_err(|error| HostError::new("network.fetch.url", error))?;
        let mut headers = header::HeaderMap::new();
        for (name, value) in raw.headers {
            let name = header::HeaderName::from_bytes(name.as_bytes())
                .map_err(|error| HostError::new("network.fetch.header", error))?;
            let values = value
                .chars()
                .map(|character| character as u8)
                .collect::<Vec<_>>();
            let value = header::HeaderValue::from_bytes(&values)
                .map_err(|error| HostError::new("network.fetch.header", error))?;
            headers.append(name, value);
        }
        Ok(ResponseHead {
            status,
            status_text: String::new(),
            url,
            headers,
        })
    })();
    match parsed {
        Ok(head) => deliver(id, Event::Head(head)),
        Err(error) => {
            receive_failure(id, error);
            false
        }
    }
}

fn receive_data(id: i64, data: Vec<u8>) -> bool {
    deliver(id, Event::Data(data))
}

fn receive_failure(id: i64, error: HostError) {
    deliver(id, Event::Finished(Err(error)));
}

#[derive(Deserialize)]
struct NativeFailure {
    code: String,
    reason: String,
    cause: Option<Box<NativeFailure>>,
}

impl NativeFailure {
    fn stage(&self) -> &'static str {
        match self.code.as_str() {
            "NSURLErrorDomain:-1003"
            | "NSURLErrorDomain:-1006"
            | "java.net.UnknownHostException" => "network.fetch.dns",
            "NSURLErrorDomain:-1004" | "java.net.ConnectException" => "network.fetch.connect",
            "NSURLErrorDomain:-1200"
            | "NSURLErrorDomain:-1201"
            | "NSURLErrorDomain:-1202"
            | "NSURLErrorDomain:-1203"
            | "NSURLErrorDomain:-1204"
            | "NSURLErrorDomain:-1205"
            | "NSURLErrorDomain:-1206" => "network.fetch.tls",
            code if code.starts_with("javax.net.ssl.") => "network.fetch.tls",
            _ => "network.fetch.send",
        }
    }

    fn into_host(self, stage: &'static str) -> HostError {
        let mut error = with_code(stage, &self.code, self.reason);
        error.cause = self.cause.map(|cause| Box::new(cause.into_host(stage)));
        error
    }
}

fn receive_native_failure(id: i64, received_head: bool, raw: &str) {
    let error = match serde_json::from_str::<NativeFailure>(raw) {
        Ok(failure) => {
            let stage = if received_head {
                "network.fetch.read"
            } else {
                failure.stage()
            };
            failure.into_host(stage)
        }
        Err(error) => HostError::new("network.fetch.error.decode", error),
    };
    receive_failure(id, error);
}

fn complete(id: i64) {
    deliver(id, Event::Finished(Ok(())));
}
