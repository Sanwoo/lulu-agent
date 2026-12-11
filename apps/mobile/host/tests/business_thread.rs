use lulu_mobile_host::{AppPhase, Host, Ports, Vault};
use node_compat::shell_runner::{ShellOutcome, ShellOutput, ShellRequest, ShellRunner};
use serde_json::Value;
use std::{cell::RefCell, collections::HashMap, path::Path, sync::Arc, time::Duration};

#[derive(Default)]
struct TestVault(RefCell<HashMap<String, String>>);

impl Vault for TestVault {
    fn get(&self, slot: &str) -> Result<String, String> {
        Ok(self.0.borrow().get(slot).cloned().unwrap_or_default())
    }

    fn set(&self, slot: &str, value: &str) -> Result<(), String> {
        self.0.borrow_mut().insert(slot.into(), value.into());
        Ok(())
    }

    fn remove(&self, slot: &str) -> Result<(), String> {
        self.0.borrow_mut().remove(slot);
        Ok(())
    }
}

struct NoGuest;

impl ShellRunner for NoGuest {
    fn run(&self, _: ShellRequest, _: ShellOutput) -> Result<ShellOutcome, String> {
        panic!("This desktop host test must not execute a guest process");
    }
}

async fn start(data: &Path, source: String) -> Host {
    Host::start(
        data.to_owned(),
        source,
        || {
            Ok(Ports {
                vault: Box::new(TestVault::default()),
                shell_runner: Some(Arc::new(NoGuest)),
            })
        },
        |error| panic!("unexpected QuickJS failure: {error}"),
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn opens_formal_bundle_and_closes_sqlite() {
    let data = tempfile::tempdir().unwrap();
    std::fs::write(
        data.path().join("storage.json"),
        r#"{
        "language-preference":"en-US", "appearance-preference":"light",
        "wake-guide-dismissed":"true", "task-approval-mode":"local_auto",
        "unknown-release-key":"unchanged"
    }"#,
    )
    .unwrap();
    let bundle = Path::new(env!("CARGO_MANIFEST_DIR")).join("../generated/lulu-business.mjs");
    let bundle =
        std::fs::read_to_string(bundle).expect("build the formal bundle before running host tests");
    let mut previous_client = None;
    for pass in 0..2 {
        let host = start(data.path(), bundle.clone()).await;
        let attached = host.request(r#"{"type":"attach"}"#.into()).await.unwrap();
        let attached: Value = serde_json::from_str(&attached).unwrap();
        let snapshot = &attached["snapshot"];
        let generation = attached["generation"].as_str().unwrap();
        if let Some(previous) = previous_client.replace(generation.to_owned()) {
            let failure = host
                .request(serde_json::json!({"type":"snapshot", "generation":previous}).to_string())
                .await
                .unwrap_err();
            assert_eq!(failure.code.as_deref(), Some("ERR_STALE_CLIENT"));
        }
        assert_eq!(snapshot["tasks"]["total"], 0);
        // 品牌清单跟随模型目录增长；这里只验证 bundle 暴露了目录，不锁定具体数量。
        let brands = snapshot["models"]["brands"].as_array().unwrap();
        assert!(!brands.is_empty());
        assert!(brands.iter().all(|brand| brand["brandId"].is_string()));
        assert_eq!(snapshot["plugins"].as_array().unwrap().len(), 3);
        assert_eq!(
            snapshot["preferences"],
            serde_json::json!({
                "language":"en-US", "appearance":if pass == 0 { "light" } else { "dark" },
                "wakeGuideDismissed":true, "taskApprovalMode":"local_auto"
            })
        );
        let event_request =
            serde_json::json!({"type":"events", "generation":generation}).to_string();
        let (event, replacement) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(
                host.request(event_request.clone()),
                host.request(r#"{"type":"attach"}"#.into())
            )
        })
        .await
        .unwrap();
        assert_eq!(event.unwrap(), "null");
        let replacement: Value = serde_json::from_str(&replacement.unwrap()).unwrap();
        let replacement_generation = replacement["generation"].as_str().unwrap();
        assert_ne!(replacement_generation, generation);
        let failure = host.request(event_request).await.unwrap_err();
        assert_eq!(failure.code.as_deref(), Some("ERR_STALE_CLIENT"));

        let timestamps = std::process::Command::new("node")
            .args([
                "-e",
                r#"
            const now = Date.now();
            console.log(JSON.stringify({ captured_at: new Date(now).toISOString(),
                expires_at: new Date(now + 10000).toISOString() }));
        "#,
            ])
            .output()
            .unwrap();
        assert!(timestamps.status.success());
        let mut previous_action: Value = serde_json::from_slice(&timestamps.stdout).unwrap();
        previous_action["event_id"] = "test_send".into();
        previous_action["ui_session_id"] = attached["uiSessionId"].clone();
        previous_action["kind"] = "tap".into();
        let mut command = serde_json::json!({"type":"agent.send", "generation":replacement_generation, "language":"en-US",
            "prompt":"测试实际文字入口", "action":previous_action});
        let failure = host.request(command.to_string()).await.unwrap_err();
        assert_eq!(failure.code.as_deref(), Some("ERR_STALE_UI_ACTION"));
        command["action"]["ui_session_id"] = replacement["uiSessionId"].clone();
        let reply: Value =
            serde_json::from_str(&host.request(command.to_string()).await.unwrap()).unwrap();
        assert_eq!(reply["requestId"], "test_send");
        let terminal = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let result = host
                    .request(
                        serde_json::json!({"type":"events", "generation":replacement_generation})
                            .to_string(),
                    )
                    .await
                    .unwrap();
                let event: Value = serde_json::from_str(&result).unwrap();
                if event["type"] == "agent.state" && event["state"]["pending"] == false {
                    break event;
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(
            terminal["state"]["failure"]["reason"],
            "@lulu:runtimeConfigureAChatModelInConnectionsFirst"
        );
        let generation = replacement_generation;
        host.set_app_phase(AppPhase::Active).unwrap();
        if pass == 0 {
            let mut preference_action = command["action"].clone();
            preference_action["event_id"] = "test_change_appearance".into();
            let changed = host.request(serde_json::json!({
                "type":"preferences.update", "generation":generation, "action":preference_action,
                "update":{"key":"appearance", "value":"dark"},
            }).to_string()).await.unwrap();
            assert_eq!(serde_json::from_str::<Value>(&changed).unwrap()["appearance"], "dark");
        }
        host.close().unwrap();
        let stored: Value = serde_json::from_str(&std::fs::read_to_string(data.path().join("storage.json")).unwrap()).unwrap();
        assert_eq!(stored["unknown-release-key"], "unchanged");
        assert!(
            data.path()
                .join("node-compat/sqlite/home/lulu.sqlite")
                .is_file()
        );
    }
}

#[tokio::test]
async fn accepts_control_while_business_is_waiting_and_preserves_failure() {
    let data = tempfile::tempdir().unwrap();
    let host = start(data.path(), r#"
      export async function openBusinessRuntime(host, vault) {
        let finish;
        const phases = [];
        const waiting = new Promise(resolve => { finish = resolve; });
        return {
          async lifecycle(phase) { phases.push(phase); },
          async dispatch(command) {
            if (command === 'phases') return phases.join(',');
            if (command === 'wait') {
              await waiting;
              return 'released';
            }
            if (command === 'control') {
              await new Promise(resolve => setTimeout(resolve, 10));
              vault.set('probe', '控制消息');
              finish();
              return vault.get('probe');
            }
            const cause = Object.assign(new Error('read refused'), {stage: 'socket.read', code: 'EACCES'});
            throw Object.assign(new Error('request failed', {cause}), {stage: 'provider.request', code: 'ERR_READ'});
          },
          async close() {
            host.close();
          },
        };
      }
    "#.into()).await;
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(host.request("wait".into()), host.request("control".into()))
    })
    .await
    .unwrap();
    assert_eq!(result.0.unwrap(), "released");
    assert_eq!(result.1.unwrap(), "控制消息");
    host.set_app_phase(AppPhase::Inactive).unwrap();
    host.set_app_phase(AppPhase::Background).unwrap();
    host.set_app_phase(AppPhase::Active).unwrap();
    assert_eq!(
        host.request("phases".into()).await.unwrap(),
        "inactive,background,active"
    );
    let failure = host.request("fail".into()).await.unwrap_err();
    assert_eq!(failure.stage, "business.command");
    assert_eq!(failure.code.as_deref(), Some("ERR_READ"));
    let failure = failure.cause.unwrap();
    assert_eq!(failure.stage, "provider.request");
    let cause = failure.cause.unwrap();
    assert_eq!(cause.stage, "socket.read");
    assert_eq!(cause.code.as_deref(), Some("EACCES"));
    assert!(cause.reason.contains("read refused"));
    host.close().unwrap();
}

#[tokio::test]
async fn runs_microtasks_timers_intervals_and_abort_timeouts() {
    let data = tempfile::tempdir().unwrap();
    let host = start(
        data.path(),
        r#"
        export async function openBusinessRuntime(host) {
          return {
            async dispatch(command) {
              if (command === 'microtasks') {
                const order = [];
                const completed = new Promise(resolve => {
                  setTimeout(() => { order.push('timer'); resolve(); }, 0);
                });
                Promise.resolve().then(() => order.push('microtask'));
                order.push('sync');
                await completed;
                return order.join(',');
              }
              if (command === 'interval') {
                return await new Promise(resolve => {
                  let count = 0;
                  const id = setInterval(() => {
                    count += 1;
                    if (count === 3) {
                      clearInterval(id);
                      setTimeout(() => resolve(String(count)), 15);
                    }
                  }, 2);
                });
              }
              if (command === 'clear') {
                let fired = 0;
                const timeout = setTimeout(() => { fired += 1; }, 5);
                clearTimeout(timeout);
                const interval = setInterval(() => { fired += 1; }, 2);
                clearInterval(interval);
                await new Promise(resolve => setTimeout(resolve, 15));
                return String(fired);
              }
              if (command === 'timeout') {
                const signal = AbortSignal.timeout(10);
                if (signal.aborted) return 'already-aborted';
                return await new Promise(resolve => {
                  signal.addEventListener('abort', () => resolve(
                    `${signal.reason?.name}:${signal.reason instanceof Error}`
                  ), { once: true });
                });
              }
              if (command === 'timeout:invalid') {
                try {
                  AbortSignal.timeout(-1);
                  return 'accepted';
                } catch (error) {
                  return `${error.name}:${error.message}`;
                }
              }
              if (command === 'leave-timers') {
                setInterval(() => {}, 1_000);
                setTimeout(() => {}, 1_000);
                return 'scheduled';
              }
              throw new Error(`Unknown command: ${command}`);
            },
            async close() { host.close(); },
          };
        }
    "#
        .into(),
    )
    .await;

    assert_eq!(
        host.request("microtasks".into()).await.unwrap(),
        "sync,microtask,timer"
    );
    assert_eq!(host.request("interval".into()).await.unwrap(), "3");
    assert_eq!(host.request("clear".into()).await.unwrap(), "0");
    assert_eq!(
        host.request("timeout".into()).await.unwrap(),
        "TimeoutError:true"
    );
    assert_eq!(
        host.request("timeout:invalid".into()).await.unwrap(),
        "RangeError:Invalid AbortSignal timeout"
    );
    assert_eq!(
        host.request("leave-timers".into()).await.unwrap(),
        "scheduled"
    );
    let closer = tokio::task::spawn_blocking(move || host.close());
    tokio::time::timeout(Duration::from_secs(3), closer)
        .await
        .expect("pending timers must not hold the host open")
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn reports_background_rejection_and_limits_shutdown() {
    let data = tempfile::tempdir().unwrap();
    let (report, mut reports) = tokio::sync::mpsc::unbounded_channel();
    let host = Host::start(
        data.path().to_owned(),
        r#"
        export async function openBusinessRuntime() {
          return {
            async dispatch() {
              const caught = Promise.reject(new Error('caught in the same turn'));
              void Promise.resolve().then(() => caught.catch(() => {}));
              void Promise.resolve().then(() => { throw new Error('background reject'); });
              return 'ready';
            },
            async close() {
              await new Promise(() => {});
            },
          };
        }
    "#
        .into(),
        || {
            Ok(Ports {
                vault: Box::new(TestVault::default()),
                shell_runner: Some(Arc::new(NoGuest)),
            })
        },
        move |error| report.send(error).unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(host.request("start".into()).await.unwrap(), "ready");
    let failure = tokio::time::timeout(Duration::from_secs(2), reports.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(failure.stage, "quickjs.unhandled_rejection");
    assert!(failure.reason.contains("background reject"));
    let closer = tokio::task::spawn_blocking(move || host.close());
    let failure = tokio::time::timeout(Duration::from_secs(20), closer)
        .await
        .unwrap()
        .unwrap()
        .unwrap_err();
    assert_eq!(failure.stage, "business.close");
    assert_eq!(failure.code.as_deref(), Some("ERR_HOST_CLOSE_DEADLINE"));
    assert!(matches!(
        reports.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
    ));
}

#[tokio::test]
async fn fetch_delivers_headers_and_body_before_close_and_propagates_abort() {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };
    let listener = TcpListener::bind(("127.0.0.1", 3000))
        .expect("baseline capability grants localhost port 3000 to the replay");
    let (release, released) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(&mut stream);
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            let count = reader.read_line(&mut line).unwrap();
            assert!(count > 0);
            if line == "\r\n" {
                break;
            }
            headers.push_str(&line);
        }
        assert!(headers.starts_with("POST /lulu-network-probe HTTP/1.1"));
        assert!(
            headers
                .to_ascii_lowercase()
                .contains("authorization: bearer replay-fixture")
        );
        let mut bytes = vec![0; "真实流".len()];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, "真实流".as_bytes());
        stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nX-Replay: contract\r\nConnection: close\r\n\r\n5\r\nfirst\r\n").unwrap();
        released.recv_timeout(Duration::from_secs(5)).unwrap();
        let mut byte = [0];
        assert_eq!(
            stream.read(&mut byte).unwrap(),
            0,
            "abort closed the transport while the body was still pending"
        );
    });

    let data = tempfile::tempdir().unwrap();
    let bundle = Path::new(env!("CARGO_MANIFEST_DIR")).join("../generated/network-probe.mjs");
    let bundle = std::fs::read_to_string(bundle)
        .expect("build the replay with build:runtime --test-network");
    let host = start(data.path(), bundle).await;
    assert_eq!(host.request("websocket:options".into()).await.unwrap(), "fallback");
    let form = host.request("form-data".into()).await.unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&form).unwrap(),
        serde_json::json!({ "multipart": true, "value": true, "file": true })
    );
    let first = tokio::time::timeout(Duration::from_secs(3), host.request("open".into()))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&first).unwrap(),
        serde_json::json!({
            "status":200, "header":"contract", "text":"first"
        })
    );
    let (pending, abort) = tokio::time::timeout(Duration::from_secs(3), async {
        tokio::join!(host.request("pending".into()), host.request("abort".into()))
    })
    .await
    .unwrap();
    assert_eq!(pending.unwrap(), "replay was explicitly cancelled");
    assert_eq!(abort.unwrap(), "cancelled");
    release.send(()).unwrap();
    server.join().unwrap();
    host.close().unwrap();
}
