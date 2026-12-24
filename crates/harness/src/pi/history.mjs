// Repairs the history Pi sends the model, before every model call, without
// touching Pi's session file. Pi's own pass (`transformMessages`) already
// drops another model's thinking and answers a tool call left without a
// result; what reaches a provider can still be refused turn after turn:
//
// - a tool result with no call before it (its call sat in a turn that ended
//   in an error or was aborted, which Pi leaves out of the request), or a
//   second result for one call: Anthropic's `unexpected tool_use_id`;
// - a result that only follows a later message (a steer, a note), which
//   Pi's pass answers with a stand-in first, leaving the real one orphaned;
// - two calls with one id: `tool_use ids must be unique`;
// - a call with no id or no name, which no provider accepts;
// - thinking signed for another account or route behind the same model
//   name: once a turn has ended on a signature refusal, signatures of the
//   turns before that turn's own tool loop are dropped (and an OpenAI
//   Responses call id loses its `|fc_…` or `|ctc_…` item half with them,
//   as Pi sends another model's call), so the next request goes without
//   them. In the refused loop itself, OpenAI Responses turns are stripped
//   the same way, reasoning and item ids together, so no call is left
//   pairing with reasoning that is gone. Its Anthropic and Gemini turns
//   keep their signatures: Anthropic wants the loop's last turn to start
//   with its thinking, and Gemini wants the loop's calls signed. If the bad
//   signature is in one of those the same refusal comes back, and the
//   engine retires the session after two.
//
// - media a provider refused (an image too large, too many, one it cannot
//   read): once a turn has ended on such a refusal, every image sent
//   before it goes as a short note instead, so the conversation carries on
//   without it rather than being refused again until it is compacted or
//   retired. Images sent after the refusal go as they are. A request Pi
//   reads as too long for the context (`request_too_large`, a 413) is
//   compacted by Pi itself, into a summary that carries no images.
//
// Not repaired here: `Invalid assistant tool calls` from a turn with too
// many parallel calls; the engine retires a session that keeps meeting it.
//
// Every change is decided by the history alone, and a stand-in result is
// the same each time, so a repaired request reads the same on every call.
// It is still a changed context to Pi, which then sends its system prompt
// and tool list as one leading head: a later change to the tool set or the
// prompt rewrites that head and misses the provider's prompt cache for the
// whole request, where an unrepaired session would only append.

/** What a stand-in result says. */
export const ABORTED = "aborted: this tool call has no result (the turn ended before it finished)";

/** A refusal of signed reasoning, lowercase. */
const SIGNATURE_REFUSED = [
  "invalid `signature` in `thinking`",
  "invalid signature in thinking",
  "blocks in the latest assistant message cannot be modified",
  "invalid_encrypted_content",
  "encrypted content could not be",
  "missing a thought_signature",
  "corrupted thought signature",
  "invalid thought signature",
];

/** What an image refused by its provider is sent as instead. */
export const MEDIA_TRIMMED = "[image left out: the model's provider refused the images this conversation carried]";

/**
 * A provider's refusal of the media a request carries, lowercase: the
 * image itself, never the context's length (Pi compacts for that).
 */
const MEDIA_REFUSED = [
  // Anthropic Messages.
  "image exceeds",
  "image dimensions exceed",
  "too many images",
  "could not process image",
  "image does not match the provided media type",
  // OpenAI.
  "does not represent a valid image",
  "unsupported image",
  "image_parse_error",
  "invalid_image",
  // Gemini and Vertex.
  "unable to process input image",
  "provided image is not valid",
  "the provided file is malformed or corrupted and could not be decoded",
  "unable to process input: the file or media data is empty, corrupted, or malformed",
];

/** Pi's OpenAI Responses APIs: a call pairs with its reasoning by item id. */
const RESPONSES_APIS = new Set(["openai-responses", "openai-codex-responses", "azure-openai-responses"]);

function signatureRefused(message) {
  if (message?.role !== "assistant" || message.stopReason !== "error") return false;
  const error = String(message.errorMessage ?? "").toLowerCase();
  return SIGNATURE_REFUSED.some((said) => error.includes(said));
}

function mediaRefused(message) {
  if (message?.role !== "assistant" || message.stopReason !== "error") return false;
  const error = String(message.errorMessage ?? "").toLowerCase();
  return MEDIA_REFUSED.some((said) => error.includes(said));
}

/** `message` with each image it carries sent as [`MEDIA_TRIMMED`]. */
function withoutMedia(message) {
  if (message?.role === "assistant" || !Array.isArray(message?.content)) return message;
  if (!message.content.some((block) => block?.type === "image")) return message;
  const content = message.content.map((block) => (block?.type === "image" ? { type: "text", text: MEDIA_TRIMMED } : block));
  return { ...message, content };
}

/**
 * An OpenAI Responses call id without its item half: `|fc_…` for a
 * `function_call`, `|ctc_…` for a `custom_tool_call` (Pi's codemode).
 */
function withoutItemId(id) {
  const bar = id.indexOf("|");
  return bar > 0 && /^(?:fc|ctc)_/.test(id.slice(bar + 1)) ? id.slice(0, bar) : id;
}

/** A turn Pi leaves out of the request. */
function skipped(message) {
  return message.stopReason === "error" || message.stopReason === "aborted";
}

function isCall(block) {
  return block?.type === "toolCall";
}

function unsigned(message) {
  let changed = false;
  const content = [];
  for (const block of message.content) {
    if (block?.type === "thinking") {
      changed = true;
      continue;
    }
    if ((isCall(block) && "thoughtSignature" in block) || (block?.type === "text" && "textSignature" in block)) {
      const { thoughtSignature: _t, textSignature: _s, ...rest } = block;
      content.push(rest);
      changed = true;
      continue;
    }
    content.push(block);
  }
  return changed ? { ...message, content } : message;
}

/**
 * The repaired history, or `messages` itself when nothing needed repair.
 * @param {any[]} messages Pi's `AgentMessage`s, as the `context` event has them.
 */
export function repairHistory(messages) {
  if (!Array.isArray(messages)) return messages;
  let changed = false;
  // Signatures from before the last signature refusal's own tool loop
  // (from its last user message on) are not sent again, nor those of the
  // loop's OpenAI Responses turns.
  //
  // The loop starts at the last `role: "user"` message only. Pi's own
  // entries that it turns into user messages after this event (`custom`,
  // `bashExecution`, `branchSummary`, `compactionSummary`) still carry
  // their own role here and are walked past, so the loop can reach back
  // further than the provider would see it. That errs toward keeping
  // signatures: a bad one kept brings the same refusal back, and the
  // engine retires the session after two.
  let unsignBefore = -1;
  let refusedAt = -1;
  // Images from before the last media refusal are not sent again.
  let mediaRefusedAt = -1;
  messages.forEach((message, index) => {
    if (mediaRefused(message)) mediaRefusedAt = index;
    if (signatureRefused(message)) {
      let loop = index;
      while (loop > 0 && messages[loop - 1]?.role !== "user") loop -= 1;
      unsignBefore = loop > 0 ? loop - 1 : -1;
      refusedAt = index;
    }
  });

  const out = [];
  const seenIds = new Set();
  // Calls of the last kept assistant turn still owed a result, by the id
  // its results carry: each a queue, for two calls that shared one id.
  let open = new Map();
  let openAt = 0;
  // Messages that came between a call and its result, kept until the
  // results are in so each result still follows its call.
  let held = [];

  const close = () => {
    for (const calls of open.values()) {
      for (const call of calls) {
        out.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: ABORTED }],
          isError: true,
          timestamp: openAt,
        });
        changed = true;
      }
    }
    open = new Map();
    out.push(...held);
    held = [];
  };

  messages.forEach((original, index) => {
    let message = original;
    if (index < mediaRefusedAt) {
      message = withoutMedia(message);
      if (message !== original) changed = true;
    }
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      const unsign = index < unsignBefore || (index < refusedAt && RESPONSES_APIS.has(message.api));
      if (unsign) {
        const stripped = unsigned(message);
        if (stripped !== message) {
          message = stripped;
          changed = true;
        }
      }
      close();
      if (skipped(message)) {
        out.push(message);
        return;
      }
      const content = [];
      let dropped = false;
      let renamed = false;
      for (const block of message.content) {
        if (!isCall(block)) {
          content.push(block);
          continue;
        }
        if (typeof block.id !== "string" || !block.id || typeof block.name !== "string" || !block.name) {
          dropped = true;
          continue;
        }
        let id = unsign ? withoutItemId(block.id) : block.id;
        if (seenIds.has(id)) {
          // Same input, same name: the repaired request never changes. The
          // `|fc_…`/`|ctc_…` item half goes: a renamed call pairs with no item.
          const base = `${withoutItemId(block.id).slice(0, 40)}_r${index}_${content.length}`;
          id = base;
          for (let n = 1; seenIds.has(id); n += 1) id = `${base}_${n}`;
        }
        if (id !== block.id) renamed = true;
        seenIds.add(id);
        const queue = open.get(block.id) ?? [];
        queue.push({ id, name: block.name });
        open.set(block.id, queue);
        content.push(id === block.id ? block : { ...block, id });
      }
      if (dropped || renamed) {
        changed = true;
        if (content.length === 0) {
          open = new Map();
          return;
        }
        message = { ...message, content };
      }
      openAt = typeof message.timestamp === "number" ? message.timestamp : 0;
      out.push(message);
      return;
    }
    if (message?.role === "toolResult") {
      const queue = open.get(message.toolCallId);
      const call = queue?.shift();
      if (!call) {
        changed = true; // no call before it, or its call is answered
        return;
      }
      if (queue.length === 0) open.delete(message.toolCallId);
      out.push(call.id === message.toolCallId ? message : { ...message, toolCallId: call.id });
      if (call.id !== message.toolCallId) changed = true;
      if (open.size === 0) {
        out.push(...held);
        held = [];
      }
      return;
    }
    if (open.size > 0) {
      held.push(message);
      if (message?.role !== "system") changed = true;
      return;
    }
    out.push(message);
  });
  close();
  return changed ? out : messages;
}

export default function (pi) {
  pi.on("context", (event) => {
    const messages = repairHistory(event.messages);
    if (messages !== event.messages) return { messages };
  });
}
