//! `pill-sandbox-modal`: Modal as a pill sandbox provider.

use pill_sandbox_sdk::{codes, redact_secrets, Fail};

fn main() {
    let env = pill_sandbox_modal::Env::from_process();
    // A panic is still an answer in JSON, and never shows the token, nor a
    // key learned after this hook was set (the command router's JWT): the
    // keys are read when it panics, not now.
    let known = env.secrets();
    std::panic::set_hook(Box::new(move |info| {
        let mut held = known.clone();
        held.extend(pill_sandbox_modal::learned());
        let held: Vec<&str> = held.iter().map(String::as_str).collect();
        let said = redact_secrets(&info.to_string(), &held);
        println!("{}", Fail::new(1, codes::INTERNAL, format!("pill-sandbox-modal failed: {said}")).json());
    }));
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| pill_sandbox_modal::main_with(&args, &env))).unwrap_or(1);
    std::process::exit(code);
}
