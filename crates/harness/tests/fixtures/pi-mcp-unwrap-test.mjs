// The Pi bridge past the defer threshold, as Pi itself runs a call:
// `prepareArguments`, then the schema check, then `execute`.
// - Directly registered tools (the eager ones, and a small server's) parse
//   JSON-text input their schema wants as an object or array, and say
//   their input schema on an argument error.
// - `<name>_call_tool` takes off up to 3 `<name>_call_tool` wrappers, folds
//   outer keys in (the innermost given winning), and leaves a server's own
//   `call_tool`/`search_tools` alone.
// - A call naming no tool passes Pi's schema check and says the shape it
//   takes, with the tools registered directly; with the server down it
//   says so at once, without trying to connect.
import assert from 'node:assert/strict';
import {appendFileSync, mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const POST = {type:'object', properties:{text:{type:'string'}, data:{type:'object'}, tags:{type:'array'}, mode:{type:'string'}}, required:['text'], additionalProperties:false};
const READ = {type:'object', properties:{channel:{type:'string'}, limit:{type:'number'}, mode:{type:'string'}}};
const small = name => ({name, description:`${name}.`, inputSchema:{type:'object', properties:{mode:{type:'string'}}}});
const filler = count => Array.from({length:count}, (_, i) => small(`wiki_page_${i}`));

function catalog(which) {
  switch (which) {
    case 'main': return [
      {name:'board_post', description:'Post on the board.', inputSchema:POST},
      {name:'board_read', description:'Read the board.', inputSchema:READ},
      // One of Pi's own tool names: registered prefixed.
      {...small('find')},
      // No description and no input schema of its own.
      {name:'bare_tool'},
      ...filler(16),
    ];
    // The server's own `call_tool` and `search_tools`.
    case 'collide': return [small('call_tool'), small('search_tools'), small('x'), ...filler(16)];
    case 'small': return [{name:'a', description:'A.', inputSchema:POST}, small('b')];
  }
  throw new Error(`no catalog ${which}`);
}

if (process.argv[2] === 'server') {
  // Each server process counts itself in FIXTURE_STATE; with FIXTURE_FAIL
  // set, every one exits before its handshake.
  if (process.env.FIXTURE_STATE) appendFileSync(process.env.FIXTURE_STATE, `${process.pid}\n`);
  if (process.env.FIXTURE_FAIL === 'all') process.exit(1);
  const tools = catalog(process.env.FIXTURE_CATALOG);
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'unwrap', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    const fail = text => send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text}], isError:true}});
    switch (args?.mode) {
      case 'rmcp-missing': return send({jsonrpc:'2.0', id:msg.id, error:{code:-32602, message:'failed to deserialize parameters: missing field `text`'}});
      case 'rpc-code-only': return send({jsonrpc:'2.0', id:msg.id, error:{code:-32602, message:'bad request'}});
      case 'is-error-required': return fail('text is required');
      case 'rpc-internal': return send({jsonrpc:'2.0', id:msg.id, error:{code:-32603, message:'internal error: disk full'}});
      case 'is-error-runtime': return fail('database is locked');
    }
    send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text:'ok'}], structuredContent:{name, arguments:args}}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const dir = mkdtempSync(join(tmpdir(), 'pi-mcp-unwrap-'));
  let runs = 0;
  const EAGER = {PI_MCP_EAGER_TOOLS:'board_post,board_read,find,bare_tool', PI_MCP_EAGER_UNPREFIXED:'1'};
  const load = (which, env = {}) => {
    const state = join(dir, `state-${++runs}`);
    appendFileSync(state, '');
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{FIXTURE_CATALOG:which, FIXTURE_STATE:state, ...env}});
    const handlers = {}, tools = {}, order = [];
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => { tools[tool.name] = tool; order.push(tool.name); }});
    const spawns = () => readFileSync(state, 'utf8').split('\n').filter(Boolean).length;
    return {handlers, tools, order, spawns};
  };
  const session = async (which, env, test) => {
    const loaded = load(which, env);
    try {
      await loaded.handlers.session_start();
      await test(loaded);
    } finally { loaded.handlers.session_shutdown(); }
  };

  // Pi 1.5.2's order (pi-agent-core agent-loop: prepareArguments, then
  // pi-ai's validateToolArguments, then execute), its check cut down to
  // what these schemas use: an object, `required`, and each given
  // property's `type`.
  const typed = {
    string: value => typeof value === 'string',
    number: value => typeof value === 'number',
    object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    array: value => Array.isArray(value),
  };
  const validate = (schema, args) => {
    if (!typed.object(args)) throw new Error('Validation failed: root: must be object');
    for (const key of schema.required ?? []) {
      if (!(key in args)) throw new Error(`Validation failed: root: must have required property '${key}'`);
    }
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      if (key in args && property.type && !typed[property.type](args[key])) throw new Error(`Validation failed: ${key}: must be ${property.type}`);
    }
    return args;
  };
  const viaPi = (tool, raw) => {
    const args = tool.prepareArguments ? tool.prepareArguments(raw) : raw;
    let checked;
    try {
      checked = validate(tool.parameters, args);
    } catch (error) {
      return Promise.reject(error);
    }
    return tool.execute('c', checked);
  };
  const META = ['pill_search_tools', 'pill_call_tool'];
  const DIRECT = 'board_post, board_read, pill_find, bare_tool';
  const SHAPE = '{"name": "<tool>", "arguments": {...}}';
  const saysShape = (why = /no tool name was given/) => error => {
    assert.ok(error.message.includes(SHAPE), error.message);
    assert.ok(error.message.includes(`These can also be called directly: ${DIRECT}.`), error.message);
    assert.ok(error.message.includes('pill_search_tools'), error.message);
    assert.match(error.message, why);
    return true;
  };
  const POST_SCHEMA = JSON.stringify(POST);

  await session('main', EAGER, async ({tools, order}) => {
    assert.deepEqual(order, ['board_post', 'board_read', 'pill_find', 'bare_tool', ...META]);

    // 1. A directly registered tool: its description and schema, or ""
    // and {type: "object"} where the server gave none.
    const post = tools.board_post;
    assert.equal(post.description, 'Post on the board.');
    assert.deepEqual(post.parameters, POST);
    assert.equal(tools.bare_tool.description, '');
    assert.deepEqual(tools.bare_tool.parameters, {type:'object'});
    assert.deepEqual((await post.execute('d', {text:'hi'})).details, {name:'board_post', arguments:{text:'hi'}});
    assert.deepEqual((await tools.board_read.execute('d', undefined)).details, {name:'board_read', arguments:{}});

    // Its arguments as JSON text are parsed: the whole object, or a
    // property its schema says is an object or array. Nothing else changes.
    const prepare = post.prepareArguments;
    assert.deepEqual(prepare('{"text":"hi"}'), {text:'hi'});
    assert.deepEqual(prepare(' '), {});
    assert.deepEqual(prepare('null'), {});
    assert.equal(prepare('not json'), 'not json');
    assert.equal(prepare('[1]'), '[1]');
    assert.deepEqual(prepare({text:'hi', data:'{"a":1}', tags:'["x"]'}), {text:'hi', data:{a:1}, tags:['x']});
    assert.deepEqual(prepare('{"text":"hi","data":"{\\"a\\":1}"}'), {text:'hi', data:{a:1}});
    const given = {text:'{"a":1}', data:{a:1}, tags:['x']};
    assert.equal(prepare(given), given, 'a valid input is the same object');
    assert.deepEqual(given, {text:'{"a":1}', data:{a:1}, tags:['x']}, 'and is never changed');
    for (const kept of [{text:'hi', data:'not json'}, {text:'hi', data:'[1]'}, {text:'hi', tags:'{"a":1}'}, {text:'hi', data:'null'}]) {
      assert.equal(prepare(kept), kept, JSON.stringify(kept));
    }
    const input = {text:'hi', data:'{"a":1}'};
    prepare(input);
    assert.deepEqual(input, {text:'hi', data:'{"a":1}'}, 'what is parsed is a copy');
    assert.equal(prepare(undefined), undefined);
    // A property its schema says is a string stays as given.
    const loose = {channel:'{"a":1}'};
    assert.equal(tools.board_read.prepareArguments(loose), loose);
    // Through Pi: the whole call as JSON text, and an object property as
    // JSON text, both pass the schema check and reach the server parsed.
    assert.deepEqual((await viaPi(post, '{"text":"hi","data":"{\\"a\\":1}"}')).details.arguments, {text:'hi', data:{a:1}});
    assert.deepEqual((await viaPi(post, {text:'hi', tags:'["x","y"]'})).details.arguments, {text:'hi', tags:['x', 'y']});
    await assert.rejects(viaPi(post, 'not json'), /must be object/);

    // An argument error says its input schema, as call_tool's does; any
    // other failure is as the server said it.
    for (const mode of ['rmcp-missing', 'rpc-code-only', 'is-error-required']) {
      await assert.rejects(viaPi(post, {text:'x', mode}), error => {
        assert.ok(error.message.endsWith(`\nboard_post input schema: ${POST_SCHEMA}`), `${mode}: ${error.message}`);
        assert.equal(error.message.split('input schema').length, 2);
        return true;
      });
    }
    await assert.rejects(post.execute('d', {text:'x', mode:'rmcp-missing'}), error => error.code === -32602);
    await assert.rejects(tools.bare_tool.execute('d', {mode:'is-error-required'}), error => error.message === 'text is required\nbare_tool input schema: {"type":"object"}');
    for (const [mode, said] of [['rpc-internal', 'internal error: disk full'], ['is-error-runtime', 'database is locked']]) {
      await assert.rejects(post.execute('d', {text:'x', mode}), error => error.message === said, mode);
    }

    const call = tools.pill_call_tool, prepareCall = call.prepareArguments;

    // 2. call_tool wrapped around the call meant, 1 to 3 deep, as objects
    // or JSON text, under any of its names: the inner call runs.
    const wrap = (inner, wrapper = 'pill_call_tool') => ({name:wrapper, arguments:inner});
    const meant = {name:'board_post', arguments:{text:'deep'}};
    const expected = {name:'board_post', arguments:{text:'deep'}};
    const cases = [
      wrap(meant),
      wrap(wrap(meant)),
      wrap(wrap(wrap(meant))),
      wrap(JSON.stringify(meant)),
      wrap(JSON.stringify(wrap(meant))),
      wrap(wrap(JSON.stringify(wrap(meant, 'call_tool')), 'mcp__pill__call_tool')),
      wrap({name:'pill_board_post', arguments:'{"text":"deep"}'}),
      wrap({name:'mcp__pill__board_post', arguments:{text:'deep'}}),
      wrap(meant, ' call_tool '),
      wrap(meant, 'mcp__pill__call_tool'),
      JSON.stringify(wrap(wrap(meant))),
    ];
    for (const args of cases) {
      const prepared = prepareCall(args);
      assert.deepEqual(prepared, {...expected, name:prepared.name}, JSON.stringify(args));
      assert.deepEqual((await viaPi(call, args)).details, expected, JSON.stringify(args));
    }
    // Keys beside a name fold into the call's arguments at every level,
    // the innermost given winning.
    assert.deepEqual(prepareCall({name:'pill_call_tool', text:'outer', arguments:{name:'board_post', data:{a:1}}}), {name:'board_post', arguments:{text:'outer', data:{a:1}}});
    assert.deepEqual(prepareCall({name:'pill_call_tool', text:'outer', arguments:{name:'board_post', text:'mid', arguments:{text:'inner'}}}), {name:'board_post', arguments:{text:'inner'}});
    assert.deepEqual(prepareCall(wrap({name:'board_post', text:'beside'})), {name:'board_post', arguments:{text:'beside'}});
    // The search meta-tool wrapped: still a search.
    assert.equal(JSON.parse((await viaPi(call, wrap({name:'search_tools', arguments:{query:'board_read'}}))).content[0].text).tools[0].name, 'board_read');
    // Not a wrapper, or not an object call inside: left as it was.
    const plain = {name:'board_post', arguments:{name:'pill_call_tool', text:'x'}};
    assert.equal(prepareCall(plain), plain);
    for (const args of [wrap('not json'), wrap('[1]'), wrap({text:'no name'}), wrap({name:'  '}), wrap({name:3}), wrap([meant])]) {
      assert.deepEqual(prepareCall(args).name, 'pill_call_tool', JSON.stringify(args));
    }
    // Past 3 deep it stops, and the call says the shape it wants.
    const four = wrap(wrap(wrap(wrap(meant))));
    const stopped = prepareCall(four);
    assert.equal(stopped.name, 'pill_call_tool');
    assert.deepEqual(stopped.arguments, meant);
    await assert.rejects(viaPi(call, four), saysShape(/pill_call_tool wraps no tool to run \(or is nested more than 3 deep\)/));
    await assert.rejects(viaPi(call, wrap({text:'x'})), saysShape(/wraps no tool to run/));
    await assert.rejects(viaPi(call, {name:'call_tool'}), saysShape(/call_tool wraps no tool to run/));

    // 3. A call naming no tool passes Pi's schema check: it says the shape
    // and the tools registered directly (bare, or prefixed where bare is
    // one of Pi's own names).
    for (const raw of [{}, {text:'x'}, {name:null}, {name:null, arguments:null, text:'hi'}, {arguments:{text:'x'}}, {arguments:'not json'}, '{}', '{"text":"x"}', {name:''}, {name:'   '}]) {
      const prepared = prepareCall(raw);
      if (typeof raw !== 'object' || raw.name === undefined || raw.name === null) assert.deepEqual(prepared, {name:''}, JSON.stringify(raw));
      assert.doesNotThrow(() => validate(call.parameters, prepared), JSON.stringify(raw));
      await assert.rejects(viaPi(call, raw), saysShape(), JSON.stringify(raw));
    }
    await assert.rejects(call.execute('c', undefined), saysShape());
    // A call wrapped in `arguments` with no name of its own is the one run,
    // as an object or JSON text, keys beside it folding in (the inner given
    // winning), and wrappers inside it taken off as before.
    const unnamed = [
      [{arguments:{name:'board_read', arguments:{channel:'dev'}}}, {channel:'dev'}],
      [{arguments:{name:'board_read', channel:'dev'}}, {channel:'dev'}],
      [{name:null, arguments:'{"name":"board_read","arguments":{"channel":"dev"}}'}, {channel:'dev'}],
      [{limit:5, arguments:{name:'board_read', arguments:{channel:'dev'}}}, {limit:5, channel:'dev'}],
      [{channel:'outer', arguments:{name:'board_read', channel:'inner'}}, {channel:'inner'}],
      [{arguments:{name:'pill_call_tool', arguments:{name:'board_read', arguments:{channel:'dev'}}}}, {channel:'dev'}],
    ];
    for (const [raw, args] of unnamed) {
      assert.deepEqual(prepareCall(raw), {name:'board_read', arguments:args}, JSON.stringify(raw));
      assert.deepEqual((await viaPi(call, raw)).details, {name:'board_read', arguments:args}, JSON.stringify(raw));
    }
    // The whole call as JSON text of an object is that call.
    assert.deepEqual((await viaPi(call, ' {"name":"board_read","arguments":{"channel":"dev"}} ')).details, {name:'board_read', arguments:{channel:'dev'}});
    assert.deepEqual((await viaPi(call, '{"name":"board_read","channel":"dev"}')).details, {name:'board_read', arguments:{channel:'dev'}});
    // Text that is no object stays for the schema check to refuse, and a
    // `name` of another kind too; undefined and null stay as they are.
    for (const kept of ['not json', '[1]', '3', ' ']) {
      assert.equal(prepareCall(kept), kept);
      await assert.rejects(viaPi(call, kept), /must be object/);
    }
    const numbered = {name:3, text:'hi'};
    assert.equal(prepareCall(numbered), numbered);
    await assert.rejects(viaPi(call, numbered), /name: must be string/);
    assert.equal(prepareCall(undefined), undefined);
    assert.equal(prepareCall(null), null);
    // A name that is no tool still fails as unknown, with close ones.
    await assert.rejects(viaPi(call, {name:'board_raed'}), /no tool named "board_raed"/);
  });

  // 4. A server with tools of its own named `call_tool` and
  // `search_tools`: naming either through call_tool runs the server's own
  // (never unwrapped).
  await session('collide', {}, async ({tools, order}) => {
    assert.deepEqual(order, META);
    const call = tools.pill_call_tool;
    for (const name of ['call_tool', 'pill_call_tool', 'mcp__pill__call_tool']) {
      const prepared = call.prepareArguments({name, arguments:{name:'x', arguments:{}}});
      assert.equal(prepared.name, name);
      assert.deepEqual((await viaPi(call, {name, arguments:{name:'x', arguments:{}}})).details, {name:'call_tool', arguments:{name:'x', arguments:{}}}, name);
    }
    assert.deepEqual((await viaPi(call, {name:'search_tools', arguments:{query:'x'}})).details, {name:'search_tools', arguments:{query:'x'}});
    // No tools registered directly: the shape names none.
    await assert.rejects(viaPi(call, {}), error => error.message.includes(SHAPE) && !/called directly/.test(error.message));
  });

  // 5. A server within the threshold: each tool directly, with the same
  // argument parsing and schema-in-error.
  await session('small', {}, async ({tools, order}) => {
    assert.deepEqual(order, ['pill_a', 'pill_b']);
    assert.deepEqual((await viaPi(tools.pill_a, '{"text":"hi","data":"{\\"a\\":1}"}')).details, {name:'a', arguments:{text:'hi', data:{a:1}}});
    await assert.rejects(viaPi(tools.pill_a, {text:'x', mode:'rmcp-missing'}), error => error.message.endsWith(`\na input schema: ${POST_SCHEMA}`));
    await assert.rejects(viaPi(tools.pill_a, {text:'x', mode:'is-error-runtime'}), error => error.message === 'database is locked');
  });

  // 6. The server down (its handshake failed, B101): the meta-tools stand
  // in, and a call naming no tool says the shape at once, never trying to
  // connect (no new server, no backoff).
  {
    const saved = process.stderr.write.bind(process.stderr);
    process.stderr.write = () => true;
    const {handlers, tools, order, spawns} = load('main', {...EAGER, FIXTURE_FAIL:'all'});
    try {
      await handlers.session_start();
      assert.deepEqual(order, META);
      const before = spawns();
      const call = tools.pill_call_tool;
      for (const raw of [{}, {name:'  '}, {text:'x'}, '{}']) {
        const began = Date.now();
        await assert.rejects(viaPi(call, raw), error => {
          assert.ok(error.message.includes(SHAPE), error.message);
          assert.match(error.message, /no tool name was given/);
          assert.doesNotMatch(error.message, /could not be reached|called directly/);
          return true;
        }, JSON.stringify(raw));
        assert.ok(Date.now() - began < 200, `${JSON.stringify(raw)} took ${Date.now() - began} ms`);
      }
      assert.equal(spawns(), before, 'no connection was tried');
    } finally {
      process.stderr.write = saved;
      handlers.session_shutdown();
    }
  }
}
