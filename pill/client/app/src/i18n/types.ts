// The languages the app is written in, and how its words are named and filled in (wiki
// architecture/i18n-chinese-localization). Types alone, but for the two lists: nothing here brings a catalog with it.

import type { UiLocale } from "@pill/sync/uiPrefs";
import type { English } from "./catalogs/en/index";

/** A language the app's own words are in. */
export type SupportedLocale = UiLocale;
/** What a member chose: a language, or `auto` (System on screen), each device's own. */
export type LocalePref = "auto" | SupportedLocale;
/** The languages that come as a chunk of their own. */
export type LazyLocale = Exclude<SupportedLocale, "en">;

/** One namespace's words, by key. */
export type Catalog = Readonly<Record<string, string>>;
/**
 * A namespace in another language: every key of the English one and no other, its values checked key for key by
 * `test/i18n-integrity.test.mjs` (the `{placeholders}`, the words of each region).
 */
export type Translated<C extends Catalog> = { readonly [K in keyof C]: string };

/** The namespaces: one file in each of `catalogs/en`, `catalogs/zh-CN` and `catalogs/zh-TW`. */
export type Namespace = keyof English;
/** Every key, as `t()` takes it: `settings.language.name` is `language.name` in the namespace `settings`. */
export type Key = { [N in Namespace]: `${N}.${Extract<keyof English[N], string>}` }[Namespace];

type TextOf<K extends Key> = K extends `${infer N}.${infer Rest}` ? (N extends Namespace ? (Rest extends keyof English[N] ? English[N][Rest] : never) : never) : never;
type Placeholders<S> = S extends `${string}{${infer P}}${infer Rest}` ? P | Placeholders<Rest> : never;

/** What fills a placeholder. A number is written as the language writes it (`1,204`); say a year or an id as a string. */
export type Param = string | number;
/** The rest of `t()`'s arguments: none for words with no placeholder, else every one of them. */
export type ParamsOf<K extends Key> = [Placeholders<TextOf<K>>] extends [never] ? [] : [params: { readonly [P in Placeholders<TextOf<K>>]: Param }];
