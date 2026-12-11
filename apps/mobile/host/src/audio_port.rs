use crate::{
    HostError,
    audio::{PreparedWake, VoiceAudio, WakePreparation},
    fetch::throw,
};
use rquickjs::{Array, Ctx, Function, Object, TypedArray, prelude::Async};
use std::{cell::RefCell, path::Path, rc::Rc};

pub(super) fn install<'js>(ctx: &Ctx<'js>, data: &Path) -> rquickjs::Result<()> {
    let audio = Rc::new(RefCell::new(VoiceAudio::new(data)));
    let port = Object::new(ctx.clone())?;

    macro_rules! bind {
        ($name:literal, |$device:ident $(, $arg:ident: $type:ty)*| $operation:expr) => {{
            let audio = audio.clone();
            port.set($name, Function::new(ctx.clone(), move |$($arg: $type),*| {
                let mut $device = audio.borrow_mut();
                $operation
            })?)?;
        }};
    }

    macro_rules! command {
        ($name:literal, $stage:literal, |$device:ident $(, $arg:ident: $type:ty)*| $operation:expr) => {{
            let audio = audio.clone();
            port.set($name, Function::new(ctx.clone(), move |ctx: Ctx<'js> $(, $arg: $type)*| {
                let mut $device = audio.borrow_mut();
                $operation.map_err(|reason| throw(&ctx, failure($stage, reason)))
            })?)?;
        }};
    }

    command!("start", "voice.audio.start", |device, capture: bool| device
        .start(capture));
    command!(
        "setCaptureMode",
        "voice.audio.capture_mode",
        |device, mode: String| device.set_capture_mode(mode)
    );
    command!("playReadyCue", "voice.audio.ready_cue", |device| device
        .play_ready_cue());
    bind!("beginWake", |device| device.begin_wake());
    bind!("stop", |device| device.stop());
    bind!("clearPlayback", |device| device.clear_playback());

    let permission = audio.clone();
    port.set(
        "requestPermission",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
            permission
                .borrow()
                .request_permission()
                .map_err(|reason| throw(&ctx, failure("voice.audio.permission", reason)))
        })?,
    )?;

    let mute = audio.clone();
    port.set(
        "setMuted",
        Function::new(ctx.clone(), move |muted: bool| {
            mute.borrow().set_muted(muted)
        })?,
    )?;

    let playback = audio.clone();
    port.set(
        "enqueue",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, pcm: TypedArray<'js, u8>, rate: u32| {
                let bytes = unsafe { pcm.as_bytes() }.ok_or_else(|| {
                    let mut error =
                        HostError::new("voice.audio.enqueue", "PCM buffer was detached");
                    error.code = Some("ERR_INVALID_ARG_VALUE".into());
                    throw(&ctx, error)
                })?;
                playback
                    .borrow_mut()
                    .enqueue(bytes.to_vec(), rate)
                    .map_err(|reason| throw(&ctx, failure("voice.audio.enqueue", reason)))
            },
        )?,
    )?;

    let capture = audio.clone();
    port.set(
        "drainCapture",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
            let result = Array::new(ctx.clone())?;
            for (index, packet) in capture.borrow_mut().drain_capture().into_iter().enumerate() {
                let item = Object::new(ctx.clone())?;
                item.set("pcm", TypedArray::<u8>::new(ctx.clone(), packet.pcm)?)?;
                item.set("timestampMs", packet.timestamp_ms)?;
                item.set("sampleRate", packet.sample_rate)?;
                result.set(index, item)?;
            }
            Ok::<_, rquickjs::Error>(result)
        })?,
    )?;

    let status = audio.clone();
    port.set(
        "status",
        Function::new(ctx.clone(), move |ctx: Ctx<'js>| {
            let encoded = serde_json::to_vec(&status.borrow_mut().status())
                .map_err(|error| throw(&ctx, HostError::new("voice.audio.status.encode", error)))?;
            ctx.json_parse(encoded)
        })?,
    )?;

    port.set(
        "startWake",
        Function::new(
            ctx.clone(),
            Async(
                move |ctx: Ctx<'js>, generation: u32, resume: Option<bool>| {
                    let audio = audio.clone();
                    async move {
                        start_wake(audio, generation, resume.unwrap_or(false))
                            .await
                            .map_err(|error| throw(&ctx, error))
                    }
                },
            ),
        )?,
    )?;

    ctx.globals().set("__lulu_audio", port)
}

async fn start_wake(
    audio: Rc<RefCell<VoiceAudio>>,
    generation: u32,
    resume: bool,
) -> Result<bool, HostError> {
    let directory = match audio
        .borrow_mut()
        .prepare_wake(generation)
        .map_err(|reason| failure("voice.kws.prepare", reason))?
    {
        WakePreparation::Cancelled => return Ok(false),
        WakePreparation::Ready => return Ok(true),
        WakePreparation::Load(directory) => directory,
    };
    let prepared = tokio::task::spawn_blocking(move || PreparedWake::load(&directory))
        .await
        .map_err(|error| HostError::new("voice.kws.worker", error))?
        .map_err(|reason| failure("voice.kws.load", reason))?;
    if !audio.borrow().accepts_wake(generation) {
        tokio::task::spawn_blocking(move || drop(prepared));
        return Ok(false);
    }
    audio
        .borrow_mut()
        .finish_wake(prepared, resume)
        .map_err(|reason| failure("voice.kws.start", reason))
}

fn failure(stage: &'static str, reason: String) -> HostError {
    if let Some((tag, detail)) = reason
        .strip_prefix("[stage=")
        .and_then(|text| text.split_once("] "))
    {
        if let Some((native_stage, code)) = tag.split_once(" code=") {
            let mut error = HostError::new(stage, detail);
            error.code = Some(code.to_owned());
            error.cause = Some(Box::new(HostError {
                stage: native_stage.to_owned(),
                code: Some(code.to_owned()),
                reason: detail.to_owned(),
                cause: None,
            }));
            return error;
        }
    }
    let code = reason.split_once(": ").and_then(|(prefix, _)| {
        let valid = prefix.contains('_')
            && prefix
                .bytes()
                .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_');
        valid.then(|| prefix.to_owned())
    });
    HostError {
        stage: stage.into(),
        code,
        reason,
        cause: None,
    }
}
