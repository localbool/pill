// AppDrop's data-plane driver (`dev.pill.appdrop`): run by this node as
// `node appdrop-driver.mjs`, never by an agent, to read an app build and
// upload it to AppDrop for the hub's `integration_appdrop_publish`.
//
// The hub keeps the drop's manage key and talks to AppDrop's control API
// itself; this driver only does what must happen where the build is (this
// machine, or the thread's cloud sandbox):
//
// - `inspect`: reads the build offline with the pinned appdrop@0.14.1's
//   own parsers (`summarizeApp`, `stripMacMetadata`) and says what it is:
//   name, bundle id, platform, versions, icon, artifact type, the size of
//   the bytes that would be uploaded, the git branch as a default label.
// - `upload`: sends those same bytes to the single-use upload token the
//   hub got for one drop: one PUT up to 90 MiB, else 50 MiB parts in order,
//   exactly as appdrop@0.14.1 does.
//
// What it never does:
//
// - Read the environment (`APPDROP_ORIGIN`, `APPDROP_MANAGE_KEY`,
//   `APPDROP_CONVERSATION`, `APPDROP_HOME`), saved keys or logins, or call
//   the package's `uploadIpa` / `updateIpa` / `run`, which do.
// - Talk to anything but https://appdrop.app when run as a program: the
//   origin is fixed; only a test that imports `handle` may name another.
// - Follow a redirect (`redirect: "error"` on every request).
// - Take the token from anywhere but its stdin, or say it: every error is
//   scrubbed of it (and its URL-encoded form) before it is printed.
// - Load the package from anywhere but `package_dir`, and only when its
//   package.json says appdrop 0.14.1.
// - Read any file but the one the node checked: a build file is opened
//   once (`O_RDONLY | O_NOFOLLOW | O_NONBLOCK`), held to the node's
//   `expect_dev` / `expect_ino` by `fstat`, and read through that handle
//   alone; a Mac `.app` bundle's root is held to them again right before
//   `ditto` zips it. A build swapped for another file or a link between the
//   node's check and this read is refused.
//
// Protocol: one JSON object on stdin, one JSON line on stdout
// (`{"ok":true,"result":{...}}` or `{"ok":false,"error":"..."}`), exit code
// 0 or 1.

import { execFile } from 'node:child_process';
import { lstat, mkdtemp, open, readFile, realpath, rm, stat } from 'node:fs/promises';
import { constants, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/** The only AppDrop server this driver talks to when run as a program. */
export const APPDROP_ORIGIN = 'https://appdrop.app';
/** The package version this driver is written against. */
export const APPDROP_VERSION = '0.14.1';
/** AppDrop's own size limit (web/worker/drops.ts). */
export const MAX_BYTES = 500 * 1024 * 1024;
/** The largest icon sent with a drop's metadata. */
export const MAX_ICON_BYTES = 512 * 1024;
/** The most a request on stdin may be. */
export const STDIN_MOST = 64 * 1024;
/** The least time one PUT (a whole upload, or one part) is given. */
export const PUT_TIMEOUT_MS = 10 * 60 * 1000;
/** The most time one PUT is given, however large. */
export const PUT_TIMEOUT_MOST_MS = 30 * 60 * 1000;
/** The slowest upload a PUT's time is scaled to (64 KiB a second). */
export const PUT_SLOWEST_BYTES_PER_S = 64 * 1024;
/** One upload, its build's read (a Mac bundle's `ditto`) and every PUT
 *  together: inside the node's 60 minutes. */
export const UPLOAD_BUDGET_MS = 58 * 60 * 1000;
/** The most of a server's error text said back. */
const SERVER_TEXT_MOST = 500;

const KEYS = {
  inspect: ['op', 'package_dir', 'path', 'max_bytes', 'expect_dev', 'expect_ino'],
  upload: ['op', 'package_dir', 'path', 'max_bytes', 'expect_dev', 'expect_ino', 'drop_id', 'endpoint', 'token', 'expect_size'],
};

/** How long one PUT of `bytes` may take: scaled to the slowest upload,
 *  between PUT_TIMEOUT_MS and PUT_TIMEOUT_MOST_MS, and never past what is
 *  left of the upload's budget. */
export function putTimeoutMs(bytes, leftMs = UPLOAD_BUDGET_MS) {
  const scaled = Math.ceil((bytes / PUT_SLOWEST_BYTES_PER_S) * 1000);
  return Math.max(0, Math.min(Math.max(PUT_TIMEOUT_MS, scaled), PUT_TIMEOUT_MOST_MS, leftMs));
}

class DriverError extends Error {}

const fail = (message) => {
  throw new DriverError(message);
};

/** A request held to its op's keys and their shapes. */
function checkRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) fail('the request is not a JSON object');
  const keys = KEYS[request.op];
  if (!keys) fail('`op` is `inspect` or `upload`');
  for (const key of Object.keys(request)) {
    if (!keys.includes(key)) fail(`\`${key}\` is not part of an ${request.op} request`);
  }
  for (const key of keys) {
    if (!(key in request)) fail(`\`${key}\` is missing`);
  }
  if (typeof request.package_dir !== 'string' || !isAbsolute(request.package_dir)) fail('`package_dir` is an absolute path');
  if (typeof request.path !== 'string' || !isAbsolute(request.path) || request.path.includes('\0')) fail('`path` is an absolute path');
  if (!Number.isSafeInteger(request.max_bytes) || request.max_bytes <= 0) fail('`max_bytes` is a positive whole number');
  for (const key of ['expect_dev', 'expect_ino']) {
    if (typeof request[key] !== 'string' || !/^[0-9]{1,20}$/.test(request[key])) fail(`\`${key}\` is the build's ${key === 'expect_dev' ? 'device' : 'inode'} number, in decimal`);
  }
  if (request.op === 'upload') {
    if (typeof request.drop_id !== 'string' || !/^[a-z0-9]{10}$/.test(request.drop_id)) fail('`drop_id` is an AppDrop id (ten lowercase letters or digits)');
    if (request.endpoint !== 'ipa' && request.endpoint !== 'file') fail('`endpoint` is `ipa` or `file`');
    // eslint-disable-next-line no-control-regex
    if (typeof request.token !== 'string' || !request.token || request.token.length > 4096 || /[\s\x00-\x1f\x7f]/.test(request.token)) fail('`token` is not an upload token');
    if (!Number.isSafeInteger(request.expect_size) || request.expect_size <= 0) fail('`expect_size` is a positive whole number');
  }
}

/** The pinned package's modules, from `packageDir` alone. */
async function loadPackage(packageDir) {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  } catch {
    fail('AppDrop is not installed where Pill installs it: install it again from Settings, Integrations');
  }
  if (manifest?.name !== 'appdrop' || manifest?.version !== APPDROP_VERSION) {
    fail(`the installed AppDrop is not version ${APPDROP_VERSION}: install it again from Settings, Integrations`);
  }
  const lib = await import(pathToFileURL(join(packageDir, 'lib.mjs')).href);
  const types = await import(pathToFileURL(join(packageDir, 'artifact-types.mjs')).href);
  for (const name of ['summarizeApp', 'stripMacMetadata', 'gitBranch']) {
    if (typeof lib[name] !== 'function') fail(`the installed AppDrop has no ${name}`);
  }
  for (const name of ['fileArtifactType', 'artifactType']) {
    if (typeof types[name] !== 'function') fail(`the installed AppDrop has no ${name}`);
  }
  return { lib, types };
}

/**
 * The bytes AppDrop would upload for `path`, as appdrop@0.14.1's `readApp`
 * makes them: a Mac `.app` zipped with `ditto` (macOS only), any other file
 * read whole, an .ipa stripped of Finder's metadata entries.
 */
async function readBuild(path, maxBytes, expect, { lib, types }) {
  const max = Math.min(maxBytes, MAX_BYTES);
  const changed = () => fail(`${path} changed since it was checked (it is now another file): publish it again`);
  const same = (info) => info.dev === BigInt(expect.dev) && info.ino === BigInt(expect.ino);
  const resolved = await realpath(path).catch(() => fail(`${path} is not there`));
  if (resolved !== path) fail(`${path} changed since it was checked (it now leads elsewhere)`);
  const info = await lstat(path, { bigint: true });
  const type = types.fileArtifactType(path);
  const warnings = [];
  let buffer;
  if (info.isDirectory()) {
    if (!/\.app$/i.test(path)) fail('Choose an app file or a Mac .app bundle.');
    if (process.platform !== 'darwin') fail('Zip this Mac .app bundle first, then upload the ZIP.');
    if (!same(info)) changed();
    const temporary = await mkdtemp(join(tmpdir(), 'appdrop-mac-'));
    try {
      const archive = join(temporary, 'App.zip');
      // The bundle's root held to what the node checked right before it is
      // zipped: never a folder or link put in its place since.
      const now = await lstat(path, { bigint: true }).catch(() => changed());
      if (!now.isDirectory() || !same(now)) changed();
      await promisify(execFile)('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path, archive], { timeout: 10 * 60 * 1000 });
      if ((await stat(archive)).size > max) fail("The app is larger than AppDrop's 500 MB limit.");
      buffer = await readFile(archive);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  } else {
    if (!info.isFile()) fail('Choose an app file or a Mac .app bundle.');
    // Opened once, never through a link and never waiting on a FIFO; held to
    // the file the node checked, and read through this handle alone.
    let handle;
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if (error?.code === 'ELOOP' || error?.code === 'ENOENT' || error?.code === 'EMLINK') changed();
      fail(`${basename(path)} could not be read: ${error?.code ?? error?.message ?? String(error)}`);
    }
    try {
      const held = await handle.stat({ bigint: true });
      if (!held.isFile() || !same(held)) changed();
      if (held.size > BigInt(max)) fail(`${basename(path)} is larger than the ${Math.floor(max / 1048576)} MB limit.`);
      buffer = await handle.readFile();
    } finally {
      await handle.close();
    }
    if (buffer.length > max) fail(`${basename(path)} is larger than the ${Math.floor(max / 1048576)} MB limit.`);
  }
  if (type === 'ipa') {
    const cleaned = lib.stripMacMetadata(buffer);
    buffer = cleaned.buffer;
    if (cleaned.removed.length) warnings.push(`Removed ${cleaned.removed.length} Mac metadata file(s) that iOS would refuse.`);
  }
  return { buffer, type, warnings };
}

/** The `(dev, ino)` the node checked the build at. */
function expectOf(request) {
  return { dev: request.expect_dev, ino: request.expect_ino };
}

function platformOf(type) {
  if (type === 'ipa') return 'ios';
  if (type === 'apk' || type === 'aab' || type === 'apks') return 'android';
  if (type.startsWith('macos-')) return 'macos';
  fail(`unknown artifact type ${type}`);
}

async function inspect(request, pkg) {
  const { buffer, type, warnings } = await readBuild(request.path, request.max_bytes, expectOf(request), pkg);
  const summary = pkg.lib.summarizeApp(buffer, request.path);
  const artifact = summary.artifactType ?? type ?? 'ipa';
  if (artifact === 'apks' && pkg.lib.SPLIT_ARCHIVE_WARNING) warnings.push(pkg.lib.SPLIT_ARCHIVE_WARNING);
  else if (artifact === 'apks' && pkg.types.SPLIT_ARCHIVE_WARNING) warnings.push(pkg.types.SPLIT_ARCHIVE_WARNING);
  const icon = summary.icon && summary.icon.length <= MAX_ICON_BYTES ? Buffer.from(summary.icon).toString('base64') : null;
  let label = null;
  try {
    label = (await pkg.lib.gitBranch(dirname(request.path))) || null;
  } catch {
    label = null;
  }
  return {
    name: String(summary.name ?? 'App'),
    bundle_id: String(summary.bundleId),
    platform: platformOf(artifact),
    version: String(summary.version ?? '1'),
    short_version: summary.shortVersion == null ? null : String(summary.shortVersion),
    icon_base64: icon,
    artifact_type: artifact,
    vision_os: summary.visionOS === true,
    size_bytes: buffer.length,
    filename: basename(request.path),
    default_label: label ? String(label).slice(0, 60) : null,
    warnings,
  };
}

/** Why a PUT failed, as appdrop@0.14.1's `failure()` says it. */
async function failure(response, action) {
  let detail = '';
  try {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body);
      detail = String(parsed?.error ?? body).trim();
    } catch {
      detail = body.trim();
    }
  } catch {
    // The status alone.
  }
  if (detail.length > SERVER_TEXT_MOST) detail = `${detail.slice(0, SERVER_TEXT_MOST)}…`;
  return new DriverError(`${action} failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
}

async function put(fetchImpl, url, token, body, action, deadline) {
  let response;
  const timeoutMs = putTimeoutMs(body.length, deadline - Date.now());
  if (timeoutMs <= 0) fail(`${action} failed: the upload ran out of time`);
  try {
    response = await fetchImpl(url, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    fail(`${action} failed: ${error?.cause?.message ?? error?.message ?? String(error)}`);
  }
  if (response.status >= 300 && response.status < 400) fail(`${action} failed (HTTP ${response.status}): AppDrop answered with a redirect, which is never followed`);
  if (!response.ok) throw await failure(response, action);
  return response;
}

async function upload(request, pkg, { origin, fetchImpl, singleUploadBytes, partBytes, budgetMs }) {
  // The budget starts before the build is read: a Mac bundle's `ditto` is
  // inside the node's 60 minutes too.
  const deadline = Date.now() + (budgetMs ?? UPLOAD_BUDGET_MS);
  const { buffer } = await readBuild(request.path, request.max_bytes, expectOf(request), pkg);
  if (buffer.length !== request.expect_size) fail(`${basename(request.path)} changed since it was inspected (${buffer.length} bytes, not ${request.expect_size}): publish it again`);
  const single = singleUploadBytes ?? pkg.lib.SINGLE_UPLOAD_BYTES ?? 90 * 1024 * 1024;
  const part = partBytes ?? pkg.lib.PART_BYTES ?? 50 * 1024 * 1024;
  const url = `${origin}/api/drops/${request.drop_id}/${request.endpoint}`;
  let last;
  if (buffer.length <= single) {
    last = await put(fetchImpl, url, request.token, buffer, 'Uploading the app', deadline);
  } else {
    const parts = Math.ceil(buffer.length / part);
    for (let at = 1; at <= parts; at++) {
      const body = buffer.subarray((at - 1) * part, at * part);
      last = await put(fetchImpl, `${url}?part=${at}&parts=${parts}&size=${buffer.length}`, request.token, body, `Uploading the app (part ${at} of ${parts})`, deadline);
      if (at < parts) await last.arrayBuffer().catch(() => {});
    }
  }
  let said = {};
  try {
    said = await last.json();
  } catch {
    said = {};
  }
  if (!said || typeof said !== 'object' || Array.isArray(said)) said = {};
  return {
    size_bytes: buffer.length,
    name: typeof said.name === 'string' ? said.name : null,
    has_icon: typeof said.hasIcon === 'boolean' ? said.hasIcon : null,
    artifact_type: typeof said.artifactType === 'string' ? said.artifactType : null,
  };
}

/** `text` with every form of `token` replaced. */
export function scrub(text, token) {
  let out = String(text);
  if (typeof token !== 'string' || !token) return out;
  const forms = new Set([token, encodeURIComponent(token)]);
  for (const form of forms) out = out.split(form).join('[REDACTED]');
  return out;
}

/**
 * One request answered: `{ ok: true, result }` or `{ ok: false, error }`.
 * `origin`, `fetchImpl`, `singleUploadBytes`, `partBytes` and `budgetMs` are for tests
 * that import this module; run as a program, none is given.
 */
export async function handle(request, { origin = APPDROP_ORIGIN, fetchImpl = fetch, singleUploadBytes, partBytes, budgetMs } = {}) {
  const token = request && typeof request === 'object' ? request.token : undefined;
  try {
    checkRequest(request);
    const pkg = await loadPackage(request.package_dir);
    const result = request.op === 'inspect' ? await inspect(request, pkg) : await upload(request, pkg, { origin: String(origin).replace(/\/+$/, ''), fetchImpl, singleUploadBytes, partBytes, budgetMs });
    return { ok: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: scrub(message || 'AppDrop failed', token) };
  }
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > STDIN_MOST) throw new DriverError('the request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  let answer;
  try {
    const text = await readStdin();
    let request;
    try {
      request = JSON.parse(text);
    } catch {
      throw new DriverError('the request is not JSON');
    }
    answer = await handle(request);
  } catch (error) {
    answer = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`);
  process.exitCode = answer.ok ? 0 : 1;
}
