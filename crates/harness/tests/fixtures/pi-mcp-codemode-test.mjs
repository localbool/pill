// Code Mode (CM-1): with `codeMode` in the bridge's config (or
// `PI_MCP_CODE_MODE=1` in the server's env), a deferred server's listed
// tools that are not registered directly are also offered to scripts alone,
// as `<server>__<tool>` with `exposure: "codemode"` in the server's
// namespace; the eager tools, the two meta-tools and the hub's
// `tool_find`/`tool_run` stay as they were, and none is offered twice. A
// direct server (every tool registered already) adds nothing. Off: exactly
// as before, no tool offered to scripts.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

function catalog() {
  const count = Number(process.env.FIXTURE_COUNT ?? 24);
  const tools = [
    {name:'tool_find', description:'Find a tool.', inputSchema:{type:'object', properties:{query:{type:'string'}}}},
    {name:'tool_run', description:'Run a tool.', inputSchema:{type:'object', properties:{name:{type:'string'}}}},
    {name:'board_read', description:'Read the board.', inputSchema:{type:'object', properties:{channel:{type:'string'}}}},
    {name:'item_file', description:'File an item.', inputSchema:{type:'object', properties:{title:{type:'string', maxLength:200}, labels:{type:'array'}}}},
  ];
  for (let i = tools.length; i < count; i++) tools.push({name:`other_${i}`, description:`Other ${i}.`, inputSchema:{type:'object'}});
  if (process.env.FIXTURE_NO_HUB === '1') return tools.slice(2);
  return tools;
}

if (process.argv[2] === 'server') {
  const tools = catalog();
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'codemode', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text:'ok'}], structuredContent:{name, arguments:args}}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const load = (config, env = {}) => {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env, ...config});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => tools[tool.name] = tool});
    return {handlers, tools};
  };
  const EAGER = {PI_MCP_EAGER_TOOLS:'board_read', PI_MCP_EAGER_UNPREFIXED:'1'};
  const scripted = tools => Object.values(tools).filter(tool => tool.exposure === 'codemode').map(tool => tool.name).sort();
  const others = Array.from({length:20}, (_, i) => `pill__other_${i + 4}`);

  // 1. On (the config's own key), deferred: every listed tool not
  // registered directly is offered to scripts, in the server's namespace,
  // once; the direct tools and meta-tools as before.
  {
    const {handlers, tools} = load({codeMode:true}, EAGER);
    try {
      await handlers.session_start();
      assert.deepEqual(scripted(tools), ['pill__item_file', ...others].sort());
      for (const name of ['board_read', 'pill_search_tools', 'pill_call_tool']) {
        assert.ok(tools[name], name);
        assert.equal(tools[name].exposure, undefined, `${name} stays a tool of the turn's own`);
      }
      for (const name of ['pill__board_read', 'pill__tool_find', 'pill__tool_run', 'tool_find', 'tool_run', 'pill_tool_find']) {
        assert.equal(tools[name], undefined, name);
      }
      const item = tools.pill__item_file;
      assert.deepEqual(item.namespace, {name:'pill', aliases:['pill'], description:'pill workspace tools'});
      assert.equal(item.label, 'Pill: item_file');
      assert.equal(item.parameters.properties.title.maxLength, undefined, 'no bound a provider would cut at');
      // A script's call runs the server's tool by its own name, JSON-text
      // arguments its schema wants as an array parsed first.
      const prepared = item.prepareArguments({title:'t', labels:'["a"]'});
      assert.deepEqual(prepared, {title:'t', labels:['a']});
      assert.deepEqual((await item.execute('c', prepared)).details, {name:'item_file', arguments:{title:'t', labels:['a']}});
      assert.deepEqual((await tools.pill__other_9.execute('c', undefined)).details, {name:'other_9', arguments:{}});
    } finally { handlers.session_shutdown(); }
  }

  // 2. On through the server's env, as a production McpServer carries it.
  {
    const {handlers, tools} = load({}, {...EAGER, PI_MCP_CODE_MODE:'1'});
    try {
      await handlers.session_start();
      assert.deepEqual(scripted(tools), ['pill__item_file', ...others].sort());
    } finally { handlers.session_shutdown(); }
  }

  // 3. Off (left out, false, or anything but `true`/`"1"`): as before,
  // nothing offered to scripts and no `<server>__` tool at all.
  for (const [config, env] of [[{}, EAGER], [{codeMode:false}, EAGER], [{codeMode:'true'}, {...EAGER, PI_MCP_CODE_MODE:'0'}]]) {
    const {handlers, tools} = load(config, env);
    try {
      await handlers.session_start();
      assert.deepEqual(scripted(tools), [], JSON.stringify(config));
      assert.deepEqual(Object.keys(tools).sort(), ['board_read', 'pill_call_tool', 'pill_search_tools'], JSON.stringify(config));
    } finally { handlers.session_shutdown(); }
  }

  // 4. A direct server (at most 16 tools, no hub meta-tools): every tool is
  // registered already, so Code Mode adds nothing.
  {
    const {handlers, tools} = load({codeMode:true}, {FIXTURE_COUNT:'8', FIXTURE_NO_HUB:'1'});
    try {
      await handlers.session_start();
      assert.deepEqual(scripted(tools), []);
      assert.deepEqual(Object.keys(tools).sort(), ['pill_board_read', 'pill_item_file', 'pill_other_4', 'pill_other_5', 'pill_other_6', 'pill_other_7']);
    } finally { handlers.session_shutdown(); }
  }

  // 5. A name Pi refuses for scripts is left to call_tool; the rest come.
  {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:EAGER, codeMode:true});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => {
      if (tool.name === 'pill__item_file') throw new Error('taken');
      tools[tool.name] = tool;
    }});
    try {
      await handlers.session_start();
      assert.deepEqual(scripted(tools), others.sort());
      assert.deepEqual((await tools.pill_call_tool.execute('c', {name:'item_file', arguments:{title:'t'}})).details, {name:'item_file', arguments:{title:'t'}});
    } finally { handlers.session_shutdown(); }
  }
  console.log('pi-mcp-codemode: ok');
}
