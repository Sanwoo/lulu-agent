use crate::lan_room::LanRoomHost;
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

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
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
                    async move { super::value::encode(&ctx, "lan_room.open", result.await) }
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
                async move { super::value::encode(&ctx, "lan_room.nextRequest", result.await) }
            }),
        )?,
    )?;
    port.set(
        "request",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: Value<'js>| {
            let command = super::value::decode::<Command>(&ctx, "lan_room.command.decode", request)?;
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
                    return super::value::encode(
                        &ctx,
                        "lan_room.refreshAddresses",
                        rooms.refresh_addresses(room_id),
                    );
                }
                Command::Close { room_id } => rooms.close_room(room_id),
                Command::Foreground { active } => rooms.set_foreground(active),
                Command::StopAll => rooms.stop_all(),
            }
            Ok(Value::new_null(ctx.clone()))
        })?,
    )?;
    Ok(port)
}
