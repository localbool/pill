//! Load the history repair extension (`history.mjs`) into a Pi process: it
//! repairs what Pi sends the model before every call (results that lost
//! their call, calls that share an id, signatures a provider refused) and
//! never rewrites Pi's session file.
use crate::{HarnessError, process::Command, scratch::ScratchDir};

pub(super) fn configure(cmd: &mut Command) -> Result<ScratchDir, HarnessError> {
    let scratch = ScratchDir::new("pi-history")?;
    let extension = scratch.path().join("zeron-history.mjs");
    std::fs::write(&extension, include_str!("history.mjs"))?;
    cmd.arg("--extension").arg(extension);
    Ok(scratch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configure_loads_the_repair_extension_from_a_scratch_copy() {
        let mut cmd = Command::new("pi");
        let scratch = configure(&mut cmd).unwrap();
        let args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let file = scratch.path().join("zeron-history.mjs");
        assert_eq!(args, ["--extension".to_owned(), file.to_string_lossy().into_owned()]);
        let source = std::fs::read_to_string(&file).unwrap();
        assert_eq!(source, include_str!("history.mjs"));
        assert!(source.contains("pi.on(\"context\""), "it repairs on Pi's context event");
    }
}
