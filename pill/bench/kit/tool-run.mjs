// What a `tool_run` call ran, read as the hub reads it, and what Pi's
// `pill_call_tool` ran, read as Pi's bridge reads it: one reader of each for
// every bench and live check, so none of them drifts from what ran.

/**
 * The tool a `tool_run`'s arguments name, as sent: its `name`, or its `tool`
 * where the `name` is left out, null or blank (`pill_proto::tool_run::name_key_in`).
 * A `name` of any other kind is never passed over, so it names nothing. Null
 * when neither says a tool.
 */
export function ranName(args) {
  const says = (v) => typeof v === "string" && v.trim() !== "";
  if (says(args?.name)) return args.name;
  const unnamed = args?.name == null || typeof args.name === "string";
  return unnamed && says(args?.tool) ? args.tool : null;
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** What a `tool_run`'s arguments hold for the tool it ran, as sent: the first of `args`, `input` and `arguments` that is there and not null (`pill_proto::tool_run::args_key_in`). */
const sentArgs = (args) => args?.args ?? args?.input ?? args?.arguments ?? null;

/**
 * The arguments a `tool_run` gave the tool it ran, as the hub reads them
 * (`pill_proto::tool_run::run_args`): an object, or the JSON text of one; `{}`
 * where none were given. Null where the hub refuses the call for them (a list,
 * a scalar, any other text; a later key is never tried instead), and for a
 * call whose own arguments are no object.
 */
export function ranArgs(args) {
  if (!isObject(args)) return null;
  let given = sentArgs(args) ?? {};
  if (typeof given === "string") {
    try {
      given = JSON.parse(given);
    } catch {
      return null;
    }
  }
  return isObject(given) ? given : null;
}

/** Whether a `tool_run` sent its tool's arguments as an object, under any key the hub reads: false for JSON text of one, and for none. */
export const sentArgsObject = (args) => isObject(args) && isObject(sentArgs(args));

/** A name given to Pi's bridge as the hub's own: `mcp__pill__`, `pill.` and `pill_` taken off, in that order, and `.` as `_`. */
const bridgedName = (name) => name.trim().replace(/^mcp__pill__/, "").replace(/^pill\./, "").replace(/^pill_/, "").replace(/\./g, "_");

/** The names that wrap another call: Pi's own `pill_call_tool`, and the hub's `tool_run`. */
const isWrapper = (name) => ["call_tool", "tool_run"].includes(bridgedName(name));

/** A value as sent, or what its JSON text says; undefined for text that is no JSON. */
const parsed = (v) => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
};

/** Arguments not given, null or blank text: the bridge reads each as `{}`. */
const isBlank = (v) => v == null || (typeof v === "string" && !v.trim());

/** One level of a bridge call, `{ name, args }`: `args` null where the bridge refuses them (`foldCall`). */
function foldBridged({ name, arguments: given, ...beside }) {
  // `args` stands in for `arguments` in a wrapper, or alone beside `name` where it reads as arguments; else it is one of the tool's own.
  if (given === undefined && Object.hasOwn(beside, "args")) {
    const alone = Object.keys(beside).length === 1 && (isBlank(beside.args) || isObject(parsed(beside.args)));
    if (isWrapper(name) || alone) ({ args: given, ...beside } = beside);
  }
  const own = isBlank(given) ? {} : parsed(given);
  // The text `null` is no arguments beside others, and refused alone.
  if (own === null && Object.keys(beside).length) return { name, args: beside };
  return { name, args: isObject(own) ? { ...beside, ...own } : null };
}

/** The call inside a wrapper's arguments: an object, or JSON text of one, that names a tool; else null. */
const innerCall = (given) => {
  const call = parsed(given);
  return isObject(call) && typeof call.name === "string" && call.name.trim() ? call : null;
};

/**
 * The call Pi's `pill_call_tool` ran, `{ tool, args }`, read as Pi's own
 * bridge reads it before anything reaches the hub (`prepareCall`,
 * `crates/harness/src/pi/mcp.mjs`), not as the hub reads a `tool_run`
 * (`ranArgs`): `arguments` holds the tool's arguments, `args` only where that
 * is not given, and every other key beside `name` (`input`, `tool`, an `args`
 * beside `arguments`) is itself one of them, one in `arguments` winning. A
 * call wrapped in the arguments of one that names no tool, or up to three
 * wrappers deep, is the one run. `args` is null where the bridge refuses
 * them; null for a call that ran no tool.
 *
 * Not read: a `name` with its arguments run into it (`recoverName`), and a
 * listed tool with an `args` of its own, which only the server's catalog tells.
 */
export function bridgeCall(sent) {
  if (!isObject(sent)) return null;
  let next = sent;
  if (sent.name == null) {
    let { name: _name, arguments: given, ...beside } = sent;
    let wrapped = given;
    if (given === undefined) ({ args: wrapped, ...beside } = beside);
    const call = innerCall(wrapped);
    if (!call) return null;
    next = { ...beside, ...call };
  }
  if (typeof next.name !== "string") return null;
  let call = foldBridged(next);
  for (let depth = 0; depth < 3 && isWrapper(call.name); depth++) {
    const wrapped = innerCall(call.args);
    if (!wrapped) break;
    call = foldBridged(wrapped);
  }
  const tool = bridgedName(call.name);
  return tool && !isWrapper(tool) ? { tool, args: call.args } : null;
}
