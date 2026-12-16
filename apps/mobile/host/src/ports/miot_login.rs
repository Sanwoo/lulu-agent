use crate::{HostError, fetch::throw, login_browser::MiotLoginBrowser};
use rquickjs::{Ctx, Function, Object, Value};
use serde::Deserialize;
use std::cell::RefCell;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Command {
    Open { authorization: String, redirect: String, language: String },
    Status,
    TakeCallback,
    Cancel,
}

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
    let browser = RefCell::new(MiotLoginBrowser::new());
    let port = Object::new(ctx.clone())?;
    port.set("request", Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: Value<'js>| -> rquickjs::Result<Value<'js>> {
        let operation = super::value::decode::<Command>(&ctx, "home.miot.browser.command", request)?;
        let mut browser = browser.borrow_mut();
        match operation {
            Command::Open { authorization, redirect, language } => {
                browser.open(authorization, redirect, Some(language)).map_err(|reason| {
                    let error = HostError { stage: "home.miot.browser.open".into(), code: Some(reason.clone()), reason, cause: None };
                    throw(&ctx, error)
                })?;
                super::value::text(&ctx, "")
            }
            Command::Status => super::value::text(&ctx, &browser.status()),
            Command::TakeCallback => super::value::text(&ctx, &browser.take_callback()),
            Command::Cancel => { browser.cancel(); super::value::text(&ctx, "") }
        }
    })?)?;
    Ok(port)
}
