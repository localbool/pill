//! `pill-shim`, as `pill/crates/shim` builds it: see `pill/docs/shim.md`.

fn main() {
    std::process::exit(pill_shim::cli::main(std::env::args_os()));
}
