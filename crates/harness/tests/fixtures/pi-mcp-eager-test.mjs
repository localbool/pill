// Hill-Climb W3: a deferred server's first tools registered as tools of
// their own (`PI_MCP_EAGER_TOOLS`), by their bare names
// (`PI_MCP_EAGER_UNPREFIXED`) unless a name is one of Pi's own, within
// `PI_MCP_EAGER_BUDGET` and 3 KB a tool; a direct server's tools
// unprefixed; `pill_call_tool` still running any tool by its bare or
// prefixed name; and a failed start still falling back to the two
// meta-tools (B101).
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

function catalog() {
  const big = process.env.FIXTURE_BIG === '1';
  const count = Number(process.env.FIXTURE_COUNT ?? 24);
  const tools = [
    {name:'tool_find', description:'Find a tool.', inputSchema:{type:'object', properties:{query:{type:'string'}}}},
    {name:'tool_run', description:'Run a tool.', inputSchema:{type:'object', properties:{name:{type:'string'}}}},
    {name:'board_read', description:'Read the board.', inputSchema:{type:'object', properties:{channel:{type:'string'}}}},
    // One of Pi's own names: never registered bare.
    {name:'find', description:'The server\'s find.', inputSchema:{type:'object'}},
    // Over the 3 KB a tool: stays deferred.
    {name:'ask_raise', description:'x'.repeat(5000), inputSchema:{type:'object'}},
    {name:'wiki_read', description:big ? 'w'.repeat(2500) : 'Read a page.', inputSchema:{type:'object', properties:{slug:{type:'string'}}}},
  ];
  for (let i = tools.length; i < count; i++) tools.push({name:`other_${i}`, description:`Other ${i}.`, inputSchema:{type:'object'}});
  return tools;
}

if (process.argv[2] === 'server') {
  if (process.env.FIXTURE_FAIL === '1') process.exit(3);
  const tools = catalog();
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'eager', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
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
  const EAGER = 'tool_find,tool_run,board_read,find,ask_raise,wiki_read,not_there';

  // 1. Deferred, eager and unprefixed: the named tools the catalog holds,
  // bare, `find` prefixed (one of Pi's own names), `ask_raise` (over 3 KB)
  // and a name the server lacks left out; the meta-tools still there, and
  // the hub's `tool_find`/`tool_run` behind them, never beside them
  // (Hill-Climb 5A-Pi).
  {
    const {handlers, tools} = load({PI_MCP_EAGER_TOOLS:EAGER, PI_MCP_EAGER_UNPREFIXED:'1', PI_MCP_EAGER_BUDGET:'12288'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['board_read', 'pill_call_tool', 'pill_find', 'pill_search_tools', 'wiki_read']);
      // An eager tool runs straight through to the server.
      assert.deepEqual((await tools.board_read.execute('e', {channel:'dev/hub'})).details, {name:'board_read', arguments:{channel:'dev/hub'}});
      assert.deepEqual((await tools.pill_find.execute('e', {})).details, {name:'find', arguments:{}});
      // call_tool runs any tool, eager or deferred, bare or prefixed.
      for (const name of ['board_read', 'pill_board_read', 'ask_raise', 'pill_ask_raise', 'other_7']) {
        const ran = await tools.pill_call_tool.execute('c', {name, arguments:{n:1}});
        assert.equal(ran.details.name, name.replace(/^pill_/, ''), name);
      }
      // The search says which are registered directly; with the hub's
      // tool_find listed it searches through it, naming a matching tool
      // registered directly in its one line.
      assert.match(tools.pill_search_tools.description, /Registered directly already: board_read, pill_find, wiki_read;/);
      const found = await tools.pill_search_tools.execute('s', {query:'board read'});
      assert.match(found.content[0].text, /\nDirect \(eager, call directly\): board_read$/);
      const deferred = await tools.pill_search_tools.execute('s', {query:'ask_raise'});
      assert.doesNotMatch(deferred.content[0].text, /Direct \(eager/);
    } finally { handlers.session_shutdown(); }
  }

  // 2. Prefixed eager tools when unprefixed is not asked.
  {
    const {handlers, tools} = load({PI_MCP_EAGER_TOOLS:'board_read,wiki_read'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['pill_board_read', 'pill_call_tool', 'pill_search_tools', 'pill_wiki_read']);
    } finally { handlers.session_shutdown(); }
  }

  // 3. The budget: with a 2.5 KB wiki_read, a 2000 B budget keeps it out and
  // stops there (the tools named after it too).
  {
    const {handlers, tools} = load({FIXTURE_BIG:'1', PI_MCP_EAGER_TOOLS:'tool_find,wiki_read,board_read', PI_MCP_EAGER_UNPREFIXED:'1', PI_MCP_EAGER_BUDGET:'2000'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['pill_call_tool', 'pill_search_tools']);
    } finally { handlers.session_shutdown(); }
    // A budget that is no whole number above 0 is the default.
    const again = load({FIXTURE_BIG:'1', PI_MCP_EAGER_TOOLS:'tool_find,wiki_read,board_read', PI_MCP_EAGER_UNPREFIXED:'1', PI_MCP_EAGER_BUDGET:'0'});
    try {
      await again.handlers.session_start();
      assert.deepEqual(Object.keys(again.tools).sort(), ['board_read', 'pill_call_tool', 'pill_search_tools', 'wiki_read']);
    } finally { again.handlers.session_shutdown(); }
  }

  // 4. Direct mode (at most 16 tools), unprefixed: each tool by its bare
  // name, Pi's own names prefixed, whatever its size; tool_find and
  // tool_run behind the two meta-tools, never Pi tools (Hill-Climb 6A).
  {
    const {handlers, tools} = load({FIXTURE_COUNT:'8', PI_MCP_EAGER_UNPREFIXED:'1'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['ask_raise', 'board_read', 'other_6', 'other_7', 'pill_call_tool', 'pill_find', 'pill_search_tools', 'wiki_read']);
      assert.deepEqual((await tools.pill_call_tool.execute('d', {name:'x'})).details, {name:'tool_run', arguments:{name:'x', args:{}}});
    } finally { handlers.session_shutdown(); }
    // Not asked: every tool prefixed, as before.
    const plain = load({FIXTURE_COUNT:'8'});
    try {
      await plain.handlers.session_start();
      assert.deepEqual(Object.keys(plain.tools).sort(), ['pill_ask_raise', 'pill_board_read', 'pill_call_tool', 'pill_find', 'pill_other_6', 'pill_other_7', 'pill_search_tools', 'pill_wiki_read']);
    } finally { plain.handlers.session_shutdown(); }
  }

  // 5. The config's own keys work as the env's do.
  {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{}, eagerTools:['board_read'], eagerUnprefixed:true});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => tools[tool.name] = tool});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['board_read', 'pill_call_tool', 'pill_search_tools']);
    } finally { handlers.session_shutdown(); }
  }

  // 6. A name Pi refuses (another extension holds it): the prefixed name;
  // refused both ways, left to call_tool. The meta-tools always come, and
  // the search says what each was registered as.
  {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{PI_MCP_EAGER_TOOLS:'board_read,wiki_read,tool_find', PI_MCP_EAGER_UNPREFIXED:'1'}});
    const handlers = {}, tools = {};
    const refused = new Set(['board_read', 'wiki_read', 'pill_wiki_read']);
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => {
      if (refused.has(tool.name)) throw new Error(`tool ${tool.name} is already registered`);
      tools[tool.name] = tool;
    }});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['pill_board_read', 'pill_call_tool', 'pill_search_tools']);
      const found = await tools.pill_search_tools.execute('s', {query:'board read'});
      assert.match(found.content[0].text, /\nDirect \(eager, call directly\): pill_board_read$/);
      assert.match(tools.pill_search_tools.description, /Registered directly already: pill_board_read;/);
      // The tool refused both ways still runs through call_tool.
      assert.deepEqual((await tools.pill_call_tool.execute('c', {name:'wiki_read', arguments:{slug:'a'}})).details, {name:'wiki_read', arguments:{slug:'a'}});
    } finally { handlers.session_shutdown(); }
  }

  // 7. B101: a start that fails registers the two meta-tools alone, eager
  // or not; nothing else.
  {
    const {handlers, tools} = load({FIXTURE_FAIL:'1', PI_MCP_EAGER_TOOLS:EAGER, PI_MCP_EAGER_UNPREFIXED:'1'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), ['pill_call_tool', 'pill_search_tools']);
    } finally { handlers.session_shutdown(); }
  }
}
