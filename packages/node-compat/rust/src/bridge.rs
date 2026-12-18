use crate::{codemode_bridge, fs_bridge, sandbox, segment_bridge, shell_bridge, sqlite_bridge};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, VecDeque},
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

pub type Task = Pin<Box<dyn Future<Output = String>>>;
struct ShellJob {
    cancelled: Arc<AtomicBool>,
    started: bool,
    chunks: VecDeque<Value>,
    sequence: u64,
    last_drained_seq: u64,
    queued_bytes: usize,
}
struct ShellLease {
    jobs: Arc<Mutex<HashMap<String, ShellJob>>>,
    id: String,
}
impl Drop for ShellLease {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            if let Some(job) = jobs.remove(&self.id) {
                job.cancelled.store(true, Ordering::Relaxed);
            }
        }
    }
}
struct ShellConsumer {
    _lease: Arc<ShellLease>,
    cancelled: Arc<AtomicBool>,
}
impl Drop for ShellConsumer {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}
fn drain_chunks(job: &mut ShellJob, after: u64) -> Value {
    let after = after.max(job.last_drained_seq);
    let chunks: Vec<Value> = job
        .chunks
        .drain(..)
        .filter(|chunk| chunk["sequence"].as_u64().unwrap_or(0) > after)
        .collect();
    job.last_drained_seq = job.sequence;
    job.queued_bytes = 0;
    json!(chunks)
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeError {
    pub stage: String,
    pub code: String,
    pub reason: String,
}
impl BridgeError {
    fn new(stage: impl Into<String>, code: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            stage: stage.into(),
            code: code.into(),
            reason: reason.into(),
        }
    }
}
const STAGE_CODES: &[(&str, &str)] = &[
    ("fs.", "EIO"),
    ("sqlite.", "ERR_SQLITE"),
    ("shell", "ERR_SHELL"),
    ("codemode", "ERR_CODEMODE"),
    ("segment", "ERR_SEGMENT"),
    ("bridge.request", "ERR_INVALID_REQUEST"),
    ("bridge.begin", "ERR_INVALID_REQUEST"),
    ("bridge.wait", "ERR_INVALID_STATE"),
    ("crc32", "ERR_INVALID_ARGUMENT"),
    ("uuid", "ERR_INTERNAL"),
];
const BARE_CODES: &[&str] = &[
    "ENOENT", "EACCES", "EEXIST", "EINVAL", "EIO", "ENOTDIR", "EMFILE", "EBADF", "ENOBUFS",
    "ABORT_ERR", "ETIMEDOUT", "TIMEOUT",
];
fn code_prefix(raw: &str) -> Option<(&str, &str)> {
    let (code, reason) = raw.split_once(": ")?;
    let valid = code.len() >= 3
        && code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_');
    (valid && (code.contains('_') || code.starts_with('E') || code == "TIMEOUT"))
        .then_some((code, reason))
}
pub(crate) fn classify(stage: &str, raw: impl Into<String>) -> BridgeError {
    let raw = raw.into();
    if let Some((code, reason)) = code_prefix(&raw) {
        return BridgeError::new(stage, code, reason);
    }
    if let Some(code) = BARE_CODES.iter().copied().find(|code| *code == raw.as_str()) {
        return BridgeError::new(stage, code, raw);
    }
    let code = STAGE_CODES
        .iter()
        .find(|(prefix, _)| stage.starts_with(prefix))
        .map(|(_, code)| *code)
        .unwrap_or("ERR_NATIVE");
    BridgeError::new(stage, code, raw)
}
pub(crate) fn response(result: Result<Value, BridgeError>) -> String {
    match result {
        Ok(value) => json!({"value":value}),
        Err(error) => {
            json!({"error":{"stage":error.stage,"code":error.code,"reason":error.reason}})
        }
    }
    .to_string()
}

/// Runtime-independent native host shared by the Ctx installer and Lulu classes.
pub struct Bridge {
    fs: Arc<sandbox::Sandbox>,
    db_root: PathBuf,
    db_sandbox: sandbox::Sandbox,
    files: RefCell<fs_bridge::Handles>,
    databases: RefCell<sqlite_bridge::Databases>,
    jobs: Arc<Mutex<HashMap<String, ShellJob>>>,
    codemode: Arc<codemode_bridge::Manager>,
    tasks: RefCell<HashMap<String, Task>>,
    closed: Cell<bool>,
    shell_runner: Option<Arc<dyn crate::shell_runner::ShellRunner>>,
    #[cfg(test)]
    shell_gate: RefCell<Option<Arc<std::sync::Barrier>>>,
}
impl Bridge {
    /// The trusted native app chooses a root inside its own sandbox.
    pub fn new(data_root: &Path) -> Result<Self, String> {
        Self::with_shell_runner(data_root, None)
    }
    pub fn with_shell_runner(
        data_root: &Path,
        shell_runner: Option<Arc<dyn crate::shell_runner::ShellRunner>>,
    ) -> Result<Self, String> {
        let fs =
            Arc::new(sandbox::Sandbox::new(&data_root.join("files")).map_err(|e| e.to_string())?);
        let db_root = data_root.join("sqlite");
        let db_sandbox = sandbox::Sandbox::new(&db_root).map_err(|e| e.to_string())?;
        let files = fs_bridge::Handles::new(
            std::fs::canonicalize(data_root.join("files")).map_err(|e| e.to_string())?,
        );
        Ok(Self {
            fs,
            db_root,
            db_sandbox,
            files: RefCell::new(files),
            databases: RefCell::new(sqlite_bridge::Databases::new()),
            jobs: Arc::new(Mutex::new(HashMap::new())),
            codemode: Arc::default(),
            tasks: RefCell::new(HashMap::new()),
            closed: Cell::new(false),
            shell_runner,
            #[cfg(test)]
            shell_gate: RefCell::new(None),
        })
    }
    /// Synchronous JSON request/response protocol used by node:* shims.
    pub fn request(&self, request: &str) -> String {
        response(self.call(request))
    }
    fn call(&self, request: &str) -> Result<Value, BridgeError> {
        if self.closed.get() {
            return Err(BridgeError::new(
                "bridge.request",
                "ERR_CLOSED",
                "native compatibility host",
            ));
        }
        let mut v: Value = serde_json::from_str(request)
            .map_err(|error| classify("bridge.request", error.to_string()))?;
        let op = v["op"]
            .as_str()
            .ok_or_else(|| BridgeError::new("bridge.request", "ERR_INVALID_REQUEST", "missing operation"))?
            .to_owned();
        if let Some(op) = op.strip_prefix("fs.") {
            let stage = format!("fs.{op}");
            return self
                .files
                .borrow_mut()
                .call(&self.fs, op, &v)
                .map_err(|error| classify(&stage, error));
        }
        if let Some(op) = op.strip_prefix("sqlite.") {
            v["root"] = json!(self.db_root);
            let stage = format!("sqlite.{op}");
            return self
                .databases
                .borrow_mut()
                .call(&self.db_sandbox, op, &v)
                .map_err(|error| classify(&stage, error));
        }
        match op.as_str() {
            "segment" => segment_bridge::segment(&v).map_err(|error| classify("segment", error)),
            "codemode.create" => self
                .codemode
                .create()
                .map_err(|error| classify("codemode.create", error)),
            "codemode.cancel" => {
                let id = v["id"]
                    .as_str()
                    .ok_or_else(|| classify("codemode.cancel", "missing codemode id"))?;
                self.codemode
                    .cancel(id)
                    .map_err(|error| classify("codemode.cancel", error))
            }
            "shell.create" => {
                let mut jobs = self
                    .jobs
                    .lock()
                    .map_err(|error| classify("shell.create", error.to_string()))?;
                if jobs.len() >= 16 {
                    return Err(classify("shell.create", "ENOBUFS: too many shell jobs"));
                }
                let id = uuid::Uuid::new_v4().to_string();
                jobs.insert(
                    id.clone(),
                    ShellJob {
                        cancelled: Arc::new(AtomicBool::new(false)),
                        started: false,
                        chunks: VecDeque::new(),
                        sequence: 0,
                        last_drained_seq: 0,
                        queued_bytes: 0,
                    },
                );
                Ok(json!(id))
            }
            "shell.drain" => {
                let mut jobs = self
                    .jobs
                    .lock()
                    .map_err(|error| classify("shell.drain", error.to_string()))?;
                let id = v["id"]
                    .as_str()
                    .ok_or_else(|| classify("shell.drain", "missing shell id"))?;
                let job = jobs
                    .get_mut(id)
                    .ok_or_else(|| classify("shell.drain", "unknown shell job"))?;
                Ok(drain_chunks(job, v["afterSequence"].as_u64().unwrap_or(0)))
            }
            "shell.cancel" => {
                let id = v["id"]
                    .as_str()
                    .ok_or_else(|| classify("shell.cancel", "missing shell id"))?;
                if let Some(job) = self
                    .jobs
                    .lock()
                    .map_err(|error| classify("shell.cancel", error.to_string()))?
                    .get(id)
                {
                    job.cancelled.store(true, Ordering::Relaxed);
                }
                Ok(Value::Null)
            }
            "shell" => shell_bridge::execute(&self.fs, &v).map_err(|error| classify("shell", error)),
            "crc32" => {
                let data: Vec<u8> = serde_json::from_value(v["data"].clone())
                    .map_err(|error| classify("crc32", error.to_string()))?;
                let mut hash =
                    crc32fast::Hasher::new_with_initial(v["seed"].as_u64().unwrap_or(0) as u32);
                hash.update(&data);
                Ok(json!(hash.finalize()))
            }
            "uuid" => Ok(json!(uuid::Uuid::new_v4().to_string())),
            _ => Err(BridgeError::new("bridge.dispatch", "ERR_NOT_SUPPORTED", op)),
        }
    }
    /// Admit before an Lulu async call retains its input. Tickets are single-use.
    pub fn begin(&self, kind: &str, request: String) -> Result<String, BridgeError> {
        if self.closed.get() {
            return Err(BridgeError::new(
                "bridge.begin",
                "ERR_CLOSED",
                "native compatibility host",
            ));
        }
        if self.tasks.borrow().len() >= 32 {
            return Err(classify("bridge.begin", "ENOBUFS: native task tickets"));
        }
        let task: Task = match kind {
            "codemode" => {
                let input = self
                    .codemode
                    .admit(request)
                    .map_err(|error| classify("codemode.begin", error))?;
                let manager = self.codemode.clone();
                Box::pin(async move {
                    response(
                        manager
                            .step(input)
                            .await
                            .map_err(|error| classify("codemode", error)),
                    )
                })
            }
            "shell" => {
                if request.len() > 128 * 1024 {
                    return Err(classify("shell.begin", "ENOBUFS: shell input frame"));
                }
                let v: Value = serde_json::from_str(&request)
                    .map_err(|error| classify("shell.begin", error.to_string()))?;
                let id = v["id"]
                    .as_str()
                    .ok_or_else(|| classify("shell.begin", "missing shell id"))?
                    .to_owned();
                let token = {
                    let mut jobs = self
                        .jobs
                        .lock()
                        .map_err(|error| classify("shell.begin", error.to_string()))?;
                    let job = jobs
                        .get_mut(&id)
                        .ok_or_else(|| classify("shell.begin", "unknown shell job"))?;
                    if job.started {
                        return Err(classify("shell.begin", "shell job already started"));
                    }
                    job.started = true;
                    job.cancelled.clone()
                };
                let fs = self.fs.clone();
                let runner = self.shell_runner.clone().filter(|_| v["builtin"] != true);
                let jobs = self.jobs.clone();
                let output_id = id.clone();
                let output: crate::shell_runner::ShellOutput = Arc::new(move |stream, text| {
                    if text.is_empty() {
                        return;
                    }
                    if let Ok(mut jobs) = jobs.lock() {
                        if let Some(job) = jobs.get_mut(&output_id) {
                            job.sequence += 1;
                            job.queued_bytes += text.len();
                            job.chunks.push_back(
                                json!({"sequence":job.sequence,"stream":stream.name(),"text":text}),
                            );
                            while job.queued_bytes > 1024 * 1024 {
                                if let Some(chunk) = job.chunks.pop_front() {
                                    job.queued_bytes -= chunk["text"].as_str().unwrap_or("").len();
                                }
                            }
                        }
                    }
                });
                let lease = Arc::new(ShellLease {
                    jobs: self.jobs.clone(),
                    id: id.clone(),
                });
                let worker_lease = lease.clone();
                let consumer = ShellConsumer {
                    _lease: lease,
                    cancelled: token.clone(),
                };
                #[cfg(test)]
                let gate = self.shell_gate.borrow().clone();
                let cleanup_id = id.clone();
                let (send, receive) = tokio::sync::oneshot::channel();
                if let Err(error) = std::thread::Builder::new()
                    .name("lulu-shell".into())
                    .stack_size(2 * 1024 * 1024)
                    .spawn(move || {
                        let lease = worker_lease;
                        #[cfg(test)]
                        if let Some(gate) = gate {
                            gate.wait();
                        }
                        let result = if let Some(runner) = runner {
                            crate::shell_runner::ShellRequest::parse(&v, token)
                                .and_then(|request| runner.run(request, output.clone()))
                                .map(|outcome| outcome.value())
                        } else {
                            shell_bridge::execute_cancelable(&fs, &v, token).map(|mut result| {
                                use crate::shell_runner::ShellStream;
                                for (key, stream) in [
                                    ("stdout", ShellStream::Stdout),
                                    ("stderr", ShellStream::Stderr),
                                ] {
                                    if let Some(text) = result[key].as_str() {
                                        output(stream, text.into());
                                    }
                                    result[key] = json!("");
                                }
                                result
                            })
                        };
                        // Drop the worker lease before reporting completion so the
                        // consumer deterministically performs final cleanup when
                        // it finishes.
                        drop(lease);
                        let _ = send.send(result);
                    })
                {
                    self.jobs
                        .lock()
                        .map_err(|error| classify("shell.begin", error.to_string()))?
                        .remove(&cleanup_id);
                    return Err(classify("shell.begin", error.to_string()));
                }
                Box::pin(async move {
                    let _consumer = consumer;
                    let result = receive
                        .await
                        .map_err(|_| "shell actor failed".to_string())
                        .and_then(|result| result);
                    let tail = {
                        let mut jobs = _consumer._lease.jobs.lock().unwrap();
                        jobs.get_mut(&_consumer._lease.id)
                            .map(|job| drain_chunks(job, job.last_drained_seq))
                            .unwrap_or(json!([]))
                    };
                    // The consumer lease holds the slot until the terminal tail is taken.
                    let response = response(result.map_err(|error| classify("shell", error)));
                    let mut envelope: Value = serde_json::from_str(&response).unwrap();
                    envelope["tailChunks"] = tail;
                    envelope.to_string()
                })
            }
            _ => {
                return Err(BridgeError::new(
                    "bridge.begin",
                    "ERR_NOT_SUPPORTED",
                    "invalid native task kind",
                ));
            }
        };
        let ticket = uuid::Uuid::new_v4().to_string();
        self.tasks.borrow_mut().insert(ticket.clone(), task);
        Ok(ticket)
    }
    /// Detach a task for Lulu's executor. Polling needs no ambient Tokio runtime.
    pub fn wait(&self, ticket: &str) -> Task {
        self.tasks.borrow_mut().remove(ticket).unwrap_or_else(|| {
            Box::pin(async {
                response(Err(BridgeError::new(
                    "bridge.wait",
                    "ERR_INVALID_STATE",
                    "unknown or consumed native task ticket",
                )))
            })
        })
    }
    /// App teardown cancels actors. Normal sandbox.close() awaits VM receipts
    /// before this final disposal; teardown itself cannot wait on the engine.
    pub fn close(&self) {
        if self.closed.replace(true) {
            return;
        }
        if let Ok(mut jobs) = self.jobs.lock() {
            for job in jobs.values() {
                job.cancelled.store(true, Ordering::Relaxed);
            }
            jobs.clear();
        }
        self.codemode.shutdown();
        self.tasks.borrow_mut().clear();
        self.files.borrow_mut().close_all();
        *self.databases.borrow_mut() = sqlite_bridge::Databases::new();
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell_runner::{ShellOutcome, ShellOutput, ShellRequest, ShellRunner, ShellStream};
    use std::task::{Context, Poll, Wake, Waker};
    struct Notify(std::thread::Thread);
    impl Wake for Notify {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
        fn wake_by_ref(self: &Arc<Self>) {
            self.0.unpark();
        }
    }
    fn await_on_engine(mut task: Task) -> Value {
        // Lulu has its own executor. No Tokio runtime is entered in this test.
        let waker = Waker::from(Arc::new(Notify(std::thread::current())));
        let mut cx = Context::from_waker(&waker);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            if let Poll::Ready(value) = task.as_mut().poll(&mut cx) {
                return serde_json::from_str(&value).unwrap();
            }
            assert!(std::time::Instant::now() < deadline, "engine task deadline");
            std::thread::park_timeout(std::time::Duration::from_millis(5));
        }
    }
    #[test]
    fn host_streaming_drains_once_and_preserves_terminal_tail() {
        struct Runner(Arc<std::sync::Barrier>);
        impl ShellRunner for Runner {
            fn run(&self, _: ShellRequest, output: ShellOutput) -> Result<ShellOutcome, String> {
                output(ShellStream::Status, "installing".into());
                output(ShellStream::Stdout, "中文".into());
                self.0.wait();
                self.0.wait();
                output(ShellStream::Stderr, "tail🌍".into());
                Ok(ShellOutcome {
                    status: 124,
                    timed_out: true,
                    cancelled: false,
                })
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let gate = Arc::new(std::sync::Barrier::new(2));
        let host =
            Bridge::with_shell_runner(temp.path(), Some(Arc::new(Runner(gate.clone())))).unwrap();
        let id: Value = serde_json::from_str(&host.request(r#"{"op":"shell.create"}"#)).unwrap();
        let ticket = host
            .begin(
                "shell",
                json!({"id":id["value"],"command":"native"}).to_string(),
            )
            .unwrap();
        gate.wait();
        let drained: Value =
            serde_json::from_str(&host.request(
                &json!({"op":"shell.drain","id":id["value"],"afterSequence":0}).to_string(),
            ))
            .unwrap();
        assert_eq!(drained["value"][0]["stream"], "status");
        assert_eq!(drained["value"][1]["text"], "中文");
        gate.wait();
        let terminal = await_on_engine(host.wait(&ticket));
        assert_eq!(terminal["tailChunks"].as_array().unwrap().len(), 1);
        assert_eq!(terminal["tailChunks"][0]["sequence"], 3);
        assert_eq!(terminal["tailChunks"][0]["text"], "tail🌍");
        assert_eq!(terminal["value"]["timedOut"], true);
        assert!(host.jobs.lock().unwrap().is_empty());
        // Explicit search builtins and synchronous shell requests bypass the host.
        assert_eq!(
            serde_json::from_str::<Value>(&host.request(r#"{"op":"shell","command":"echo sync"}"#))
                .unwrap()["value"]["stdout"],
            "sync\n"
        );
        let id: Value = serde_json::from_str(&host.request(r#"{"op":"shell.create"}"#)).unwrap();
        let ticket = host
            .begin(
                "shell",
                json!({"id":id["value"],"command":"echo builtin","builtin":true}).to_string(),
            )
            .unwrap();
        assert_eq!(
            await_on_engine(host.wait(&ticket))["tailChunks"][0]["text"],
            "builtin\n"
        );
    }
    #[test]
    fn task_tickets_work_without_tokio_and_are_consumed_once() {
        let temp = tempfile::tempdir().unwrap();
        let host = Bridge::new(temp.path()).unwrap();
        let id: Value = serde_json::from_str(&host.request(r#"{"op":"shell.create"}"#)).unwrap();
        let request = json!({"id":id["value"],"command":"echo native-engine"}).to_string();
        let ticket = host.begin("shell", request.clone()).unwrap();
        let error = host.begin("shell", request).unwrap_err();
        assert_eq!(error.stage, "shell.begin");
        assert_eq!(error.code, "ERR_SHELL");
        assert!(error.reason.contains("already started"));
        let result = await_on_engine(host.wait(&ticket));
        assert_eq!(result["tailChunks"][0]["text"], "native-engine\n");
        let missing = await_on_engine(host.wait(&ticket));
        assert_eq!(missing["error"]["stage"], "bridge.wait");
        assert_eq!(missing["error"]["code"], "ERR_INVALID_STATE");
        assert!(
            missing["error"]["reason"]
                .as_str()
                .unwrap()
                .contains("consumed")
        );
        host.close();
        assert!(host.request(r#"{"op":"uuid"}"#).contains("ERR_CLOSED"));
    }
    #[test]
    fn bridge_errors_classify_from_raw_messages() {
        let cases: &[(&str, &str, &str, &str, &str)] = &[
            (
                "fs.read",
                "ENOENT: No such file or directory",
                "fs.read",
                "ENOENT",
                "No such file or directory",
            ),
            (
                "fs.write",
                "EACCES: permission denied",
                "fs.write",
                "EACCES",
                "permission denied",
            ),
            (
                "fs.read",
                "EIO: file exceeds read limit",
                "fs.read",
                "EIO",
                "file exceeds read limit",
            ),
            ("fs.close", "EBADF", "fs.close", "EBADF", "EBADF"),
            (
                "sqlite.exec",
                "database is locked",
                "sqlite.exec",
                "ERR_SQLITE",
                "database is locked",
            ),
            (
                "sqlite.all",
                "ENOBUFS: SQLite result limit",
                "sqlite.all",
                "ENOBUFS",
                "SQLite result limit",
            ),
            (
                "sqlite.close",
                "ERR_INVALID_STATE: database is closed",
                "sqlite.close",
                "ERR_INVALID_STATE",
                "database is closed",
            ),
            (
                "shell",
                "ABORT_ERR: shell cancelled",
                "shell",
                "ABORT_ERR",
                "shell cancelled",
            ),
            (
                "shell",
                "ETIMEDOUT: shell budget exceeded",
                "shell",
                "ETIMEDOUT",
                "shell budget exceeded",
            ),
            ("shell", "ENOTDIR", "shell", "ENOTDIR", "ENOTDIR"),
            (
                "shell.begin",
                "ENOBUFS: shell input frame",
                "shell.begin",
                "ENOBUFS",
                "shell input frame",
            ),
            (
                "shell.begin",
                "unknown shell job",
                "shell.begin",
                "ERR_SHELL",
                "unknown shell job",
            ),
            (
                "codemode.begin",
                "ENOBUFS: codemode input admission",
                "codemode.begin",
                "ENOBUFS",
                "codemode input admission",
            ),
            (
                "codemode",
                "TIMEOUT: codemode execution budget",
                "codemode",
                "TIMEOUT",
                "codemode execution budget",
            ),
            (
                "segment",
                "invalid segmentation granularity",
                "segment",
                "ERR_SEGMENT",
                "invalid segmentation granularity",
            ),
            (
                "bridge.request",
                "missing operation",
                "bridge.request",
                "ERR_INVALID_REQUEST",
                "missing operation",
            ),
            (
                "bridge.wait",
                "unknown or consumed native task ticket",
                "bridge.wait",
                "ERR_INVALID_STATE",
                "unknown or consumed native task ticket",
            ),
        ];
        for (stage, raw, expected_stage, expected_code, expected_reason) in cases {
            assert_eq!(
                classify(stage, *raw),
                BridgeError {
                    stage: (*expected_stage).into(),
                    code: (*expected_code).into(),
                    reason: (*expected_reason).into(),
                },
                "classifying {raw}"
            );
        }
    }
    #[test]
    fn bridge_envelopes_carry_structured_errors() {
        let temp = tempfile::tempdir().unwrap();
        let host = Bridge::new(temp.path()).unwrap();
        let response: Value = serde_json::from_str(&host.request(r#"{"op":"mystery"}"#)).unwrap();
        assert_eq!(response["error"]["stage"], "bridge.dispatch");
        assert_eq!(response["error"]["code"], "ERR_NOT_SUPPORTED");
        assert_eq!(response["error"]["reason"], "mystery");
        let response: Value =
            serde_json::from_str(&host.request(r#"{"op":"fs.read","path":"/../../etc/passwd"}"#))
                .unwrap();
        assert_eq!(response["error"]["stage"], "fs.read");
        assert_eq!(response["error"]["code"], "EACCES");
        let error = host.begin("unknown", "{}".into()).unwrap_err();
        assert_eq!(error.stage, "bridge.begin");
        assert_eq!(error.code, "ERR_NOT_SUPPORTED");
        host.close();
        let response: Value = serde_json::from_str(&host.request(r#"{"op":"uuid"}"#)).unwrap();
        assert_eq!(response["error"]["stage"], "bridge.request");
        assert_eq!(response["error"]["code"], "ERR_CLOSED");
    }
    #[test]
    fn completed_unconsumed_shell_outputs_still_hold_capacity() {
        let temp = tempfile::tempdir().unwrap();
        let host = Bridge::new(temp.path()).unwrap();
        let mut tickets = vec![];
        for _ in 0..16 {
            let id: Value =
                serde_json::from_str(&host.request(r#"{"op":"shell.create"}"#)).unwrap();
            tickets.push(
                host.begin(
                    "shell",
                    json!({"id":id["value"],"command":"echo bounded"}).to_string(),
                )
                .unwrap(),
            );
        }
        assert!(host.request(r#"{"op":"shell.create"}"#).contains("ENOBUFS"));
        for ticket in tickets {
            assert_eq!(await_on_engine(host.wait(&ticket))["value"]["status"], 0);
        }
        assert!(!host.request(r#"{"op":"shell.create"}"#).contains("error"));
    }
    #[test]
    fn dropping_waits_keeps_shell_slots_until_workers_stop() {
        let temp = tempfile::tempdir().unwrap();
        let host = Bridge::new(temp.path()).unwrap();
        let gate = Arc::new(std::sync::Barrier::new(17));
        *host.shell_gate.borrow_mut() = Some(gate.clone());
        for _ in 0..16 {
            let id: Value =
                serde_json::from_str(&host.request(r#"{"op":"shell.create"}"#)).unwrap();
            let ticket = host
                .begin(
                    "shell",
                    json!({"id":id["value"],"command":"echo cancelled"}).to_string(),
                )
                .unwrap();
            drop(host.wait(&ticket));
        }
        assert!(
            host.request(r#"{"op":"shell.create"}"#).contains("ENOBUFS"),
            "abandoned consumers must not free live workers' slots"
        );
        gate.wait();
        host.shell_gate.borrow_mut().take();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while !host.jobs.lock().unwrap().is_empty() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::park_timeout(std::time::Duration::from_millis(1));
        }
        assert!(!host.request(r#"{"op":"shell.create"}"#).contains("error"));
    }
    #[test]
    fn dropping_codemode_stop_waits_does_not_strand_slots() {
        let temp = tempfile::tempdir().unwrap();
        let host = Bridge::new(temp.path()).unwrap();
        for _ in 0..20 {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
            let id = loop {
                let response: Value =
                    serde_json::from_str(&host.request(r#"{"op":"codemode.create"}"#)).unwrap();
                if response.get("value").is_some() {
                    break response["value"].clone();
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "abandoned stop leaked VM capacity: {response}"
                );
                std::thread::park_timeout(std::time::Duration::from_millis(1));
            };
            let ticket = host
                .begin("codemode", json!({"id":id,"action":"stop"}).to_string())
                .unwrap();
            drop(host.wait(&ticket));
        }
    }
}
