use crate::{HostError, camera::XiaomiCameraHost, fetch::throw, native::camera_credentials};
use rquickjs::{Ctx, Function, Object, prelude::Async};
use serde::Deserialize;
use std::{path::Path, rc::Rc};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum AsyncCommand {
    Initialize,
    Login {
        account: String,
        password: String,
        region: String,
    },
    Submit {
        answer: String,
    },
    ResumeLogin,
    RefreshCaptcha,
    ResendTicket,
    Logout,
    OpenPreview {
        did: String,
    },
    PanTilt {
        did: String,
        direction: String,
    },
    CaptureDevice {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Command {
    CancelLogin,
    ClosePreview { id: String },
    BeginCapture { did: String },
    CancelCapture { id: String },
    StopAll,
}

pub(super) fn install<'js>(ctx: &Ctx<'js>, app_data: &Path) -> rquickjs::Result<()> {
    let camera = Rc::new(XiaomiCameraHost::new(camera_credentials(app_data)));
    let port = Object::new(ctx.clone())?;
    let asynchronous = camera.clone();
    port.set(
        "send",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, request: String| {
                let service = asynchronous.clone();
                async move {
                    let command = serde_json::from_str(&request).map_err(|error| {
                        throw(&ctx, HostError::new("camera.command.decode", error))
                    })?;
                    run(&service, command)
                        .await
                        .map_err(|error| throw(&ctx, error))
                }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: String| {
            let command = serde_json::from_str(&request)
                .map_err(|error| throw(&ctx, HostError::new("camera.command.decode", error)))?;
            match command {
                Command::CancelLogin => camera.cancel_login(),
                Command::ClosePreview { id } => camera.close_preview(id),
                Command::BeginCapture { did } => {
                    return camera
                        .begin_capture(did)
                        .map_err(|reason| throw(&ctx, failure("camera.capture.begin", reason)));
                }
                Command::CancelCapture { id } => camera.cancel_capture(id),
                Command::StopAll => camera.stop_all(),
            }
            Ok("null".to_owned())
        })?,
    )?;
    ctx.globals().set("__lulu_xiaomi_camera", port)
}

async fn run(camera: &XiaomiCameraHost, command: AsyncCommand) -> Result<String, HostError> {
    let (stage, result) = match command {
        AsyncCommand::Initialize => ("camera.account.restore", camera.initialize().await),
        AsyncCommand::Login {
            account,
            password,
            region,
        } => (
            "camera.account.login",
            camera.login(account, password, region).await,
        ),
        AsyncCommand::Submit { answer } => ("camera.account.submit", camera.submit(answer).await),
        AsyncCommand::ResumeLogin => ("camera.account.resume", camera.resume_login().await),
        AsyncCommand::RefreshCaptcha => ("camera.account.captcha", camera.refresh_captcha().await),
        AsyncCommand::ResendTicket => ("camera.account.resend", camera.resend_ticket().await),
        AsyncCommand::Logout => (
            "camera.account.logout",
            camera.logout().await.map(|()| "null".to_owned()),
        ),
        AsyncCommand::OpenPreview { did } => {
            ("camera.preview.start", camera.open_preview(did).await)
        }
        AsyncCommand::PanTilt { did, direction } => (
            "camera.ptz",
            camera
                .pan_tilt(did, direction)
                .await
                .map(|()| "null".to_owned()),
        ),
        AsyncCommand::CaptureDevice { id } => {
            let frame = camera
                .capture_device(id)
                .await
                .map_err(|reason| failure("camera.capture", reason))?;
            return serde_json::to_string(&frame)
                .map_err(|error| HostError::new("camera.capture.encode", error));
        }
    };
    result.map_err(|reason| failure(stage, reason))
}

fn failure(stage: &'static str, reason: String) -> HostError {
    let code = reason.starts_with("camera_").then(|| {
        reason
            .split_whitespace()
            .next()
            .unwrap_or_default()
            .to_owned()
    });
    let mut failure = HostError::tagged(stage, reason);
    if failure.code.is_none() {
        failure.code = code;
    }
    failure
}
