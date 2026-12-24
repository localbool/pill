// B80: the deferred bridge's `<name>_call_tool` with what models get wrong
// most: naming `<name>_search_tools` through it, putting a tool's arguments
// beside `name`, and calling with arguments its schema refuses.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

// Past the default threshold of 16, so only the two meta-tools register.
const POST = {type:'object', properties:{text:{type:'string'}, channel:{type:'string'}}, required:['text'], additionalProperties:false};
function catalog() {
  const tools = [{name:'board_post', description:'Post on the board.', inputSchema:POST}];
  for (let i = 0; i < 20; i++) tools.push({name:`wiki_page_${i}`, description:`Wiki page ${i}.`, inputSchema:{type:'object', properties:{mode:{type:'string'}}}});
  if (process.env.FIXTURE_REAL_SEARCH === '1') tools.push({name:'search_tools', description:'The server\'s own search.', inputSchema:{type:'object'}});
  return tools;
}

if (process.argv[2] === 'server') {
  const tools = catalog();
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'dx', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    const fail = text => send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text}], isError:true}});
    const rpcError = (code, message) => send({jsonrpc:'2.0', id:msg.id, error:{code, message}});
    // How the call fails, by `mode` (a field board_post's schema refuses).
    switch (args.mode) {
      case 'rmcp-missing': return rpcError(-32602, 'failed to deserialize parameters: missing field `text`');
      case 'rpc-code-only': return rpcError(-32602, 'bad request');
      case 'rpc-internal': return rpcError(-32603, 'internal error: disk full');
      case 'is-error-unknown': return fail('unknown field `mode`, expected `text` or `channel`');
      case 'is-error-required': return fail('text is required');
      case 'is-error-type': return fail('invalid type: integer `3`, expected a string');
      case 'is-error-runtime': return fail('database is locked');
      // Fails with the words given, as a tool result's isError.
      case 'say': return fail(args.said);
    }
    send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text:'ok'}], structuredContent:{name, arguments:args}}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const load = (env = {}) => {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => tools[tool.name] = tool});
    return {handlers, tools};
  };
  const json = result => JSON.parse(result.content[0].text);

  const {handlers, tools} = load();
  try {
    await handlers.session_start();
    assert.deepEqual(Object.keys(tools).sort(), ['pill_call_tool', 'pill_search_tools']);
    const call = tools.pill_call_tool, prepare = call.prepareArguments;

    // 1. The search meta-tool named through call_tool, prefixed or not,
    // searches (query and limit inside `arguments` or beside `name`), with
    // a note that it can be called directly; never an unknown-tool error.
    const direct = json(await tools.pill_search_tools.execute('s', {query:'board post'}));
    for (const name of ['pill_search_tools', 'search_tools', ' pill_search_tools ']) {
      for (const args of [{name, arguments:{query:'board post'}}, {name, query:'board post'}, prepare({name, query:'board post'}), prepare({name, arguments:'{"query":"board post"}'})]) {
        const got = json(await call.execute('c', args));
        assert.equal(got.tools[0].name, 'board_post', JSON.stringify(args));
        assert.deepEqual(got.tools, direct.tools);
        assert.match(got.note, /pill_search_tools can be called directly/);
      }
    }
    // Its limit and an empty query (the domains) work the same way.
    assert.equal(json(await call.execute('c', {name:'pill_search_tools', arguments:{query:'wiki', limit:2}})).tools.length, 2);
    assert.equal(json(await call.execute('c', {name:'search_tools', query:'wiki', limit:3})).tools.length, 3);
    // `arguments` wins over a key beside it.
    assert.equal(json(await call.execute('c', {name:'search_tools', limit:3, arguments:{query:'wiki', limit:1}})).tools.length, 1);
    const listed = json(await call.execute('c', {name:'pill_search_tools'}));
    assert.equal(listed.total, 21);
    assert.equal(listed.domains[0].domain, 'wiki');
    assert.match(listed.note, /called directly/);
    // Other unknown names still fail as before.
    await assert.rejects(call.execute('c', {name:'pill_search_tool'}), /no tool named "pill_search_tool"/);

    // 2. Arguments beside `name` fold into `arguments`; a key given in
    // `arguments` wins; the JSON-string and null forms still work.
    assert.deepEqual(prepare({name:'board_post', text:'hi', channel:'ops'}), {name:'board_post', arguments:{text:'hi', channel:'ops'}});
    assert.deepEqual(prepare({name:'board_post', text:'beside', arguments:{text:'inside'}, channel:'ops'}), {name:'board_post', arguments:{text:'inside', channel:'ops'}});
    assert.deepEqual(prepare({name:'board_post', text:'beside', arguments:'{"text":"inside"}'}), {name:'board_post', arguments:{text:'inside'}});
    assert.deepEqual(prepare({name:'board_post', text:'hi', arguments:null}), {name:'board_post', arguments:{text:'hi'}});
    assert.deepEqual(prepare({name:'board_post', text:'hi', arguments:' '}), {name:'board_post', arguments:{text:'hi'}});
    assert.deepEqual(prepare({name:'board_post', arguments:'{"text":"s"}'}), {name:'board_post', arguments:{text:'s'}});
    assert.deepEqual(prepare({name:'board_post', arguments:null}), {name:'board_post', arguments:{}});
    // The JSON string "null": keys beside `name` fold in, and alone the
    // call runs with no arguments (as normalize.rs shows both).
    assert.deepEqual(prepare({name:'board_post', text:'hi', channel:'ops', arguments:'null'}), {name:'board_post', arguments:{text:'hi', channel:'ops'}});
    assert.deepEqual((await call.execute('c', prepare({name:'board_post', arguments:' null '}))).details, {name:'board_post', arguments:{}});
    const plain = {name:'board_post', arguments:{text:'s'}};
    assert.equal(prepare(plain), plain);
    const bare = {name:'board_post'};
    assert.equal(prepare(bare), bare);
    // What is not an object stays for the schema check to refuse.
    for (const bad of [{name:'board_post', text:'hi', arguments:'not json'}, {name:'board_post', text:'hi', arguments:[1]}, {name:'board_post', text:'hi', arguments:3}]) {
      assert.equal(prepare(bad), bad);
    }
    assert.equal(prepare(undefined), undefined);
    assert.equal(prepare(null), null);
    // Without a string `name` nothing is folded: a `name` missing or null
    // (and no call wrapped in `arguments`) becomes `{name: ""}`, so Pi's
    // schema check passes it on and `execute` says the shape; a `name` of
    // another kind stays for the schema check to refuse.
    for (const missing of [{text:'hi'}, {name:null, arguments:null, text:'hi'}]) {
      assert.deepEqual(prepare(missing), {name:''});
    }
    const numbered = {name:3, text:'hi'};
    assert.equal(prepare(numbered), numbered);
    // Folded, the call reaches the server with every argument.
    const ran = await call.execute('c', prepare({name:'board_post', text:'hi', channel:'ops'}));
    assert.deepEqual(ran.details, {name:'board_post', arguments:{text:'hi', channel:'ops'}});

    // 3. An argument or schema error carries the tool's input schema;
    // any other failure is as the server said it.
    const schema = JSON.stringify(POST);
    for (const mode of ['rmcp-missing', 'rpc-code-only', 'is-error-unknown', 'is-error-required', 'is-error-type']) {
      await assert.rejects(call.execute('c', {name:'pill_board_post', arguments:{mode}}), error => {
        assert.ok(error.message.endsWith(`\nboard_post input schema: ${schema}`), `${mode}: ${error.message}`);
        assert.equal(error.message.split('input schema').length, 2, mode);
        return true;
      });
    }
    await assert.rejects(call.execute('c', {name:'board_post', arguments:{mode:'rmcp-missing'}}), err => err.message.startsWith('failed to deserialize parameters: missing field `text`\n') && err.code === -32602);
    for (const [mode, said] of [['rpc-internal', 'internal error: disk full'], ['is-error-runtime', 'database is locked']]) {
      await assert.rejects(call.execute('c', {name:'board_post', arguments:{mode}}), error => {
        assert.equal(error.message, said, mode);
        return true;
      });
    }
    // The words real servers fail with. The pill hub (``the arguments of
    // `<tool>`: <serde error>``), Zeron's own tools (`invalid arguments:
    // <serde error>`), and common third-party shapes (FastMCP / pydantic,
    // the TypeScript SDK's zod, ajv): the schema is said.
    const argumentErrors = [
      'the arguments of `board.post`: missing field `body`',
      'the arguments of `item.claim`: unknown field `itm`, expected one of `item`, `thread`, `lease`',
      'the arguments of `wiki.read`: invalid type: integer `3`, expected a string',
      // A hub command's refusal (way_in.rs, through tools.rs `refusal`):
      // the reason, then the refusal whole as JSON.
      '`board.post`: missing field `body`\n{"why":"invalid","reason":"`board.post`: missing field `body`"}',
      'invalid arguments: missing field `chat`',
      'invalid arguments: expected an object',
      'Input validation error: Invalid arguments for tool board_post: [{"code":"invalid_type","path":["text"]}]',
      'Error executing tool board_post: 1 validation error for board_postArguments\ntext\n  Field required [type=missing]',
      "data must have required property 'text'",
    ];
    for (const said of argumentErrors) {
      await assert.rejects(call.execute('c', {name:'board_post', arguments:{mode:'say', said}}), error => {
        assert.equal(error.message, `${said}\nboard_post input schema: ${schema}`, said);
        return true;
      });
    }
    // Runtime failures stay as said, words like those past the first line
    // included.
    const runtimeErrors = [
      'item itm_01 is already claimed by thr_02',
      'the hub is not reachable: connection refused (os error 61)',
      'board post failed\nthe thread said: "missing field `body` is required" in its text',
    ];
    for (const said of runtimeErrors) {
      await assert.rejects(call.execute('c', {name:'board_post', arguments:{mode:'say', said}}), error => {
        assert.equal(error.message, said, said);
        return true;
      });
    }
    // Arguments that are not an object say the schema too.
    await assert.rejects(call.execute('c', {name:'board_post', arguments:[1]}), new RegExp(`must be a JSON object\\. Its input schema: ${schema.replace(/[[\]{}()*+?.\\^$|]/g, '\\$&')}$`));
    // A cancelled call is not an argument error.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(call.execute('c', {name:'board_post', arguments:{text:'x'}}, controller.signal), error => error.message === 'Pill MCP request cancelled');
  } finally { handlers.session_shutdown(); }

  // A server with a tool of its own named `search_tools`: that tool runs.
  {
    const {handlers, tools} = load({FIXTURE_REAL_SEARCH:'1'});
    try {
      await handlers.session_start();
      for (const name of ['search_tools', 'pill_search_tools']) {
        const ran = await tools.pill_call_tool.execute('c', {name, arguments:{query:'x'}});
        assert.deepEqual(ran.details, {name:'search_tools', arguments:{query:'x'}});
      }
    } finally { handlers.session_shutdown(); }
  }
}
