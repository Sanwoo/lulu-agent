use crate::HostError;
use http::{Method, StatusCode, header};
use rquickjs::{Ctx, Error, Exception, Function, Object, TypedArray, prelude::Async};
use serde::Deserialize;
use serde_json::json;
use std::rc::Rc;
use tokio::sync::{Mutex, watch};
use url::Url;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
#[path = "fetch/desktop.rs"]
mod transport;
#[cfg(any(target_os = "ios", target_os = "android"))]
#[path = "fetch/mobile.rs"]
pub(crate) mod transport;

struct ResponseHead {
    status: StatusCode,
    status_text: String,
    url: Url,
    headers: header::HeaderMap,
}

struct Response {
    head: ResponseHead,
    body: transport::Body,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestHead {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    redirect: String,
}

struct Exchange {
    cancellation: watch::Sender<bool>,
    response: Mutex<Option<transport::Body>>,
}

pub(crate) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let http = transport::Client::new().map_err(|error| throw(ctx, error))?;
    ctx.globals().set(
        "__lulu_fetch_create",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
            create_exchange(&ctx, http.clone())
        })?,
    )
}

fn create_exchange<'js>(ctx: &Ctx<'js>, http: transport::Client) -> rquickjs::Result<Object<'js>> {
    let exchange = Rc::new(Exchange {
        cancellation: watch::channel(false).0,
        response: Mutex::new(None),
    });
    let port = Object::new(ctx.clone())?;
    let writing = exchange.clone();
    port.set("open", Function::new(ctx.clone(), Async(
        move |ctx: Ctx<'js>, raw: String, body: Option<TypedArray<'js, u8>>| {
            let exchange = writing.clone();
            let http = http.clone();
            // Copy while this call still owns the VM. No reference into the
            // JavaScript buffer crosses the await or another JavaScript call.
            let body = body.map(|value| unsafe { value.as_bytes() }.map(<[u8]>::to_vec)
                .ok_or_else(|| HostError::new("network.fetch.body", "HTTP request body buffer was detached")))
                .transpose();
            async move {
                let outcome = async {
                    let head = serde_json::from_str(&raw)
                        .map_err(|error| HostError::new("network.fetch.request", error))?;
                    let mut cancellation = exchange.cancellation.subscribe();
                    let response = tokio::select! {
                        biased;
                        _ = cancellation.wait_for(|cancelled| *cancelled) => return Err(aborted()),
                        result = open(&http, head, body?) => result?,
                    };
                    let headers: Vec<_> = response.head.headers.iter().map(|(name, value)| {
                        let value: String = value.as_bytes().iter().map(|byte| char::from(*byte)).collect();
                        (name.as_str(), value)
                    }).collect();
                    let head = json!({
                        "status": response.head.status.as_u16(),
                        "statusText": response.head.status_text,
                        "url": response.head.url.as_str(),
                        "headers": headers,
                    }).to_string();
                    *exchange.response.lock().await = Some(response.body);
                    Ok(head)
                }.await;
                outcome.map_err(|error| throw(&ctx, error))
            }
        }
    ))?)?;

    let reading = exchange.clone();
    port.set(
        "read",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>| {
                let exchange = reading.clone();
                async move {
                    let mut cancellation = exchange.cancellation.subscribe();
                    let mut slot = exchange.response.lock().await;
                    let response = slot.as_mut().ok_or_else(|| {
                        let error = if *cancellation.borrow() {
                            aborted()
                        } else {
                            HostError::new("network.fetch.read", "Response has no open body")
                        };
                        throw(&ctx, error)
                    })?;
                    let result = tokio::select! {
                        biased;
                        _ = cancellation.wait_for(|cancelled| *cancelled) => Err(aborted()),
                        result = response.read() => result,
                    };
                    match result {
                        Ok(Some(bytes)) => TypedArray::<u8>::new_copy(ctx, bytes).map(Some),
                        finished => {
                            slot.take();
                            finished.map(|_| None).map_err(|error| throw(&ctx, error))
                        }
                    }
                }
            }),
        )?,
    )?;

    port.set(
        "cancel",
        Function::new(ctx.clone(), move || {
            exchange.cancellation.send_replace(true);
            if let Ok(mut response) = exchange.response.try_lock() {
                response.take();
            }
        })?,
    )?;
    Ok(port)
}

async fn open(
    http: &transport::Client,
    request: RequestHead,
    mut body: Option<Vec<u8>>,
) -> Result<Response, HostError> {
    let mut target =
        Url::parse(&request.url).map_err(|error| HostError::new("network.fetch.url", error))?;
    let mut method = Method::from_bytes(request.method.as_bytes())
        .map_err(|error| HostError::new("network.fetch.method", error))?;
    let mut headers = header::HeaderMap::new();
    for (name, value) in request.headers {
        let name = header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|error| HostError::new("network.fetch.header", error))?;
        let bytes: Vec<u8> = value.chars().map(|character| character as u8).collect();
        let value = header::HeaderValue::from_bytes(&bytes)
            .map_err(|error| HostError::new("network.fetch.header", error))?;
        headers.append(name, value);
    }

    for hop in 0..=20 {
        require_http_access(&method, &target)?;
        let response = http
            .send(&method, &target, &headers, body.as_deref())
            .await?;
        let status = response.head.status;
        if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) || request.redirect == "manual" {
            return Ok(response);
        }
        let Some(location) = response.head.headers.get(header::LOCATION) else {
            return Ok(response);
        };
        if request.redirect == "error" || hop == 20 {
            return Err(with_code(
                "network.fetch.redirect",
                "ERR_HTTP_REDIRECT",
                format!("Redirect rejected after HTTP {status}"),
            ));
        }
        let location = location
            .to_str()
            .map_err(|error| HostError::new("network.fetch.redirect.location", error))?;
        let next = target
            .join(location)
            .map_err(|error| HostError::new("network.fetch.redirect.url", error))?;
        if next.origin() != target.origin() {
            for key in [
                header::AUTHORIZATION,
                header::COOKIE,
                header::PROXY_AUTHORIZATION,
                header::HOST,
            ] {
                headers.remove(key);
            }
        }
        if status == StatusCode::SEE_OTHER && method != Method::GET && method != Method::HEAD
            || matches!(status.as_u16(), 301 | 302) && method == Method::POST
        {
            method = Method::GET;
            body = None;
            for key in [
                header::CONTENT_LENGTH,
                header::CONTENT_TYPE,
                header::CONTENT_ENCODING,
                header::CONTENT_LANGUAGE,
                header::CONTENT_LOCATION,
            ] {
                headers.remove(key);
            }
        }
        target = next;
    }
    unreachable!("the redirect limit ends the request")
}

fn require_http_access(method: &Method, target: &Url) -> Result<(), HostError> {
    let https = target.scheme() == "https" && matches!(*method, Method::GET | Method::POST);
    let local = target.scheme() == "http"
        && *method == Method::POST
        && target.host_str() == Some("localhost")
        && target.port() == Some(3000);
    if https || local {
        Ok(())
    } else {
        Err(with_code(
            "network.fetch.access",
            "EACCES",
            format!(
                "{method} {} is outside the App network capability",
                target.origin().ascii_serialization()
            ),
        ))
    }
}

fn aborted() -> HostError {
    with_code("network.fetch.abort", "ABORT_ERR", "HTTP request cancelled")
}

pub(crate) fn with_code(stage: &'static str, code: &str, reason: impl ToString) -> HostError {
    let mut error = HostError::new(stage, reason);
    error.code = Some(code.to_owned());
    error
}

fn exception<'js>(ctx: &Ctx<'js>, failure: HostError) -> rquickjs::Result<Exception<'js>> {
    let error = Exception::from_message(ctx.clone(), &failure.reason)?;
    error.as_object().set("stage", failure.stage)?;
    error.as_object().set("code", failure.code)?;
    if let Some(cause) = failure.cause {
        error.as_object().set("cause", exception(ctx, *cause)?)?;
    }
    Ok(error)
}

pub(crate) fn throw(ctx: &Ctx<'_>, failure: HostError) -> Error {
    match exception(ctx, failure) {
        Ok(error) => error.throw(),
        Err(error) => error,
    }
}
