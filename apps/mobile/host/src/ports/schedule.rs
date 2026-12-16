use crate::{HostError, fetch::throw, schedule_native::ScheduleHost};
use rquickjs::{Ctx, Function, Object, Value, prelude::Async};
use serde::Deserialize;
use serde_json::Value as Json;
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Command {
    PermissionStatus,
    ExactAlarmStatus,
    OpenExactAlarmSettings,
    SyncUpcomingAlarms { alarms: Json },
    CancelAlarm { rule_id: String },
    SyncQuietHours { snapshot: Json },
    PostNotification { payload: Json },
    SetAndroidKeepAlive { active: bool, has_running_check: bool, next_trigger_at_ms: Option<f64> },
    BeginIosBackgroundGrace { label: String },
    EndIosBackgroundGrace { handle: String },
    DrainEvents,
    SetForeground { active: bool },
}

pub(super) fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<Object<'js>> {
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
    port.set("request", Function::new(ctx.clone(), Async(move |ctx: Ctx<'js>, request: Value<'js>| {
        let service = service.clone();
        let writes = writes.clone();
        async move {
            let command = super::value::decode::<Command>(&ctx, "schedule_native.command.decode", request)?;
            let ordered = matches!(command, Command::SyncUpcomingAlarms { .. } | Command::CancelAlarm { .. }
                | Command::SyncQuietHours { .. } | Command::PostNotification { .. } | Command::SetAndroidKeepAlive { .. });
            let guard = if ordered { Some(writes.lock_owned().await) } else { None };
            let result = tokio::task::spawn_blocking(move || {
                let _guard = guard;
                execute(&service, command)
            }).await.map_err(|error| throw(&ctx, HostError::new("schedule_native.command.worker", error)))?;
            let value = result.map_err(|error| throw(&ctx, error))?;
            super::value::json_to_js(&ctx, &value)
        }
    }))?)?;
    Ok(port)
}

fn execute(host: &ScheduleHost, command: Command) -> Result<Json, HostError> {
    match command {
        Command::PermissionStatus => encode(serde_json::json!(host.permission_status())),
        Command::ExactAlarmStatus => encode(host.exact_alarm_status()),
        Command::OpenExactAlarmSettings => {
            encode(host.open_exact_alarm_settings().map_err(failure)?)
        }
        Command::SyncUpcomingAlarms { alarms } => encode(
            host.sync_upcoming_alarms(json_text("schedule_native.alarms.encode", &alarms)?)
                .map_err(failure)?,
        ),
        Command::CancelAlarm { rule_id } => encode(host.cancel_alarm(rule_id).map_err(failure)?),
        Command::SyncQuietHours { snapshot } => {
            host.sync_quiet_hours(json_text("schedule_native.quietHours.encode", &snapshot)?)
                .map_err(failure)?;
            Ok(Json::Null)
        }
        Command::PostNotification { payload } => encode(
            host.post_notification(json_text("schedule_native.notification.encode", &payload)?)
                .map_err(failure)?,
        ),
        Command::SetAndroidKeepAlive { active, has_running_check, next_trigger_at_ms } => encode(
            host.set_android_keep_alive(active, has_running_check, next_trigger_at_ms).map_err(failure)?,
        ),
        Command::BeginIosBackgroundGrace { label } => {
            encode(host.begin_ios_background_grace(label).map_err(failure)?)
        }
        Command::EndIosBackgroundGrace { handle } => {
            host.end_ios_background_grace(handle);
            Ok(Json::Null)
        }
        Command::DrainEvents => encode(host.drain_events().map_err(failure)?),
        Command::SetForeground { active } => {
            host.set_foreground(active).map_err(failure)?;
            Ok(Json::Null)
        }
    }
}

fn encode(value: impl serde::Serialize) -> Result<Json, HostError> {
    serde_json::to_value(value)
        .map_err(|error| HostError::new("schedule_native.response.encode", error))
}

fn json_text(stage: &'static str, value: &Json) -> Result<String, HostError> {
    serde_json::to_string(value).map_err(|error| HostError::new(stage, error))
}

fn failure(reason: String) -> HostError {
    HostError::tagged("schedule_native.command", reason)
}
