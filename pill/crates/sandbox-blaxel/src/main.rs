//! `pill-sandbox-blaxel`: Blaxel as a pill sandbox provider.

fn main() {
    let env = pill_sandbox_blaxel::Env::from_process();
    // A panic is still an answer in JSON, and never shows the key.
    pill_sandbox_sdk::json_panics("pill-sandbox-blaxel", env.secrets());
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(|| pill_sandbox_blaxel::main_with(&args, &env)).unwrap_or(1);
    std::process::exit(code);
}
