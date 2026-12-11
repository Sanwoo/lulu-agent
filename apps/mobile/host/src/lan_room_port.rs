use crate::{HostError, fetch::throw, lan_room::LanRoomHost};
use rquickjs::{Ctx, Function, Object, prelude::Async};
use serde::{Deserialize, Serialize};
use std::rc::Rc;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
    Respond {
        room_id: String,
        request_id: String,
        status: i32,
        content_type: String,
        cache_control: String,
        body: String,
    },
    Notify {
        room_id: String,
        revision: f64,
    },
    Refresh {
        room_id: String,
    },
    Close {
        room_id: String,
    },
    Foreground {
        active: bool,
    },
    StopAll,
}

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let rooms = Rc::new(LanRoomHost::new());
    let port = Object::new(ctx.clone())?;
    let open = rooms.clone();
    port.set(
        "openRoom",
        Function::new(
            ctx.clone(),
            Async(
                move |ctx: Ctx<'js>, id: String, preferred_port: Option<u32>| {
                    let result = open.open_room(id, preferred_port);
                    async move { encode(&ctx, "lan_room.open", result.await) }
                },
            ),
        )?,
    )?;
    let read = rooms.clone();
    port.set(
        "nextRequest",
        Function::new(
            ctx.clone(),
            Async(move |ctx: Ctx<'js>, id: String| {
                let result = read.next_request(id);
                async move { encode(&ctx, "lan_room.nextRequest", result.await) }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: String| {
            let command = serde_json::from_str(&request)
                .map_err(|error| throw(&ctx, HostError::new("lan_room.command.decode", error)))?;
            match command {
                Command::Respond {
                    room_id,
                    request_id,
                    status,
                    content_type,
                    cache_control,
                    body,
                } => {
                    rooms.respond_request(
                        room_id,
                        request_id,
                        status,
                        content_type,
                        cache_control,
                        body,
                    );
                }
                Command::Notify { room_id, revision } => rooms.notify_revision(room_id, revision),
                Command::Refresh { room_id } => {
                    return encode(
                        &ctx,
                        "lan_room.refreshAddresses",
                        rooms.refresh_addresses(room_id),
                    );
                }
                Command::Close { room_id } => rooms.close_room(room_id),
                Command::Foreground { active } => rooms.set_foreground(active),
                Command::StopAll => rooms.stop_all(),
            }
            Ok("null".to_owned())
        })?,
    )?;
    ctx.globals().set("__lulu_lan_room", port)
}

fn encode(
    ctx: &Ctx<'_>,
    stage: &'static str,
    result: Result<impl Serialize, String>,
) -> rquickjs::Result<String> {
    let value = result.map_err(|reason| throw(ctx, HostError::tagged(stage, reason)))?;
    serde_json::to_string(&value)
        .map_err(|error| throw(ctx, HostError::new("lan_room.response.encode", error)))
}
