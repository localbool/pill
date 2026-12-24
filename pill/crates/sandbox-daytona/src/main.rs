//! `pill-sandbox-daytona`: daytona.io as a pill sandbox provider.

fn main() {
    let env = pill_sandbox_daytona::Env::from_process();
    // A panic is still an answer in JSON, and never shows the key.
    pill_sandbox_sdk::json_panics("pill-sandbox-daytona", env.secrets());
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(|| pill_sandbox_daytona::main_with(&args, &env)).unwrap_or(1);
    std::process::exit(code);
}
