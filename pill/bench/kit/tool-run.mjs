// What a `tool_run` call ran, read as the hub reads it: one reader for every
// bench and live check, so none of them drifts from the hub.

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
