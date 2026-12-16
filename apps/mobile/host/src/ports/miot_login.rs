use crate::{HostError, fetch::throw, login_browser::MiotLoginBrowser};
use rquickjs::{Ctx, Function, Object};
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
    port.set("request", Function::new(ctx.clone(), move |ctx: Ctx<'js>, request: String| -> rquickjs::Result<String> {
        let operation = serde_json::from_str(&request)
            .map_err(|error| throw(&ctx, HostError::new("home.miot.browser.command", error)))?;
        let mut browser = browser.borrow_mut();
        match operation {
            Command::Open { authorization, redirect, language } => {
                browser.open(authorization, redirect, Some(language)).map_err(|reason| {
                    let error = HostError { stage: "home.miot.browser.open".into(), code: Some(reason.clone()), reason, cause: None };
                    throw(&ctx, error)
                })?;
                Ok(String::new())
            }
            Command::Status => Ok(browser.status()),
            Command::TakeCallback => Ok(browser.take_callback()),
            Command::Cancel => { browser.cancel(); Ok(String::new()) }
        }
    })?)?;
    Ok(port)
}
