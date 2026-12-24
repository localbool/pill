//! `pill-sandbox-sprites`: Fly.io Sprites (Sprites 2) as a pill sandbox provider.

fn main() {
    let env = pill_sandbox_sprites::Env::from_process();
    // A panic is still an answer in JSON, and never shows the token.
    pill_sandbox_sdk::json_panics("pill-sandbox-sprites", env.secrets());
    let args = pill_sandbox_sdk::args::from_process();
    let code = std::panic::catch_unwind(|| pill_sandbox_sprites::main_with(&args, &env)).unwrap_or(1);
    std::process::exit(code);
}
