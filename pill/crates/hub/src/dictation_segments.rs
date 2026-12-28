//! Recordings of any length, for dictation ([`crate::dictation`]).
//!
//! - **On disk**: a recording past [`STREAM_MEMORY_MOST`], and the WAV made
//!   of a long one, are kept in a folder of their own under
//!   `<hub_data>/dictation/streams/` ([`KeptDir`]), gone as soon as what
//!   uses it is done. What a hub stopped part-way left there goes as the
//!   next one starts ([`sweep`]), and a move of the hub never carries it.
//!   All of them together take at most [`STREAM_DISK_BUDGET`] ([`Room`]),
//!   from their first byte there until their files are gone.
//! - **Any WAV made 16 kHz mono 16-bit** a few seconds at a time
//!   ([`to_16k`]): what it takes in memory never grows with the recording.
//! - **Segments**: speech models take minutes, not hours, so a longer
//!   recording is cut where it is quietest near each mark ([`segments`]),
//!   and each piece is written down on its own.

use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use pill_proto::dictation::{DICTATION_AUDIO_MOST, PCM_STREAM_MOST};

use crate::dictation::{resample, wav_header, wav_of_pcm, WAV_RATE, WAV_SECONDS};

/// The most of a streamed recording kept in memory: about half a minute of
/// PCM. Past it, the recording goes on on disk.
pub const STREAM_MEMORY_MOST: usize = 1 << 20;

/// How far from its mark a cut may fall, in seconds.
pub const CUT_SLACK_SECS: u64 = 15;

/// How long a window is whose loudness is weighed for a cut, in samples:
/// 50 ms.
const CUT_WINDOW: usize = WAV_RATE as usize / 20;

/// How much of a WAV is made 16 kHz at a time: this many seconds, and never
/// over this many bytes, whatever its rate, channels and samples are.
const BLOCK_SECS: u64 = 10;
const BLOCK_BYTES: u64 = 4 << 20;

/// The most of the hub's disk recordings take together: those coming in,
/// those waiting to be written down, and the WAVs made of them.
pub const STREAM_DISK_BUDGET: u64 = 2 << 30;

/// The most a WAV made of a recording takes: four hours of 16 kHz 16-bit
/// mono, and its header.
pub const WAV_ROOM: u64 = PCM_STREAM_MOST as u64 + 64 * 1024;

// One WAV fits the part of the budget recordings coming in never take.
const _: () = assert!(WAV_ROOM <= STREAM_DISK_BUDGET / 4 && (DICTATION_AUDIO_MOST as u64) < STREAM_DISK_BUDGET / 4);

/// What is said when recordings already take all the disk they may.
pub const NO_ROOM: &str = "the hub has no room for this recording just now: try again in a moment";

/// The folder recordings are kept in while they come and are written down.
pub fn streams_dir(data: &Path) -> PathBuf {
    data.join("dictation").join("streams")
}

/// Removes what a hub stopped part-way left of its recordings, before
/// anything is served.
pub fn sweep(data: &Path) {
    let dir = streams_dir(data);
    let left = std::fs::read_dir(&dir).map(Iterator::count).unwrap_or(0);
    match std::fs::remove_dir_all(&dir) {
        Ok(()) if left > 0 => eprintln!("pill-hub: dictation: recordings left by a hub that stopped are removed count={left}"),
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => eprintln!("pill-hub: dictation: {}: {err}", dir.display()),
    }
}

// --------------------------------------------------------------- disk

/// The disk recordings may take, and what they take of it now.
///
/// Those coming in ([`Room::coming`]) are refused past three quarters of
/// it, so the rest is always there for the WAVs made of them
/// ([`Room::made`]), which wait for each other: whoever holds one asks for
/// no more, so one of them can always go on.
#[derive(Debug)]
pub struct Room {
    most: u64,
    taken: Mutex<Taken>,
    freed: tokio::sync::Notify,
}

#[derive(Debug, Default)]
struct Taken {
    coming: u64,
    made: u64,
}

impl Room {
    pub fn new(most: u64) -> Arc<Room> {
        Arc::new(Room { most, taken: Mutex::default(), freed: tokio::sync::Notify::new() })
    }

    fn taken(&self) -> std::sync::MutexGuard<'_, Taken> {
        self.taken.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// How many bytes are taken now.
    pub fn used(&self) -> u64 {
        let taken = self.taken();
        taken.coming + taken.made
    }

    /// For a recording as it comes: nothing yet ([`Share::grow`]).
    pub fn coming(self: &Arc<Self>) -> Share {
        Share { room: self.clone(), made: false, bytes: 0 }
    }

    /// For a WAV of at most `bytes` (never over a quarter of it all),
    /// waited for until there is room.
    pub async fn made(self: &Arc<Self>, bytes: u64) -> Share {
        let bytes = bytes.min(self.most / 4);
        loop {
            let freed = self.freed.notified();
            tokio::pin!(freed);
            // Listening before it looks: room freed in between is not missed.
            freed.as_mut().enable();
            {
                let mut taken = self.taken();
                if taken.coming + taken.made + bytes <= self.most {
                    taken.made += bytes;
                    return Share { room: self.clone(), made: true, bytes };
                }
            }
            freed.await;
        }
    }
}

/// What one recording, or one WAV, takes of the [`Room`]: given back as it
/// is dropped, once its file is gone.
#[derive(Debug)]
pub struct Share {
    room: Arc<Room>,
    made: bool,
    bytes: u64,
}

impl Share {
    /// `bytes` more, for a recording as it comes; refused where there is no
    /// room.
    pub fn grow(&mut self, bytes: u64) -> Result<(), String> {
        let mut taken = self.room.taken();
        if taken.coming + bytes > self.room.most - self.room.most / 4 || taken.coming + taken.made + bytes > self.room.most {
            return Err(NO_ROOM.into());
        }
        taken.coming += bytes;
        self.bytes += bytes;
        Ok(())
    }

    /// What it takes after all, once its file is written.
    fn settle(&mut self, bytes: u64) {
        let mut taken = self.room.taken();
        let of = if self.made { &mut taken.made } else { &mut taken.coming };
        *of = of.saturating_sub(self.bytes) + bytes;
        self.bytes = bytes;
        drop(taken);
        self.room.freed.notify_waiters();
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        self.settle(0);
    }
}

/// A file or folder to remove, and then the room it took.
#[derive(Debug)]
struct Leaving {
    path: PathBuf,
    /// Given back after the path is gone, as this is dropped.
    share: Option<Share>,
}

impl Drop for Leaving {
    fn drop(&mut self) {
        let _ = if self.path.is_dir() { std::fs::remove_dir_all(&self.path) } else { std::fs::remove_file(&self.path) };
    }
}

/// `leaving` removed off the async workers, wherever it is let go: half a
/// GiB takes a while. With no runtime, or one that stops, here and now.
fn remove(leaving: Option<Leaving>) {
    let Some(leaving) = leaving else { return };
    match tokio::runtime::Handle::try_current() {
        // Never run, it is dropped all the same.
        Ok(runtime) => drop(runtime.spawn_blocking(move || drop(leaving))),
        Err(_) => drop(leaving),
    }
}

/// A folder of one recording's own, this user's alone, removed with all it
/// holds once it is dropped.
#[derive(Debug)]
pub struct KeptDir(Option<Leaving>);

impl KeptDir {
    /// A new one in `base`, which is made if it is not there, for a file
    /// that takes `share` of the disk.
    pub fn new_in(base: &Path, share: Share) -> Result<KeptDir, String> {
        let dir = base.join(crate::keys::random_hex(12)?);
        let mut make = std::fs::DirBuilder::new();
        make.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt as _;
            make.mode(0o700);
        }
        make.create(&dir).map_err(|err| format!("the recording could not be kept on the hub: {err}"))?;
        Ok(KeptDir(Some(Leaving { path: dir, share: Some(share) })))
    }

    /// One made elsewhere (or not made yet), to be removed as this is dropped.
    pub fn over(path: PathBuf) -> KeptDir {
        KeptDir(Some(Leaving { path, share: None }))
    }

    pub fn path(&self) -> &Path {
        self.0.as_ref().map_or(Path::new(""), |leaving| &leaving.path)
    }

    /// Room for `bytes` more in it.
    pub fn grow(&mut self, bytes: u64) -> Result<(), String> {
        match self.0.as_mut().and_then(|leaving| leaving.share.as_mut()) {
            Some(share) => share.grow(bytes),
            None => Ok(()),
        }
    }
}

impl Drop for KeptDir {
    fn drop(&mut self) {
        remove(self.0.take());
    }
}

/// A file made beside a recording (the WAV of it), there or still to be:
/// removed once this is dropped.
#[derive(Debug)]
pub struct KeptFile(Option<Leaving>);

impl KeptFile {
    pub fn new(path: PathBuf, share: Share) -> KeptFile {
        KeptFile(Some(Leaving { path, share: Some(share) }))
    }

    /// Written, it takes `bytes`.
    pub fn settle(&mut self, bytes: u64) {
        if let Some(share) = self.0.as_mut().and_then(|leaving| leaving.share.as_mut()) {
            share.settle(bytes);
        }
    }
}

impl Drop for KeptFile {
    fn drop(&mut self) {
        remove(self.0.take());
    }
}

/// A new file at `path`, this user's alone.
pub fn new_file(path: &Path) -> std::io::Result<std::fs::File> {
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        open.mode(0o600);
    }
    open.open(path)
}

// ---------------------------------------------------------------- WAV

/// Where a WAV's audio is and what it is, as its chunks say.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WavLayout {
    pub tag: u16,
    pub channels: u16,
    pub rate: u32,
    pub bits: u16,
    pub data_at: u64,
    pub data_len: u64,
}

impl WavLayout {
    /// Reads the chunks of a WAV of `total` bytes, up to its audio.
    ///
    /// A `data` chunk whose size runs past the end, or is 0 after its format
    /// (a WAV written as it was recorded, its size never filled in), runs to
    /// the end.
    pub fn read<R: Read + Seek>(r: &mut BufReader<R>, total: u64) -> Result<WavLayout, String> {
        let cut = |err: std::io::Error| err.to_string();
        let mut head = [0u8; 12];
        if total < 12 || r.read_exact(&mut head).is_err() || !crate::dictation::is_wav(&head) {
            return Err("it is not a WAV file".into());
        }
        let mut fmt: Option<(u16, u16, u32, u16)> = None;
        let mut data: Option<(u64, u64)> = None;
        let mut at = 12u64;
        while at + 8 <= total {
            let mut chunk = [0u8; 8];
            r.read_exact(&mut chunk).map_err(cut)?;
            let size = u64::from(u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]));
            let body = at + 8;
            let there = size.min(total - body);
            let mut read = 0u64;
            match &chunk[..4] {
                b"fmt " => {
                    if there < 16 {
                        return Err("its format is cut short".into());
                    }
                    let mut f = [0u8; 26];
                    read = there.min(26);
                    r.read_exact(&mut f[..read as usize]).map_err(cut)?;
                    let u16_at = |at: usize| u16::from_le_bytes([f[at], f[at + 1]]);
                    let mut tag = u16_at(0);
                    if tag == 0xFFFE && read == 26 {
                        // WAVE_FORMAT_EXTENSIBLE: the format is its sub-format's first two bytes.
                        tag = u16_at(24);
                    }
                    fmt = Some((tag, u16_at(2), u32::from_le_bytes([f[4], f[5], f[6], f[7]]), u16_at(14)));
                }
                // A streaming writer's 0: the audio runs to the end.
                b"data" if size == 0 && fmt.is_some() => data = Some((body, total - body)),
                b"data" => data = Some((body, there)),
                _ => {}
            }
            if fmt.is_some() && data.is_some() {
                break;
            }
            // Chunks are padded to an even length.
            at = body + size + (size & 1);
            if at >= total {
                break;
            }
            r.seek_relative((at - body - read) as i64).map_err(cut)?;
        }
        let (tag, channels, rate, bits) = fmt.ok_or("it has no format")?;
        let (data_at, data_len) = data.ok_or("it holds no audio")?;
        Ok(WavLayout { tag, channels, rate, bits, data_at, data_len })
    }

    /// How long it is, in seconds, whatever its samples are; none where its
    /// format says nothing of it.
    pub fn seconds(&self) -> Option<f64> {
        let a_second = f64::from(self.rate) * f64::from(self.channels) * f64::from(self.bits) / 8.0;
        (a_second > 0.0).then_some(self.data_len as f64 / a_second)
    }

    /// How many bytes one sample is, where the hub reads it itself: integer
    /// PCM of 8, 16, 24 or 32 bits and float of 32 or 64, any rate and up to
    /// 16 channels.
    pub fn width(&self) -> Result<usize, String> {
        let WavLayout { tag, channels, rate, bits, .. } = *self;
        if channels == 0 || channels > 16 {
            return Err(format!("it has {channels} channels"));
        }
        if !(1_000..=384_000).contains(&rate) {
            return Err(format!("its rate is {rate} Hz"));
        }
        match (tag, bits) {
            (1, 8 | 16 | 24 | 32) | (3, 32 | 64) => Ok(usize::from(bits / 8)),
            (1, _) => Err(format!("it is {bits}-bit PCM")),
            _ => Err(format!("its sample format ({tag:#06x}, {bits}-bit) is not PCM or float")),
        }
    }

    /// `data`'s whole frames as samples in -1..=1, the channels averaged
    /// into one. `width` is [`WavLayout::width`]'s.
    pub fn mono(&self, width: usize, data: &[u8]) -> Vec<f32> {
        let tag = self.tag;
        let sample = |s: &[u8]| -> f32 {
            match (tag, width) {
                (1, 1) => (f32::from(s[0]) - 128.0) / 128.0,
                (1, 2) => f32::from(i16::from_le_bytes([s[0], s[1]])) / 32_768.0,
                (1, 3) => (i32::from_le_bytes([0, s[0], s[1], s[2]]) >> 8) as f32 / 8_388_608.0,
                (1, _) => i32::from_le_bytes([s[0], s[1], s[2], s[3]]) as f32 / 2_147_483_648.0,
                (_, 4) => f32::from_le_bytes([s[0], s[1], s[2], s[3]]),
                _ => f64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]) as f32,
            }
        };
        data.chunks_exact(width * usize::from(self.channels))
            .map(|f| {
                let one = f.chunks_exact(width).map(sample).sum::<f32>() / f32::from(self.channels);
                if one.is_finite() { one.clamp(-1.0, 1.0) } else { 0.0 }
            })
            .collect()
    }
}

/// Any WAV of `total` bytes the hub reads made the 16 kHz mono 16-bit one a
/// runner takes, written to `out`: [`BLOCK_SECS`] at a time and never over
/// [`BLOCK_BYTES`], so neither its length nor its format says what it takes
/// in memory. Cut at [`WAV_SECONDS`]. How many bytes of samples it wrote.
pub fn to_16k<R: Read + Seek, W: Write + Seek>(r: R, total: u64, out: &mut W) -> Result<u32, String> {
    let said = |err: std::io::Error| err.to_string();
    let mut r = BufReader::new(r);
    let layout = WavLayout::read(&mut r, total)?;
    let width = layout.width()?;
    let frame = (width * usize::from(layout.channels)) as u64;
    let rate = u64::from(layout.rate);
    let mut left = (layout.data_len / frame).min(rate * u64::from(WAV_SECONDS));
    r.seek(SeekFrom::Start(layout.data_at)).map_err(said)?;
    out.write_all(&wav_header(WAV_RATE, 0)).map_err(said)?;
    let mut data = 0u32;
    let mut bytes = Vec::new();
    // Whole samples of 16 kHz to a block, where one that long fits: 441
    // frames of 44.1 kHz are 160.
    let step = rate / gcd(rate, u64::from(WAV_RATE));
    let block = (rate * BLOCK_SECS).min((BLOCK_BYTES / frame).max(1));
    let block = if block >= step { block - block % step } else { block };
    let mut done = 0u64;
    let made_by = |frames: u64| frames * u64::from(WAV_RATE) / rate;
    while left > 0 {
        let frames = left.min(block);
        bytes.resize((frames * frame) as usize, 0);
        r.read_exact(&mut bytes).map_err(said)?;
        let mut samples = resample(&layout.mono(width, &bytes), layout.rate, WAV_RATE);
        // As many as the time it stands for, whatever the rates' ratio rounds to.
        let last = samples.last().copied().unwrap_or_default();
        samples.resize((made_by(done + frames) - made_by(done)) as usize, last);
        done += frames;
        let pcm: Vec<u8> = samples.iter().flat_map(|s| ((s.clamp(-1.0, 1.0) * 32_767.0).round() as i16).to_le_bytes()).collect();
        out.write_all(&pcm).map_err(said)?;
        data += pcm.len() as u32;
        left -= frames;
    }
    if data == 0 {
        return Err("it holds no audio".into());
    }
    out.seek(SeekFrom::Start(0)).map_err(said)?;
    out.write_all(&wav_header(WAV_RATE, data)).map_err(said)?;
    out.flush().map_err(said)?;
    Ok(data)
}

/// The greatest number that divides both.
fn gcd(a: u64, b: u64) -> u64 {
    if b == 0 { a } else { gcd(b, a % b) }
}

/// The 16 kHz mono 16-bit samples of a WAV on disk a runner takes as it is
/// ([`crate::dictation::canonical_wav`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PcmFile {
    pub path: PathBuf,
    /// Where its samples begin, in bytes.
    pub at: u64,
    /// How many samples it holds.
    pub samples: u64,
}

impl PcmFile {
    /// The file at `path`, where it is such a WAV: its first 64 KiB say so.
    pub fn open(path: &Path) -> std::io::Result<Option<PcmFile>> {
        let file = std::fs::File::open(path)?;
        let total = file.metadata()?.len();
        let mut head = Vec::new();
        file.take(64 * 1024).read_to_end(&mut head)?;
        Ok(crate::dictation::canonical_data(&head, total).map(|(at, len)| PcmFile { path: path.to_path_buf(), at, samples: len / 2 }))
    }

    /// The samples in `range` as a WAV of their own.
    pub fn wav(&self, range: Range<u64>) -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(&self.path)?;
        file.seek(SeekFrom::Start(self.at + range.start * 2))?;
        let mut pcm = vec![0u8; ((range.end - range.start) * 2) as usize];
        file.read_exact(&mut pcm)?;
        Ok(wav_of_pcm(WAV_RATE, &pcm))
    }

    /// Cut into segments of about `target_secs` ([`segments`]).
    pub fn segments(&self, target_secs: u64) -> std::io::Result<Vec<Range<u64>>> {
        segments(&mut std::fs::File::open(&self.path)?, self.at, self.samples, target_secs)
    }
}

/// `samples` 16-bit samples beginning at byte `at` of `r`, cut into segments
/// of about `target_secs`, in order and with nothing between them. Each cut
/// is the middle of the quietest 50 ms within [`CUT_SLACK_SECS`] of its
/// mark (the nearest to it, of windows as quiet), so a word is not cut in
/// two. No segment is longer than the target and that slack, and the last
/// is never shorter than the slack, unless it is the only one.
pub fn segments<R: Read + Seek>(r: &mut R, at: u64, samples: u64, target_secs: u64) -> std::io::Result<Vec<Range<u64>>> {
    let rate = u64::from(WAV_RATE);
    let (target, slack) = (target_secs * rate, CUT_SLACK_SECS * rate);
    let mut out = Vec::new();
    let mut from = 0u64;
    while samples - from > target + slack {
        let mark = from + target;
        let window = mark - slack..(mark + slack).min(samples - slack);
        let cut = quietest(r, at, window, mark)?;
        out.push(from..cut);
        from = cut;
    }
    out.push(from..samples);
    Ok(out)
}

/// The middle of the quietest [`CUT_WINDOW`] in `range`: of those as quiet,
/// the nearest to `mark`.
fn quietest<R: Read + Seek>(r: &mut R, at: u64, range: Range<u64>, mark: u64) -> std::io::Result<u64> {
    let mut pcm = vec![0u8; ((range.end - range.start) * 2) as usize];
    r.seek(SeekFrom::Start(at + range.start * 2))?;
    r.read_exact(&mut pcm)?;
    let best = pcm
        .as_chunks::<{ CUT_WINDOW * 2 }>()
        .0
        .iter()
        .enumerate()
        .map(|(n, window)| {
            let middle = range.start + (n * CUT_WINDOW + CUT_WINDOW / 2) as u64;
            // The sum of squares orders windows of one length as their RMS does.
            let loud: u64 = window.as_chunks::<2>().0.iter().map(|s| u64::from(i16::from_le_bytes(*s).unsigned_abs()).pow(2)).sum();
            (loud, middle.abs_diff(mark), middle)
        })
        .min();
    Ok(best.map_or(mark, |(_, _, middle)| middle))
}

/// The end of what was written down so far, at most `most` characters,
/// from the start of a word: what the next segment is told came before it.
pub fn tail_of(text: &str, most: usize) -> &str {
    let text = text.trim();
    let count = text.chars().count();
    if count <= most {
        return text;
    }
    let from = text.char_indices().nth(count - most).map_or(0, |(at, _)| at);
    let tail = &text[from..];
    // Within a word, from the next one; one word longer than this, as it is cut.
    match tail.find(char::is_whitespace) {
        Some(space) if !text[..from].ends_with(char::is_whitespace) => tail[space..].trim_start(),
        _ => tail.trim_start(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    const RATE: usize = WAV_RATE as usize;

    /// `secs` of a loud tone's samples.
    fn loud(secs: usize) -> Vec<i16> {
        (0..secs * RATE).map(|i| if i % 40 < 20 { 9_000 } else { -9_000 }).collect()
    }

    fn cut(pcm: &[i16], target: u64) -> Vec<Range<u64>> {
        // Not at the start of the file, as in a WAV.
        let mut bytes = vec![0xAAu8; 44];
        bytes.extend(pcm.iter().flat_map(|s| s.to_le_bytes()));
        segments(&mut Cursor::new(bytes), 44, pcm.len() as u64, target).unwrap()
    }

    /// Segments follow on one another over the whole recording, each at most
    /// the target and the slack, the last no scrap; a cut falls in the
    /// quietest place near its mark, so never within a word beside a pause.
    #[test]
    fn a_long_recording_is_cut_where_it_is_quiet_near_each_mark() {
        let mut pcm = loud(200);
        let quiet = |pcm: &mut Vec<i16>, at: f64, secs: f64, level: i16| {
            let from = (at * RATE as f64) as usize;
            pcm[from..from + (secs * RATE as f64) as usize].iter_mut().for_each(|s| *s = s.signum() * level);
        };
        quiet(&mut pcm, 52.0, 0.4, 30); // a pause 8 s before the first mark
        quiet(&mut pcm, 66.0, 0.4, 900); // a louder one, nearer it
        quiet(&mut pcm, 30.0, 1.0, 0); // silence out of reach
        let cuts = cut(&pcm, 60);
        assert_eq!((cuts[0].start, cuts.last().unwrap().end), (0, pcm.len() as u64));
        assert!(cuts.windows(2).all(|w| w[0].end == w[1].start), "nothing lost, nothing twice: {cuts:?}");
        let secs = |samples: u64| samples as f64 / RATE as f64;
        assert!((52.0..52.4).contains(&secs(cuts[0].end)), "in the pause: {}", secs(cuts[0].end));
        for (n, segment) in cuts.iter().enumerate() {
            let long = secs(segment.end - segment.start);
            assert!((15.0..=75.0).contains(&long), "segment {n} is {long} s");
        }
        // With nothing quieter anywhere, at the mark.
        assert!((secs(cut(&loud(100), 60)[0].end) - 60.0).abs() < 0.05);
        // No longer than the target and the slack: one, whole.
        assert_eq!(cut(&loud(75), 60), std::slice::from_ref(&(0..75 * RATE as u64)));
        // Just past it, the last is still no scrap.
        let just = cut(&loud(76), 60);
        assert_eq!(just.len(), 2);
        assert!(secs(just[1].end - just[1].start) >= 15.0, "{just:?}");
        assert_eq!(cut(&[], 60), std::slice::from_ref(&(0..0)));
    }

    /// A WAV of any kind is made 16 kHz mono a block at a time: as long as
    /// it was to the sample, and no seam where the blocks meet.
    #[test]
    fn a_wav_is_made_16k_in_blocks_with_no_seam() {
        // 25.5 s of a 200 Hz tone at 44.1 kHz, stereo, 16-bit.
        let frames = 44_100 * 51 / 2;
        let data: Vec<u8> = (0..frames).flat_map(|i| [((i as f64 * 200.0 * std::f64::consts::TAU / 44_100.0).sin() * 10_000.0) as i16; 2]).flat_map(i16::to_le_bytes).collect();
        let mut wav = wav_header(44_100, data.len() as u32).to_vec();
        wav[22] = 2;
        wav[28..32].copy_from_slice(&(44_100u32 * 4).to_le_bytes());
        wav[32] = 4;
        wav.extend_from_slice(&data);
        let mut out = Cursor::new(Vec::new());
        let made = to_16k(Cursor::new(&wav), wav.len() as u64, &mut out).unwrap();
        let out = out.into_inner();
        assert_eq!(made as usize, 408_000 * 2, "25.5 s");
        assert!(crate::dictation::canonical_wav(&out));
        let samples: Vec<i32> = out[44..].as_chunks::<2>().0.iter().map(|s| i32::from(i16::from_le_bytes(*s))).collect();
        // A 200 Hz tone moves at most about 785 a sample at this level.
        assert!(samples.windows(2).all(|w| (w[1] - w[0]).abs() < 1_200), "a click where two blocks meet");
        // Its length is said by its header, whatever its samples are.
        let layout = WavLayout::read(&mut BufReader::new(Cursor::new(&wav)), wav.len() as u64).unwrap();
        assert!((layout.seconds().unwrap() - 25.5).abs() < 1e-9);
        assert_eq!(WavLayout { rate: 0, ..layout }.seconds(), None);
    }

    /// A reader that says the most it was asked for at once.
    struct Asked<R>(R, usize);

    impl<R: Read> Read for Asked<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.1 = self.1.max(buf.len());
            self.0.read(buf)
        }
    }

    impl<R: Seek> Seek for Asked<R> {
        fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
            self.0.seek(to)
        }
    }

    /// What a WAV takes in memory is bounded by bytes, not seconds: 384 kHz
    /// of 16 channels of 64-bit float was 490 MB a block. Its length stays
    /// right to the sample all the same, at a rate no block is whole at too.
    #[test]
    fn the_widest_wav_is_made_16k_in_small_blocks_and_keeps_its_length() {
        for (rate, channels, bits, tag, frames) in [(384_000u32, 16u16, 64u16, 3u16, 192_000usize), (383_999, 16, 64, 3, 100_000), (44_101, 2, 16, 1, 1_300_000)] {
            let frame = usize::from(channels) * usize::from(bits / 8);
            let mut wav = wav_header(rate, (frames * frame) as u32).to_vec();
            wav[20..22].copy_from_slice(&tag.to_le_bytes());
            wav[22..24].copy_from_slice(&channels.to_le_bytes());
            wav[28..32].copy_from_slice(&(rate * frame as u32).to_le_bytes());
            wav[32..34].copy_from_slice(&(frame as u16).to_le_bytes());
            wav[34..36].copy_from_slice(&bits.to_le_bytes());
            wav.resize(44 + frames * frame, 0);
            let mut asked = Asked(Cursor::new(&wav), 0);
            let mut out = Cursor::new(Vec::new());
            let made = to_16k(&mut asked, wav.len() as u64, &mut out).unwrap();
            assert_eq!(u64::from(made), frames as u64 * 16_000 / u64::from(rate) * 2, "{rate} Hz");
            assert!(asked.1 as u64 <= BLOCK_BYTES, "{rate} Hz: {} bytes at once", asked.1);
        }
    }

    /// Recordings coming in are refused past their part of the disk, a WAV
    /// waits for room, and what each took is free once its file is gone.
    #[tokio::test]
    async fn recordings_take_no_more_disk_than_there_is_and_give_it_back() {
        let base = std::env::temp_dir().join(format!("pill-room-{}", std::process::id()));
        let room = Room::new(1_000);
        let mut one = KeptDir::new_in(&base, room.coming()).unwrap();
        one.grow(700).unwrap();
        let mut two = room.coming();
        assert_eq!(two.grow(51).unwrap_err(), NO_ROOM, "a quarter is kept for the WAVs made of them");
        two.grow(50).unwrap();
        let wav = one.path().join("speech.16k.wav");
        std::fs::write(&wav, b"RIFF").unwrap();
        let mut made = KeptFile::new(wav.clone(), room.made(9_999).await);
        assert_eq!(room.used(), 1_000, "a WAV of any length fits what is kept for one");
        // Another waits until the first says what it took, or goes.
        let waiting = tokio::spawn({
            let room = room.clone();
            async move { room.made(200).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        assert!(!waiting.is_finished());
        made.settle(50);
        let other = waiting.await.unwrap();
        assert_eq!(room.used(), 1_000);
        drop((made, other, two));
        let dir = one.path().to_path_buf();
        for _ in 0..500 {
            if room.used() == 700 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(room.used() == 700 && !wav.exists() && dir.exists());
        drop(one);
        for _ in 0..500 {
            if room.used() == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(room.used() == 0 && !dir.exists(), "its room is given back once its files are gone");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn what_came_before_a_segment_is_its_last_words() {
        assert_eq!(tail_of("one two three", 200), "one two three");
        assert_eq!(tail_of("one two three", 9), "two three");
        assert_eq!(tail_of("one two three", 8), "three", "never half a word");
        assert_eq!(tail_of("  ", 5), "");
        assert_eq!(tail_of("\u{e9}\u{e9}\u{e9} \u{fc}\u{fc}", 4), "\u{fc}\u{fc}");
        // Written with no spaces, it is cut by characters.
        assert_eq!(tail_of("\u{4f60}\u{597d}\u{4e16}\u{754c}", 2), "\u{4e16}\u{754c}");
    }

    #[test]
    fn a_kept_folder_goes_with_what_uses_it_and_the_sweep_takes_what_was_left() {
        let data = std::env::temp_dir().join(format!("pill-kept-{}", std::process::id()));
        let base = streams_dir(&data);
        let room = Room::new(STREAM_DISK_BUDGET);
        let kept = KeptDir::new_in(&base, room.coming()).unwrap();
        new_file(&kept.path().join("speech.wav")).unwrap().write_all(b"x").unwrap();
        assert!(new_file(&kept.path().join("speech.wav")).is_err(), "never over one that is there");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!((mode(kept.path()), mode(&kept.path().join("speech.wav"))), (0o700, 0o600), "this user's alone");
        }
        let path = kept.path().to_path_buf();
        drop(kept);
        assert!(!path.exists() && base.exists());
        // A hub killed as it was: the next one's start takes it.
        std::mem::forget(KeptDir::new_in(&base, room.coming()).unwrap());
        sweep(&data);
        assert!(!base.exists());
        sweep(&data);
        let _ = std::fs::remove_dir_all(&data);
    }
}
