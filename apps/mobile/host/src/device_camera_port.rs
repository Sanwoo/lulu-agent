use crate::{HostError, device_camera::DeviceCameraHost, fetch::throw};
use rquickjs::{Ctx, Function, Object, TypedArray, prelude::Async};
use serde::{Deserialize, Serialize};
use std::{path::Path, rc::Rc};

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Permission,
    Reconfigure {
        id: String,
        dimension: i32,
        fps: i32,
    },
    Status {
        id: String,
    },
    DeletePortrait {
        id: String,
    },
    Hfov {
        facing: String,
    },
    Close {
        id: String,
    },
    Foreground {
        active: bool,
    },
    StopAll,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Crop {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    portrait_id: String,
    dimension: i32,
    quality: i32,
}

pub(super) fn install<'js>(ctx: &Ctx<'js>, app_data: &Path) -> rquickjs::Result<()> {
    let camera = Rc::new(DeviceCameraHost::new(Some(app_data.to_owned())));
    let port = Object::new(ctx.clone())?;
    port.set(
        "requestPermission",
        Function::new(
            ctx.clone(),
            Async(|ctx: Ctx<'js>| async move {
                DeviceCameraHost::request_permission()
                    .await
                    .map_err(|reason| {
                        throw(
                            &ctx,
                            HostError::tagged("device_camera.requestPermission", reason),
                        )
                    })
            }),
        )?,
    )?;
    let open = camera.clone();
    port.set(
        "openSession",
        Function::new(
            ctx.clone(),
            Async(
                move |ctx: Ctx<'js>, facing: String, dimension: i32, fps: i32, id: String| {
                    let session = open.open_session(facing, dimension, fps, id);
                    async move {
                        session.await.map_err(|reason| {
                            throw(&ctx, HostError::tagged("device_camera.open", reason))
                        })
                    }
                },
            ),
        )?,
    )?;
    if cfg!(all(target_os = "ios", target_abi = "sim")) {
        let sample = camera.clone();
        port.set(
            "openSample",
            Function::new(
                ctx.clone(),
                Async(
                    move |ctx: Ctx<'js>, facing: String, dimension: i32, fps: i32, id: String| {
                        let session = sample.open_sample(facing, dimension, fps, id);
                        async move {
                            session.await.map_err(|reason| {
                                throw(&ctx, HostError::tagged("device_camera.openSample", reason))
                            })
                        }
                    },
                ),
            )?,
        )?;
    }
    let frames = camera.clone();
    port.set(
        "captureFrame",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, id: String, dimension: i32, seq: f64| {
                let capture = frames.capture_frame(id, dimension, seq);
                async move {
                    let frame = capture.await.map_err(|reason| {
                        throw(&ctx, HostError::tagged("device_camera.capture", reason))
                    })?;
                    let metadata = encode(&ctx, "device_camera.capture", Ok(&frame))?;
                    let item: Object = ctx.json_parse(metadata)?.get()?;
                    item.set("jpeg", TypedArray::<u8>::new(ctx.clone(), frame.jpeg)?)?;
                    Ok::<_, rquickjs::Error>(item)
                }
            }),
        )?,
    )?;
    let faces = camera.clone();
    port.set(
        "captureFaces",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, id: String, seq: f64| {
                let capture = faces.capture_faces(id, seq);
                async move { encode(&ctx, "device_camera.captureFaces", capture.await) }
            }),
        )?,
    )?;
    let portraits = camera.clone();
    port.set(
        "captureCroppedPortrait",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, request: String| {
                let portraits = portraits.clone();
                async move {
                    let crop: Crop = serde_json::from_str(&request).map_err(|error| {
                        throw(&ctx, HostError::new("device_camera.crop.decode", error))
                    })?;
                    let capture = portraits.capture_cropped_portrait(
                        crop.id,
                        crop.x,
                        crop.y,
                        crop.width,
                        crop.height,
                        crop.portrait_id,
                        crop.dimension,
                        crop.quality,
                    );
                    encode(&ctx, "device_camera.captureCroppedPortrait", capture.await)
                }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: String| {
            let command = serde_json::from_str(&request).map_err(|error| {
                throw(&ctx, HostError::new("device_camera.command.decode", error))
            })?;
            match command {
                Command::Permission => {
                    return encode(&ctx, "device_camera.permission", Ok(camera.permission()));
                }
                Command::Reconfigure { id, dimension, fps } => {
                    return encode(
                        &ctx,
                        "device_camera.reconfigure",
                        camera.reconfigure_session(id, dimension, fps),
                    );
                }
                Command::Status { id } => {
                    return camera.status(id).map_err(|reason| {
                        throw(&ctx, HostError::tagged("device_camera.status", reason))
                    });
                }
                Command::DeletePortrait { id } => {
                    return encode(
                        &ctx,
                        "device_camera.deletePortrait",
                        camera.delete_portrait(id),
                    );
                }
                Command::Hfov { facing } => {
                    return encode(
                        &ctx,
                        "device_camera.hfov",
                        Ok(camera.camera_hfov_deg(facing)),
                    );
                }
                Command::Close { id } => camera.close_session(id),
                Command::Foreground { active } => camera.set_foreground(active),
                Command::StopAll => camera.stop_all(),
            }
            Ok("null".to_owned())
        })?,
    )?;
    ctx.globals().set("__lulu_device_camera", port)
}

fn encode(
    ctx: &Ctx<'_>,
    stage: &'static str,
    result: Result<impl Serialize, String>,
) -> rquickjs::Result<String> {
    let value = result.map_err(|reason| throw(ctx, HostError::tagged(stage, reason)))?;
    serde_json::to_string(&value)
        .map_err(|error| throw(ctx, HostError::new("device_camera.response.encode", error)))
}
