//! `pill-sandbox-morph`: Morph Cloud as a pill sandbox provider.

fn main() {
    let env = pill_sandbox_morph::Env::from_process();
    // A panic is still an answer in JSON, and never shows the key.
    pill_sandbox_sdk::json_panics("pill-sandbox-morph", env.key.iter().cloned().collect());
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(|| pill_sandbox_morph::main_with(&args, &env)).unwrap_or(1);
    std::process::exit(code);
}
