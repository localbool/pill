//! `pill-sandbox-boxd`: boxd as a pill sandbox provider.

fn main() {
    // A panic is still an answer in JSON, and never shows a secret held.
    pill_sandbox_boxd::held::json_panics("pill-sandbox-boxd");
    let env = pill_sandbox_boxd::Env::from_process();
    if let Some(raw) = &env.credential {
        pill_sandbox_boxd::held::hold(raw);
    }
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(|| pill_sandbox_boxd::main_with(&args, &env)).unwrap_or(1);
    std::process::exit(code);
}
