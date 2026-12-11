use super::{HostError, Method, Response, ResponseHead, Url, header};
use std::{error::Error as _, time::Duration};

#[derive(Clone)]
pub(super) struct Client(reqwest::Client);

pub(super) struct Body(reqwest::Response);

impl Client {
    pub(super) fn new() -> Result<Self, HostError> {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map(Self)
            .map_err(|error| request_error("network.fetch.client", error))
    }

    pub(super) async fn send(
        &self,
        method: &Method,
        url: &Url,
        headers: &header::HeaderMap,
        body: Option<&[u8]>,
    ) -> Result<Response, HostError> {
        let mut outgoing = self
            .0
            .request(method.clone(), url.clone())
            .headers(headers.clone());
        if let Some(body) = body {
            outgoing = outgoing.body(body.to_vec());
        }
        let response = outgoing
            .send()
            .await
            .map_err(|error| request_error("network.fetch.send", error))?;
        let status = response.status();
        Ok(Response {
            head: ResponseHead {
                status,
                status_text: status.canonical_reason().unwrap_or_default().to_owned(),
                url: response.url().clone(),
                headers: response.headers().clone(),
            },
            body: Body(response),
        })
    }
}

impl Body {
    pub(super) async fn read(&mut self) -> Result<Option<impl AsRef<[u8]> + use<>>, HostError> {
        self.0
            .chunk()
            .await
            .map_err(|error| request_error("network.fetch.read", error))
    }
}

fn request_error(stage: &'static str, error: reqwest::Error) -> HostError {
    let timeout = error.is_timeout();
    let error = error.without_url();
    let mut failure = HostError::new(stage, &error);
    failure.cause = error
        .source()
        .map(|cause| Box::new(io_source(stage, cause)));
    failure.code = failure.cause.as_ref().and_then(|cause| cause.code.clone());
    if timeout && failure.code.is_none() {
        failure.code = Some("ETIMEDOUT".into());
    }
    failure
}

fn io_source(stage: &'static str, error: &(dyn std::error::Error + 'static)) -> HostError {
    let mut detail = HostError::new(stage, error);
    detail.cause = error
        .source()
        .map(|cause| Box::new(io_source(stage, cause)));
    detail.code = error
        .downcast_ref::<std::io::Error>()
        .and_then(std::io::Error::raw_os_error)
        .map(|code| code.to_string())
        .or_else(|| detail.cause.as_ref().and_then(|cause| cause.code.clone()));
    detail
}
