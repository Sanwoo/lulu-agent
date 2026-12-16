use crate::HostError;
use rquickjs::{Array, Ctx, Object, String as JsString, Value};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value as Json;

pub(super) fn json_to_js<'js>(ctx: &Ctx<'js>, value: &Json) -> rquickjs::Result<Value<'js>> {
    Ok(match value {
        Json::Null => Value::new_null(ctx.clone()),
        Json::Bool(value) => Value::new_bool(ctx.clone(), *value),
        Json::Number(number) => match number.as_i64() {
            Some(value) if i32::try_from(value).is_ok() => Value::new_int(ctx.clone(), value as i32),
            _ => Value::new_number(ctx.clone(), number.as_f64().unwrap_or(f64::NAN)),
        },
        Json::String(value) => text(ctx, value)?,
        Json::Array(items) => {
            let array = Array::new(ctx.clone())?;
            for (index, item) in items.iter().enumerate() {
                array.set(index, json_to_js(ctx, item)?)?;
            }
            array.into_value()
        }
        Json::Object(entries) => {
            let object = Object::new(ctx.clone())?;
            for (key, item) in entries {
                object.set(key.as_str(), json_to_js(ctx, item)?)?;
            }
            object.into_value()
        }
    })
}

pub(super) fn text<'js>(ctx: &Ctx<'js>, value: &str) -> rquickjs::Result<Value<'js>> {
    Ok(JsString::from_str(ctx.clone(), value)?.into_value())
}

pub(super) fn encode<'js>(
    ctx: &Ctx<'js>,
    stage: &'static str,
    result: Result<impl Serialize, String>,
) -> rquickjs::Result<Value<'js>> {
    encode_with(ctx, stage, result, HostError::tagged)
}

pub(super) fn encode_with<'js>(
    ctx: &Ctx<'js>,
    stage: &'static str,
    result: Result<impl Serialize, String>,
    failure: impl FnOnce(&'static str, String) -> HostError,
) -> rquickjs::Result<Value<'js>> {
    let value = result.map_err(|reason| crate::fetch::throw(ctx, failure(stage, reason)))?;
    let json = serde_json::to_value(value)
        .map_err(|error| crate::fetch::throw(ctx, HostError::new("ports.response.encode", error)))?;
    json_to_js(ctx, &json)
}

pub(super) fn decode<'js, T: DeserializeOwned>(
    ctx: &Ctx<'js>,
    stage: &'static str,
    value: Value<'js>,
) -> rquickjs::Result<T> {
    let raw = ctx.json_stringify(value)?.ok_or_else(|| {
        let error = HostError {
            stage: stage.into(),
            code: Some("ERR_INVALID_ARGUMENT".into()),
            reason: "Port command must be a JSON value".into(),
            cause: None,
        };
        crate::fetch::throw(ctx, error)
    })?;
    let raw = raw
        .to_string()
        .map_err(|error| crate::fetch::throw(ctx, HostError::new(stage, error)))?;
    serde_json::from_str(&raw).map_err(|error| crate::fetch::throw(ctx, HostError::new(stage, error)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::json;

    #[derive(Debug, PartialEq, Deserialize)]
    struct Command {
        r#type: String,
        count: u32,
    }

    fn with_context(run: impl for<'js> FnOnce(Ctx<'js>)) {
        let runtime = rquickjs::Runtime::new().unwrap();
        let context = rquickjs::Context::full(&runtime).unwrap();
        context.with(run);
    }

    #[test]
    fn converts_nested_json_to_js_values() {
        with_context(|ctx| {
            let source = json!({
                "ok": true,
                "count": 3,
                "ratio": 1.5,
                "none": null,
                "items": ["文本", 7],
                "nested": { "flag": false }
            });
            let value = json_to_js(&ctx, &source).unwrap();
            let text = ctx.json_stringify(value).unwrap().unwrap().to_string().unwrap();
            let roundtrip: Json = serde_json::from_str(&text).unwrap();
            assert_eq!(roundtrip, source);
        });
    }

    #[test]
    fn encode_maps_success_and_error_payloads() {
        with_context(|ctx| {
            let value = encode(&ctx, "ports.test", Ok::<_, String>(json!({ "value": 4 }))).unwrap();
            assert_eq!(
                ctx.json_stringify(value).unwrap().unwrap().to_string().unwrap(),
                r#"{"value":4}"#
            );
            let failing: Result<Json, String> =
                Err("[stage=ports.native code=ERR_TEST] failed".into());
            let error = encode(&ctx, "ports.test", failing).unwrap_err();
            assert!(matches!(error, rquickjs::Error::Exception));
            let caught = ctx.catch();
            let object = caught.as_object().unwrap();
            assert_eq!(object.get::<_, String>("stage").unwrap(), "ports.native");
            assert_eq!(object.get::<_, String>("code").unwrap(), "ERR_TEST");
            assert_eq!(
                object.get::<_, String>("message").unwrap(),
                "[stage=ports.native code=ERR_TEST] failed"
            );
            let mapped: Result<Json, String> = Err("camera_region_unsupported".into());
            let error = encode_with(&ctx, "camera.account.login", mapped, |stage, reason| {
                let mut error = HostError::tagged(stage, reason);
                error.code = Some("camera_region_unsupported".into());
                error
            })
            .unwrap_err();
            assert!(matches!(error, rquickjs::Error::Exception));
            let caught = ctx.catch();
            let object = caught.as_object().unwrap();
            assert_eq!(
                object.get::<_, String>("code").unwrap(),
                "camera_region_unsupported"
            );
            assert_eq!(
                object.get::<_, String>("stage").unwrap(),
                "camera.account.login"
            );
        });
    }

    #[test]
    fn decodes_js_objects_into_command_types() {
        with_context(|ctx| {
            let value: Value = ctx.eval(r#"({ type: "open", count: 2 })"#).unwrap();
            let command: Command = decode(&ctx, "ports.test.decode", value).unwrap();
            assert_eq!(command, Command { r#type: "open".into(), count: 2 });
        });
    }
}
