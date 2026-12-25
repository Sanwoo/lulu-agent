use crate::{
    HostError,
    fetch::{throw, with_code},
};
use futures_util::{SinkExt, StreamExt};
use rquickjs::{Ctx, Function, Object, TypedArray, prelude::Async};
use std::{cell::Cell, rc::Rc, sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, OwnedSemaphorePermit, Semaphore, mpsc, oneshot, watch},
    time::{Instant, sleep_until, timeout},
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{
        self, Message,
        client::IntoClientRequest,
        http::{HeaderName, HeaderValue, header::SEC_WEBSOCKET_PROTOCOL},
        Bytes,
        protocol::{
            CloseFrame, WebSocketConfig,
            frame::{Utf8Bytes, coding::CloseCode},
        },
    },
};

const MAX_MESSAGE: usize = 8 * 1024 * 1024;
const MAX_SOCKETS: usize = 32;
const IO_WAIT: Duration = Duration::from_secs(30);
type Connection = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
type CloseResult = Result<Closure, HostError>;

struct Exchange {
    outgoing: mpsc::Sender<Write>,
    incoming: Mutex<mpsc::Receiver<Received>>,
    write_bytes: Arc<Semaphore>,
    closing: Cell<bool>,
    ended: watch::Receiver<Option<CloseResult>>,
    abort: watch::Sender<bool>,
}

struct Write {
    message: Message,
    receipt: oneshot::Sender<Result<(), HostError>>,
    _bytes: Option<OwnedSemaphorePermit>,
}

struct Received {
    data: Packet,
    _bytes: OwnedSemaphorePermit,
}

enum Packet {
    Text(Utf8Bytes),
    Binary(Bytes),
}

impl Packet {
    fn len(&self) -> usize {
        match self {
            Self::Text(text) => text.len(),
            Self::Binary(bytes) => bytes.len(),
        }
    }
}

#[derive(Clone)]
struct Closure {
    code: u16,
    reason: String,
}

pub(crate) fn port<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Function<'js>> {
    let slots = Arc::new(Semaphore::new(MAX_SOCKETS));
    Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
        handshake_object(&ctx, slots.clone())
    })
}

fn handshake_object<'js>(ctx: &Ctx<'js>, slots: Arc<Semaphore>) -> rquickjs::Result<Object<'js>> {
    let handshake = Object::new(ctx.clone())?;
    let (cancel, cancelled) = watch::channel(false);
    handshake.set(
        "cancel",
        Function::new(ctx.clone(), move || {
            cancel.send_replace(true);
        })?,
    )?;
    handshake.set("open", Function::new(ctx.clone(), Async(move |ctx: Ctx<'js>, url: String, headers: String, protocols: String, system_trust: bool| {
        let slots = slots.clone();
        let mut cancelled = cancelled.clone();
        async move {
            let outcome = async {
                let slot = slots.try_acquire_owned().map_err(|_| with_code("network.websocket.open", "ERR_WS_LIMIT", "WebSocket connection limit reached"))?;
                let (stream, protocol) = tokio::select! {
                    biased;
                    _ = cancelled.wait_for(|value| *value) => return Err(with_code("network.websocket.open", "ABORT_ERR", "WebSocket connection was cancelled")),
                    result = connect(&url, &headers, &protocols, system_trust) => result?,
                };
                Ok((start_exchange(stream, slot), protocol))
            }.await;
            let (exchange, protocol) = outcome.map_err(|error| throw(&ctx, error))?;
            socket_object(&ctx, exchange, protocol)
        }
    }))?)?;
    Ok(handshake)
}

fn socket_object<'js>(
    ctx: &Ctx<'js>,
    exchange: Exchange,
    protocol: String,
) -> rquickjs::Result<Object<'js>> {
    let exchange = Rc::new(exchange);
    let port = Object::new(ctx.clone())?;
    port.set("protocol", protocol)?;
    let writing = exchange.clone();
    port.set(
        "write",
        Function::new(
            ctx.clone(),
            Async(
                move |ctx: Ctx<'js>, text: Option<String>, bytes: Option<TypedArray<'js, u8>>| {
                    let exchange = writing.clone();
                    // Copy binary data while the synchronous callback still owns the QuickJS buffer.
                    let message = (|| {
                        if exchange.closing.get() || exchange.ended.borrow().is_some() {
                            return Err(closed());
                        }
                        let data = if let Some(text) = text.as_ref() {
                            text.as_bytes()
                        } else {
                            let bytes = bytes.as_ref().ok_or_else(|| {
                                with_code(
                                    "network.websocket.send",
                                    "ERR_INVALID_ARG_TYPE",
                                    "Expected text or binary data",
                                )
                            })?;
                            unsafe { bytes.as_bytes() }.ok_or_else(|| {
                                with_code(
                                    "network.websocket.send",
                                    "ERR_INVALID_ARG_VALUE",
                                    "Detached WebSocket data buffer",
                                )
                            })?
                        };
                        if data.len() > MAX_MESSAGE {
                            return Err(with_code(
                                "network.websocket.send",
                                "ERR_OUT_OF_RANGE",
                                "WebSocket message exceeds 8 MiB",
                            ));
                        }
                        let budget = exchange
                            .write_bytes
                            .clone()
                            .try_acquire_many_owned(data.len().max(1) as u32)
                            .map_err(|_| {
                                with_code(
                                    "network.websocket.send",
                                    "ENOBUFS",
                                    "WebSocket pending writes exceed 8 MiB",
                                )
                            })?;
                        let message = match text {
                            Some(text) => Message::Text(text.into()),
                            None => Message::Binary(data.to_vec().into()),
                        };
                        Ok((message, budget))
                    })();
                    async move {
                        let (message, budget) = message.map_err(|error| throw(&ctx, error))?;
                        exchange
                            .submit(message, Some(budget))
                            .await
                            .map_err(|error| throw(&ctx, error))
                    }
                },
            ),
        )?,
    )?;

    let reading = exchange.clone();
    port.set(
        "read",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>| {
                let exchange = reading.clone();
                async move {
                    let received = if exchange.closing.get() {
                        None
                    } else {
                        exchange.incoming.lock().await.recv().await
                    };
                    let received = received.filter(|_| !exchange.closing.get());
                    let Some(Received { data, _bytes }) = received else {
                        let closed = exchange
                            .termination()
                            .await
                            .map_err(|error| throw(&ctx, error))?;
                        return close_object(&ctx, closed);
                    };
                    let event = Object::new(ctx.clone())?;
                    match data {
                        Packet::Text(text) => {
                            event.set("kind", "text")?;
                            event.set("data", text.as_str())?;
                        }
                        Packet::Binary(bytes) => {
                            event.set("kind", "binary")?;
                            event.set("data", TypedArray::<u8>::new(ctx.clone(), Vec::from(bytes))?)?;
                        }
                    }
                    Ok::<_, rquickjs::Error>(event)
                }
            }),
        )?,
    )?;

    port.set(
        "close",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, code: u16, reason: String| {
                let exchange = exchange.clone();
                async move {
                    let result = exchange
                        .close(code, reason)
                        .await
                        .map_err(|error| throw(&ctx, error))?;
                    close_object(&ctx, result)
                }
            }),
        )?,
    )?;
    Ok(port)
}

fn close_object<'js>(ctx: &Ctx<'js>, closure: Closure) -> rquickjs::Result<Object<'js>> {
    let event = Object::new(ctx.clone())?;
    event.set("kind", "close")?;
    event.set("code", closure.code)?;
    event.set("reason", closure.reason)?;
    Ok(event)
}

impl Exchange {
    async fn submit(
        &self,
        message: Message,
        budget: Option<OwnedSemaphorePermit>,
    ) -> Result<(), HostError> {
        let (receipt, result) = oneshot::channel();
        self.outgoing
            .send(Write {
                message,
                receipt,
                _bytes: budget,
            })
            .await
            .map_err(|_| closed())?;
        result.await.map_err(|_| closed())?
    }

    async fn termination(&self) -> CloseResult {
        self.ended
            .clone()
            .wait_for(Option::is_some)
            .await
            .map_err(|_| closed())?
            .as_ref()
            .expect("watch delivered termination")
            .clone()
    }

    async fn close(&self, code: u16, reason: String) -> CloseResult {
        if code != 1000 && !(3000..=4999).contains(&code) {
            return Err(with_code(
                "network.websocket.close",
                "ERR_INVALID_ARG_VALUE",
                "Invalid close code",
            ));
        }
        if reason.len() > 123 {
            return Err(with_code(
                "network.websocket.close",
                "ERR_OUT_OF_RANGE",
                "Close reason exceeds 123 UTF-8 bytes",
            ));
        }
        if !self.closing.replace(true) && self.ended.borrow().is_none() {
            let frame = CloseFrame {
                code: CloseCode::from(code),
                reason: reason.into(),
            };
            if timeout(IO_WAIT, self.submit(Message::Close(Some(frame)), None))
                .await
                .is_err()
            {
                self.abort.send_replace(true);
            }
        }
        let result = self.termination().await;
        let mut input = self.incoming.lock().await;
        input.close();
        while input.try_recv().is_ok() {}
        result
    }
}

async fn connect(
    url: &str,
    raw_headers: &str,
    protocols: &str,
    _system_trust: bool,
) -> Result<(Connection, String), HostError> {
    let target =
        url::Url::parse(url).map_err(|error| HostError::new("network.websocket.url", error))?;
    // 明文 ws 只放给开发期联调地址（本机回环与私有网段）；公网一律要求 wss。
    let private = target.scheme() == "ws" && is_local_dev_host(target.host_str());
    if target.scheme() != "wss" && !private {
        return Err(with_code(
            "network.websocket.access",
            "EACCES",
            format!(
                "GET {} is outside the App network capability",
                target.origin().ascii_serialization()
            ),
        ));
    }
    let outgoing = client_request(&target, raw_headers, protocols)?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let host = target
        .host_str()
        .ok_or_else(|| HostError::new("network.websocket.url", "WebSocket host is required"))?;
    let port = target.port_or_known_default().unwrap_or(443);
    let deadline = Instant::now() + IO_WAIT;
    let addresses: Vec<_> =
        tokio::time::timeout_at(deadline, tokio::net::lookup_host((host, port)))
            .await
            .map_err(|_| {
                timed_out(
                    "network.websocket.dns",
                    "WebSocket DNS did not finish within 30 seconds",
                )
            })?
            .map_err(|error| {
                let mut result = HostError::io("network.websocket.dns", error);
                if result.code.is_none() {
                    result.code = Some("ENOTFOUND".into());
                }
                result
            })?
            .collect();
    let tcp = tokio::time::timeout_at(
        deadline,
        tokio::net::TcpStream::connect(addresses.as_slice()),
    )
    .await
    .map_err(|_| {
        timed_out(
            "network.websocket.tcp",
            "WebSocket connection did not finish within the 30-second deadline",
        )
    })?
    .map_err(|error| HostError::io("network.websocket.tcp", error))?;
    #[cfg(target_os = "ios")]
    let connector = if !_system_trust || private {
        // 明文 ws（仅本地回环）不做 TLS 包装。
        None
    } else {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let configuration = rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .map_err(|error| HostError::new("network.websocket.tls.configuration", error))?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(
                rustls_platform_verifier::Verifier::new(provider)
                    .map_err(|error| HostError::new("network.websocket.tls.trust", error))?,
            ))
            .with_no_client_auth();
        Some(tokio_tungstenite::Connector::Rustls(Arc::new(
            configuration,
        )))
    };
    #[cfg(not(target_os = "ios"))]
    let connector = None;
    let (stream, response) = tokio::time::timeout_at(
        deadline,
        tokio_tungstenite::client_async_tls_with_config(outgoing, tcp, Some(config), connector),
    )
    .await
    .map_err(|_| {
        timed_out(
            "network.websocket.handshake",
            "WebSocket TLS or upgrade did not finish within the 30-second deadline",
        )
    })?
    .map_err(|error| {
        socket_error(
            if matches!(error, tungstenite::Error::Tls(_)) {
                "network.websocket.tls"
            } else {
                "network.websocket.handshake"
            },
            error,
        )
    })?;
    let protocol = response
        .headers()
        .get(SEC_WEBSOCKET_PROTOCOL)
        .map(HeaderValue::to_str)
        .transpose()
        .map_err(|error| HostError::new("network.websocket.protocol", error))?
        .unwrap_or_default();
    Ok((stream, protocol.to_owned()))
}

/// 开发期联调用的明文地址：本机回环与私有网段（模拟器走 127.0.0.1，真机走 Mac 的局域网 IP）。
fn is_local_dev_host(host: Option<&str>) -> bool {
    let Some(host) = host else { return false };
    if matches!(host, "localhost" | "::1") {
        return true;
    }
    let Ok(address) = host.parse::<std::net::IpAddr>() else {
        return false;
    };
    match address {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback() || v4.is_private() || v4.is_link_local()
        }
        std::net::IpAddr::V6(v6) => v6.is_loopback(),
    }
}

fn client_request(
    target: &url::Url,
    raw_headers: &str,
    protocols: &str,
) -> Result<tungstenite::handshake::client::Request, HostError> {
    let mut outgoing = target
        .as_str()
        .into_client_request()
        .map_err(|error| socket_error("network.websocket.request", error))?;
    let headers: Vec<(String, String)> = serde_json::from_str(raw_headers)
        .map_err(|error| HostError::new("network.websocket.header", error))?;
    for (name, value) in headers {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|error| HostError::new("network.websocket.header", error))?;
        let label = name.as_str();
        if matches!(
            label,
            "host" | "connection" | "upgrade" | "proxy-authorization"
        ) || label.starts_with("sec-websocket-")
        {
            return Err(with_code(
                "network.websocket.header",
                "ERR_INVALID_ARG_VALUE",
                format!("WebSocket handshake header {name} is reserved"),
            ));
        }
        let value = HeaderValue::from_str(&value)
            .map_err(|error| HostError::new("network.websocket.header", error))?;
        outgoing.headers_mut().append(name, value);
    }
    if !protocols.is_empty() {
        let value = HeaderValue::from_str(protocols)
            .map_err(|error| HostError::new("network.websocket.protocol", error))?;
        outgoing.headers_mut().insert(SEC_WEBSOCKET_PROTOCOL, value);
    }
    Ok(outgoing)
}

fn start_exchange<S>(stream: WebSocketStream<S>, slot: OwnedSemaphorePermit) -> Exchange
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (outgoing, commands) = mpsc::channel(32);
    let (packets, incoming) = mpsc::channel(32);
    let (terminal, ended) = watch::channel(None);
    let (abort, cancelled) = watch::channel(false);
    tokio::spawn(run_exchange(
        stream, commands, packets, terminal, cancelled, slot,
    ));
    Exchange {
        outgoing,
        incoming: Mutex::new(incoming),
        write_bytes: Arc::new(Semaphore::new(MAX_MESSAGE)),
        closing: Cell::new(false),
        ended,
        abort,
    }
}

async fn run_exchange<S>(
    mut stream: WebSocketStream<S>,
    mut commands: mpsc::Receiver<Write>,
    packets: mpsc::Sender<Received>,
    terminal: watch::Sender<Option<CloseResult>>,
    mut cancelled: watch::Receiver<bool>,
    slot: OwnedSemaphorePermit,
) where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let budget = Arc::new(Semaphore::new(MAX_MESSAGE));
    let mut pending: Option<Packet> = None;
    let mut close_deadline = None;
    let result = loop {
        let expires = close_deadline.unwrap_or_else(Instant::now);
        let pending_len = pending.as_ref().map_or(0, Packet::len);
        tokio::select! {
            biased;
            _ = packets.closed() => return,
            _ = async { let _ = cancelled.wait_for(|cancelled| *cancelled).await; } => {
                break Err(timed_out("network.websocket.close", "WebSocket close could not be sent within 30 seconds"));
            }
            _ = sleep_until(expires), if close_deadline.is_some() => {
                break Err(timed_out("network.websocket.close", "Peer did not respond to a WebSocket close frame within 30 seconds"));
            }
            capacity = reserve_packet(&packets, &budget, pending_len), if pending.is_some() => {
                let Some((space, bytes)) = capacity else { return };
                space.send(Received { data: pending.take().expect("pending packet"), _bytes: bytes });
            }
            outgoing = commands.recv(), if close_deadline.is_none() => {
                let Some(Write { message, receipt, _bytes }) = outgoing else { return };
                let closing = message.is_close();
                let stage = if closing { "network.websocket.close" } else { "network.websocket.send" };
                let written = timeout(IO_WAIT, stream.send(message)).await
                    .map_err(|_| timed_out(stage, "WebSocket write did not finish within 30 seconds"))
                    .and_then(|result| result.map_err(|error| socket_error(stage, error)));
                let _ = receipt.send(written.clone());
                if let Err(error) = written { break Err(error); }
                if closing {
                    pending = None;
                    close_deadline = Some(Instant::now() + IO_WAIT);
                }
            }
            incoming = stream.next(), if pending.is_none() => {
                match incoming {
                    Some(Ok(Message::Text(text))) if close_deadline.is_none() => pending = Some(Packet::Text(text)),
                    Some(Ok(Message::Binary(bytes))) if close_deadline.is_none() => pending = Some(Packet::Binary(bytes)),
                    Some(Ok(Message::Close(frame))) => {
                        let flushed = timeout(IO_WAIT, stream.flush()).await
                            .map_err(|_| timed_out("network.websocket.close", "WebSocket close acknowledgement was not written within 30 seconds"));
                        match flushed {
                            Ok(Ok(())) | Ok(Err(tungstenite::Error::ConnectionClosed)) => {},
                            Ok(Err(error)) => break Err(socket_error("network.websocket.close", error)),
                            Err(error) => break Err(error),
                        }
                        break Ok(frame.map(|frame| Closure { code: u16::from(frame.code), reason: frame.reason.to_string() })
                            .unwrap_or(Closure { code: 1005, reason: String::new() }));
                    }
                    Some(Ok(_)) => {},
                    Some(Err(error)) => break Err(socket_error("network.websocket.read", error)),
                    None => break Err(with_code("network.websocket.read", "ECONNRESET", "WebSocket stream ended before a close frame")),
                }
            }
        }
    };
    drop(stream);
    drop(slot);
    commands.close();
    while let Ok(command) = commands.try_recv() {
        let error = match &result {
            Err(error) => error.clone(),
            Ok(_) => closed(),
        };
        let _ = command.receipt.send(Err(error));
    }
    terminal.send_replace(Some(result));
    // The socket slot belongs to the transport. Buffered messages remain readable before the terminal receipt.
    if let Some(packet) = pending
        && let Some((space, bytes)) = reserve_packet(&packets, &budget, packet.len()).await
    {
        space.send(Received {
            data: packet,
            _bytes: bytes,
        });
    }
}

async fn reserve_packet<'a>(
    packets: &'a mpsc::Sender<Received>,
    budget: &Arc<Semaphore>,
    length: usize,
) -> Option<(mpsc::Permit<'a, Received>, OwnedSemaphorePermit)> {
    let space = packets.reserve().await.ok()?;
    let bytes = budget
        .clone()
        .acquire_many_owned(length.max(1) as u32)
        .await
        .ok()?;
    Some((space, bytes))
}

fn timed_out(stage: &'static str, reason: &'static str) -> HostError {
    with_code(stage, "ETIMEDOUT", reason)
}

fn closed() -> HostError {
    with_code(
        "network.websocket.state",
        "ERR_SOCKET_CLOSED",
        "WebSocket is closed",
    )
}

fn socket_error(stage: &'static str, error: tungstenite::Error) -> HostError {
    match error {
        tungstenite::Error::Io(error) => {
            if let Some(tls) = error
                .get_ref()
                .and_then(|source| source.downcast_ref::<rustls::Error>())
            {
                let code = match tls {
                    rustls::Error::InvalidCertificate(_) => "ERR_TLS_CERTIFICATE",
                    _ => "ERR_TLS_HANDSHAKE",
                };
                return with_code("network.websocket.tls", code, tls);
            }
            HostError::io(stage, error)
        }
        tungstenite::Error::Http(response) => {
            let status = response.status();
            // 服务商会在被拒时回一段 JSON（例如豆包 401 的 45000010 Invalid X-Api-Key、
            // 403 的未开通项目）。原样带进 reason，否则界面只剩一个 HTTP 状态码，无法定位。
            let body = response.body().as_deref().and_then(|bytes| {
                let text = String::from_utf8_lossy(bytes);
                let trimmed = text.trim();
                (!trimmed.is_empty()).then(|| trimmed.chars().take(400).collect::<String>())
            });
            // X-Tt-Logid 是火山工单定位请求的唯一凭据，被拒时随回执一起带出。
            let logid = response
                .headers()
                .get("x-tt-logid")
                .and_then(|value| value.to_str().ok())
                .filter(|value| !value.is_empty())
                .map(|value| format!(" [logid {value}]"))
                .unwrap_or_default();
            with_code(
                stage,
                &format!("HTTP_{}", status.as_u16()),
                match body {
                    Some(body) => {
                        format!("WebSocket handshake returned HTTP {status}: {body}{logid}")
                    }
                    None => format!("WebSocket handshake returned HTTP {status}{logid}"),
                },
            )
        }
        tungstenite::Error::Capacity(error) => with_code(stage, "ERR_OUT_OF_RANGE", error),
        tungstenite::Error::Protocol(error) => with_code(stage, "EPROTO", error),
        other => HostError::new(stage, other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::{TcpListener, TcpStream};
    use tungstenite::{
        handshake::server::{Request as ServerRequest, Response as ServerResponse},
        protocol::Role,
    };

    #[tokio::test]
    async fn request_headers_protocols_and_ordered_frames_use_the_host_path() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut peer = tokio_tungstenite::accept_hdr_async(
                tcp,
                |request: &ServerRequest, mut response: ServerResponse| {
                    assert_eq!(request.uri().path(), "/realtime");
                    assert_eq!(request.uri().query(), Some("model=fixture"));
                    assert_eq!(request.headers()["authorization"], "Bearer fixture-key");
                    assert_eq!(request.headers()[SEC_WEBSOCKET_PROTOCOL], "lulu.voice.v1");
                    response.headers_mut().insert(
                        SEC_WEBSOCKET_PROTOCOL,
                        HeaderValue::from_static("lulu.voice.v1"),
                    );
                    Ok(response)
                },
            )
            .await
            .unwrap();
            peer.send(Message::Text("first".into())).await.unwrap();
            peer.send(Message::Binary(vec![0, 128, 255].into()))
                .await
                .unwrap();
            assert!(peer.next().await.unwrap().unwrap().is_close());
            match peer.flush().await {
                Ok(()) | Err(tungstenite::Error::ConnectionClosed) => {}
                Err(error) => panic!("close response: {error}"),
            }
        });

        let target = url::Url::parse(&format!("ws://{address}/realtime?model=fixture")).unwrap();
        let request = client_request(
            &target,
            r#"[["Authorization","Bearer fixture-key"]]"#,
            "lulu.voice.v1",
        )
        .unwrap();
        let tcp = TcpStream::connect(address).await.unwrap();
        let (stream, response) = timeout(
            Duration::from_secs(3),
            tokio_tungstenite::client_async(request, tcp),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response.headers()[SEC_WEBSOCKET_PROTOCOL], "lulu.voice.v1");
        let exchange = start_exchange(
            stream,
            Arc::new(Semaphore::new(1)).try_acquire_owned().unwrap(),
        );
        let text = exchange.incoming.lock().await.recv().await.unwrap();
        assert!(matches!(text.data, Packet::Text(value) if value == "first"));
        let binary = exchange.incoming.lock().await.recv().await.unwrap();
        assert!(matches!(binary.data, Packet::Binary(value) if &value[..] == [0, 128, 255]));
        let closed = exchange.close(1000, "complete".into()).await.unwrap();
        assert_eq!((closed.code, closed.reason.as_str()), (1000, "complete"));
        server.await.unwrap();
    }

    #[tokio::test]
    async fn plain_ws_is_limited_to_loopback_and_private_hosts() {
        for allowed in ["127.0.0.1", "localhost", "::1", "192.168.1.20", "10.0.0.5", "172.16.3.9"] {
            assert!(is_local_dev_host(Some(allowed)), "{allowed} should be allowed");
        }
        for denied in ["api.openai.com", "8.8.8.8", "172.32.0.1", "example.com", ""] {
            assert!(!is_local_dev_host(Some(denied)), "{denied} should be rejected");
        }
        assert!(!is_local_dev_host(None));
    }

    #[tokio::test]
    async fn rejected_handshake_keeps_the_provider_error_body() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut buffer = [0_u8; 1024];
            let _ = tcp.readable().await;
            let _ = tcp.try_read(&mut buffer);
            let body = r#"{"type":"error","error":{"type":"Unauthorized","code":"45000010","message":"Invalid X-Api-Key"}}"#;
            let response = format!(
                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nX-Tt-Logid: 202612062146306CBF45904A6FAE28FE70\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = tcp.try_write(response.as_bytes());
        });
        let error = connect(
            &format!("ws://{address}/api/v3/duplex/realtime/dialogue"),
            r#"[["X-Api-Key","invalid-probe-key"]]"#,
            "",
            true,
        )
        .await
        .unwrap_err();
        server.await.unwrap();
        assert_eq!(error.stage, "network.websocket.handshake");
        assert_eq!(error.code.as_deref(), Some("HTTP_401"));
        assert!(
            error.reason.contains("45000010") && error.reason.contains("Invalid X-Api-Key"),
            "{}",
            error.reason
        );
        assert!(
            error.reason.contains("202612062146306CBF45904A6FAE28FE70"),
            "{}",
            error.reason
        );
    }

    #[tokio::test]
    async fn request_builder_rejects_reserved_handshake_headers() {
        let target = url::Url::parse("wss://example.com/realtime").unwrap();
        for name in [
            "Host",
            "Connection",
            "Upgrade",
            "Proxy-Authorization",
            "Sec-WebSocket-Protocol",
            "Sec-WebSocket-Extensions",
        ] {
            let error =
                client_request(&target, &format!(r#"[[{name:?},"forged"]]"#), "").unwrap_err();
            assert_eq!(error.stage, "network.websocket.header", "{name}");
            assert_eq!(
                error.code.as_deref(),
                Some("ERR_INVALID_ARG_VALUE"),
                "{name}"
            );
        }
        let malformed = client_request(&target, "not-json", "").unwrap_err();
        assert_eq!(malformed.stage, "network.websocket.header");
    }

    #[tokio::test]
    async fn keeps_short_bursts_and_releases_slot_before_terminal_is_read() {
        let (client, peer) = tokio::io::duplex(32_768);
        let slots = Arc::new(Semaphore::new(1));
        let slot = slots.clone().try_acquire_owned().unwrap();
        let socket = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
        let exchange = start_exchange(socket, slot);
        let (wrote, burst_written) = oneshot::channel();
        let peer = tokio::spawn(async move {
            let mut peer = WebSocketStream::from_raw_socket(peer, Role::Server, None).await;
            for index in 0..48 {
                peer.send(Message::Text(format!("消息 {index}").into()))
                    .await
                    .unwrap();
            }
            peer.send(Message::Binary(vec![0, 128, 255].into()))
                .await
                .unwrap();
            wrote.send(()).unwrap();
            assert!(peer.next().await.unwrap().unwrap().is_close());
            match peer.flush().await {
                Ok(()) | Err(tungstenite::Error::ConnectionClosed) => {}
                Err(error) => panic!("close reply: {error}"),
            }
        });
        timeout(Duration::from_secs(3), async {
            burst_written.await.unwrap();
            for index in 0..48 {
                let frame = exchange.incoming.lock().await.recv().await.unwrap();
                assert!(
                    matches!(frame.data, Packet::Text(text) if text == format!("消息 {index}"))
                );
            }
            let frame = exchange.incoming.lock().await.recv().await.unwrap();
            assert!(matches!(frame.data, Packet::Binary(bytes) if &bytes[..] == [0, 128, 255]));
            let closed = exchange.close(1000, "done".to_owned()).await.unwrap();
            assert_eq!((closed.code, closed.reason.as_str()), (1000, "done"));
            assert_eq!(slots.available_permits(), 1);
            assert!(exchange.incoming.lock().await.recv().await.is_none());
            peer.await.unwrap();
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn local_close_reads_peer_acknowledgement_even_when_queue_is_full() {
        let (client, peer) = tokio::io::duplex(32_768);
        let slots = Arc::new(Semaphore::new(1));
        let socket = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
        let exchange = start_exchange(socket, slots.clone().try_acquire_owned().unwrap());
        let peer = tokio::spawn(async move {
            let mut peer = WebSocketStream::from_raw_socket(peer, Role::Server, None).await;
            for _ in 0..48 {
                peer.send(Message::Text("unread".into())).await.unwrap();
            }
            assert!(peer.next().await.unwrap().unwrap().is_close());
            match peer.flush().await {
                Ok(()) | Err(tungstenite::Error::ConnectionClosed) => {}
                Err(error) => panic!("close reply: {error}"),
            }
        });
        timeout(Duration::from_secs(3), async {
            while exchange.incoming.lock().await.capacity() != 0 {
                tokio::task::yield_now().await;
            }
            let closed = exchange.close(1000, "done".to_owned()).await.unwrap();
            assert_eq!((closed.code, closed.reason.as_str()), (1000, "done"));
            assert_eq!(slots.available_permits(), 1);
            assert!(exchange.incoming.lock().await.is_empty());
            peer.await.unwrap();
        })
        .await
        .unwrap();
    }
}
