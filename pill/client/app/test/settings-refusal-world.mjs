// Stand-ins for the hub's answers behind Settings' refusals, for the pages whose refusal needs a state the demo does not
// hold: a voice model on the hub (in use, its runner on its way, taken elsewhere meanwhile), a custom plugin's file that
// passed its check, a machine whose Isolated VM asks for more than it can give, one whose last cleanup failed. Each is put in the open page, over the
// client the app itself uses (`__pill.the()`); a page drawn again reads through it. Nothing is sent, so nothing is kept.
// Used by settings-refusal-edges.test.mjs and settings-phone-sec-shots.mjs.

const J = JSON.stringify;

/** What a stand-in refuses with, and the hub's own words for a voice model in use (record's dictation.rs). */
export const REFUSED = "The hub couldn't save this change. Try again in a moment.";
export const IN_USE = "it is the model in use: choose another model, or turn dictation off, first";

/** Every command refused, with `REFUSED`. A read is not a command: it is answered as ever. */
export const refuseAll = `(() => { const c = __pill.the(); c.send = () => ({ answer: Promise.resolve({ ok: false, reason: ${J(REFUSED)}, rejected: { why: 'refused' } }) }); return true; })()`;

/** The page's own title, as the shell shows it. */
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '').trim()`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The page at `hash` drawn anew within the same load, so it reads through the stand-ins just put in. */
async function drawAgain(app, hash) {
  await app.run(`(location.hash = '#/settings/models', true)`);
  await app.until(`${TITLE} === 'Models'`, 10_000);
  await app.run(`(location.hash = ${J(hash)}, true)`);
}

/** A model the hub holds with its runner there: Use and Remove on its page. */
export const INSTALLED = { state: "installed", runner: "available" };
/** The same with its runner on its way: a Runner row that ends in Cancel. */
export const RUNNER_COMING = { state: "installed", runner: "downloading", received: 40, total_bytes: 100 };

/**
 * The hub's own list of voice models, its first said to be here as `model` has it, and Transcription as `inUse` has it:
 * true (that model), false (another one), null (as the hub says). `window.__voice.set({ model, inUse })` changes either
 * from then on, as another device would; `sent` counts the commands. `taken`: set as a command is sent, its refusal
 * (`reason`) landing after.
 * `page`: "model", that model's own page, or "transcription".
 */
export async function voiceWorld(app, { model = INSTALLED, inUse = null, taken = null, reason = REFUSED, page = "model" } = {}) {
  const id = await app.run(`(async () => {
    const c = __pill.the(), read = c.dictationStatus.bind(c), row = c.row.bind(c), watch = c.watchRow.bind(c);
    const told = new Set();
    const v = (window.__voice = { model: ${J(model)}, inUse: ${J(inUse)}, n: 0, sent: 0, id: null });
    v.set = (next) => { Object.assign(v, next); v.n++; for (const say of [...told]) say(); return true; };
    const here = (a) => { const s = a.status ?? a; s.catalog = s.catalog.map((m, i) => (i ? m : { ...m, ...v.model })); return a; };
    // The row's revision moves with the stand-in, so the page reads the status again at once.
    const as = (kind, r) => (kind !== 'dictation' ? r : { ...r, rev: Number(r?.rev ?? 0) + v.n, ...(v.inUse === null ? {} : { transcription: { ...r?.transcription, mode: 'local', local_model: v.inUse ? v.id : 'another-model' } }) });
    c.dictationStatus = async () => here(await read());
    v.id = (await c.dictationStatus().then((a) => a.status ?? a)).catalog[0].id;
    c.row = (kind, key) => as(kind, row(kind, key));
    c.watchRow = (kind, key, fn) => {
      const say = () => fn(as(kind, row(kind, key)));
      if (kind === 'dictation') told.add(say);
      const stop = watch(kind, key, (r, ...rest) => fn(as(kind, r), ...rest));
      return () => (told.delete(say), stop());
    };
    c.send = () => ({ answer: new Promise((done) => {
      v.sent++;
      ${taken ? `v.set(${J(taken)});` : ""}
      setTimeout(() => done({ ok: false, reason: ${J(reason)}, rejected: { why: 'invalid' } }), 100);
    }) });
    return v.id;
  })()`);
  await drawAgain(app, `#/settings/voice/transcription${page === "model" ? `/${id}` : ""}`);
  await app.until(page === "model" ? `[...document.querySelectorAll('.us-page .u-set-col .u-row-n')].some((n) => n.textContent.trim() === 'Size' && n.getClientRects().length)` : `${TITLE} === 'Transcription' && document.querySelectorAll('.us-page ul[aria-label=Models] > li').length > 1`, 10_000);
  await wait(400);
  return id;
}

/** A custom plugin's file, checked: what it adds, with Add plugin under it. Add is refused. */
export async function pluginWorld(app) {
  await app.run(`(() => {
    const c = __pill.the(), send = c.send.bind(c);
    const checked = { kind: 'integration_plugin_checked', id: 'com.example.weatherdesk', name: 'Weatherdesk', plugin_kind: 'cli', category: 'software_cloud', program: 'example', file: '/Users/sam/weatherdesk/pill-plugin.json', manifest_sha256: 'sha256:' + '0'.repeat(64) };
    c.send = (name, ...rest) =>
      name === 'integration.plugin_check' ? { answer: Promise.resolve({ ok: true, rev: 0, output: checked }) }
      : name === 'integration.plugin_add' ? { answer: Promise.resolve({ ok: false, reason: ${J(REFUSED)}, rejected: { why: 'refused' } }) }
      : send(name, ...rest);
    return true;
  })()`);
  await drawAgain(app, "#/settings/integrations/plugins/add");
  const field = `document.querySelector('.us-page .us-form :is(input, textarea)')`;
  await app.until(`!!${field}`, 12_000);
  await app.run(`(() => { const i = ${field}; i.value = '~/weatherdesk/pill-plugin.json'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await app.run(`([...document.querySelectorAll('.us-page button')].find((b) => b.textContent.trim() === 'Check file').click(), true)`);
  await app.until(`[...document.querySelectorAll('.us-page .um-int-add-out .us-acts button')].some((b) => b.textContent.trim() === 'Add plugin')`, 10_000);
}

/** The machine `node`, its Isolated VM on with caps it cannot give: Fit to this machine under them, refused. */
export async function overcommitted(app, node) {
  await app.run(`(() => {
    const c = __pill.the(), read = c.read.bind(c);
    const limits = { safe_ram_mb: 1024, safe_cpus: 1, most_vms_at_caps: 1, most_memory_mb_per_vm: 1024, most_cpus_per_vm: 1 };
    c.read = (name, ...rest) => (name === 'node.capacity' ? Promise.resolve({ nodes: [{ node: ${J(node)}, limits }] }) : read(name, ...rest));
    return true;
  })()`);
  await app.run(refuseAll);
  await drawAgain(app, `#/settings/places/${node}`);
  await app.until(`[...document.querySelectorAll('.us-page [data-vm] .us-acts button')].some((b) => b.textContent.trim() === 'Fit to this machine')`, 12_000);
}

/**
 * The machine `node` with a storage report whose last cleanup failed and a limit set, so its page has a fault over Run
 * cleanup and Refresh, and Reset defaults, which is refused. Drawn only on a hub that offers `disk_retention_ui`.
 */
export async function failedCleanup(app, node) {
  await app.run(`(() => {
    const c = __pill.the(), row = c.row.bind(c), watch = c.watchRow.bind(c);
    const GB = 1024 ** 3, at = Date.now() - 240_000;
    const storage = {
      measured_at: at, automatic_enabled: true, total_bytes: 8 * GB, reclaimable_bytes: 2 * GB, disk_free_bytes: 200 * GB, disk_total_bytes: 900 * GB,
      threads_bytes: 2 * GB, thread_dirs: 12, worktrees_bytes: 3 * GB, worktrees: 4, engine_bytes: GB, database_bytes: GB, other_bytes: GB, harnesses: [],
      last_sweep: { at, dry_run: false, bytes_freed: GB, errors: 3 }, last_error: '3 could not be removed: tried again next sweep',
    };
    const as = (kind, key, r) => (r && kind === 'node' && key === ${J(node)} ? { ...r, storage, retention: { harness_max_mb: 4096 } } : r);
    c.row = (kind, key) => as(kind, key, row(kind, key));
    c.watchRow = (kind, key, fn) => watch(kind, key, (r, ...rest) => fn(as(kind, key, r), ...rest));
    return true;
  })()`);
  await app.run(refuseAll);
  await drawAgain(app, `#/settings/places/${node}`);
  await app.until(`!!document.querySelector('.us-page .nsto > .us-none.fault + .us-acts') && [...document.querySelectorAll('.us-page .nsto button')].some((b) => b.textContent.trim() === 'Reset defaults')`, 12_000);
}
