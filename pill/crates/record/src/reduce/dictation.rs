//! Dictation's settings and vocabulary: the one `dictation` row.
//!
//! The record checks what it can see: a local model is one of the verified
//! catalog's, a provider's address is HTTPS (or this machine), a cleanup
//! model is one a harness and an account here have. What it cannot see
//! (whether a model is on the hub's disk, whether a secret is kept under a
//! key's name) the hub checks before the command comes.

use pill_proto::dictation::*;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, conflict, invalid, Ctx, R};

/// The row as it is, or a new one.
fn row(ctx: &Ctx) -> R<Dictation> {
    Ok(ctx.get::<Dictation>(DICTATION_KEY)?.unwrap_or_default())
}

fn skipped(why: &str) -> R<Output> {
    Ok(Output::Skipped { reason: why.into() })
}

/// A model id or name as a provider takes it: one word.
fn model_id_ok(model: &str) -> R<String> {
    let model = model.trim();
    if model.chars().count() > 200 || model.contains(char::is_whitespace) {
        return invalid("a model id is one word of at most 200 characters, as the provider names it");
    }
    Ok(model.to_owned())
}

fn language_ok(language: &str) -> R<String> {
    let language = language.trim();
    if language.len() > 35 || !language.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return invalid("a language is a BCP-47 tag such as `en` or `pt-BR`, or empty for any");
    }
    Ok(language.to_owned())
}

pub(crate) fn set_transcription(ctx: &mut Ctx, a: &SetTranscription) -> R<Output> {
    let mut row = row(ctx)?;
    let mut t = row.transcription.clone();
    let (was_provider, was_url) = (t.provider.clone(), t.base_url.clone());
    if let Some(mode) = a.mode {
        t.mode = mode;
    }
    if let Some(local) = &a.local_model {
        let local = local.trim();
        if !local.is_empty() && !in_catalog(local) {
            return invalid(format!("`{local}` is not a verified local model; dictation.status lists them"));
        }
        t.local_model = local.to_owned();
    }
    if let Some(provider) = &a.provider {
        let provider = provider.trim().to_ascii_lowercase();
        let preset = match provider.as_str() {
            "" => None,
            id => Some(stt_preset(id).ok_or_else(|| ctx::Stop::from(Rejected::invalid("a provider is `openrouter`, `openai`, `groq`, `fireworks` or `custom`")))?),
        };
        // A preset chosen anew brings its address and format, unless given.
        if provider != t.provider {
            if let Some(preset) = &preset {
                if a.base_url.is_none() && !preset.base_url.is_empty() {
                    t.base_url = preset.base_url.to_owned();
                }
                if a.wire_format.is_none() {
                    t.wire_format = preset.wire_format;
                }
            }
        }
        t.provider = provider;
    }
    if let Some(url) = &a.base_url {
        let url = url.trim().trim_end_matches('/');
        if !url.is_empty() && !base_url_ok(url) {
            return invalid("a provider's address is https://, or http:// to this machine");
        }
        t.base_url = url.to_owned();
    }
    if let Some(format) = a.wire_format {
        t.wire_format = format;
    }
    if let Some(model) = &a.model {
        t.model = model_id_ok(model)?;
    }
    match &a.key_ref {
        Some(key_ref) => {
            let key_ref = key_ref.trim();
            if !key_ref.is_empty() && !key_ref_ok(key_ref) {
                return invalid(format!("`key_ref` names a dictation key: `{KEY_REF_PREFIX}` and a name, one word"));
            }
            t.key_ref = key_ref.to_owned();
        }
        // Another provider, or another address, is never sent the key kept
        // for the one before: a key goes with where it was given for.
        None if t.provider != was_provider || t.base_url != was_url => t.key_ref.clear(),
        None => {}
    }
    if let Some(language) = &a.language {
        t.language = language_ok(language)?;
    }
    match t.mode {
        DictationMode::Off => {}
        DictationMode::Local if t.local_model.is_empty() => return invalid("local dictation names one of the verified models (`local_model`)"),
        DictationMode::Local => {}
        DictationMode::Api => {
            if t.provider.is_empty() {
                t.provider = "custom".into();
            }
            if t.base_url.is_empty() {
                return invalid("a cloud provider needs its address (`base_url`)");
            }
            if t.model.is_empty() {
                return invalid("a cloud provider needs a model id (`model`), any it takes");
            }
        }
    }
    if t == row.transcription {
        return skipped("it is that already");
    }
    row.transcription = t;
    ctx.put(&mut row)?;
    let t = &row.transcription;
    ctx.emit(
        EventKind::DictationTranscriptionSet,
        ctx::row_ref(&row),
        json!({ "mode": t.mode, "local_model": t.local_model, "provider": t.provider, "base_url": t.base_url, "wire_format": t.wire_format, "model": t.model, "key_ref": t.key_ref, "language": t.language }),
    );
    Ok(Output::Done)
}

pub(crate) fn set_cleanup(ctx: &mut Ctx, a: &SetCleanup) -> R<Output> {
    let mut row = row(ctx)?;
    let mut c = row.cleanup.clone();
    if let Some(harness) = &a.harness {
        c.harness = harness.trim().to_owned();
    }
    if let Some(model) = &a.model {
        let mut model = model.trim().to_owned();
        // When the caller passes a harness's own model id (e.g. `claude-opus-5-5`
        // under `claude-code`) rather than the Model row's display name, resolve it
        // if exactly one workspace Model row maps that `(harness, id)`.
        if !model.is_empty() && !c.harness.is_empty() && ctx.get::<Model>(&model)?.is_none() {
            let mut matches = ctx.list::<Model>("1", &[])?.into_iter().filter(|m| {
                m.names.harnesses.iter().any(|h| h.harness == c.harness && h.name == model)
            });
            if let (Some(only), None) = (matches.next(), matches.next()) {
                model = only.name;
            }
        }
        // A new model with no effort given keeps the one kept only where
        // it offers it, as a thread's does.
        if model != c.model && a.effort.is_none() {
            if let Some(kept) = c.effort.take() {
                c.effort = super::run::model_efforts(ctx, Some(&model))?.into_iter().find(|e| e.eq_ignore_ascii_case(&kept));
            }
        }
        c.model = model;
    }
    // An effort given: one the model offers, in its spelling; empty goes
    // back to the model's own default.
    if let Some(effort) = &a.effort {
        c.effort = match effort.trim() {
            "" => None,
            given if c.model.is_empty() => return invalid(format!("cleanup has no model to ask `{given}` of: give its `model` too")),
            given => Some(super::run::given_effort(ctx, Some(&c.model), given)?),
        };
    }
    if let Some(enabled) = a.enabled {
        c.enabled = enabled;
    }
    if a.reset_prompt {
        c.prompt.clear();
    } else if let Some(prompt) = &a.prompt {
        let prompt = prompt.trim();
        if prompt.chars().count() > PROMPT_MOST {
            return invalid(format!("the cleanup prompt is at most {PROMPT_MOST} characters"));
        }
        c.prompt = if prompt == DEFAULT_CLEANUP_PROMPT { String::new() } else { prompt.to_owned() };
    }
    // Whether short dictations skip cleanup, and how short: kept whether
    // cleanup is on or off.
    if let Some(skip_short) = a.skip_short {
        c.skip_short = skip_short;
    }
    if let Some(words) = a.short_max_words {
        if !(SHORT_MAX_WORDS_LEAST..=SHORT_MAX_WORDS_MOST).contains(&words) {
            return invalid(format!("the short-dictation threshold is between {SHORT_MAX_WORDS_LEAST} and {SHORT_MAX_WORDS_MOST} words"));
        }
        c.short_max_words = words;
    }
    // The model is checked where this write chooses it or turns cleanup on:
    // the short-dictation setting, or the prompt, alone never waits on a
    // model turned off since it was chosen.
    let choosing = !row.cleanup.enabled || a.enabled == Some(true) || a.harness.is_some() || a.model.is_some() || a.effort.is_some();
    if c.enabled && choosing {
        if c.harness.is_empty() || c.model.is_empty() {
            return invalid("cleanup names a harness and a model the hub has (`harness`, `model`)");
        }
        if ctx.get::<Harness>(&c.harness)?.is_none() {
            return invalid(format!("no harness is named `{}`", c.harness));
        }
        // A model the chosen harness has no name for is not one it runs;
        // one no harness names runs in no other maker's harness than its
        // own (but Antigravity on pill-router, leased it), read as threads
        // read it (`api::model_runs_in_on`, over the accounts the gateway
        // may use).
        if let Some(m) = ctx.get::<Model>(&c.model)? {
            let accounts = ctx.list::<Account>("1", &[])?;
            let workspace = ctx.get::<Workspace>(WORKSPACE_KEY)?;
            let pill_router = workspace.as_ref().and_then(|w| w.pill_router.clone());
            let routing = workspace.map(|w| w.routing).unwrap_or_default();
            if !pill_proto::api::model_runs_in_on(&m, &c.harness, &routing, &accounts, pill_router.as_ref()) {
                let gateway: Vec<Account> = accounts.iter().filter(|a| !a.serves.own_turns()).cloned().collect();
                if !pill_proto::api::harness_allows_model_on_source(&c.harness, &c.model, &routing, &gateway, pill_router.as_ref()) {
                    return invalid(format!("{} has `{}` turned off: turn it on for it in Settings → Harnesses, or choose another", c.harness, c.model));
                }
                return invalid(format!("{} does not run `{}`: choose one of its models", c.harness, c.model));
            }
        }
        // Cleanup runs through the chosen harness as a thread's turn of it
        // would (on its account, or an API provider): any model the hub
        // knows, or one an account serves, may be chosen.
        let known = ctx.get::<Model>(&c.model)?.is_some()
            || ctx.list::<Account>("1", &[])?.iter().any(|account| account.models.contains_key(&c.model));
        if !known {
            return invalid(format!("no model named `{}` is known to the hub, and no account serves one", c.model));
        }
        // Nor one the harness turned off for itself on what it runs on
        // (`harness.set_model`), though the provider serves it the rest.
        let workspace = ctx.get::<Workspace>(WORKSPACE_KEY)?;
        let pill_router = workspace.as_ref().and_then(|w| w.pill_router.clone());
        let routing = workspace.map(|w| w.routing).unwrap_or_default();
        let accounts: Vec<Account> = ctx.list::<Account>("1", &[])?.into_iter().filter(|a| !a.serves.own_turns()).collect();
        if !pill_proto::api::harness_allows_model_on_source(&c.harness, &c.model, &routing, &accounts, pill_router.as_ref()) {
            return invalid(format!("{} has `{}` turned off: turn it on for it in Settings → Harnesses, or choose another", c.harness, c.model));
        }
    }
    if c == row.cleanup {
        return skipped("it is that already");
    }
    row.cleanup = c;
    ctx.put(&mut row)?;
    let c = &row.cleanup;
    ctx.emit(
        EventKind::DictationCleanupSet,
        ctx::row_ref(&row),
        json!({ "enabled": c.enabled, "harness": c.harness, "model": c.model, "effort": c.effort, "prompt_default": c.prompt.is_empty(), "skip_short": c.skip_short, "short_max_words": c.short_max_words }),
    );
    Ok(Output::Done)
}

fn shape<T>(result: Result<T, String>) -> R<T> {
    result.map_err(|why| ctx::Stop::from(Rejected::invalid(why)))
}

pub(crate) fn vocab_add(ctx: &mut Ctx, a: &VocabAdd) -> R<Output> {
    let mut row = row(ctx)?;
    let term = shape(term_ok(&a.term))?;
    let at = match &a.was {
        Some(was) if !was.trim().is_empty() => Some(row.find(was).ok_or_else(|| ctx::Stop::from(Rejected::invalid(format!("`{}` is not in the vocabulary", was.trim()))))?),
        _ => row.find(&term),
    };
    // Renamed onto another term kept: two would be one.
    if let (Some(at), Some(other)) = (at, row.find(&term)) {
        if at != other {
            return conflict(format!("`{term}` is in the vocabulary already"));
        }
    }
    let kept = at.map(|i| row.vocab[i].clone());
    let aliases = match &a.aliases {
        Some(aliases) => shape(aliases_ok(&term, aliases))?,
        None => kept.as_ref().map(|k| k.aliases.clone()).unwrap_or_default(),
    };
    let note = match &a.note {
        Some(note) => shape(note_ok(note))?,
        None => kept.as_ref().map(|k| k.note.clone()).unwrap_or_default(),
    };
    let entry = VocabEntry { term: term.clone(), aliases, note };
    let op = match at {
        Some(i) if row.vocab[i] == entry => return skipped("it is in the vocabulary already"),
        Some(i) => {
            row.vocab[i] = entry;
            "update"
        }
        None if row.vocab.len() >= VOCAB_MOST => return invalid(format!("the vocabulary holds at most {VOCAB_MOST} terms")),
        None => {
            row.vocab.push(entry);
            "add"
        }
    };
    ctx.put(&mut row)?;
    ctx.emit(EventKind::DictationVocabChanged, ctx::row_ref(&row), json!({ "op": op, "term": term }));
    Ok(Output::Done)
}

pub(crate) fn vocab_remove(ctx: &mut Ctx, a: &VocabRemove) -> R<Output> {
    let mut row = row(ctx)?;
    let Some(at) = row.find(&a.term) else { return skipped("it is not in the vocabulary") };
    let gone = row.vocab.remove(at);
    ctx.put(&mut row)?;
    ctx.emit(EventKind::DictationVocabChanged, ctx::row_ref(&row), json!({ "op": "remove", "term": gone.term }));
    Ok(Output::Done)
}

pub(crate) fn vocab_import_csv(ctx: &mut Ctx, a: &VocabImportCsv) -> R<Output> {
    let read = shape(parse_vocab_csv(&a.csv))?;
    if read.entries.is_empty() && a.mode == VocabImportMode::Replace {
        return invalid("the CSV holds no terms: nothing would be left");
    }
    let mut row = row(ctx)?;
    let before = row.vocab.clone();
    let done = import_vocab(&mut row.vocab, read.entries, a.mode, read.skipped);
    if row.vocab != before {
        ctx.put(&mut row)?;
        ctx.emit(
            EventKind::DictationVocabImported,
            ctx::row_ref(&row),
            json!({ "mode": a.mode, "added": done.added, "updated": done.updated, "skipped": done.skipped, "total": done.total }),
        );
    }
    Ok(Output::VocabImported { added: done.added, updated: done.updated, skipped: done.skipped, total: done.total })
}

pub(crate) fn local_model_download(ctx: &mut Ctx, a: &LocalModelArgs) -> R<Output> {
    let id = a.model_id.trim();
    if !in_catalog(id) {
        return invalid(format!("`{id}` is not a verified local model; dictation.status lists them"));
    }
    // `activate`: the hub uses the model once it and its runner are
    // installed (`Dictation::follow`), as the member who asked.
    let detail = if a.activate { json!({ "model_id": id, "activate": true }) } else { json!({ "model_id": id }) };
    ctx.emit(EventKind::DictationModelRequested, RowRef::new(RowKind::Dictation, DICTATION_KEY), detail);
    Ok(Output::Done)
}

pub(crate) fn local_model_remove(ctx: &mut Ctx, a: &LocalModelArgs) -> R<Output> {
    let id = a.model_id.trim();
    if !in_catalog(id) {
        return invalid(format!("`{id}` is not a verified local model"));
    }
    // Only the runner's install stopped: the model stays, in use or not.
    if a.runner_only {
        ctx.emit(EventKind::DictationModelRemoved, RowRef::new(RowKind::Dictation, DICTATION_KEY), json!({ "model_id": id, "runner_only": true }));
        return Ok(Output::Done);
    }
    let row = row(ctx)?;
    if row.transcription.mode == DictationMode::Local && row.transcription.local_model == id {
        return invalid("it is the model in use: choose another model, or turn dictation off, first");
    }
    ctx.emit(EventKind::DictationModelRemoved, RowRef::new(RowKind::Dictation, DICTATION_KEY), json!({ "model_id": id }));
    Ok(Output::Done)
}
