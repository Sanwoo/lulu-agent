use crate::{HostError, engine::js_error};
use rquickjs::{Ctx, Function};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    time::Duration,
};
use tokio::sync::oneshot;

#[derive(Default)]
struct Timers {
    next_id: Cell<u32>,
    pending: RefCell<HashMap<u32, oneshot::Sender<()>>>,
}

pub fn install(ctx: &Ctx<'_>, on_error: Rc<dyn Fn(HostError)>) -> rquickjs::Result<()> {
    let timers = Rc::new(Timers::default());
    let schedule = timers.clone();
    ctx.globals().set(
        "__lulu_scheduleTimer",
        Function::new(
            ctx.clone(),
            move |callback: Function<'_>, delay: u32, repeat: bool| {
                let id = schedule.next_id.get().wrapping_add(1);
                schedule.next_id.set(id);
                let (cancel, mut cancelled) = oneshot::channel();
                schedule.pending.borrow_mut().insert(id, cancel);
                let timers = schedule.clone();
                let on_error = on_error.clone();
                let ctx = callback.ctx().clone();
                let timer_ctx = ctx.clone();
                ctx.spawn(async move {
                    loop {
                        tokio::select! {
                            biased;
                            _ = &mut cancelled => break,
                            _ = tokio::time::sleep(Duration::from_millis(u64::from(delay))) => {},
                        }
                        if !repeat {
                            timers.pending.borrow_mut().remove(&id);
                        }
                        if let Err(error) = callback.call::<_, ()>(()) {
                            on_error(js_error(&timer_ctx, "quickjs.timer", error));
                        }
                        if !repeat {
                            break;
                        }
                    }
                });
                id
            },
        )?,
    )?;
    ctx.globals().set(
        "__lulu_clearTimer",
        Function::new(ctx.clone(), move |id: u32| {
            timers.pending.borrow_mut().remove(&id);
        })?,
    )?;
    ctx.eval::<(), _>(r#"
        (() => {
            const schedule = globalThis.__lulu_scheduleTimer;
            const clear = globalThis.__lulu_clearTimer;
            function timer(repeat) {
                return (callback, delay = 0, ...args) => {
                    if (typeof callback !== 'function') throw new TypeError('Timer callback must be a function');
                    delay = Math.trunc(Number(delay));
                    const milliseconds = delay > 0 && delay <= 2147483647 ? delay : 1;
                    return schedule(() => callback(...args), milliseconds, repeat);
                };
            }
            globalThis.setTimeout = timer(false);
            globalThis.setInterval = timer(true);
            globalThis.clearTimeout = globalThis.clearInterval = (id) => clear(Number(id) >>> 0);
            AbortSignal.timeout = (delay) => {
                delay = Number(delay);
                if (!Number.isFinite(delay) || delay < 0 || delay > Number.MAX_SAFE_INTEGER) {
                    throw new RangeError('Invalid AbortSignal timeout');
                }
                const controller = new AbortController();
                schedule(() => {
                    const error = new Error('The operation timed out');
                    error.name = 'TimeoutError';
                    controller.abort(error);
                }, Math.min(Math.trunc(delay), 2147483647), false);
                return controller.signal;
            };
            delete globalThis.__lulu_scheduleTimer;
            delete globalThis.__lulu_clearTimer;
        })();
    "#)
}
