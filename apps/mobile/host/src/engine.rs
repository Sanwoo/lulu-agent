use crate::{AppPhase, Command, HostError, Ports, timers};
use node_compat::Bridge;
use rquickjs::{
    AsyncContext, AsyncRuntime, Ctx, Error, Exception, Function, Module, Object, Persistent,
    Promise, Value,
    prelude::{Async, Coerced, Rest, This},
};
use std::{cell::RefCell, collections::HashSet, io::Write, path::PathBuf, rc::Rc, time::Duration};
use tokio::sync::{mpsc, oneshot};

// Individual domain shutdown deadlines run first. The host reports an
// unconfirmed shutdown if a resource never settles during teardown.
const CLOSE_GRACE: Duration = Duration::from_secs(15);

pub async fn run(
    app_data: PathBuf,
    bundle: String,
    open_ports: impl FnOnce() -> Result<Ports, HostError>,
    mut commands: mpsc::Receiver<Command>,
    mut transitions: mpsc::UnboundedReceiver<AppPhase>,
    ready: oneshot::Sender<Result<(), HostError>>,
    on_error: impl Fn(HostError) + 'static,
) -> Result<(), HostError> {
    let runtime = AsyncRuntime::new().map_err(|error| HostError::new("quickjs.runtime", error))?;
    // Match the standalone baseline's interpreter limit within the 8 MiB thread stack.
    runtime.set_max_stack_size(4 << 20).await;
    let context = AsyncContext::full(&runtime)
        .await
        .map_err(|error| HostError::new("quickjs.context", error))?;
    runtime
        .set_loader(quickjs_jit_stdlib::resolver(), quickjs_jit_stdlib::loader())
        .await;
    let on_error: Rc<dyn Fn(HostError)> = Rc::new(on_error);
    report_unhandled_rejections(&runtime, on_error.clone()).await;
    let initialized = async {
        let ports = open_ports()?;
        let preferences = match std::fs::read_to_string(app_data.join("storage.json")) {
            Ok(content) => content,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => "{}".to_owned(),
            Err(error) => return Err(HostError::io("preferences.read", error)),
        };
        let bridge = Rc::new(
            Bridge::with_shell_runner(&app_data.join("node-compat"), ports.shell_runner)
                .map_err(|error| HostError::new("node_compat.open", error))?,
        );
        let (dispatch, lifecycle, close) = context
            .async_with(async |ctx| {
                let result = async {
                    quickjs_jit_stdlib::init(&ctx)?;
                    quickjs_jit_stdlib::abort::init(&ctx)?;
                    quickjs_jit_stdlib::stream_web::init(&ctx)?;
                    install_console(&ctx, on_error.clone())?;
                    timers::install(&ctx, on_error.clone())?;
                    crate::fetch::install(&ctx)?;
                    crate::websocket::install(&ctx)?;
                    crate::lan_room_port::install(&ctx)?;
                    #[cfg(any(target_os = "ios", target_os = "android"))]
                    {
                        crate::audio_port::install(&ctx, &app_data)?;
                        crate::schedule_port::install(&ctx)?;
                        crate::login_port::install(&ctx)?;
                        crate::motion_port::install(&ctx)?;
                        crate::device_camera_port::install(&ctx, &app_data)?;
                        crate::camera_port::install(&ctx, &app_data)?;
                    }
                    let host = bridge_object(&ctx, bridge.clone())?;
                    let vault = vault_object(&ctx, Rc::from(ports.vault))?;
                    let (module, evaluated) =
                        Module::declare(ctx.clone(), "lulu-business.mjs", bundle)?.eval()?;
                    observe(evaluated)?.into_future::<()>().await?;
                    let open: Function = module.get("openBusinessRuntime")?;
                    let save_preferences = preferences_writer(&ctx, app_data.join("storage.json"))?;
                    let result: Promise = open.call((host, vault, preferences, save_preferences))?;
                    let business: Object = observe(result)?.into_future().await?;
                    Ok((
                        Persistent::save(&ctx, business.get::<_, Function>("dispatch")?),
                        business
                            .get::<_, Option<Function>>("lifecycle")?
                            .map(|function| Persistent::save(&ctx, function)),
                        Persistent::save(&ctx, business.get::<_, Function>("close")?),
                    ))
                }
                .await;
                result.map_err(|error| js_error(&ctx, "business.initialize", error))
            })
            .await?;
        Ok((dispatch, lifecycle, close, bridge))
    }
    .await;
    let (dispatch, lifecycle, close, bridge) = match initialized {
        Ok(value) => value,
        Err(error) => {
            let _ = ready.send(Err(error));
            runtime.set_host_promise_rejection_tracker(None).await;
            return Ok(());
        }
    };
    let _ = ready.send(Ok(()));

    let receive = async {
        while let Some(Command { request, response }) = commands.recv().await {
            context
                .with(|ctx| {
                    let promise = dispatch
                        .clone()
                        .restore(&ctx)
                        .and_then(|dispatch| dispatch.call::<_, Promise>((request,)))
                        .and_then(observe);
                    match promise {
                        Ok(promise) => {
                            let promise_ctx = ctx.clone();
                            ctx.spawn(async move {
                                let result =
                                    promise.into_future::<String>().await.map_err(|error| {
                                        js_error(&promise_ctx, "business.command", error)
                                    });
                                let _ = response.send(result);
                            });
                        }
                        Err(error) => {
                            let _ = response.send(Err(js_error(&ctx, "business.dispatch", error)));
                        }
                    }
                })
                .await;
        }
    };
    let receive_lifecycle = async {
        while let Some(phase) = transitions.recv().await {
            let Some(lifecycle) = &lifecycle else {
                continue;
            };
            context
                .with(|ctx| {
                    let promise = lifecycle
                        .clone()
                        .restore(&ctx)
                        .and_then(|lifecycle| lifecycle.call::<_, Promise>((phase.as_str(),)))
                        .and_then(observe);
                    match promise {
                        Ok(promise) => {
                            let on_error = on_error.clone();
                            let promise_ctx = ctx.clone();
                            ctx.spawn(async move {
                                if let Err(error) = promise.into_future::<()>().await {
                                    on_error(js_error(&promise_ctx, "business.lifecycle", error));
                                }
                            });
                        }
                        Err(error) => on_error(js_error(&ctx, "business.lifecycle", error)),
                    }
                })
                .await;
        }
        std::future::pending::<()>().await;
    };
    tokio::select! {
        biased;
        _ = receive_lifecycle => {},
        _ = receive => {},
        _ = runtime.drive() => return Err(HostError::new("quickjs.drive", "QuickJS stopped while accepting commands")),
    }
    drop(dispatch);
    drop(lifecycle);
    let closing = context.async_with(async |ctx| {
        let result = async {
            let promise: Promise = close.clone().restore(&ctx)?.call(())?;
            let promise = observe(promise)?;
            promise.into_future::<()>().await
        }
        .await;
        result.map_err(|error| js_error(&ctx, "business.close", error))
    });
    let result = tokio::time::timeout(CLOSE_GRACE, closing).await.unwrap_or_else(|_| {
        let mut error = HostError::new("business.close", format!(
            "Runtime teardown did not finish in {} ms. Pending shutdown and durable side effects are unconfirmed.",
            CLOSE_GRACE.as_millis(),
        ));
        error.code = Some("ERR_HOST_CLOSE_DEADLINE".into());
        Err(error)
    });
    bridge.close();
    drop(close);
    runtime.set_host_promise_rejection_tracker(None).await;
    drop(context);
    runtime.run_gc().await;
    result
}

fn install_console<'js>(ctx: &Ctx<'js>, report: Rc<dyn Fn(HostError)>) -> rquickjs::Result<()> {
    let console = Object::new(ctx.clone())?;
    for level in ["debug", "log", "info", "warn", "error"] {
        let report = report.clone();
        console.set(
            level,
            Function::new(ctx.clone(), move |Rest(values): Rest<Coerced<String>>| {
                let reason = values
                    .into_iter()
                    .map(|value| value.0)
                    .collect::<Vec<_>>()
                    .join(" ");
                if level == "error" || level == "warn" {
                    report(HostError::new(format!("business.console.{level}"), reason));
                } else {
                    eprintln!("business.console.{level}: {reason}");
                }
            })?,
        )?;
    }
    ctx.globals().set("console", console)
}

fn preferences_writer<'js>(ctx: &Ctx<'js>, path: PathBuf) -> rquickjs::Result<Function<'js>> {
    Function::new(ctx.clone(), move |ctx: Ctx<'js>, json: String| {
        let temporary = path.with_extension("json.tmp");
        let mut file = std::fs::File::create(&temporary)
            .map_err(|error| crate::fetch::throw(&ctx, HostError::io("preferences.open", error)))?;
        file.write_all(json.as_bytes())
            .map_err(|error| crate::fetch::throw(&ctx, HostError::io("preferences.write", error)))?;
        file.sync_all()
            .map_err(|error| crate::fetch::throw(&ctx, HostError::io("preferences.sync", error)))?;
        std::fs::rename(temporary, &path)
            .map_err(|error| crate::fetch::throw(&ctx, HostError::io("preferences.commit", error)))
    })
}

fn observe(promise: Promise<'_>) -> rquickjs::Result<Promise<'_>> {
    let handler = Function::new(promise.ctx().clone(), |_: Value<'_>| ())?;
    promise
        .catch()?
        .call::<_, ()>((This(promise.clone()), handler))?;
    Ok(promise)
}

async fn report_unhandled_rejections(runtime: &AsyncRuntime, on_error: Rc<dyn Fn(HostError)>) {
    let pending = Rc::new(RefCell::new(
        Vec::<(Persistent<Value<'static>>, HostError)>::new(),
    ));
    runtime
        .set_host_promise_rejection_tracker(Some(Box::new(move |ctx, promise, reason, handled| {
            if handled {
                pending
                    .borrow_mut()
                    .retain(|(key, _)| key.clone().restore(&ctx).ok().as_ref() != Some(&promise));
                return;
            }
            let error = exception_value(&ctx, "quickjs.unhandled_rejection", reason);
            let mut rejections = pending.borrow_mut();
            let schedule = rejections.is_empty();
            rejections.push((Persistent::save(&ctx, promise), error));
            if schedule {
                let pending = pending.clone();
                let on_error = on_error.clone();
                ctx.spawn(async move {
                    tokio::task::yield_now().await;
                    for (_, error) in pending.take() {
                        on_error(error);
                    }
                });
            }
        })))
        .await;
}

fn bridge_object<'js>(ctx: &Ctx<'js>, bridge: Rc<Bridge>) -> rquickjs::Result<Object<'js>> {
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

fn vault_object<'js>(ctx: &Ctx<'js>, vault: Rc<dyn crate::Vault>) -> rquickjs::Result<Object<'js>> {
    let object = Object::new(ctx.clone())?;
    let reader = vault.clone();
    object.set(
        "get",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, key: String| {
            reader
                .get(&key)
                .map_err(|error| Exception::throw_message(&ctx, &error))
        })?,
    )?;
    let writer = vault.clone();
    object.set(
        "set",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, key: String, value: String| {
                writer
                    .set(&key, &value)
                    .map_err(|error| Exception::throw_message(&ctx, &error))
            },
        )?,
    )?;
    object.set(
        "remove",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>, key: String| {
            vault
                .remove(&key)
                .map_err(|error| Exception::throw_message(&ctx, &error))
        })?,
    )?;
    Ok(object)
}

pub fn js_error(ctx: &Ctx<'_>, stage: &'static str, error: Error) -> HostError {
    if !matches!(error, Error::Exception) {
        return HostError::new(stage, error);
    }
    let value = ctx.catch();
    exception_value(ctx, stage, value)
}

fn exception_value<'js>(ctx: &Ctx<'js>, stage: &'static str, value: Value<'js>) -> HostError {
    let error = error_detail(ctx, stage, value, &mut HashSet::new());
    if error.stage == stage {
        error
    } else {
        let mut outer = HostError::new(stage, &error.reason);
        outer.code.clone_from(&error.code);
        outer.cause = Some(Box::new(error));
        outer
    }
}

fn error_detail<'js>(
    ctx: &Ctx<'js>,
    fallback_stage: &str,
    value: Value<'js>,
    seen: &mut HashSet<Value<'js>>,
) -> HostError {
    use rquickjs::FromJs;
    if let Some(object) = value.as_object() {
        let text = |field| {
            object
                .get::<_, Option<Coerced<String>>>(field)
                .ok()
                .flatten()
                .map(|v| v.0)
        };
        let stage = text("stage");
        // 带 stage 的错误已经能定位到失败阶段，reason 只保留可展示的文本；
        // 未标注 stage 的错误才拼上 stack，否则无法判断是从哪段 JS 抛出的。
        let located = stage.is_some();
        let stage = stage.unwrap_or_else(|| fallback_stage.to_owned());
        let code = text("code");
        if let Some(mut reason) = text("message").or_else(|| text("reason")) {
            if !located {
                if let Some(stack) = text("stack") {
                    reason = format!("{reason}\n{stack}");
                }
            }
            seen.insert(value.clone());
            let cause = object
                .get::<_, Option<Value>>("cause")
                .ok()
                .flatten()
                .filter(|cause| !seen.contains(cause))
                .map(|cause| Box::new(error_detail(ctx, &stage, cause, seen)));
            return HostError {
                stage,
                code,
                reason,
                cause,
            };
        }
    }
    let reason = Coerced::<String>::from_js(ctx, value)
        .map(|value| value.0)
        .unwrap_or_else(|error| error.to_string());
    HostError::new(fallback_stage, reason)
}

#[cfg(test)]
mod error_reason {
    use super::*;

    fn detail(script: &str, stage: &'static str) -> HostError {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        context.with(|ctx| {
            let _ = ctx.eval::<Value, _>(script);
            let caught = ctx.catch();
            error_detail(&ctx, stage, caught, &mut HashSet::new())
        })
    }

    // 带 stage 的错误已经能定位失败阶段，reason 要保持可翻译的原文。
    #[test]
    fn keeps_a_located_reason_free_of_the_stack() {
        let error = detail(
            r#"throw Object.assign(new Error("miot_camera_unsupported"), { stage: "home.command" })"#,
            "business.command",
        );
        assert_eq!(error.stage, "home.command");
        assert_eq!(error.reason, "miot_camera_unsupported");
    }

    // 没有 stage 的错误只能靠 stack 定位，必须保留。
    #[test]
    fn keeps_the_stack_for_an_error_without_stage() {
        let error = detail(r#"throw new Error("boom")"#, "business.command");
        assert_eq!(error.stage, "business.command");
        assert!(error.reason.starts_with("boom\n"), "reason: {}", error.reason);
        assert!(error.reason.contains("at "), "reason: {}", error.reason);
    }
}
