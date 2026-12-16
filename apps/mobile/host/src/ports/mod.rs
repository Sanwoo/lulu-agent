use node_compat::Bridge;
use rquickjs::{Ctx, Exception, Function, Object, prelude::Async};
use std::{path::Path, rc::Rc};

#[cfg(any(target_os = "ios", target_os = "android"))]
mod audio;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod device_camera;
mod lan_room;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod miot_login;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod motion;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod schedule;
#[cfg(any(target_os = "ios", target_os = "android"))]
mod xiaomi_camera;

/// Assemble every native capability exposed to the business runtime into one
/// object. `openBusinessRuntime` receives it as its fifth positional argument.
pub(super) fn install<'js>(
    ctx: &Ctx<'js>,
    bridge: Rc<Bridge>,
    _app_data: &Path,
) -> rquickjs::Result<Object<'js>> {
    let ports = Object::new(ctx.clone())?;

    let lan_room = lan_room::install(ctx)?;
    ctx.globals().set("__lulu_lan_room", lan_room.clone())?;
    ports.set("lanRoom", lan_room)?;

    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let audio = audio::install(ctx, _app_data)?;
        ctx.globals().set("__lulu_audio", audio.clone())?;
        ports.set("audio", audio)?;

        let schedule = schedule::install(ctx)?;
        ctx.globals().set("__lulu_schedule", schedule.clone())?;
        ports.set("schedule", schedule)?;

        let motion = motion::install(ctx)?;
        ctx.globals().set("__lulu_motion", motion.clone())?;
        ports.set("motion", motion)?;

        let device_camera = device_camera::install(ctx, _app_data)?;
        ctx.globals()
            .set("__lulu_device_camera", device_camera.clone())?;
        ports.set("deviceCamera", device_camera)?;

        let xiaomi_camera = xiaomi_camera::install(ctx, _app_data)?;
        ctx.globals()
            .set("__lulu_xiaomi_camera", xiaomi_camera.clone())?;
        ports.set("xiaomiCamera", xiaomi_camera)?;

        let miot_login = miot_login::install(ctx)?;
        let legacy_login: Function = miot_login.get("request")?;
        ctx.globals().set("__lulu_miot_login", legacy_login)?;
        ports.set("miotLogin", miot_login)?;
    }

    let fetch = crate::fetch::port(ctx)?;
    ctx.globals().set("__lulu_fetch_create", fetch.clone())?;
    ports.set("fetch", fetch)?;

    let websocket = crate::websocket::port(ctx)?;
    ctx.globals().set("__lulu_ws_create", websocket.clone())?;
    ports.set("websocket", websocket)?;

    let compat = compat_host(ctx, bridge)?;
    ports.set("compat", compat)?;
    Ok(ports)
}

fn compat_host<'js>(ctx: &Ctx<'js>, bridge: Rc<Bridge>) -> rquickjs::Result<Object<'js>> {
    let object = Object::new(ctx.clone())?;
    let request = bridge.clone();
    object.set(
        "request",
        Function::new(ctx.clone(), move |raw: String| request.request(&raw))?,
    )?;
    let begin = bridge.clone();
    object.set(
        "begin",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, kind: String, raw: String| {
                begin
                    .begin(&kind, raw)
                    .map_err(|error| Exception::throw_message(&ctx, &error))
            },
        )?,
    )?;
    let wait = bridge.clone();
    object.set(
        "wait",
        Function::new(ctx.clone(), Async(move |ticket: String| wait.wait(&ticket)))?,
    )?;
    object.set("close", Function::new(ctx.clone(), move || bridge.close())?)?;
    Ok(object)
}
