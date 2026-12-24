//! `pill-coalition-worker --socket PATH --token-file PATH [--parent-pid PID]`:
//! one coalition worker (see `pill_coalition::worker`).

#[cfg(unix)]
fn main() {
    std::process::exit(pill_coalition::run_worker_from_args(
        std::env::args_os().skip(1),
    ));
}

#[cfg(not(unix))]
fn main() {
    eprintln!("pill-coalition-worker: Unix only");
    std::process::exit(2);
}
