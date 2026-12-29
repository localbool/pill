// The brands a View's icon may be, for the picker: each built-in integration's own mark, by its name in the catalog,
// and the few no integration carries (`brand-icons/`). Which there are is the marks' to say (`icons.gen.ts`,
// `brandIcons.gen.ts`); only the extras' names are written here, held to them by `test/view-badges.test.mjs`.

import { BUNDLED_MANIFESTS } from "../settings/integrations/roster.gen";
import { INTEGRATION_ICONS } from "../settings/integrations/icons.gen";
import { integrationSaid } from "../settings/integrations/integrationSaid";
import { EXTRA_BRAND_ICONS } from "./brandIcons.gen";

export interface Brand {
  slug: string;
  /** As the app says it: a built-in named by what it does ("Email") is in the app's language. */
  name: string;
  /** The same in English, found by it too. */
  en: string;
}

export const EXTRA_BRAND_NAMES: Readonly<Record<string, string>> = {
  anthropic: "Anthropic",
  apple: "Apple",
  discord: "Discord",
  gmail: "Gmail",
  google: "Google",
  instagram: "Instagram",
  kubernetes: "Kubernetes",
  linkedin: "LinkedIn",
  npm: "npm",
  openai: "OpenAI",
  postgres: "PostgreSQL",
  python: "Python",
  reddit: "Reddit",
  redis: "Redis",
  rust: "Rust",
  tiktok: "TikTok",
  twilio: "Twilio",
  whatsapp: "WhatsApp",
  x: "X",
  youtube: "YouTube",
};

let listed: Brand[] | null = null;

/** Every brand, by name. An integration whose name an extra has too (its tool, not the brand) gives way to the extra. */
export function brands(): readonly Brand[] {
  if (listed) return listed;
  const extras = Object.keys(EXTRA_BRAND_ICONS).map((slug) => ({ slug, name: EXTRA_BRAND_NAMES[slug] ?? slug, en: EXTRA_BRAND_NAMES[slug] ?? slug }));
  const taken = new Set(extras.map((b) => b.name.toLowerCase()));
  const catalog = new Map(BUNDLED_MANIFESTS.map((m) => [m.folder, m.display_name || m.name]));
  const own = Object.keys(INTEGRATION_ICONS)
    .map((slug): Brand => ({ slug, en: catalog.get(slug) || slug, get name() { return integrationSaid(slug)?.[1] ?? this.en; } }))
    .filter((b) => !taken.has(b.en.toLowerCase()));
  listed = [...extras, ...own].sort((a, b) => a.en.localeCompare(b.en, "en", { sensitivity: "base" }));
  return listed;
}

/** The brands whose name or slug holds what is typed, those that begin with it first. */
export function brandsFor(typed: string): readonly Brand[] {
  const q = typed.trim().toLowerCase();
  if (!q) return brands();
  const names = (b: Brand) => [b.name.toLowerCase(), b.en.toLowerCase(), b.slug];
  const begins = (b: Brand) => names(b).some((n) => n.startsWith(q));
  const holds = brands().filter((b) => names(b).some((n) => n.includes(q)));
  return [...holds.filter(begins), ...holds.filter((b) => !begins(b))];
}

export const brandName = (slug: string): string => brands().find((b) => b.slug === slug)?.name ?? slug;

/** Both mark tables, already loaded with this module, so the picker draws brands without waiting for a dynamic import. */
export const brandMarkTables = () => ({ integration: INTEGRATION_ICONS, extra: EXTRA_BRAND_ICONS });
