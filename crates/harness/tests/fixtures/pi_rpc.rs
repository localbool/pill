//! Stateful cross-platform Pi RPC peer; never built into the application.
use serde_json::{Value, json};
use std::{
    io::{BufRead, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
fn emit(v: Value) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{v}").unwrap();
    out.flush().unwrap();
}
fn response(v: &Value, data: Value) {
    emit(json!({"type":"response","id":v["id"],"command":v["type"],"success":true,"data":data}));
}
fn message(text: &str, stop: &str) {
    emit(
        json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":text}],"stopReason":stop,"errorMessage":"mock provider failure","usage":{"input":12,"output":3}}}),
    );
}
/// The provider overflow wording Pi's own detection does not know.
const UNMATCHED_OVERFLOW: &str = "Model rejected the request or context limits";
fn failed(error: &str) {
    emit(
        json!({"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":error,"usage":{"input":12,"output":0}}}),
    );
}
/// A streaming frame that maps to no event.
fn tick() {
    emit(
        json!({"type":"message_update","assistantMessageEvent":{"type":"toolcall_delta","contentIndex":0,"delta":"{"}}),
    );
}
fn log(file: &str, line: &str) {
    use std::io::Write as _;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)
        .unwrap();
    writeln!(f, "{line}").unwrap();
}
fn queue_update(queue: &std::collections::VecDeque<String>) {
    emit(json!({"type":"queue_update","steering":queue,"followUp":[]}));
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    if args.iter().any(|a| a == "--version") {
        println!("0.85.1");
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(30));
        std::process::exit(99);
    });
    let file = args
        .iter()
        .position(|a| a == "--session")
        .map(|i| args[i + 1].clone())
        .unwrap_or_else(|| {
            std::env::current_dir()
                .unwrap()
                .join("fixture-session.jsonl")
                .display()
                .to_string()
        });
    let session = std::fs::read_to_string(&file)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(s.lines().next()?).ok())
        .and_then(|v| v["id"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "pi-fixture-session".into());
    if !args.iter().any(|a| a == "--no-session") && !std::path::Path::new(&file).exists() {
        std::fs::write(
            &file,
            format!(
                "{}\n",
                json!({"type":"session","id":session,"cwd":std::env::current_dir().unwrap()})
            ),
        )
        .unwrap();
    }
    if !args.iter().any(|a| a == "--no-session") {
        std::fs::write("pi.pid", std::process::id().to_string()).unwrap();
    }
    let queue = Arc::new(Mutex::new(std::collections::VecDeque::<String>::new()));
    let active = Arc::new(AtomicBool::new(false));
    let abort = Arc::new(AtomicBool::new(false));
    let steering_all = Arc::new(AtomicBool::new(false));
    let compacting = Arc::new(AtomicBool::new(false));
    // Input Pi left queued while idle: reported, never started.
    let stranded = Arc::new(AtomicBool::new(false));
    // `fm-state-mute`: from that prompt on, state queries go unanswered (the
    // fault matrix's 15 s state-query timeout).
    let mute_state = Arc::new(AtomicBool::new(false));
    // How the next get_state (the barrier after a prompt's ack) answers.
    let state_mode = Arc::new(Mutex::new(None::<String>));
    // `state-backlog`: the run's burst is all written.
    let backlog_done = Arc::new(AtomicBool::new(false));
    // The `overflow-*` prompt being played: the driver's continue nudge
    // after its compaction runs as `<scenario>:retry`.
    let mut scenario = String::new();
    let mut compacts = 0usize;
    let auto_compaction = Arc::new(AtomicBool::new(true));
    let mut dialog = None;
    let mut model = "mock".to_string();
    let mut thinking = "medium".to_string();
    for line in std::io::stdin().lock().lines() {
        let v: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let state = {
            let (session, file, active, compacting, stranded, model, thinking, auto) = (
                session.clone(),
                file.clone(),
                active.clone(),
                compacting.clone(),
                stranded.clone(),
                model.clone(),
                thinking.clone(),
                auto_compaction.clone(),
            );
            move || {
                json!({"sessionId":session,"sessionFile":file,"isStreaming":active.load(Ordering::SeqCst),"isCompacting":compacting.load(Ordering::SeqCst),"pendingMessageCount":u64::from(stranded.load(Ordering::SeqCst)),"autoCompactionEnabled":auto.load(Ordering::SeqCst),"model":{"id":model,"provider":"mock","contextWindow":128000},"thinkingLevel":thinking})
            }
        };
        match v["type"].as_str().unwrap_or("") {
            "get_state" if mute_state.load(Ordering::SeqCst) => {}
            "get_state" => match state_mode.lock().unwrap().take().as_deref() {
                // Answered late, while the run streams on.
                Some("state-burst") => {
                    let v = v.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(2500));
                        response(&v, state());
                    });
                }
                // Answered only behind the run's whole burst.
                Some("state-backlog") => {
                    let done = backlog_done.clone();
                    let v = v.clone();
                    std::thread::spawn(move || {
                        while !done.load(Ordering::SeqCst) {
                            std::thread::sleep(Duration::from_millis(2));
                        }
                        response(&v, state());
                    });
                }
                // Never answered.
                Some("state-hang" | "state-noise" | "state-flood") => {}
                _ => response(&v, state()),
            },
            "set_auto_compaction" => {
                auto_compaction.store(v["enabled"] != false, Ordering::SeqCst);
                response(&v, json!({}));
            }
            "compact" => {
                compacts += 1;
                std::fs::write("compacts", compacts.to_string()).unwrap();
                match scenario.as_str() {
                    "overflow-compact-fails" => {
                        emit(
                            json!({"type":"response","id":v["id"],"command":"compact","success":false,"error":"Nothing to compact"}),
                        );
                        continue;
                    }
                    // Wedged: never answered.
                    "overflow-compact-hangs" => continue,
                    // Long enough for a test to act mid-compaction; stdin
                    // (an abort, a steer) waits behind it, as a busy Pi's
                    // answer would come before them.
                    "overflow-compact-slow" | "overflow-steer" => {
                        std::fs::write("compacting", "").unwrap();
                        std::thread::sleep(Duration::from_millis(400));
                    }
                    _ => {}
                }
                emit(json!({"type":"compaction_start","reason":"manual"}));
                emit(
                    json!({"type":"compaction_end","reason":"manual","result":{"estimatedTokensAfter":9}}),
                );
                response(&v, json!({"summary":"compacted","tokensBefore":100}));
            }
            // A Pi whose model discovery never answers (the fault matrix's
            // caps timeout): its agent dir holds `mute-models`.
            "get_available_models"
                if std::env::var_os("PI_CODING_AGENT_DIR")
                    .is_some_and(|d| std::path::Path::new(&d).join("mute-models").exists()) => {}
            "get_available_models" => response(
                &v,
                json!({"models":[{"id":"mock","provider":"mock","name":"Mock","reasoning":true,"contextWindow":128000},{"id":"mock-2","provider":"mock","name":"Mock 2","reasoning":true,"contextWindow":128000}]}),
            ),
            "get_available_thinking_levels" => {
                response(&v, json!({"levels":["off","low","medium","high"]}))
            }
            "set_model" => {
                model = v["modelId"].as_str().unwrap().into();
                response(&v, json!({"id":model}));
            }
            "set_thinking_level" => {
                thinking = v["level"].as_str().unwrap().into();
                response(&v, json!({}));
            }
            "set_steering_mode" => {
                steering_all.store(v["mode"] == "all", Ordering::SeqCst);
                // Recorded so tests can prove when Zeron leaves the mode alone.
                std::fs::write("steering-mode", v["mode"].as_str().unwrap_or("")).unwrap();
                response(&v, json!({}));
            }
            "get_commands" => response(
                &v,
                json!({"commands":[{"name":"noop","description":"handled","source":"extension"},{"name":"skill:probe","description":"skill","source":"skill"}]}),
            ),
            "prompt" => {
                let mut text = v["message"].as_str().unwrap_or("").to_owned();
                if text == "env" {
                    text = format!("env:{}", std::env::var_os("CLAUDECODE").is_some());
                }
                // Whether the history repair extension was named, and is there.
                if text.contains("history-args") {
                    let loaded = args.windows(2).any(|pair| {
                        pair[0] == "--extension"
                            && pair[1].ends_with("zeron-history.mjs")
                            && std::path::Path::new(&pair[1]).is_file()
                    });
                    text = format!("history:{loaded}");
                }
                // The folders of skills it was given (`--skill`), and whether
                // the host's mark reached it.
                if text == "skill-args" {
                    let given: Vec<&str> = args.windows(2).filter(|pair| pair[0] == "--skill").map(|pair| pair[1].as_str()).collect();
                    text = format!("skills:{}:mark:{}", given.join(","), std::env::var_os("ZERON_EXTRA_SKILL_DIRS").is_some());
                }
                if text == "which-model" {
                    text = format!("{model}/{thinking}");
                }
                if text.starts_with("state-") {
                    *state_mode.lock().unwrap() = Some(text.clone());
                }
                log("prompts.log", &text);
                log(
                    "prompt-images.log",
                    &v["images"].as_array().map_or(0, Vec::len).to_string(),
                );
                if text.starts_with("overflow") {
                    scenario = text.clone();
                }
                if text.starts_with("The conversation was compacted") {
                    text = format!("{scenario}:retry");
                    // Multi-backstop scenarios: each retry knows its number.
                    if matches!(scenario.as_str(), "overflow-twice" | "overflow-cap") {
                        text = format!("{text}{compacts}");
                    }
                }
                if text == "reject" {
                    emit(
                        json!({"type":"response","id":v["id"],"command":"prompt","success":false,"error":"preflight rejected"}),
                    );
                    continue;
                }
                if text == "/noop" || text == "handled" {
                    response(&v, json!({}));
                    continue;
                }
                if text.starts_with("/dialog") {
                    dialog = Some(v.clone());
                    emit(
                        json!({"type":"extension_ui_request","id":"question","method":text.split_whitespace().nth(1).unwrap_or("input"),"title":"Choose","options":["first","second"],"prefill":"initial\nvalue"}),
                    );
                    continue;
                }
                #[cfg(unix)]
                if matches!(text.as_str(), "tree" | "inherited-pipe-crash") {
                    let child = std::process::Command::new("sh")
                        .args(["-c", "sleep 30"])
                        .spawn()
                        .unwrap();
                    std::fs::write("tool.pid", child.id().to_string()).unwrap();
                    if text == "inherited-pipe-crash" {
                        eprintln!("inherited pipe diagnostic");
                        std::process::exit(7);
                    }
                }
                if text == "fm-state-mute" {
                    mute_state.store(true, Ordering::SeqCst);
                }
                if text == "crash" {
                    eprintln!("mock crash diagnostic");
                    std::process::exit(7);
                }
                let mut queued = queue.lock().unwrap();
                if active.load(Ordering::SeqCst) {
                    queued.push_back(text);
                    queue_update(&queued);
                    response(&v, json!({}));
                    std::fs::write("pending-steers.json", serde_json::to_vec(&*queued).unwrap())
                        .unwrap();
                    continue;
                }
                active.store(true, Ordering::SeqCst);
                drop(queued);
                abort.store(false, Ordering::SeqCst);
                response(&v, json!({}));
                emit(json!({"type":"agent_start"}));
                emit(
                    json!({"type":"message_start","message":{"role":"user","content":[{"type":"text","text":text}]}}),
                );
                let active = active.clone();
                let abort = abort.clone();
                let queue = queue.clone();
                let steering_all = steering_all.clone();
                let compacting = compacting.clone();
                let stranded = stranded.clone();
                let backlog_done = backlog_done.clone();
                std::thread::spawn(move || {
                    let mut text = text;
                    if text == "state-hang" {
                        // Wedged: no frame, no answer, ever.
                        return;
                    }
                    loop {
                        if text == "state-burst" {
                            // Streams on well past the silence bound.
                            for _ in 0..80 {
                                emit(
                                    json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"."}}),
                                );
                                std::thread::sleep(Duration::from_millis(40));
                            }
                        }
                        if text == "state-backlog" {
                            for _ in 0..300 {
                                emit(
                                    json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"x"}}),
                                );
                            }
                            backlog_done.store(true, Ordering::SeqCst);
                            std::thread::sleep(Duration::from_millis(50));
                        }
                        if text == "state-noise" {
                            // Busy forever, never answering the barrier.
                            while !abort.load(Ordering::SeqCst) {
                                tick();
                                std::thread::sleep(Duration::from_millis(50));
                            }
                        }
                        if text == "state-flood" {
                            // Output with no gap at all, never answering.
                            while !abort.load(Ordering::SeqCst) {
                                tick();
                            }
                        }
                        if text == "overflow-auto" {
                            // Pi knew this overflow: it compacted and retried
                            // on its own, and the retry failed too.
                            failed("prompt is too long: 250000 tokens > 200000 maximum");
                            emit(json!({"type":"agent_end"}));
                            emit(json!({"type":"compaction_start","reason":"overflow"}));
                            emit(
                                json!({"type":"compaction_end","reason":"overflow","willRetry":true,"result":{"estimatedTokensAfter":9}}),
                            );
                            emit(json!({"type":"agent_start"}));
                        }
                        if text == "overflow-after-threshold" {
                            // A long turn: a step, a threshold compaction
                            // mid-turn, productive steps over the compacted
                            // context, then it outgrows it again (below).
                            message("step one", "toolUse");
                            emit(json!({"type":"compaction_start","reason":"threshold"}));
                            emit(
                                json!({"type":"compaction_end","reason":"threshold","result":{"estimatedTokensAfter":9}}),
                            );
                            message("step two", "toolUse");
                        }
                        if text == "overflow-after-compaction" {
                            // A threshold compaction, then the very next
                            // request overflows (below) with no step between.
                            emit(json!({"type":"compaction_start","reason":"threshold"}));
                            emit(
                                json!({"type":"compaction_end","reason":"threshold","result":{"estimatedTokensAfter":9}}),
                            );
                        }
                        // A retry that goes on productively, then outgrows the
                        // compacted context again (below): `overflow-twice`
                        // after its first backstop, `overflow-cap` after
                        // every one.
                        let outgrows = text == "overflow-twice:retry1"
                            || text.starts_with("overflow-cap:retry");
                        if outgrows {
                            message(&format!("progress:{text}"), "toolUse");
                        }
                        // Every `overflow-*` first attempt overflows; a retry
                        // recovers unless the scenario says otherwise.
                        let overflowed = outgrows
                            || (text.starts_with("overflow")
                                && (!text.contains(":retry") || text == "overflow-always:retry"));
                        let unavailable = text == "overflow-then-503:retry";
                        if text == "overflow-steer:retry" {
                            // Long enough for a steer held during compaction
                            // to join this run.
                            for _ in 0..40 {
                                if abort.load(Ordering::SeqCst) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(10));
                            }
                        }
                        if text == "burst-start" {
                            emit(json!({"type":"message_start","message":{"role":"assistant"}}));
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"waiting"}}),
                            );
                            while !std::path::Path::new("release-burst").exists()
                                && !abort.load(Ordering::SeqCst)
                            {
                                std::thread::sleep(Duration::from_millis(5));
                            }
                        }
                        if text == "tree" {
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"tree ready"}}),
                            );
                        }
                        if text == "slow" || text == "tree" {
                            for _ in 0..100 {
                                if abort.load(Ordering::SeqCst) {
                                    break;
                                }
                                std::thread::sleep(Duration::from_millis(10));
                            }
                        }
                        if text == "retry" {
                            message("", "error");
                            emit(json!({"type":"agent_end","willRetry":true}));
                            std::thread::sleep(Duration::from_millis(150));
                            emit(json!({"type":"agent_start"}));
                        }
                        if text == "partial-trunc" {
                            // WS3: the stream cut mid-reply ("Stream ended
                            // without finish_reason"), which Pi retries by
                            // itself; the retry streams the answer whole.
                            emit(json!({"type":"message_start","message":{"role":"assistant"}}));
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","contentIndex":0,"delta":"hmm"}}),
                            );
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":1,"delta":"PARTIAL-TRUNC"}}),
                            );
                            emit(
                                json!({"type":"message_end","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"PARTIAL-TRUNC"}],"stopReason":"error","errorMessage":"Stream ended without finish_reason","usage":{"input":12,"output":2}}}),
                            );
                            emit(json!({"type":"agent_end","willRetry":true}));
                            emit(
                                json!({"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":20,"errorMessage":"Stream ended without finish_reason"}),
                            );
                            std::thread::sleep(Duration::from_millis(20));
                            emit(json!({"type":"agent_start"}));
                        }
                        if text == "compact" {
                            emit(json!({"type":"agent_end"}));
                            emit(json!({"type":"compaction_start"}));
                            std::thread::sleep(Duration::from_millis(100));
                            emit(
                                json!({"type":"compaction_end","result":{"estimatedTokensAfter":9}}),
                            );
                        }
                        if text == "ext-error" {
                            emit(
                                json!({"type":"extension_error","extensionPath":"/x.ts","event":"tool_call","error":"handler threw"}),
                            );
                        }
                        if text == "noise" {
                            // A dependency's stray console output, then a JS
                            // string sliced mid surrogate pair.
                            let mut out = std::io::stdout().lock();
                            writeln!(out, "loading plugin...").unwrap();
                            writeln!(
                                out,
                                r#"{{"type":"message_update","assistantMessageEvent":{{"type":"text_delta","contentIndex":0,"delta":"cut \ud83d"}}}}"#
                            )
                            .unwrap();
                            out.flush().unwrap();
                        }
                        if text == "burst503" {
                            // A provider overload burst Pi retries itself.
                            for _ in 0..3 {
                                emit(
                                    json!({"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":"pill API error (503): no_room","usage":{"input":1,"output":0}}}),
                                );
                                emit(json!({"type":"agent_end","willRetry":true}));
                                std::thread::sleep(Duration::from_millis(20));
                                emit(json!({"type":"agent_start"}));
                            }
                        }
                        if text == "big" {
                            // 512 KiB of text, specials, then bytes that are not UTF-8.
                            emit(json!({"type":"message_start","message":{"role":"assistant"}}));
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"x".repeat(524_288)}}),
                            );
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"|\u{1f9ea} \u{1b}[31mred\u{1b}[0m \"unmatched \u{0} \u{7}|"}}),
                            );
                            {
                                let mut out = std::io::stdout().lock();
                                out.write_all(br#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"bad:"#).unwrap();
                                out.write_all(b"\xff\xfe").unwrap();
                                out.write_all(b":end\"}}\n").unwrap();
                                out.flush().unwrap();
                            }
                            emit(
                                json!({"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"stop","usage":{"input":1,"output":1}}}),
                            );
                            emit(json!({"type":"agent_end"}));
                            active.store(false, Ordering::SeqCst);
                            emit(json!({"type":"agent_settled"}));
                            break;
                        }
                        if abort.load(Ordering::SeqCst) {
                            message("", "aborted");
                        } else if let Some(why) = text.strip_prefix("provider-error:") {
                            // A provider failure Pi reports and does not retry.
                            emit(
                                json!({"type":"message_end","message":{"role":"assistant","content":[],"stopReason":"error","errorMessage":why,"usage":{"input":1,"output":0}}}),
                            );
                        } else if text == "error" {
                            message("", "error");
                        } else if overflowed {
                            failed(UNMATCHED_OVERFLOW);
                        } else if unavailable {
                            failed("503 no_room: the provider is at capacity");
                        } else {
                            emit(json!({"type":"message_start","message":{"role":"assistant"}}));
                            emit(
                                json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"reply:"}}),
                            );
                            message(&format!("reply:{text}"), "stop");
                        }
                        emit(json!({"type":"agent_end"}));
                        let mut queued = queue.lock().unwrap();
                        if !abort.load(Ordering::SeqCst) && !queued.is_empty() {
                            let count = if steering_all.load(Ordering::SeqCst) {
                                queued.len()
                            } else {
                                1
                            };
                            let mut batch = Vec::new();
                            for _ in 0..count {
                                let next = queued.pop_front().unwrap();
                                queue_update(&queued);
                                emit(
                                    json!({"type":"message_start","message":{"role":"user","content":[{"type":"text","text":next}]}}),
                                );
                                batch.push(next);
                            }
                            text = batch.join("\n");
                            continue;
                        }
                        if text == "stranded" {
                            stranded.store(true, Ordering::SeqCst);
                        }
                        active.store(false, Ordering::SeqCst);
                        if text == "compact-tail" {
                            // Threshold compaction still running at the settle
                            // barrier; it ends with no settle after it.
                            compacting.store(true, Ordering::SeqCst);
                            emit(json!({"type":"agent_settled"}));
                            emit(json!({"type":"compaction_start","reason":"threshold"}));
                            std::thread::sleep(Duration::from_millis(300));
                            compacting.store(false, Ordering::SeqCst);
                            emit(
                                json!({"type":"compaction_end","reason":"threshold","result":{"estimatedTokensAfter":9}}),
                            );
                            break;
                        }
                        emit(json!({"type":"agent_settled"}));
                        if text == "late-notify" {
                            std::thread::spawn(|| {
                                std::thread::sleep(Duration::from_millis(30));
                                emit(
                                    json!({"type":"extension_ui_request","method":"notify","message":"background notice"}),
                                );
                            });
                        }
                        break;
                    }
                });
            }
            "steer" => {
                response(&v, json!({}));
                emit(
                    json!({"type":"message_start","message":{"role":"user","content":[{"type":"text","text":v["message"]}]}}),
                );
            }
            "clear_queue" => {
                queue.lock().unwrap().clear();
                response(&v, json!({"steering":[],"followUp":[]}));
            }
            "abort" => {
                abort.store(true, Ordering::SeqCst);
                response(&v, json!({}));
            }
            "extension_ui_response" => {
                if let Some(prompt) = dialog.take() {
                    emit(
                        json!({"type":"extension_ui_request","id":"notice","method":"notify","message":v.to_string()}),
                    );
                    response(&prompt, json!({}));
                }
            }
            _ => response(&v, json!({})),
        }
    }
}
