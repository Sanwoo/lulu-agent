#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod apple;
#[cfg(target_os = "ios")]
#[path = "platform/application_lifecycle.rs"]
mod application_lifecycle;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/app_epoch.rs"]
mod app_epoch;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/error.rs"]
mod error;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/audio.rs"]
mod audio;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod audio_port;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/camera/mod.rs"]
mod camera;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod camera_port;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/device_camera/mod.rs"]
mod device_camera;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod device_camera_port;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/device_motion/mod.rs"]
mod device_motion;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/sensor_clock.rs"]
mod sensor_clock;
#[cfg(any(target_os = "ios", target_os = "android", test))]
use sensor_clock::host_monotonic_ms;
mod engine;
mod fetch;
#[path = "platform/lan_room.rs"]
mod lan_room;
mod lan_room_port;
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[path = "platform/login_browser.rs"]
mod login_browser;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod login_port;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod motion_port;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod native;
#[cfg(any(target_os = "ios", target_os = "android"))]
#[path = "platform/schedule_native/mod.rs"]
mod schedule_native;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod schedule_port;
mod timers;
mod websocket;

use node_compat::shell_runner::ShellRunner;
use std::{
    fmt,
    path::PathBuf,
    sync::Arc,
    thread::{self, JoinHandle},
};
use tokio::sync::{mpsc, oneshot};

pub trait Vault {
    fn get(&self, slot: &str) -> Result<String, String>;
    fn set(&self, slot: &str, value: &str) -> Result<(), String>;
    fn remove(&self, slot: &str) -> Result<(), String>;
}

/// Platform ports, constructed on the business thread. Mobile callers supply
/// the private Linux guest and the operating system credential store.
pub struct Ports {
    pub vault: Box<dyn Vault>,
    pub shell_runner: Option<Arc<dyn ShellRunner>>,
}

#[derive(Clone, Debug)]
pub struct HostError {
    pub stage: String,
    pub code: Option<String>,
    pub reason: String,
    pub cause: Option<Box<HostError>>,
}

impl HostError {
    fn new(stage: impl Into<String>, reason: impl ToString) -> Self {
        Self {
            stage: stage.into(),
            code: None,
            reason: reason.to_string(),
            cause: None,
        }
    }

    fn io(stage: &'static str, error: std::io::Error) -> Self {
        let mut failure = Self::new(stage, &error);
        failure.code = error.raw_os_error().map(|code| code.to_string());
        failure
    }

    fn tagged(stage: &'static str, reason: String) -> Self {
        if let Some((tag, _)) = reason.strip_prefix("[stage=").and_then(|text| text.split_once("] ")) {
            if let Some((stage, code)) = tag.split_once(" code=") {
                return Self { stage: stage.to_owned(), code: Some(code.to_owned()), reason, cause: None };
            }
        }
        Self::new(stage, reason)
    }
}

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.stage)?;
        if let Some(code) = &self.code {
            write!(f, " ({code})")?;
        }
        write!(f, ": {}", self.reason)?;
        if let Some(cause) = &self.cause {
            write!(f, "\nCaused by {cause}")?;
        }
        Ok(())
    }
}

impl std::error::Error for HostError {}

pub struct Host {
    commands: mpsc::Sender<Command>,
    lifecycle: mpsc::UnboundedSender<AppPhase>,
    thread: JoinHandle<Result<(), HostError>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AppPhase {
    Inactive = 0,
    Active = 1,
    Background = 2,
}

impl AppPhase {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    fn from_native(value: i32) -> Option<Self> {
        match value {
            0 => Some(Self::Inactive),
            1 => Some(Self::Active),
            2 => Some(Self::Background),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Inactive => "inactive",
            Self::Active => "active",
            Self::Background => "background",
        }
    }
}

struct Command {
    request: String,
    response: oneshot::Sender<Result<String, HostError>>,
}

impl Host {
    pub async fn start(
        app_data: PathBuf,
        bundle: String,
        open_ports: impl FnOnce() -> Result<Ports, HostError> + Send + 'static,
        on_error: impl Fn(HostError) + Send + 'static,
    ) -> Result<Self, HostError> {
        let (host, started) = Self::spawn(app_data, bundle, open_ports, on_error)?;
        host.finish_start(started.await)
    }

    fn spawn(
        app_data: PathBuf,
        bundle: String,
        open_ports: impl FnOnce() -> Result<Ports, HostError> + Send + 'static,
        on_error: impl Fn(HostError) + Send + 'static,
    ) -> Result<(Self, oneshot::Receiver<Result<(), HostError>>), HostError> {
        let (commands, receiver) = mpsc::channel(64);
        let (lifecycle, transitions) = mpsc::unbounded_channel();
        let (ready, started) = oneshot::channel();
        let thread = thread::Builder::new()
            .name("lulu-business".into())
            .stack_size(8 << 20)
            .spawn(move || {
                let executor = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|error| HostError::new("host.executor", error))?;
                let result = executor.block_on(engine::run(
                    app_data,
                    bundle,
                    open_ports,
                    receiver,
                    transitions,
                    ready,
                    on_error,
                ));
                // The VM and its durable resources are already closed. A system
                // DNS query cannot be cancelled once getaddrinfo has started.
                executor.shutdown_timeout(std::time::Duration::from_secs(2));
                result
            })
            .map_err(|error| HostError::new("host.spawn", error))?;
        Ok((
            Self {
                commands,
                lifecycle,
                thread,
            },
            started,
        ))
    }

    fn finish_start(
        self,
        ready: Result<Result<(), HostError>, oneshot::error::RecvError>,
    ) -> Result<Self, HostError> {
        match ready {
            Ok(Ok(())) => Ok(self),
            Ok(Err(error)) => {
                let _ = self.thread.join();
                Err(error)
            }
            Err(_) => match self.thread.join() {
                Ok(Err(error)) => Err(error),
                _ => Err(HostError::new(
                    "host.start",
                    "Business thread exited before initialization",
                )),
            },
        }
    }

    /// Await this response independently from the thread receiving commands.
    pub async fn request(&self, request: String) -> Result<String, HostError> {
        let (response, received) = oneshot::channel();
        self.commands
            .send(Command { request, response })
            .await
            .map_err(|error| HostError::new("host.request.send", error))?;
        received
            .await
            .map_err(|error| HostError::new("host.request.receive", error))?
    }

    pub fn set_app_phase(&self, phase: AppPhase) -> Result<(), HostError> {
        self.lifecycle
            .send(phase)
            .map_err(|error| HostError::new("host.lifecycle.send", error))
    }

    /// Off the platform main thread, stop admission, close the business runtime,
    /// and join its thread before allowing the same data directory to reopen.
    pub fn close(self) -> Result<(), HostError> {
        drop(self.commands);
        drop(self.lifecycle);
        self.thread
            .join()
            .map_err(|_| HostError::new("host.thread", "Business thread panicked"))?
    }
}
