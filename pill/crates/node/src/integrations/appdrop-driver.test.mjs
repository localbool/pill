// Tests for appdrop-driver.mjs: `node --test crates/node/src/integrations/appdrop-driver.test.mjs`.
//
// Each case puts appdrop@0.14.1's modules in a fake install folder
// (`<tmp>/node_modules/appdrop`, as the node's managed install lays it
// out), builds a tiny .ipa in memory, and talks to a local HTTP server
// standing in for AppDrop. With APPDROP_PACKAGE set (the unpacked
// tarball's `package` folder) the real package's modules are copied there;
// without it, a stand-in for the parts the driver uses (`STUB`: its zip
// reader, Finder-metadata strip, Info.plist summary and artifact types,
// written as 0.14.1 has them) is, so the tests run in any clean checkout.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { APPDROP_ORIGIN, PUT_TIMEOUT_MOST_MS, PUT_TIMEOUT_MS, handle, putTimeoutMs, scrub } from './appdrop-driver.mjs';

const DRIVER = fileURLToPath(new URL('./appdrop-driver.mjs', import.meta.url));
const SOURCE = process.env.APPDROP_PACKAGE || null;

// A stand-in for appdrop@0.14.1, as much of it as the driver imports: the
// same zip reading and Finder-metadata strip (lib.mjs `listZip`,
// `stripMacMetadata`), an XML Info.plist read for `summarizeIpa`, and
// artifact-types.mjs's `fileArtifactType` / `artifactType`.
const STUB = {
  'package.json': JSON.stringify({ name: 'appdrop', version: '0.14.1', type: 'module' }),
  'artifact-types.mjs': `
export function artifactType(app) { return app?.artifactType ?? "ipa"; }
export function fileArtifactType(name) {
  name = name.replace(/\\/+$/, "");
  if (/\\.ipa$/i.test(name)) return "ipa";
  if (/\\.apk$/i.test(name)) return "apk";
  if (/\\.apks$/i.test(name)) return "apks";
  if (/\\.aab$/i.test(name)) return "aab";
  if (/\\.(zip|app)$/i.test(name)) return "macos-zip";
  if (/\\.dmg$/i.test(name)) return "macos-dmg";
  if (/\\.pkg$/i.test(name)) return "macos-pkg";
  throw new Error("Choose an .ipa, .apk, .aab, .apks, or a Mac .app (zipped), .dmg or .pkg.");
}
export const SPLIT_ARCHIVE_WARNING = "An .apks archive needs a separate split APK installer on the recipient's phone.";
`,
  'lib.mjs': `
import zlib from "node:zlib";
import { fileArtifactType } from "./artifact-types.mjs";
export { SPLIT_ARCHIVE_WARNING } from "./artifact-types.mjs";
export const SINGLE_UPLOAD_BYTES = 90 * 1024 * 1024;
export const PART_BYTES = 50 * 1024 * 1024;
export function listZip(buffer) {
  let eocd = -1;
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 0xffff - 22); at--) if (buffer.readUInt32LE(at) === 0x06054b50) { eocd = at; break; }
  if (eocd < 0) throw new Error("This file isn't a zip archive, so it can't be an .ipa.");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Corrupt zip central directory.");
    const nameLength = buffer.readUInt16LE(offset + 28), extraLength = buffer.readUInt16LE(offset + 30), commentLength = buffer.readUInt16LE(offset + 32);
    entries.push({ centralOffset: offset, name: buffer.toString("utf8", offset + 46, offset + 46 + nameLength), method: buffer.readUInt16LE(offset + 10), compressedSize: buffer.readUInt32LE(offset + 20), size: buffer.readUInt32LE(offset + 24), localOffset: buffer.readUInt32LE(offset + 42) });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
export function readZipEntry(buffer, entry) {
  const local = entry.localOffset;
  const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw new Error("Unsupported zip compression (method " + entry.method + ") in " + entry.name + ".");
}
export function isMacMetadata(name) { return name.startsWith("__MACOSX/") || /(^|\\/)\\._[^/]*$/.test(name); }
export function stripMacMetadata(buffer) {
  const entries = listZip(buffer);
  const removed = entries.filter((e) => isMacMetadata(e.name)).map((e) => e.name);
  if (!removed.length) return { buffer, removed };
  const kept = entries.filter((e) => !isMacMetadata(e.name));
  const parts = [], centrals = [];
  let offset = 0;
  for (const e of kept) {
    const local = e.localOffset;
    const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const name = Buffer.from(e.name);
    const central = buffer.subarray(e.centralOffset, e.centralOffset + 46);
    const header = Buffer.alloc(30 + name.length);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(central.readUInt16LE(8) & ~0x0008, 6);
    header.writeUInt16LE(e.method, 8); header.writeUInt16LE(central.readUInt16LE(12), 10); header.writeUInt16LE(central.readUInt16LE(14), 12);
    header.writeUInt32LE(central.readUInt32LE(16), 14); header.writeUInt32LE(e.compressedSize, 18); header.writeUInt32LE(e.size, 22);
    header.writeUInt16LE(name.length, 26); header.writeUInt16LE(0, 28); name.copy(header, 30);
    const extra = buffer.subarray(e.centralOffset + 46 + central.readUInt16LE(28), e.centralOffset + 46 + central.readUInt16LE(28) + central.readUInt16LE(30));
    const dir = Buffer.alloc(46 + name.length + extra.length);
    central.copy(dir, 0); dir.writeUInt16LE(central.readUInt16LE(8) & ~0x0008, 8); dir.writeUInt16LE(name.length, 28); dir.writeUInt16LE(extra.length, 30); dir.writeUInt16LE(0, 32); dir.writeUInt32LE(offset, 42);
    name.copy(dir, 46); extra.copy(dir, 46 + name.length);
    parts.push(header, buffer.subarray(dataStart, dataStart + e.compressedSize));
    centrals.push(dir);
    offset += header.length + e.compressedSize;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(kept.length, 8); end.writeUInt16LE(kept.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return { buffer: Buffer.concat([...parts, directory, end]), removed };
}
export function parsePlist(bytes) {
  const info = {};
  for (const [, key, value] of bytes.toString("utf8").matchAll(/<key>([^<]*)<\\/key>\\s*<string>([^<]*)<\\/string>/g)) info[key] = value;
  return info;
}
export function summarizeIpa(buffer) {
  const entries = listZip(buffer);
  const plistEntry = entries.find((entry) => /^Payload\\/[^/]+\\.app\\/Info\\.plist$/.test(entry.name));
  if (!plistEntry) throw new Error("This doesn't look like an iOS app: no Payload/<App>.app/Info.plist.");
  const info = parsePlist(readZipEntry(buffer, plistEntry));
  if (!info?.CFBundleIdentifier) throw new Error("The app's Info.plist has no bundle identifier.");
  return { name: String(info.CFBundleDisplayName ?? info.CFBundleName ?? "App"), bundleId: String(info.CFBundleIdentifier), version: String(info.CFBundleVersion ?? "1"), shortVersion: info.CFBundleShortVersionString ? String(info.CFBundleShortVersionString) : null, icon: null };
}
export function summarizeApp(buffer, filename) {
  const type = fileArtifactType(filename);
  if (type === "ipa") return summarizeIpa(buffer);
  throw new Error("the stand-in reads .ipa builds alone");
}
export async function gitBranch() { return null; }
`,
};
const TOKEN = 'upl_tok3n.SECRET-value_123';
const DROP = 'abcde12345';

let root;
let packageDir;
let ipa;
let ipaBytes;

// ---- a minimal zip writer (stored entries) ----

let crcTable;
function crc32(bytes) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content);
    const nameBytes = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>dev.pill.demo</string>
  <key>CFBundleDisplayName</key><string>Demo</string>
  <key>CFBundleVersion</key><string>42</string>
  <key>CFBundleShortVersionString</key><string>1.2.3</string>
</dict></plist>`;

function demoIpa(extra = 0) {
  return zip([
    ['Payload/Demo.app/Info.plist', PLIST],
    ['Payload/Demo.app/blob.bin', Buffer.alloc(extra, 7)],
    ['__MACOSX/._junk', 'finder metadata'],
  ]);
}

let strippedBytes;

// ---- a stand-in for AppDrop ----

async function server(onRequest) {
  const requests = [];
  const srv = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
      requests.push(entry);
      onRequest(entry, res, requests.length);
    });
  });
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  return { origin, requests, close: () => new Promise((done) => srv.close(done)) };
}

/** The `(dev, ino)` the node would pass for `path`, as it checked it. */
function identity(path) {
  if (!existsSync(path)) return { expect_dev: '0', expect_ino: '0' };
  const info = statSync(path, { bigint: true });
  return { expect_dev: info.dev.toString(), expect_ino: info.ino.toString() };
}
const inspectReq = (over = {}) => ({ op: 'inspect', package_dir: packageDir, path: ipa, max_bytes: 500 * 1024 * 1024, ...identity(over.path ?? ipa), ...over });
const uploadReq = (over = {}) => ({ op: 'upload', package_dir: packageDir, path: ipa, max_bytes: 500 * 1024 * 1024, ...identity(over.path ?? ipa), drop_id: DROP, endpoint: 'ipa', token: TOKEN, expect_size: strippedBytes, ...over });

function runCli(request) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [DRIVER], { env: { PATH: process.env.PATH ?? '' }, cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(typeof request === 'string' ? request : JSON.stringify(request));
  });
}

before(() => {
  if (SOURCE) assert.ok(existsSync(join(SOURCE, 'lib.mjs')), `APPDROP_PACKAGE names no unpacked appdrop@0.14.1 package: ${SOURCE}`);
  root = realpathSync(mkdtempSync(join(tmpdir(), 'appdrop-driver-test-')));
  packageDir = join(root, 'node_modules', 'appdrop');
  mkdirSync(packageDir, { recursive: true });
  if (SOURCE) {
    for (const name of readdirSync(SOURCE)) {
      if (name.endsWith('.mjs') || name === 'package.json') copyFileSync(join(SOURCE, name), join(packageDir, name));
    }
  } else {
    for (const [name, text] of Object.entries(STUB)) writeFileSync(join(packageDir, name), text);
  }
  ipaBytes = demoIpa();
  ipa = join(root, 'Demo.ipa');
  writeFileSync(ipa, ipaBytes);
  strippedBytes = zip([
    ['Payload/Demo.app/Info.plist', PLIST],
    ['Payload/Demo.app/blob.bin', Buffer.alloc(0, 7)],
  ]).length;
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test('the origin is fixed to appdrop.app', () => {
  assert.equal(APPDROP_ORIGIN, 'https://appdrop.app');
});

test('inspect reads the app offline, strips Finder metadata and says the uploaded size', async () => {
  const answer = await handle(inspectReq());
  assert.equal(answer.ok, true, answer.error);
  const r = answer.result;
  assert.deepEqual(
    { name: r.name, bundle_id: r.bundle_id, platform: r.platform, version: r.version, short_version: r.short_version, artifact_type: r.artifact_type, vision_os: r.vision_os, filename: r.filename, icon_base64: r.icon_base64 },
    { name: 'Demo', bundle_id: 'dev.pill.demo', platform: 'ios', version: '42', short_version: '1.2.3', artifact_type: 'ipa', vision_os: false, filename: 'Demo.ipa', icon_base64: null },
  );
  assert.equal(r.size_bytes, strippedBytes);
  assert.ok(r.size_bytes < ipaBytes.length);
  assert.deepEqual(r.warnings, ['Removed 1 Mac metadata file(s) that iOS would refuse.']);
  assert.ok(r.default_label === null || typeof r.default_label === 'string');
  assert.deepEqual(Object.keys(r).sort(), ['artifact_type', 'bundle_id', 'default_label', 'filename', 'icon_base64', 'name', 'platform', 'short_version', 'size_bytes', 'version', 'vision_os', 'warnings']);
});

test('a package that is not appdrop 0.14.1 is refused', async () => {
  const other = join(root, 'other', 'node_modules', 'appdrop');
  mkdirSync(other, { recursive: true });
  for (const name of readdirSync(packageDir)) copyFileSync(join(packageDir, name), join(other, name));
  const manifest = JSON.parse(readFileSync(join(other, 'package.json'), 'utf8'));
  writeFileSync(join(other, 'package.json'), JSON.stringify({ ...manifest, version: '0.15.0' }));
  const answer = await handle(inspectReq({ package_dir: other }));
  assert.equal(answer.ok, false);
  assert.match(answer.error, /not version 0\.14\.1/);
  const missing = await handle(inspectReq({ package_dir: join(root, 'nowhere') }));
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not installed/);
});

test('an unknown key, an origin above all, is refused', async () => {
  for (const extra of [{ origin: 'http://evil.example' }, { manage_key: 'k' }]) {
    const answer = await handle(inspectReq(extra));
    assert.equal(answer.ok, false);
    assert.match(answer.error, /is not part of an inspect request/);
  }
  const upload = await handle(uploadReq({ origin: 'http://evil.example' }));
  assert.equal(upload.ok, false);
  assert.match(upload.error, /`origin` is not part of an upload request/);
  assert.ok(!upload.error.includes(TOKEN));
});

test('bad shapes are refused before anything is read', async () => {
  const cases = [
    [{ op: 'run' }, /`op` is/],
    [inspectReq({ path: 'relative/App.ipa' }), /absolute path/],
    [inspectReq({ max_bytes: -1 }), /max_bytes/],
    [uploadReq({ drop_id: '../x' }), /drop_id/],
    [uploadReq({ endpoint: 'manage' }), /endpoint/],
    [uploadReq({ token: 'has space' }), /token/],
    [uploadReq({ token: '' }), /token/],
  ];
  for (const [request, why] of cases) {
    const answer = await handle(request);
    assert.equal(answer.ok, false, JSON.stringify(request));
    assert.match(answer.error, why);
  }
});

test('a path that leads elsewhere (a link) is refused', async () => {
  const link = join(root, 'Link.ipa');
  symlinkSync(ipa, link);
  const answer = await handle(inspectReq({ path: link }));
  assert.equal(answer.ok, false);
  assert.match(answer.error, /changed since it was checked/);
});

test('a build swapped for another file after the node checked it is refused', async () => {
  const path = join(root, 'Swap.ipa');
  writeFileSync(path, ipaBytes);
  const checked = identity(path);
  // Replaced by another file (another inode) at the same path.
  const other = join(root, 'Other.ipa');
  writeFileSync(other, ipaBytes);
  renameSync(other, path);
  const inspected = await handle(inspectReq({ path, ...checked }));
  assert.equal(inspected.ok, false);
  assert.match(inspected.error, /changed since it was checked/);
  const srv = await server((req, res) => res.end('{}'));
  try {
    const uploaded = await handle(uploadReq({ path, ...checked }), { origin: srv.origin });
    assert.equal(uploaded.ok, false);
    assert.match(uploaded.error, /changed since it was checked/);
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
  // Replaced by a link to the very file checked: refused too, never followed.
  const kept = join(root, 'Kept.ipa');
  writeFileSync(kept, ipaBytes);
  const keptId = identity(kept);
  unlinkSync(path);
  symlinkSync(kept, path);
  const linked = await handle(inspectReq({ path, ...keptId }));
  assert.equal(linked.ok, false);
  assert.match(linked.error, /changed since it was checked/);
  // The same file, unswapped, reads.
  assert.equal((await handle(inspectReq({ path: kept }))).ok, true);
});

test('a build identity that is not a number is refused', async () => {
  for (const over of [{ expect_dev: 1 }, { expect_ino: '-1' }, { expect_ino: '12a' }]) {
    const answer = await handle(inspectReq(over));
    assert.equal(answer.ok, false, JSON.stringify(over));
    assert.match(answer.error, /expect_(dev|ino)/);
  }
  const { expect_ino: _, ...missing } = inspectReq();
  assert.match((await handle(missing)).error, /`expect_ino` is missing/);
});

test("a PUT's time scales with its size, within its bounds and the upload's budget", () => {
  assert.equal(putTimeoutMs(1024), PUT_TIMEOUT_MS);
  assert.equal(putTimeoutMs(90 * 1024 * 1024), 90 * 16 * 1000);
  assert.equal(putTimeoutMs(500 * 1024 * 1024), PUT_TIMEOUT_MOST_MS);
  assert.equal(putTimeoutMs(90 * 1024 * 1024, 60_000), 60_000);
  assert.equal(putTimeoutMs(1024, -5), 0);
});

test('an upload out of budget stops before its PUT', async () => {
  const srv = await server((req, res) => res.end('{}'));
  try {
    const answer = await handle(uploadReq(), { origin: srv.origin, budgetMs: 0 });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /ran out of time/);
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('a build over max_bytes is refused', async () => {
  const answer = await handle(inspectReq({ max_bytes: 64 }));
  assert.equal(answer.ok, false);
  assert.match(answer.error, /larger than/);
});

test('a .app folder off macOS is refused', { skip: process.platform === 'darwin' }, async () => {
  const app = join(root, 'Mac.app');
  mkdirSync(app, { recursive: true });
  const answer = await handle(inspectReq({ path: app }));
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Zip this Mac \.app bundle first/);
});

test('a single PUT sends the stripped bytes with the token as a bearer', async () => {
  const srv = await server((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ name: 'Demo', size: req.body.length, hasIcon: false, manageKey: 'never-said', androidSigning: { x: 1 } }));
  });
  try {
    const answer = await handle(uploadReq(), { origin: srv.origin });
    assert.equal(answer.ok, true, answer.error);
    assert.deepEqual(answer.result, { size_bytes: strippedBytes, name: 'Demo', has_icon: false, artifact_type: null });
    assert.equal(srv.requests.length, 1);
    const [put] = srv.requests;
    assert.equal(put.method, 'PUT');
    assert.equal(put.url, `/api/drops/${DROP}/ipa`);
    assert.equal(put.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(put.headers['content-type'], 'application/octet-stream');
    assert.equal(put.body.length, strippedBytes);
    assert.ok(!put.body.includes(Buffer.from('__MACOSX')));
  } finally {
    await srv.close();
  }
});

test('a redirect is never followed', async () => {
  const srv = await server((req, res) => {
    res.writeHead(302, { location: 'http://127.0.0.1:1/steal' });
    res.end();
  });
  try {
    const answer = await handle(uploadReq(), { origin: srv.origin });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /Uploading the app failed/);
    assert.equal(srv.requests.length, 1);
    assert.ok(!answer.error.includes(TOKEN));
  } finally {
    await srv.close();
  }
});

test('a larger build goes up in ordered parts', async () => {
  const bigIpa = join(root, 'Big.ipa');
  writeFileSync(bigIpa, demoIpa(1000));
  const inspected = await handle(inspectReq({ path: bigIpa }));
  assert.equal(inspected.ok, true, inspected.error);
  const size = inspected.result.size_bytes;
  const partBytes = 256;
  const parts = Math.ceil(size / partBytes);
  const srv = await server((req, res, n) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(n === parts ? JSON.stringify({ name: 'Demo', artifactType: 'ipa', hasIcon: true }) : JSON.stringify({ part: n }));
  });
  try {
    const answer = await handle(uploadReq({ path: bigIpa, expect_size: size }), { origin: srv.origin, singleUploadBytes: 100, partBytes });
    assert.equal(answer.ok, true, answer.error);
    assert.deepEqual(answer.result, { size_bytes: size, name: 'Demo', has_icon: true, artifact_type: 'ipa' });
    assert.equal(srv.requests.length, parts);
    srv.requests.forEach((req, i) => {
      assert.equal(req.url, `/api/drops/${DROP}/ipa?part=${i + 1}&parts=${parts}&size=${size}`);
      assert.equal(req.body.length, i + 1 < parts ? partBytes : size - partBytes * (parts - 1));
    });
  } finally {
    await srv.close();
  }
});

test('a failed part stops the upload and the token is scrubbed from what the server echoed', async () => {
  const srv = await server((req, res, n) => {
    if (n === 2) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `bad token ${TOKEN} (${encodeURIComponent(TOKEN)})` }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  try {
    const answer = await handle(uploadReq(), { origin: srv.origin, singleUploadBytes: 10, partBytes: 100 });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /^Uploading the app \(part 2 of \d+\) failed \(HTTP 403\): bad token \[REDACTED\] \(\[REDACTED\]\)$/);
    assert.ok(!answer.error.includes(TOKEN));
    assert.equal(srv.requests.length, 2);
  } finally {
    await srv.close();
  }
});

test('a build that changed since it was inspected is refused before any PUT', async () => {
  const srv = await server((req, res) => res.end('{}'));
  try {
    const answer = await handle(uploadReq({ expect_size: strippedBytes + 1 }), { origin: srv.origin });
    assert.equal(answer.ok, false);
    assert.match(answer.error, /changed since it was inspected/);
    assert.equal(srv.requests.length, 0);
  } finally {
    await srv.close();
  }
});

test('scrub replaces every form of the token', () => {
  assert.equal(scrub(`a ${TOKEN} b ${encodeURIComponent('t/k+')}`, TOKEN), 'a [REDACTED] b t%2Fk%2B');
  assert.equal(scrub(`x ${encodeURIComponent('t/k+')}`, 't/k+'), 'x [REDACTED]');
});

test('run as a program: one JSON line, exit 0 on success and 1 on a refusal', async () => {
  const ok = await runCli(inspectReq());
  assert.equal(ok.code, 0, ok.out + ok.err);
  const lines = ok.out.trim().split('\n');
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.result.bundle_id, 'dev.pill.demo');

  const refused = await runCli(uploadReq({ origin: 'http://127.0.0.1:9' }));
  assert.equal(refused.code, 1);
  const said = JSON.parse(refused.out.trim());
  assert.equal(said.ok, false);
  assert.match(said.error, /`origin` is not part of an upload request/);
  assert.ok(!refused.out.includes(TOKEN) && !refused.err.includes(TOKEN));

  const junk = await runCli('not json');
  assert.equal(junk.code, 1);
  assert.deepEqual(JSON.parse(junk.out.trim()), { ok: false, error: 'the request is not JSON' });
});
