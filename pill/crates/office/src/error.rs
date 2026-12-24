use thiserror::Error;

/// Why a package could not be read, validated or inspected.
#[derive(Debug, Error, Clone, PartialEq)]
#[non_exhaustive]
pub enum OfficeError {
    /// The bytes are not a readable ZIP archive.
    #[error("not a readable ZIP package: {0}")]
    InvalidZip(String),
    /// The package is an encrypted (OLE/CFB `EncryptedPackage`) or
    /// ZIP-encrypted document; its parts cannot be read without the password.
    #[error("the package is encrypted")]
    Encrypted,
    /// The package is not an OOXML spreadsheet, document or presentation
    /// (or not the kind the operation needs).
    #[error("unsupported package: {0}")]
    UnsupportedPackage(String),
    #[error("too many ZIP entries: {count} (limit {limit})")]
    TooManyEntries { count: usize, limit: usize },
    #[error("entry {entry} is too large: {size} bytes uncompressed (limit {limit})")]
    EntryTooLarge {
        entry: String,
        size: u64,
        limit: u64,
    },
    #[error("package is too large: over {limit} bytes uncompressed in total")]
    TotalTooLarge { limit: u64 },
    #[error("entry {entry} has a suspicious compression ratio {ratio:.1} (limit {limit:.1})")]
    CompressionRatio {
        entry: String,
        ratio: f64,
        limit: f64,
    },
    #[error("entry {entry} declares {declared} bytes but holds more")]
    SizeMismatch { entry: String, declared: u64 },
    #[error("unsafe entry path {0:?}")]
    UnsafePath(String),
    #[error("duplicate entry {0:?}")]
    DuplicateEntry(String),
    #[error("entry {entry} uses an unsupported compression method ({method})")]
    UnsupportedCompression { entry: String, method: String },
    /// An XML part carries a document type declaration or entity declaration
    /// (external entities, entity expansion bombs). OOXML never needs one;
    /// only a bare `<!DOCTYPE name>`, which declares nothing, is let through.
    #[error("XML part {0} declares a DTD or entities, which are refused")]
    XmlDtd(String),
    #[error("XML part {part} holds more than {limit} nodes")]
    XmlTooLarge { part: String, limit: usize },
    #[error("an element of XML part {part} has more than {limit} attributes")]
    XmlTooManyAttributes { part: String, limit: usize },
    /// Two entries share compressed bytes, or an entry runs into the central
    /// directory: a copy-amplification bomb.
    #[error("ZIP entries overlap or run past the central directory")]
    OverlappingEntries,
    /// Data precedes the ZIP (a polyglot file).
    #[error("{offset} bytes precede the ZIP archive")]
    PrependedData { offset: u64 },
    /// Local and central directory headers disagree, or a local header is
    /// hidden outside the central directory.
    #[error("inconsistent ZIP headers: {0}")]
    InconsistentHeaders(String),
    #[error("XML part {part} nests deeper than {limit} elements")]
    XmlTooDeep { part: String, limit: usize },
    #[error("XML part {part} is malformed: {reason}")]
    MalformedXml { part: String, reason: String },
    #[error("required part {0} is missing")]
    MissingPart(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("invalid cell reference or range {0:?}")]
    InvalidReference(String),
    #[error("invalid value: {0}")]
    InvalidValue(String),
}

impl From<zip::result::ZipError> for OfficeError {
    fn from(e: zip::result::ZipError) -> Self {
        OfficeError::InvalidZip(e.to_string())
    }
}
