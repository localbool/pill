// A recording streamed while the member speaks (`dictationBegin`): the numbers both sides hold to. No imports, so the
// app's audio worklet bundles them alone.

/** The rate of the PCM a recording is streamed at: the one the hub takes (`PCM_STREAM_RATE`). */
export const DICTATION_PCM_RATE = 16_000;
/** The most audio one piece of a streamed recording carries, decoded, as the hub says (`DICTATION_CHUNK_MOST`). */
export const DICTATION_CHUNK_MOST = 256 * 1024;
/** The longest a recording streamed to a hub that says `DICTATION_CHUNKED_AUDIO` is, in seconds (`PCM_STREAM_SECONDS`). */
export const DICTATION_STREAM_SECONDS = 14_400;
/** The longest a recording streamed to any other hub is, in seconds: it drops one past that. */
export const DICTATION_STREAM_SECONDS_OLDER = 600;
/**
 * The feature a hub says when it takes a recording of any length in pieces (`dictation_begin`): as PCM, or as the
 * browser recorded it with its `mime_type`. Said in the welcome, so a mic pressed knows it without asking. A hub that
 * did not say so reads no `mime_type` and would take the pieces for PCM: never send it one.
 */
export const DICTATION_CHUNKED_AUDIO = "dictation_chunked_audio";
