// A tool's answer past the inline limit never reaches Pi's session whole
// (9/9 Pi `context_length_exceeded` wedges from one 5.5 MB `items_closed`
// answer): it is saved to a file in the thread's folder and the model gets
// its size, the path and its first and last bytes.
// - Under the limit: the answer as it was, the same object, no file.
// - Past it (bytes, or lines), through an eager tool, `pill_call_tool`
//   (listed and unlisted tools) alike: a summary within the limit naming a
//   file that holds the whole answer, named for the call, in
//   `<cwd>/.pill/tool-results/` (ignored by Git) by default.
// - UTF-8: no character cut in the preview; the file byte-identical.
// - `structuredContent` past its limit is left out of `details`.
// - An `isError` answer past the limit: the error is bounded the same way.
// - A file that cannot be written: still bounded inline, saying why.
// - Images are passed on untouched.
// - Step 4: a call id seen before never writes over its earlier file
//   (`-2`, `-3`, …); the folder is never reached through a link, nor
//   outside the thread's folder; a ctx whose `cwd` getter throws falls
//   back to the process's folder; spill files (`*.spill.txt`) past a week,
//   then oldest first past the byte budget, are swept, never `.gitignore`,
//   other files (a `spillDir`'s own `notes.txt` included), the one just
//   written nor one under an hour old (checked with a 1-byte budget); an
//   absolute `spillDir` that is a link is refused.
// - Only the default folder gets a `.gitignore` (`*`): a `spillDir` /
//   `PI_MCP_SPILL_DIR` set elsewhere (absolute or relative) never gets one,
//   and one already there is left as it was.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// `size` bytes of ASCII, its start and end marked.
const ascii = size => {
  const head = 'HEAD_MARKER ', tail = ' TAIL_MARKER';
  return head + 'abcdefghij'.repeat(Math.ceil(size / 10)).slice(0, size - head.length - tail.length) + tail;
};
// Three- and four-byte characters only: any byte cut falls inside one.
const wide = count => '€😀'.repeat(count);
const answer = args => {
  switch (args?.kind) {
    case 'big': return {content:[{type:'text', text:ascii(args.size)}], structuredContent:{items:[{id:'itm_1', body:ascii(args.size)}]}};
    case 'split': return {content:[{type:'text', text:'part one'}, {type:'text', text:ascii(args.size)}]};
    case 'lines': return {content:[{type:'text', text:Array.from({length:args.count}, (_, i) => `line ${i}`).join('\n')}]};
    case 'wide': return {content:[{type:'text', text:wide(args.count)}]};
    case 'details': return {content:[{type:'text', text:'small'}], structuredContent:{blob:'x'.repeat(args.size)}};
    case 'image': return {content:[{type:'text', text:ascii(args.size)}, {type:'image', data:PNG, mimeType:'image/png'}]};
    case 'error': return {isError:true, content:[{type:'text', text:ascii(args.size)}]};
    default: return {content:[{type:'text', text:'ok'}], structuredContent:{ok:true}};
  }
};

if (process.argv[2] === 'server') {
  const tools = [{name:'items_closed', description:'Closed items.', inputSchema:{type:'object'}}];
  if (process.env.FIXTURE_CATALOG === 'deferred') {
    tools.push({name:'tool_find', description:'Find a tool.', inputSchema:{type:'object', properties:{query:{type:'string'}}}});
    tools.push({name:'tool_run', description:'Run a tool.', inputSchema:{type:'object', properties:{name:{type:'string'}, args:{type:'object'}}}});
    for (let i = 0; i < 20; i++) tools.push({name:`other_${i}`, description:`Other ${i}.`, inputSchema:{type:'object'}});
  }
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'spill', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    // The hub's tool_run: runs a tool the server does not list.
    if (name === 'tool_run') return send({jsonrpc:'2.0', id:msg.id, result:answer(args?.args)});
    send({jsonrpc:'2.0', id:msg.id, result:answer(args)});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const scratch = mkdtempSync(join(tmpdir(), 'pi-mcp-spill-'));
  const session = async (which, extra, test) => {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], ...extra, env:{FIXTURE_CATALOG:which, ...extra.env}});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => { tools[tool.name] = tool; }});
    try {
      await handlers.session_start();
      await test(tools);
    } finally { handlers.session_shutdown(); }
  };
  const bytes = text => Buffer.byteLength(text, 'utf8');
  // A thread folder of its own per check, as Pi's ctx.cwd gives it.
  let n = 0;
  const thread = () => {
    const cwd = join(scratch, `thread-${++n}`);
    mkdirSync(cwd, {recursive:true});
    return {cwd, ctx:{cwd}, dir:join(cwd, '.pill', 'tool-results')};
  };
  const pathIn = text => /saved whole in (\S+?): read it/.exec(text)?.[1];

  try {
    // 1. A deferred server, the default limit (50 KiB): the eager tool and
    // `pill_call_tool` (a listed tool, and one through `tool_run`).
    await session('deferred', {env:{PI_MCP_EAGER_TOOLS:'items_closed', PI_MCP_EAGER_UNPREFIXED:'1'}}, async tools => {
      assert.ok(tools.items_closed && tools.pill_call_tool, Object.keys(tools).join(','));
      const LIMIT = 50 * 1024;

      // Under the limit: as it was, no file.
      {
        const t = thread();
        const small = await tools.items_closed.execute('call-small', {kind:'big', size:2000}, undefined, undefined, t.ctx);
        assert.equal(small.content[0].text, ascii(2000));
        assert.equal(small.details.items[0].body, ascii(2000));
        assert.equal(small.details.spilled, undefined);
        assert.equal(existsSync(t.dir), false, 'nothing is written under the limit');
        // Exactly at the limit: still inline.
        const at = await tools.items_closed.execute('call-at', {kind:'lines', count:2000}, undefined, undefined, t.ctx);
        assert.equal(at.content[0].text.split('\n').length, 2000);
        assert.equal(existsSync(t.dir), false);
      }

      // The 5.5 MB answer that wedged sessions, through every way in.
      const SIZE = 5_600_000;
      const ways = [
        ['eager', (id, ctx) => tools.items_closed.execute(id, {kind:'big', size:SIZE}, undefined, undefined, ctx), 'items_closed'],
        ['call_tool', (id, ctx) => tools.pill_call_tool.execute(id, {name:'items_closed', arguments:{kind:'big', size:SIZE}}, undefined, undefined, ctx), 'items_closed'],
        ['tool_run', (id, ctx) => tools.pill_call_tool.execute(id, {name:'not_listed', arguments:{kind:'big', size:SIZE}}, undefined, undefined, ctx), 'not_listed'],
      ];
      for (const [way, run, tool] of ways) {
        const t = thread();
        const got = await run(`toolu_${way}`, t.ctx);
        assert.equal(got.content.length, 1, way);
        const text = got.content[0].text;
        assert.ok(bytes(text) <= LIMIT, `${way}: ${bytes(text)} bytes inline`);
        assert.ok(bytes(text) < 8192, `${way}: the summary is compact (${bytes(text)})`);
        assert.match(text, /answered 5,600,000 bytes \(1 line\), past the 51,200-byte \/ 2,000-line inline limit/);
        assert.ok(text.includes('HEAD_MARKER') && text.includes('TAIL_MARKER'), way);
        const path = pathIn(text);
        assert.equal(path, join(t.dir, `pill-${tool}-toolu_${way}.spill.txt`), text.slice(0, 400));
        assert.equal(readFileSync(path, 'utf8'), ascii(SIZE), `${way}: the file holds the whole answer`);
        assert.equal(readFileSync(join(t.dir, '.gitignore'), 'utf8'), '*\n');
        // The session file: no megabytes in details either.
        assert.ok(bytes(JSON.stringify(got.details)) < 1024, `${way}: details ${bytes(JSON.stringify(got.details))} bytes`);
        if (way !== 'tool_run') assert.equal(got.details.truncated, true);
        assert.deepEqual(got.details.spilled, {bytes:SIZE, lines:1, path});
      }

      // Several text blocks: measured together, saved joined.
      {
        const t = thread();
        const got = await tools.items_closed.execute('split', {kind:'split', size:LIMIT}, undefined, undefined, t.ctx);
        assert.equal(readFileSync(pathIn(got.content[0].text), 'utf8'), `part one\n${ascii(LIMIT)}`);
      }

      // Past the line limit, under the byte one.
      {
        const t = thread();
        const got = await tools.items_closed.execute('lines', {kind:'lines', count:2001}, undefined, undefined, t.ctx);
        assert.match(got.content[0].text, /\(2,001 lines\)/);
        assert.equal(readFileSync(pathIn(got.content[0].text), 'utf8').split('\n').length, 2001);
      }

      // Oversized structuredContent beside a small text: left out of
      // details, the text as it was, no file.
      {
        const t = thread();
        const got = await tools.items_closed.execute('details', {kind:'details', size:200_000}, undefined, undefined, t.ctx);
        assert.deepEqual(got.content, [{type:'text', text:'small'}]);
        assert.equal(got.details.truncated, true);
        assert.ok(got.details.bytes > 200_000);
        assert.equal(got.details.blob, undefined);
        assert.equal(existsSync(t.dir), false);
      }

      // An image beside a large text: passed on untouched.
      {
        const t = thread();
        const got = await tools.items_closed.execute('image', {kind:'image', size:SIZE}, undefined, undefined, t.ctx);
        assert.equal(got.content.length, 2);
        assert.equal(got.content[0].type, 'text');
        assert.deepEqual(got.content[1], {type:'image', data:PNG, mimeType:'image/png'});
        assert.equal(readFileSync(pathIn(got.content[0].text), 'utf8'), ascii(SIZE));
      }

      // An `isError` answer past the limit, eager and through call_tool.
      for (const [way, run] of [
        ['eager', ctx => tools.items_closed.execute('err', {kind:'error', size:SIZE}, undefined, undefined, ctx)],
        ['call_tool', ctx => tools.pill_call_tool.execute('err', {name:'items_closed', arguments:{kind:'error', size:SIZE}}, undefined, undefined, ctx)],
      ]) {
        const t = thread();
        await assert.rejects(run(t.ctx), error => {
          assert.ok(bytes(error.message) <= LIMIT, `${way}: ${bytes(error.message)}`);
          assert.match(error.message, /^The error from items_closed was 5,600,000 bytes/);
          assert.ok(error.message.includes('HEAD_MARKER') && error.message.includes('TAIL_MARKER'));
          assert.equal(readFileSync(pathIn(error.message), 'utf8'), ascii(SIZE));
          return true;
        });
      }
      // A small error is the server's own words, untouched.
      await assert.rejects(tools.items_closed.execute('err-small', {kind:'error', size:200}, undefined, undefined, thread().ctx), error => error.message === ascii(200));

      // A call id that would leave the folder stays in it.
      {
        const t = thread();
        const got = await tools.items_closed.execute('../../escape', {kind:'big', size:SIZE}, undefined, undefined, t.ctx);
        const path = pathIn(got.content[0].text);
        assert.equal(dirname(path), t.dir);
        assert.deepEqual(readdirSync(t.cwd), ['.pill']);
      }

      // No ctx (an older Pi): the process's folder.
      {
        const t = thread();
        const before = process.cwd();
        mkdirSync(t.cwd, {recursive:true});
        process.chdir(t.cwd);
        try {
          const got = await tools.items_closed.execute('no-ctx', {kind:'big', size:SIZE});
          assert.equal(dirname(pathIn(got.content[0].text)), join(realpathSync(t.cwd), '.pill', 'tool-results'));
        } finally { process.chdir(before); }
      }
    });

    // 2. A small server (every tool directly), a configured limit of 4 KiB.
    await session('direct', {inlineMax:4096}, async tools => {
      assert.ok(tools.pill_items_closed, Object.keys(tools).join(','));
      // UTF-8: 7 bytes a pair, so no preview cut falls on a boundary by luck.
      {
        const t = thread();
        const got = await tools.pill_items_closed.execute('wide', {kind:'wide', count:5000}, undefined, undefined, t.ctx);
        const text = got.content[0].text;
        assert.ok(bytes(text) <= 4096, `${bytes(text)}`);
        assert.ok(!text.includes('\uFFFD'), 'no character cut in two');
        assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text), 'no lone surrogate');
        assert.match(text, /answered 35,000 bytes/);
        const head = /--- first [\d,]+ bytes ---\n([^\n]*)\n/.exec(text)[1];
        const tail = /--- last [\d,]+ bytes ---\n([^\n]*)$/.exec(text)[1];
        assert.ok(wide(5000).startsWith(head) && head.length > 0, 'the head is the answer\'s start');
        assert.ok(wide(5000).endsWith(tail) && tail.length > 0, 'the tail is the answer\'s end');
        assert.equal(readFileSync(pathIn(text), 'utf8'), wide(5000), 'the file byte-identical');
      }
      // Under 4 KiB: untouched.
      {
        const t = thread();
        const got = await tools.pill_items_closed.execute('ok', {kind:'big', size:4000}, undefined, undefined, t.ctx);
        assert.equal(got.content[0].text, ascii(4000));
        assert.equal(existsSync(t.dir), false);
      }
    });

    // 3. Step 4 (audit): collision-safe names, the folder never through a
    // link, a stale ctx.cwd, and the folder swept of old spills.
    await session('direct', {}, async tools => {
      const run = (id, ctx, kind = 'big') => tools.pill_items_closed.execute(id, {kind, size:5_600_000}, undefined, undefined, ctx);
      // The same call id twice in one folder: two files, the first as it was.
      {
        const t = thread();
        const first = pathIn((await run('dup', t.ctx)).content[0].text);
        const firstBody = readFileSync(first, 'utf8');
        const second = pathIn((await tools.pill_items_closed.execute('dup', {kind:'wide', count:10_000}, undefined, undefined, t.ctx)).content[0].text);
        assert.equal(first, join(t.dir, 'pill-items_closed-dup.spill.txt'));
        assert.equal(second, join(t.dir, 'pill-items_closed-dup-2.spill.txt'));
        assert.equal(readFileSync(first, 'utf8'), firstBody, 'the first spill is never written over');
        assert.equal(readFileSync(second, 'utf8'), wide(10_000));
        const third = pathIn((await run('dup', t.ctx)).content[0].text);
        assert.equal(third, join(t.dir, 'pill-items_closed-dup-3.spill.txt'));
      }
      // `.pill/tool-results` a link out of the thread's folder: nothing
      // written there, the answer bounded inline saying why.
      for (const linkAt of ['tool-results', '.pill']) {
        const t = thread();
        const outside = join(scratch, `outside-${linkAt}`);
        mkdirSync(outside, {recursive:true});
        if (linkAt === '.pill') symlinkSync(outside, join(t.cwd, '.pill'));
        else { mkdirSync(join(t.cwd, '.pill')); symlinkSync(outside, t.dir); }
        const got = await run('linked', t.ctx);
        const text = got.content[0].text;
        assert.ok(bytes(text) <= 50 * 1024);
        assert.match(text, /could not be saved to a file \(.*is a link\)/, text.slice(0, 300));
        assert.deepEqual(readdirSync(outside), [], `${linkAt}: nothing written through the link`);
        assert.equal(got.details.spilled.path, undefined);
      }
      // A relative setting that leads out of the thread's folder: refused.
      // (Checked through a session of its own below.)
      // Pi's ctx.cwd getter throwing (a stale runner): the process's folder.
      {
        const t = thread();
        const stale = {get cwd() { throw new Error('This extension ctx is stale after session replacement or reload.'); }};
        const before = process.cwd();
        process.chdir(t.cwd);
        try {
          const small = await tools.pill_items_closed.execute('stale-small', {kind:'big', size:100}, undefined, undefined, stale);
          assert.equal(small.content[0].text, ascii(100));
          const got = await run('stale', stale);
          assert.equal(dirname(pathIn(got.content[0].text)), join(realpathSync(t.cwd), '.pill', 'tool-results'));
        } finally { process.chdir(before); }
      }
      // Spills past a week go; `.gitignore`, other files and fresh spills stay.
      {
        const t = thread();
        await run('seed', t.ctx);
        const old = join(t.dir, 'pill-items_closed-old.spill.txt');
        const notOurs = join(t.dir, 'notes.md');
        writeFileSync(old, 'old');
        writeFileSync(notOurs, 'keep');
        const eightDays = (Date.now() - 8 * 24 * 3600_000) / 1000;
        utimesSync(old, eightDays, eightDays);
        utimesSync(notOurs, eightDays, eightDays);
        await run('sweep', t.ctx);
        assert.equal(existsSync(old), false, 'a week-old spill is swept');
        assert.ok(existsSync(notOurs), 'only .spill.txt files are swept');
        assert.ok(existsSync(join(t.dir, '.gitignore')));
        assert.ok(existsSync(join(t.dir, 'pill-items_closed-seed.spill.txt')), 'a fresh spill stays');
        assert.ok(existsSync(join(t.dir, 'pill-items_closed-sweep.spill.txt')));
      }
    });
    // Past the byte budget: oldest first, and only until the rest fits.
    await session('direct', {spillBudget:12_000_000}, async tools => {
      const t = thread();
      const run = id => tools.pill_items_closed.execute(id, {kind:'big', size:5_600_000}, undefined, undefined, t.ctx);
      const at = name => join(t.dir, `pill-items_closed-${name}.spill.txt`);
      await run('oldest'); await run('older');
      const hours = h => (Date.now() - h * 3600_000) / 1000;
      utimesSync(at('oldest'), hours(5), hours(5));
      utimesSync(at('older'), hours(3), hours(3));
      // 3 × 5.6 MB past 12 MB: the oldest goes, the rest fit.
      await run('new');
      assert.equal(existsSync(at('oldest')), false);
      assert.ok(existsSync(at('older')) && existsSync(at('new')));
      // Past it again: the next oldest goes, and then the rest fits (the
      // guards for fresh and just-written spills: the next session).
      await run('fresh');
      assert.equal(existsSync(at('older')), false);
      assert.ok(existsSync(at('new')) && existsSync(at('fresh')));
      assert.ok(statSync(at('fresh')).size === 5_600_000);
    });
    // A budget nothing fits (1 byte): only what is old enough goes; a spill
    // under an hour old and the one just written stay, past the budget.
    await session('direct', {spillBudget:1}, async tools => {
      const t = thread();
      const run = id => tools.pill_items_closed.execute(id, {kind:'big', size:5_600_000}, undefined, undefined, t.ctx);
      const at = name => join(t.dir, `pill-items_closed-${name}.spill.txt`);
      await run('aged');
      const twoHours = (Date.now() - 2 * 3600_000) / 1000;
      utimesSync(at('aged'), twoHours, twoHours);
      await run('fresh1');
      assert.equal(existsSync(at('aged')), false, 'two hours old, past the budget: swept');
      assert.ok(existsSync(at('fresh1')), 'the one just written stays, past the budget');
      await run('fresh2');
      assert.ok(existsSync(at('fresh1')), 'one under an hour old stays, past the budget');
      assert.ok(existsSync(at('fresh2')), 'the one just written stays, past the budget');
    });
    // A spill folder set to one of the thread's own (absolute here): its
    // own `.txt` files are never swept, old or past the budget; only old
    // `.spill.txt` files are.
    {
      const custom = join(scratch, 'custom-spill');
      mkdirSync(custom, {recursive:true});
      const notes = join(custom, 'notes.txt'), reqs = join(custom, 'requirements.txt'), old = join(custom, 'pill-items_closed-old.spill.txt');
      writeFileSync(notes, 'notes'.repeat(1000));
      writeFileSync(reqs, 'reqs'.repeat(1000));
      writeFileSync(old, 'old');
      const ago = h => (Date.now() - h * 3600_000) / 1000;
      utimesSync(notes, ago(8 * 24), ago(8 * 24));
      utimesSync(reqs, ago(2), ago(2));
      utimesSync(old, ago(8 * 24), ago(8 * 24));
      await session('direct', {spillDir:custom, spillBudget:1}, async tools => {
        const got = await tools.pill_items_closed.execute('custom', {kind:'big', size:5_600_000}, undefined, undefined, thread().ctx);
        assert.equal(pathIn(got.content[0].text), join(custom, 'pill-items_closed-custom.spill.txt'));
        assert.equal(existsSync(old), false, 'an old .spill.txt is swept');
        assert.equal(readFileSync(notes, 'utf8'), 'notes'.repeat(1000), 'an 8-day-old notes.txt stays');
        assert.equal(readFileSync(reqs, 'utf8'), 'reqs'.repeat(1000), 'a requirements.txt past the budget stays');
        assert.equal(existsSync(join(custom, '.gitignore')), false, 'a set spillDir gets no .gitignore');
      });
    }
    // A spill folder set elsewhere (relative, by `spillDir` or
    // `PI_MCP_SPILL_DIR`): no `.gitignore` written there, and one already
    // there untouched; the default folder's never made either.
    for (const extra of [{spillDir:'out'}, {env:{PI_MCP_SPILL_DIR:'out'}}]) {
      await session('direct', extra, async tools => {
        const fresh = thread();
        const got = await tools.pill_items_closed.execute('rel', {kind:'big', size:5_600_000}, undefined, undefined, fresh.ctx);
        const out = join(fresh.cwd, 'out');
        assert.equal(dirname(pathIn(got.content[0].text)), out, got.content[0].text.slice(0, 400));
        assert.equal(existsSync(join(out, '.gitignore')), false, `${JSON.stringify(extra)}: no .gitignore written`);
        assert.equal(existsSync(fresh.dir), false, 'the default folder is never made');
        const kept = thread();
        const keptOut = join(kept.cwd, 'out');
        mkdirSync(keptOut, {recursive:true});
        writeFileSync(join(keptOut, '.gitignore'), 'node_modules/\n');
        const again = await tools.pill_items_closed.execute('rel-kept', {kind:'big', size:5_600_000}, undefined, undefined, kept.ctx);
        assert.equal(dirname(pathIn(again.content[0].text)), keptOut);
        assert.equal(readFileSync(join(keptOut, '.gitignore'), 'utf8'), 'node_modules/\n', `${JSON.stringify(extra)}: an existing .gitignore untouched`);
      });
    }
    // An absolute spill folder that is a link: refused, nothing written
    // through it, bounded inline saying why.
    {
      const target = join(scratch, 'abs-target');
      const link = join(scratch, 'abs-link');
      mkdirSync(target, {recursive:true});
      symlinkSync(target, link);
      await session('direct', {spillDir:link}, async tools => {
        const got = await tools.pill_items_closed.execute('abs', {kind:'big', size:5_600_000}, undefined, undefined, thread().ctx);
        const text = got.content[0].text;
        assert.ok(bytes(text) <= 50 * 1024);
        assert.match(text, /could not be saved to a file \(.*is a link\)/, text.slice(0, 300));
        assert.deepEqual(readdirSync(target), [], 'nothing written through the link');
      });
    }
    // A relative spill folder leading out of the thread's folder: refused.
    await session('direct', {spillDir:'../elsewhere'}, async tools => {
      const t = thread();
      const got = await tools.pill_items_closed.execute('out', {kind:'big', size:5_600_000}, undefined, undefined, t.ctx);
      assert.match(got.content[0].text, /could not be saved to a file \(the spill folder leads out of the thread's folder\)/);
      assert.equal(existsSync(join(scratch, 'elsewhere')), false);
    });

    // 4. A file that cannot be written (the spill folder is under a plain
    // file): still bounded, saying why; nothing thrown for the write.
    const blocker = join(scratch, 'not-a-folder');
    writeFileSync(blocker, 'x');
    await session('direct', {env:{PI_MCP_SPILL_DIR:join(blocker, 'spill')}}, async tools => {
      const got = await tools.pill_items_closed.execute('nowrite', {kind:'big', size:5_600_000}, undefined, undefined, thread().ctx);
      const text = got.content[0].text;
      assert.ok(bytes(text) <= 50 * 1024, `${bytes(text)}`);
      assert.match(text, /could not be saved to a file \(.+\): only its start and end are below/);
      assert.ok(text.includes('HEAD_MARKER') && text.includes('TAIL_MARKER'));
      assert.equal(got.details.spilled.path, undefined);
      assert.ok(got.details.spilled.error);
      await assert.rejects(tools.pill_items_closed.execute('nowrite-err', {kind:'error', size:5_600_000}, undefined, undefined, thread().ctx), error => {
        assert.ok(bytes(error.message) <= 50 * 1024);
        assert.match(error.message, /could not be saved to a file/);
        return true;
      });
    });
  } finally {
    rmSync(scratch, {recursive:true, force:true});
  }
  console.log('pi-mcp-spill: ok');
}
