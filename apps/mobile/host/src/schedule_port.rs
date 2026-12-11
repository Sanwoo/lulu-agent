use crate::{HostError, fetch::throw, schedule_native::ScheduleHost};
use rquickjs::{Ctx, Function, Object, prelude::Async};
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    PermissionStatus,
    ExactAlarmStatus,
    OpenExactAlarmSettings,
    SyncUpcomingAlarms { alarms: String },
    CancelAlarm { rule_id: String },
    SyncQuietHours { snapshot: String },
    PostNotification { payload: String },
    SetAndroidKeepAlive { active: bool, has_running_check: bool, next_trigger_at_ms: Option<f64> },
    BeginIosBackgroundGrace { label: String },
    EndIosBackgroundGrace { handle: String },
    DrainEvents,
    SetForeground { active: bool },
}

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let service = Arc::new(ScheduleHost::new(std::env::consts::OS));
    let writes = Arc::new(Mutex::new(()));
    let port = Object::new(ctx.clone())?;
    let permission = service.clone();
    port.set("requestPermission", Function::new(ctx.clone(), Async(move |ctx: Ctx<'js>| {
        let ask = permission.permission_request();
        async move {
            let result = tokio::task::spawn_blocking(ask).await.map_err(|error| {
                throw(&ctx, HostError::new("schedule_native.requestPermission.worker", error))
            })?;
            result.map_err(|reason| throw(&ctx, failure(reason)))
        }
    }))?)?;
    port.set("request", Function::new(ctx.clone(), Async(move |ctx: Ctx<'js>, request: String| {
        let service = service.clone();
        let writes = writes.clone();
        async move {
            let command = serde_json::from_str(&request)
                .map_err(|error| throw(&ctx, HostError::new("schedule_native.command.decode", error)))?;
            let ordered = matches!(command, Command::SyncUpcomingAlarms { .. } | Command::CancelAlarm { .. }
                | Command::SyncQuietHours { .. } | Command::PostNotification { .. } | Command::SetAndroidKeepAlive { .. });
            let guard = if ordered { Some(writes.lock_owned().await) } else { None };
            let result = tokio::task::spawn_blocking(move || {
                let _guard = guard;
                execute(&service, command)
            }).await.map_err(|error| throw(&ctx, HostError::new("schedule_native.command.worker", error)))?;
            result.map_err(|error| throw(&ctx, error))
        }
    }))?)?;
    ctx.globals().set("__lulu_schedule", port)
}

fn execute(host: &ScheduleHost, command: Command) -> Result<String, HostError> {
    let result = match command {
        Command::PermissionStatus => serde_json::to_string(&host.permission_status()),
        Command::ExactAlarmStatus => serde_json::to_string(&host.exact_alarm_status()),
        Command::OpenExactAlarmSettings => serde_json::to_string(&host.open_exact_alarm_settings().map_err(failure)?),
        Command::SyncUpcomingAlarms { alarms } => serde_json::to_string(&host.sync_upcoming_alarms(alarms).map_err(failure)?),
        Command::CancelAlarm { rule_id } => serde_json::to_string(&host.cancel_alarm(rule_id).map_err(failure)?),
        Command::SyncQuietHours { snapshot } => {
            host.sync_quiet_hours(snapshot).map_err(failure)?;
            return Ok("null".into());
        }
        Command::PostNotification { payload } => serde_json::to_string(&host.post_notification(payload).map_err(failure)?),
        Command::SetAndroidKeepAlive { active, has_running_check, next_trigger_at_ms } => {
            serde_json::to_string(&host.set_android_keep_alive(active, has_running_check, next_trigger_at_ms).map_err(failure)?)
        }
        Command::BeginIosBackgroundGrace { label } => serde_json::to_string(&host.begin_ios_background_grace(label).map_err(failure)?),
        Command::EndIosBackgroundGrace { handle } => {
            host.end_ios_background_grace(handle);
            return Ok("null".into());
        }
        Command::DrainEvents => serde_json::to_string(&host.drain_events().map_err(failure)?),
        Command::SetForeground { active } => {
            host.set_foreground(active).map_err(failure)?;
            return Ok("null".into());
        }
    };
    result.map_err(|error| HostError::new("schedule_native.response.encode", error))
}

fn failure(reason: String) -> HostError {
    HostError::tagged("schedule_native.command", reason)
}
