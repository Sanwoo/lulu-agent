use crate::{HostError, camera::XiaomiCameraHost, fetch::throw, native::camera_credentials};
use rquickjs::{Ctx, Function, Object, Value, prelude::Async};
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

pub(super) fn install<'js>(ctx: &Ctx<'js>, app_data: &Path) -> rquickjs::Result<Object<'js>> {
    let camera = Rc::new(XiaomiCameraHost::new(camera_credentials(app_data)));
    let port = Object::new(ctx.clone())?;
    let asynchronous = camera.clone();
    port.set(
        "send",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, request: Value<'js>| {
                let service = asynchronous.clone();
                async move { send(&ctx, &service, request).await }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: Value<'js>| {
            let command = super::value::decode::<Command>(&ctx, "camera.command.decode", request)?;
            match command {
                Command::CancelLogin => camera.cancel_login(),
                Command::ClosePreview { id } => camera.close_preview(id),
                Command::BeginCapture { did } => {
                    let value = camera
                        .begin_capture(did)
                        .map_err(|reason| failure("camera.capture.begin", reason))
                        .map_err(|error| throw(&ctx, error))?;
                    return super::value::text(&ctx, &value);
                }
                Command::CancelCapture { id } => camera.cancel_capture(id),
                Command::StopAll => camera.stop_all(),
            }
            Ok(Value::new_null(ctx.clone()))
        })?,
    )?;
    Ok(port)
}

async fn send<'js>(
    ctx: &Ctx<'js>,
    camera: &XiaomiCameraHost,
    request: Value<'js>,
) -> rquickjs::Result<Value<'js>> {
    let command = super::value::decode::<AsyncCommand>(ctx, "camera.command.decode", request)?;
    match command {
        AsyncCommand::Initialize => super::value::encode_with(
            ctx,
            "camera.account.restore",
            camera.initialize().await,
            failure,
        ),
        AsyncCommand::Login {
            account,
            password,
            region,
        } => super::value::encode_with(
            ctx,
            "camera.account.login",
            camera.login(account, password, region).await,
            failure,
        ),
        AsyncCommand::Submit { answer } => super::value::encode_with(
            ctx,
            "camera.account.submit",
            camera.submit(answer).await,
            failure,
        ),
        AsyncCommand::ResumeLogin => super::value::encode_with(
            ctx,
            "camera.account.resume",
            camera.resume_login().await,
            failure,
        ),
        AsyncCommand::RefreshCaptcha => super::value::encode_with(
            ctx,
            "camera.account.captcha",
            camera.refresh_captcha().await,
            failure,
        ),
        AsyncCommand::ResendTicket => super::value::encode_with(
            ctx,
            "camera.account.resend",
            camera.resend_ticket().await,
            failure,
        ),
        AsyncCommand::Logout => camera
            .logout()
            .await
            .map_err(|reason| throw(ctx, failure("camera.account.logout", reason)))
            .map(|()| Value::new_null(ctx.clone())),
        AsyncCommand::OpenPreview { did } => super::value::encode_with(
            ctx,
            "camera.preview.start",
            camera.open_preview(did).await,
            failure,
        ),
        AsyncCommand::PanTilt { did, direction } => camera
            .pan_tilt(did, direction)
            .await
            .map_err(|reason| throw(ctx, failure("camera.ptz", reason)))
            .map(|()| Value::new_null(ctx.clone())),
        AsyncCommand::CaptureDevice { id } => {
            let frame = camera
                .capture_device(id)
                .await
                .map_err(|reason| throw(ctx, failure("camera.capture", reason)))?;
            let json = serde_json::to_value(&frame)
                .map_err(|error| throw(ctx, HostError::new("camera.capture.encode", error)))?;
            super::value::json_to_js(ctx, &json)
        }
    }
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
