// A recording streamed while the member speaks (`dictationBegin`): the numbers both sides hold to. No imports, so the
// app's audio worklet bundles them alone.

/** The rate of the PCM a recording is streamed at: the one the hub takes (`PCM_STREAM_RATE`). */
export const DICTATION_PCM_RATE = 16_000;
/** The most PCM one piece of a streamed recording carries, decoded, as the hub says (`DICTATION_CHUNK_MOST`). */
export const DICTATION_CHUNK_MOST = 256 * 1024;
