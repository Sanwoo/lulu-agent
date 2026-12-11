use crate::{AppPhase, Command, Host, HostError, Ports, Vault};
use serde_json::{Value, json};
#[cfg(target_arch = "aarch64")]
use std::sync::Arc;
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tokio::sync::{mpsc, oneshot};

#[cfg(target_os = "ios")]
#[path = "platform/credentials_apple.rs"]
mod credential_store;
#[cfg(target_os = "android")]
#[path = "platform/credentials_android.rs"]
pub(crate) mod credential_store;
#[cfg(target_arch = "aarch64")]
#[path = "platform/linux_shell.rs"]
pub(crate) mod linux_shell;

enum ProcessHost {
    Vacant,
    Running(Host),
    Unconfirmed(HostError),
}

static HOST: Mutex<ProcessHost> = Mutex::new(ProcessHost::Vacant);

struct Lifecycle {
    phase: AppPhase,
    events: Option<mpsc::UnboundedSender<AppPhase>>,
}

static LIFECYCLE: Mutex<Lifecycle> = Mutex::new(Lifecycle {
    phase: AppPhase::Inactive,
    events: None,
});

pub(crate) fn set_phase(raw: i32) -> Result<Option<String>, HostError> {
    let phase = AppPhase::from_native(raw)
        .ok_or_else(|| HostError::new("host.lifecycle.phase", format!("Unknown phase {raw}")))?;
    let mut lifecycle = LIFECYCLE.lock().unwrap_or_else(|error| error.into_inner());
    if phase != lifecycle.phase {
        lifecycle.phase = phase;
        if let Some(events) = &lifecycle.events {
            events
                .send(phase)
                .map_err(|error| HostError::new("host.lifecycle.send", error))?;
        }
    }
    Ok(None)
}

struct PlatformVault(PathBuf);

pub(crate) fn camera_credentials(root: &Path) -> Box<dyn crate::camera::CameraCredentials> {
    Box::new(PlatformVault(root.join("credentials")))
}

impl crate::camera::CameraCredentials for PlatformVault {
    fn load(&self) -> Result<String, String> { self.get("camera") }
    fn save(&self, value: String) -> Result<(), String> { self.set("camera", &value) }
    fn clear(&self) -> Result<(), String> { self.remove("camera") }
}

fn credential_slot(slot: &str) -> Result<&str, String> {
    match slot {
        "model" | "voice" | "home" | "camera" | "probe" | "github" | "voiceConversationId" => Ok(slot),
        _ => Err("Unsupported credential slot".into()),
    }
}

impl Vault for PlatformVault {
    fn get(&self, slot: &str) -> Result<String, String> {
        credential_store::get(&self.0, credential_slot(slot)?)
    }

    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        let slot = credential_slot(slot)?;
        if value.is_empty() || value.len() > 32_768 {
            return Err("Invalid credential length".into());
        }
        credential_store::set(&self.0, slot, value.as_bytes())
    }

    fn remove(&self, slot: &str) -> Result<(), String> {
        credential_store::remove(&self.0, credential_slot(slot)?)
    }
}

fn open_ports(root: &Path) -> Result<Ports, HostError> {
    let directory = root.join("credentials");
    #[cfg(target_os = "android")]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(&directory)
            .map_err(|error| HostError::io("vault.create", error))?;
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| HostError::io("vault.protect", error))?;
    }
    #[cfg(target_arch = "aarch64")]
    let shell_runner = Some(Arc::new(
        linux_shell::LinuxShell::new(&root.join("node-compat"))
            .map_err(|error| HostError::new("linux.guest.open", error))?,
    ) as Arc<dyn node_compat::shell_runner::ShellRunner>);
    #[cfg(not(target_arch = "aarch64"))]
    let shell_runner = None;
    Ok(Ports {
        vault: Box::new(PlatformVault(directory)),
        shell_runner,
    })
}

pub(crate) fn start(
    parent: &Path,
    load_bundle: impl FnOnce() -> Result<String, HostError>,
) -> Result<Option<String>, HostError> {
    let mut slot = HOST
        .lock()
        .map_err(|error| HostError::new("host.state", error))?;
    match &*slot {
        ProcessHost::Running(_) => return Ok(None),
        ProcessHost::Unconfirmed(error) => return Err(error.clone()),
        ProcessHost::Vacant => {}
    }
    // Keep the original physical root and split Node files/SQLite/guest mapping.
    let root = parent.join("lulu/com.lulu.app");
    let native_root = root.clone();
    let (host, ready) = Host::spawn(
        root,
        load_bundle()?,
        move || open_ports(&native_root),
        |error| eprintln!("{error}"),
    )?;
    let host = host.finish_start(ready.blocking_recv())?;
    let lifecycle_started = {
        let mut lifecycle = LIFECYCLE.lock().unwrap_or_else(|error| error.into_inner());
        host.set_app_phase(lifecycle.phase).map(|()| {
            lifecycle.events = Some(host.lifecycle.clone());
        })
    };
    if let Err(error) = lifecycle_started {
        return host.close().and(Err(error));
    }
    *slot = ProcessHost::Running(host);
    Ok(None)
}

pub(crate) fn request(input: &str) -> Result<Option<String>, HostError> {
    let commands = {
        let slot = HOST
            .lock()
            .map_err(|error| HostError::new("host.state", error))?;
        match &*slot {
            ProcessHost::Running(host) => host.commands.clone(),
            ProcessHost::Unconfirmed(error) => return Err(error.clone()),
            ProcessHost::Vacant => {
                return Err(HostError::new(
                    "host.request.send",
                    "Business host has not been started",
                ));
            }
        }
    };
    let (response, received) = oneshot::channel();
    commands
        .blocking_send(Command {
            request: input.to_owned(),
            response,
        })
        .map_err(|error| HostError::new("host.request.send", error))?;
    drop(commands);
    received
        .blocking_recv()
        .map_err(|error| HostError::new("host.request.receive", error))?
        .map(Some)
}

pub(crate) fn close() -> Result<Option<String>, HostError> {
    let mut slot = HOST
        .lock()
        .map_err(|error| HostError::new("host.state", error))?;
    match std::mem::replace(&mut *slot, ProcessHost::Vacant) {
        ProcessHost::Running(host) => {
            LIFECYCLE
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .events = None;
            if let Err(error) = host.close() {
                // The same process must not reopen a guest while its exit is unconfirmed.
                *slot = ProcessHost::Unconfirmed(error.clone());
                return Err(error);
            }
        }
        ProcessHost::Unconfirmed(error) => {
            let retained = error.clone();
            *slot = ProcessHost::Unconfirmed(retained);
            return Err(error);
        }
        ProcessHost::Vacant => {}
    }
    Ok(None)
}

fn error_json(error: &HostError) -> Value {
    json!({
        "stage": error.stage,
        "code": error.code,
        "reason": error.reason,
        "cause": error.cause.as_deref().map(error_json),
    })
}

pub(crate) fn response(result: Result<Option<String>, HostError>) -> String {
    match result {
        Ok(value) => json!({ "value": value }),
        Err(error) => json!({ "error": error_json(&error) }),
    }
    .to_string()
}
