//! `pill-shim`: see the library's documentation and `pill/docs/shim.md`.

fn main() {
    std::process::exit(pill_shim::cli::main(std::env::args_os()));
}
