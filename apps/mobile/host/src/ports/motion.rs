use crate::{HostError, device_motion::DeviceMotionHost, fetch::throw};
use rquickjs::{Ctx, Function, Object, Value, prelude::Async};
use serde::Deserialize;
use std::rc::Rc;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Availability,
    Status {
        session_id: String,
    },
    Latest {
        session_id: String,
    },
    Reset {
        session_id: String,
        heading_deg: f64,
    },
    Stop {
        session_id: String,
    },
    Foreground {
        active: bool,
    },
    StopAll,
}

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
    let motion = Rc::new(DeviceMotionHost::new());
    let port = Object::new(ctx.clone())?;
    let start = motion.clone();
    port.set(
        "startSession",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, rate: i32, id: String| {
                let result = start.start_session(rate, id);
                async move {
                    result.await.map_err(|reason| {
                        throw(&ctx, HostError::tagged("device_motion.start", reason))
                    })
                }
            }),
        )?,
    )?;
    if cfg!(all(target_os = "ios", target_abi = "sim")) {
        let sample = motion.clone();
        port.set(
            "startSample",
            Function::new(
                ctx.clone(),
                Async(move |ctx: Ctx<'js>, rate: i32, id: String| {
                    let result = sample.start_sample(rate, id);
                    async move {
                        result.map_err(|reason| {
                            throw(&ctx, HostError::tagged("device_motion.startSample", reason))
                        })
                    }
                }),
            )?,
        )?;
    }
    let read = motion.clone();
    port.set(
        "readNextSample",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, id: String, seq: f64| {
                let result = read.read_next_sample(id, seq);
                async move { super::value::encode(&ctx, "device_motion.read", result.await) }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: Value<'js>| {
            let command = super::value::decode::<Command>(&ctx, "device_motion.command.decode", request)?;
            match command {
                Command::Availability => {
                    return super::value::encode(&ctx, "device_motion.availability", Ok(motion.availability()));
                }
                Command::Status { session_id } => {
                    return super::value::encode(&ctx, "device_motion.status", motion.status(session_id));
                }
                Command::Latest { session_id } => {
                    return super::value::encode(&ctx, "device_motion.latest", motion.latest_sample(session_id));
                }
                Command::Reset {
                    session_id,
                    heading_deg,
                } => {
                    return super::value::encode(
                        &ctx,
                        "device_motion.resetHeading",
                        motion.reset_heading(session_id, heading_deg),
                    );
                }
                Command::Stop { session_id } => motion.stop_session(session_id),
                Command::Foreground { active } => motion.set_foreground(active),
                Command::StopAll => motion.stop_all(),
            }
            Ok(Value::new_null(ctx.clone()))
        })?,
    )?;
    Ok(port)
}
