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
