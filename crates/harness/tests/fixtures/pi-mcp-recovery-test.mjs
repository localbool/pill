// B101: a session whose MCP handshake fails (the server's initialize or its
// first tools/list errs, or the server exits) still gets
// `<name>_search_tools` and `<name>_call_tool`, and the first call through
// them connects: one shared handshake, retried a bounded number of times,
// with a clear error when it gives up and a fresh try on the next call.
// Shutdown, a new session and cancellation stop or take over a handshake
// in flight without leaking a server or a reconnect.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
import {appendFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const mode = {type:'object', properties:{mode:{type:'string'}}};
function catalog(count) {
  const tools = [];
  for (let i = 0; i < count; i++) tools.push({name: i === 0 ? 'board_post' : `wiki_page_${i}`, description:`Tool ${i}.`, inputSchema:mode});
  return tools;
}

if (process.argv[2] === 'server') {
  // Each server process counts itself in FIXTURE_STATE, one line holding
  // its pid; the processes numbered in FIXTURE_FAIL (1-based, comma
  // separated, or `all`) fail their handshake the FIXTURE_HOW way. Slow
  // init: those numbered in FIXTURE_SLOW_INIT answer initialize only after
  // FIXTURE_SLOW_MS (default 30 s, past the test's end), so their handshake
  // is in flight for as long as a test needs.
  appendFileSync(process.env.FIXTURE_STATE, `${process.pid}\n`);
  const index = readFileSync(process.env.FIXTURE_STATE, 'utf8').split('\n').filter(Boolean).length;
  const listed = name => process.env[name] === 'all' || (process.env[name] ?? '').split(',').includes(String(index));
  const failing = listed('FIXTURE_FAIL');
  const slow = listed('FIXTURE_SLOW_INIT') ? Number(process.env.FIXTURE_SLOW_MS ?? '30000') : 0;
  const how = process.env.FIXTURE_HOW ?? 'init-error';
  const tools = catalog(Number(process.env.FIXTURE_COUNT ?? '20'));
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      if (failing && how === 'exit') process.exit(1);
      if (failing && how === 'init-error') return send({jsonrpc:'2.0', id:msg.id, error:{code:-32603, message:'hub timed out'}});
      const answer = () => send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'recovery', version:'1'}}});
      return slow ? setTimeout(answer, slow) : answer();
    }
    if (msg.method === 'tools/list') {
      if (failing && how === 'list-error') return send({jsonrpc:'2.0', id:msg.id, error:{code:-32603, message:'list timed out'}});
      return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    }
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    if (args?.mode === 'crash') process.exit(1);
    send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text:`spawn ${index}`}], structuredContent:{name, arguments:args}}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const dir = mkdtempSync(join(tmpdir(), 'pi-mcp-recovery-'));
  let runs = 0;
  // A fresh extension over a fresh spawn count.
  const load = (env = {}) => {
    const state = join(dir, `state-${++runs}`);
    appendFileSync(state, '');
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{FIXTURE_STATE:state, ...env}});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => tools[tool.name] = tool});
    const spawned = () => readFileSync(state, 'utf8').split('\n').filter(Boolean).map(Number);
    const spawns = () => spawned().length;
    // The pid of the index-th server process (1-based).
    const pid = index => spawned()[index - 1];
    return {handlers, tools, spawns, pid};
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Waits, polling, until `check` holds; fails after `limit` ms.
  const until = async (check, what, limit = 10_000) => {
    const began = Date.now();
    while (!check()) {
      if (Date.now() - began > limit) assert.fail(`waited ${limit} ms for ${what}`);
      await sleep(10);
    }
  };
  // Gone: killed and reaped, not left running or a zombie.
  const gone = pid => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
  // stderr is kept, and given back, around `fn`.
  const quiet = async fn => {
    const said = [], write = process.stderr.write;
    process.stderr.write = chunk => { said.push(String(chunk)); return true; };
    try { await fn(); } finally { process.stderr.write = write; }
    return said.join('');
  };
  const text = result => result.content[0].text;
  const json = result => JSON.parse(text(result));
  const META = ['pill_call_tool', 'pill_search_tools'];

  try {
    // 1. initialize errs once (the hub timing out as the session starts):
    // the session starts with both meta-tools, says why on stderr, and the
    // first call connects a new server and runs.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1', FIXTURE_HOW:'init-error'});
      try {
        const said = await quiet(() => handlers.session_start());
        assert.match(said, /starting the MCP server pill failed \(hub timed out\); pill_search_tools and pill_call_tool stand in/);
        assert.deepEqual(Object.keys(tools).sort(), META);
        assert.equal(tools.pill_search_tools.description, 'Search the tools of pill by keyword; returns names, descriptions and input schemas. Run one with pill_call_tool.');
        assert.match(tools.pill_call_tool.description, /^Run one of the tools of pill by name/);
        const ran = await tools.pill_call_tool.execute('c', {name:'board_post', arguments:{mode:'x'}});
        assert.equal(text(ran), 'spawn 2');
        assert.deepEqual(ran.details, {name:'board_post', arguments:{mode:'x'}});
        assert.equal(json(await tools.pill_search_tools.execute('s', {})).total, 20);
        assert.equal(spawns(), 2);
      } finally { handlers.session_shutdown(); }
    }

    // 2. The first tools/list errs: the search meta-tool, with no catalog
    // yet, connects first and answers from the new server's catalog.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1', FIXTURE_HOW:'list-error'});
      try {
        assert.match(await quiet(() => handlers.session_start()), /list timed out/);
        assert.deepEqual(Object.keys(tools).sort(), META);
        const found = json(await tools.pill_search_tools.execute('s', {query:'board_post'}));
        assert.equal(found.tools[0].name, 'board_post');
        assert.equal(spawns(), 2);
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'wiki_page_3'})), 'spawn 2');
      } finally { handlers.session_shutdown(); }
    }

    // 3. The server exits at the start and on the first two reconnects:
    // the third reconnect, after the backoff, serves the call.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1,2,3', FIXTURE_HOW:'exit'});
      try {
        assert.match(await quiet(() => handlers.session_start()), /starting the MCP server pill failed \(/);
        const began = Date.now();
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'board_post'})), 'spawn 4');
        assert.ok(Date.now() - began >= 1200, `backoff took ${Date.now() - began} ms`);
        assert.equal(spawns(), 4);
      } finally { handlers.session_shutdown(); }
    }

    // 4. Bounded: three failed reconnects fail the call clearly, having run
    // nothing; the next call tries again and, the server back, runs.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1,2,3,4', FIXTURE_HOW:'init-error'});
      try {
        await quiet(() => handlers.session_start());
        await assert.rejects(tools.pill_call_tool.execute('c', {name:'board_post'}),
          error => error.message === 'the MCP server pill could not be reached after 3 attempts (hub timed out); nothing was run, and the next call tries again');
        assert.equal(spawns(), 4);
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'board_post'})), 'spawn 5');
        assert.equal(spawns(), 5);
      } finally { handlers.session_shutdown(); }
    }

    // 5. One handshake at a time: calls made together share it.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1'});
      try {
        await quiet(() => handlers.session_start());
        const ran = await Promise.all([
          ...Array.from({length: 4}, (_, i) => tools.pill_call_tool.execute('c', {name:`wiki_page_${i + 1}`})),
          tools.pill_search_tools.execute('s', {query:'wiki'}),
        ]);
        assert.deepEqual(ran.slice(0, 4).map(text), ['spawn 2', 'spawn 2', 'spawn 2', 'spawn 2']);
        assert.equal(spawns(), 2);
      } finally { handlers.session_shutdown(); }
    }

    // 6. A small catalog (direct tools when the handshake works) also gets
    // the meta-tools when it fails: its size is unknown then.
    {
      const {handlers, tools} = load({FIXTURE_FAIL:'1', FIXTURE_COUNT:'3'});
      try {
        await quiet(() => handlers.session_start());
        assert.deepEqual(Object.keys(tools).sort(), META);
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'pill_wiki_page_2'})), 'spawn 2');
      } finally { handlers.session_shutdown(); }
    }

    // 7. A direct tool whose server crashed reconnects on the next call,
    // without a new session; the crashed call is never run again.
    {
      const {handlers, tools, spawns} = load({FIXTURE_COUNT:'3'});
      try {
        await handlers.session_start();
        assert.deepEqual(Object.keys(tools).sort(), ['pill_board_post', 'pill_wiki_page_1', 'pill_wiki_page_2']);
        await assert.rejects(tools.pill_board_post.execute('c', {mode:'crash'}), /exited/);
        assert.equal(text(await tools.pill_wiki_page_1.execute('c', {})), 'spawn 2');
        assert.equal(spawns(), 2);
      } finally { handlers.session_shutdown(); }
    }

    // 8. A resumed session whose handshake fails keeps the catalog it had:
    // search answers from it at once, and a call reconnects.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'2'});
      try {
        await handlers.session_start();
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'board_post'})), 'spawn 1');
        await quiet(() => handlers.session_start());
        assert.deepEqual(Object.keys(tools).sort(), META);
        assert.match(tools.pill_search_tools.description, /^Search the 20 tools of pill/);
        assert.equal(json(await tools.pill_search_tools.execute('s', {})).total, 20);
        assert.equal(spawns(), 2);
        assert.equal(text(await tools.pill_call_tool.execute('c', {name:'board_post'})), 'spawn 3');
      } finally { handlers.session_shutdown(); }
    }

    // 9. Shut down, nothing reconnects: a call says it is not connected.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1'});
      await quiet(() => handlers.session_start());
      handlers.session_shutdown();
      await assert.rejects(tools.pill_call_tool.execute('c', {name:'board_post'}), /not connected/);
      await assert.rejects(tools.pill_search_tools.execute('s', {}), /not connected/);
      assert.equal(spawns(), 1);
    }

    // 10. A call cancelled while it waits to reconnect ends at once.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'all'});
      try {
        await quiet(() => handlers.session_start());
        const controller = new AbortController();
        const waiting = tools.pill_call_tool.execute('c', {name:'board_post'}, controller.signal);
        // Cancelled once its first reconnect's server is up, well before
        // the 250 ms backoff that would start a second.
        await until(() => spawns() === 2, 'the first reconnect');
        const began = Date.now();
        controller.abort();
        await assert.rejects(waiting, error => error.message === 'Pill MCP request cancelled');
        assert.ok(Date.now() - began < 500, `cancel took ${Date.now() - began} ms`);
        // No more reconnects, past the longest backoff (1 s) and then some.
        await sleep(2000);
        assert.equal(spawns(), 2, 'a cancelled call kept reconnecting');
      } finally { handlers.session_shutdown(); }
    }

    // 11. Shut down while a call's handshake is in flight: the call fails,
    // its server is killed and reaped, and nothing reconnects.
    {
      const {handlers, tools, spawns, pid} = load({FIXTURE_FAIL:'1', FIXTURE_SLOW_INIT:'2'});
      await quiet(() => handlers.session_start());
      const waiting = tools.pill_call_tool.execute('c', {name:'board_post'});
      await until(() => spawns() === 2, 'the reconnect to start');
      handlers.session_shutdown();
      await assert.rejects(waiting, error => error.message === 'Pill MCP connection closed');
      await until(() => gone(pid(2)), 'the in-flight server to be reaped');
      await sleep(2000);
      assert.equal(spawns(), 2, 'reconnected after shutdown');
    }

    // 12. Shut down while a call waits out a backoff: the call fails when
    // the wait ends, without the attempt it was waiting for.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'all'});
      await quiet(() => handlers.session_start());
      const waiting = tools.pill_call_tool.execute('c', {name:'board_post'});
      // Server 3 is the second attempt: its handshake fails at once, then
      // the call waits 1 s before the third.
      await until(() => spawns() === 3, 'the second attempt');
      await sleep(300);
      handlers.session_shutdown();
      await assert.rejects(waiting, error => error.message === 'Pill MCP is not connected');
      await sleep(1500);
      assert.equal(spawns(), 3, 'reconnected after shutdown');
    }

    // 13. A new session starts while a call's reconnect is in flight: the
    // session's own server replaces it (killed and reaped), and the call
    // runs on the new session's server.
    {
      const {handlers, tools, spawns, pid} = load({FIXTURE_FAIL:'1', FIXTURE_SLOW_INIT:'2'});
      try {
        await quiet(() => handlers.session_start());
        const waiting = tools.pill_call_tool.execute('c', {name:'board_post'});
        await until(() => spawns() === 2, 'the reconnect to start');
        await handlers.session_start();
        assert.equal(text(await waiting), 'spawn 3');
        assert.equal(spawns(), 3);
        await until(() => gone(pid(2)), 'the replaced server to be reaped');
        assert.ok(!gone(pid(3)), 'the new session\'s server is running');
      } finally { handlers.session_shutdown(); }
    }

    // 14. Two calls share one in-flight handshake and one is cancelled:
    // the other still runs, on that same server.
    {
      const {handlers, tools, spawns} = load({FIXTURE_FAIL:'1', FIXTURE_SLOW_INIT:'2', FIXTURE_SLOW_MS:'800'});
      try {
        await quiet(() => handlers.session_start());
        const controller = new AbortController();
        const cancelled = tools.pill_call_tool.execute('c', {name:'board_post'}, controller.signal);
        const kept = tools.pill_call_tool.execute('c', {name:'wiki_page_1'});
        await until(() => spawns() === 2, 'the shared handshake to start');
        const began = Date.now();
        controller.abort();
        await assert.rejects(cancelled, error => error.message === 'Pill MCP request cancelled');
        assert.ok(Date.now() - began < 500, `cancel took ${Date.now() - began} ms`);
        assert.equal(text(await kept), 'spawn 2');
        assert.equal(spawns(), 2);
      } finally { handlers.session_shutdown(); }
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}
