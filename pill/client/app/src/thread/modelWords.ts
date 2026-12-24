// A model's name in words, for what a harness calls it. Pure (no page), so the unit tests read it as it is; `Thread.tsx`
// re-exports it for the cards and the hover that draw it.

type Row = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/**
 * A slug in words: `claude-opus-5-5` is Claude Opus 5.5, `gpt-6.1-terra` GPT 6.1 Terra, `openai/gpt-6` GPT 6. Every
 * provider before it goes, however many: `openrouter/x-ai/grok-4` is Grok 4.
 */
export function prettyModel(raw: string): string {
  const words = raw.trim().replace(/^.*\//, "").split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    // "5-5" reads as "5.5"
    if (prev && /^\d+$/.test(w) && /\d$/.test(prev) && !prev.includes(".")) out[out.length - 1] = `${prev}.${w}`;
    else out.push(/^gpt$/i.test(w) ? "GPT" : w.charAt(0).toUpperCase() + w.slice(1));
  }
  return out.join(" ");
}

/** The workspace's model row a harness's name is, by the row's own name or one of its harness names. */
export function modelRow(raw: string | null | undefined, models: Row[]): Row | undefined {
  const low = str(raw).trim().toLowerCase();
  if (!low) return undefined;
  return models.find((m) => {
    if (str(m.name).toLowerCase() === low) return true;
    const names = ((m.names as Row | undefined)?.harnesses as Row[] | undefined) ?? [];
    return names.some((n) => str(n.name).toLowerCase() === low);
  });
}

/** A listed row's name as people read it: its label or name when written in words, else its name's slug in words. */
function rowWords(m: Row): string {
  const label = str(m.label).trim();
  if (/\s/.test(label)) return label;
  const name = str(m.name).trim();
  return /\s/.test(name) ? name : prettyModel(name || label);
}

/**
 * A model's name as the workspace's models list it ("Opus 5.5"), for what a harness calls it ("opus-5.5",
 * "claude-opus-5-5"): the model row whose harness name it is, else the words of it. A row named by its slug alone
 * (`gemini-4-neon`) reads in words too (Gemini 4 Neon), never as the slug.
 */
export function modelWords(raw: string | null | undefined, models: Row[]): string {
  const k = str(raw).trim();
  if (!k) return "";
  const m = modelRow(k, models);
  return m ? rowWords(m) : prettyModel(k);
}

/**
 * A model's name as the workspace's models list it, only when they list it: otherwise none, and the card reads the
 * name from its id itself (`modelLabel`: `gpt-6.1-sol` is GPT-6.1 Sol, `claude-opus-5-5` Opus 5.5).
 */
export function listedModel(raw: string | null | undefined, models: Row[]): string | undefined {
  const m = modelRow(raw, models);
  return m ? rowWords(m) : undefined;
}
