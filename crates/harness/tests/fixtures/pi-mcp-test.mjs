import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

// A large catalog (FIXTURE_LARGE=1): the six delegation tools plus 34 in
// Pill-like domains, 40 in all, past the bridge's default threshold of 16.
const LARGE = {
  board: ['post','read','reply','search','react','watch','schedule','task_claim','task_complete','task_create'],
  item: ['claim','close','file','renew','stuck','drop','hold','move'],
  thread: ['create','register','send','steer','ask_peer','archive','rename'],
  wiki: ['read','write','search','index','verify','flag_stale'],
  recall: ['ask','search','read'],
};
const mode = {type:'object',properties:{mode:{type:'string'}}};
function catalog(large) {
  const tools = ['whoami','create_chat','create_chats','read_chat','send_message','wait_for_turn'].map(name => ({name,description:'Zeron delegation',inputSchema:mode}));
  if (!large) return tools;
  for (const [domain, verbs] of Object.entries(LARGE)) for (const verb of verbs) {
    tools.push({name:`${domain}_${verb}`, description:`${verb.replace(/_/g,' ')} on the ${domain}.\nA second line shown only in full.`, inputSchema:{type:'object',properties:{mode:{type:'string'},text:{type:'string',description:'x'.repeat(400)}}}});
  }
  return tools;
}

if (process.argv[2] === 'server') {
  // FIXTURE_COUNT=n: exactly the first n tools of the large catalog.
  const count = process.env.FIXTURE_COUNT;
  const tools = count ? catalog(true).slice(0, Number(count)) : catalog(process.env.FIXTURE_LARGE === '1');
  let lists = 0;
  // What the next tools/list answers instead of the catalog: `null` (no
  // tools array), `error` (a JSON-RPC error), or `grow` (the catalog as it
  // was, with a tool added and announced while that list is in flight).
  let nextList = process.env.FIXTURE_BAD_FIRST_LIST === '1' ? 'null' : undefined;
  // A call waiting on the client's answers to the server's own requests.
  let asking, answers = {};
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (typeof msg.id === 'string' && msg.id.startsWith('srv-') && msg.method === undefined) {
      answers[msg.id] = msg;
      if (asking !== undefined && answers['srv-1'] && answers['srv-2']) {
        send({jsonrpc:'2.0', id:asking, result:{content:[{type:'text',text:'asked'}], structuredContent:answers}});
        asking = undefined;
      }
      return;
    }
    let result;
    if (msg.method === 'initialize') {
      result = {protocolVersion: '2024-11-05', capabilities: {tools:{listChanged:true}}, serverInfo: {name:'test',version:'1'}};
      // A change announced with the answer, before the first tools/list.
      if (process.env.FIXTURE_NOTIFY_ON_INIT === '1') {
        send({jsonrpc:'2.0', id:msg.id, result});
        send({jsonrpc:'2.0', method:'notifications/tools/list_changed'});
        return;
      }
    }
    else if (msg.method === 'tools/list') {
      lists++;
      const how = nextList;
      nextList = undefined;
      if (how === 'null') result = {tools:null};
      else if (how === 'error') { send({jsonrpc:'2.0', id:msg.id, error:{code:-32603, message:'list failed'}}); return; }
      else if (how === 'error-grow') {
        // Fails, with a change announced while it was in flight.
        tools.push({name:'wiki_retried', description:'Added while a failing list was in flight', inputSchema:mode});
        send({jsonrpc:'2.0', method:'notifications/tools/list_changed'});
        send({jsonrpc:'2.0', id:msg.id, error:{code:-32603, message:'list failed'}});
        return;
      }
      else if (how === 'grow') {
        const before = [...tools];
        tools.push({name:'wiki_late', description:'Added while a list was in flight', inputSchema:mode});
        send({jsonrpc:'2.0', method:'notifications/tools/list_changed'});
        result = {tools:before};
      } else result = {tools};
    }
    else if (msg.method === 'tools/call') {
      const args = msg.params.arguments;
      if (args.mode === 'grow') {
        // A new tool, announced three times over: one refresh runs and at
        // most one more follows.
        tools.push({name:'wiki_grown', description:'Added after start', inputSchema:mode});
        for (let i = 0; i < 3; i++) send({jsonrpc:'2.0', method:'notifications/tools/list_changed'});
      }
      if (['list-null', 'list-error', 'grow-during', 'error-grow'].includes(args.mode)) {
        nextList = {'list-null':'null', 'list-error':'error', 'grow-during':'grow', 'error-grow':'error-grow'}[args.mode];
        send({jsonrpc:'2.0', method:'notifications/tools/list_changed'});
      }
      if (args.mode === 'lists') { send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text',text:String(lists)}]}}); return; }
      if (args.mode === 'slow') { setTimeout(() => send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text',text:'slow'}]}}), 150); return; }
      if (args.mode === 'collide') {
        // A request of the server's own, with the id this call waits on:
        // not its answer.
        send({jsonrpc:'2.0', id:msg.id, method:'roots/list'});
      }
      if (args.mode === 'ask') {
        // The server's own requests: ping, and one the client lacks.
        asking = msg.id;
        answers = {};
        send({jsonrpc:'2.0', id:'srv-1', method:'ping'});
        send({jsonrpc:'2.0', id:'srv-2', method:'roots/list', params:{}});
        return;
      }
      if (msg.params.arguments.mode === 'hang') return;
      if (msg.params.arguments.mode === 'crash') process.exit(1);
      if (msg.params.arguments.mode === 'separators') {
        // A line that is not JSON, a notice, then the answer ended "\r\n",
        // all in pieces of three bytes: U+2028, U+2029 and multi-byte
        // characters arrive split across chunks.
        const {text} = msg.params.arguments;
        const bytes = Buffer.from(`not json at all\n${JSON.stringify({jsonrpc:'2.0', method:'notifications/message', params:{text}})}\n${JSON.stringify({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text}]}})}\r\n`);
        (async () => {
          for (let at = 0; at < bytes.length; at += 3) {
            process.stdout.write(bytes.subarray(at, at + 3));
            await new Promise(resolve => setTimeout(resolve, 1));
          }
        })();
        return;
      }
      result = {content:[{type:'text',text:process.env.ZERON_CHAT_ID}], structuredContent:{name:msg.params.name, arguments:args}, isError:args.mode === 'error'};
    } else return;
    process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:msg.id, result})+'\n');
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  // Each load of the extension adds an exit listener; Pi loads it once.
  process.setMaxListeners(100);
  // `direct`, `deferred`, or both when left out.
  const section = process.argv[3];
  // A small server keeps one Pi tool per MCP tool.
  if (section !== 'deferred') for (const chat of ['first', 'second']) {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'zeron',command:process.execPath,args:[process.argv[1],'server'],env:{ZERON_CHAT_ID:chat}});
    const handlers = {}, tools = {};
    extension({on:(event,fn)=>handlers[event]=fn,registerTool:tool=>tools[tool.name]=tool});
    try {
      await handlers.session_start();
      for (const name of ['create_chat','create_chats','read_chat','send_message','wait_for_turn']) {
        assert.equal((await tools[`zeron_${name}`].execute('delegation',{})).content[0].text, chat);
      }
      const tool = tools.zeron_whoami;
      assert.equal(tool.parameters.type,'object');
      const result = await tool.execute('call',{});
      assert.equal(result.content[0].text,chat);
      await assert.rejects(tool.execute('call',{mode:'error'}), new RegExp(chat));
      // B49: an answer holding U+2028 and U+2029 (raw, as JSON allows) and
      // multi-byte characters split across chunks resolves whole. The
      // server reads with node:readline, so the request's own U+2028 must
      // reach it escaped. A line that is not JSON is said on stderr.
      const text = `a\u2028b\u2029c \u00e9\u00fc \u{1f600} \u4e2d\u6587 \u2028\u2029 ${chat}`;
      const said = [], write = process.stderr.write;
      process.stderr.write = chunk => { said.push(String(chunk)); return true; };
      try {
        assert.equal((await tool.execute('call',{mode:'separators', text})).content[0].text, text);
      } finally { process.stderr.write = write; }
      assert.match(said.join(''), /not JSON .*"not json at all"/);
      const controller = new AbortController();
      const waiting = tool.execute('call',{mode:'hang'},controller.signal);
      controller.abort();
      await assert.rejects(waiting,/cancelled/);
      await assert.rejects(tool.execute('call',{mode:'crash'}),/exited/);
      assert.equal(handlers.message_end, undefined, "native RPC reports provider failures directly");
      // Restarting the session must not let an old child's exit fail new RPCs.
      await handlers.session_start();
      assert.equal((await tools.zeron_whoami.execute('call',{})).content[0].text,chat);
    } finally { handlers.session_shutdown(); }
    await assert.rejects(tools.zeron_whoami.execute('call',{}),/not connected/);
  }

  if (section === 'direct') process.exit(0);
  const load = (env, extra = {}) => {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'zeron',command:process.execPath,args:[process.argv[1],'server'],env,...extra});
    const handlers = {}, tools = {};
    extension({on:(event,fn)=>handlers[event]=fn,registerTool:tool=>tools[tool.name]=tool});
    return {handlers, tools};
  };
  const text = result => result.content[0].text;
  const json = result => JSON.parse(text(result));

  // Which tools a server's catalog is registered as, by its size and the
  // threshold: the config's deferThreshold, else the env's
  // PI_MCP_DEFER_THRESHOLD, else 16; anything but a whole number from 0 up
  // counts as not given.
  const META = ['zeron_call_tool','zeron_search_tools'];
  const registered = async (count, extra = {}, env = {}) => {
    const {handlers, tools} = load({ZERON_CHAT_ID:'sized', FIXTURE_COUNT:String(count), ...env}, extra);
    try {
      await handlers.session_start();
      const names = Object.keys(tools).sort();
      if (names.length === 2 && names[0] === META[0]) assert.equal(text(await tools.zeron_call_tool.execute('c',{name:'whoami'})),'sized');
      else assert.equal(text(await tools.zeron_whoami.execute('c',{})),'sized');
      return names;
    } finally { handlers.session_shutdown(); }
  };
  const direct = async (...how) => assert.notDeepEqual(await registered(...how), META, JSON.stringify(how));
  const deferred = async (...how) => assert.deepEqual(await registered(...how), META, JSON.stringify(how));
  assert.equal((await registered(16)).length, 16);
  await deferred(17);
  await deferred(6, {deferThreshold: 2});
  await direct(17, {deferThreshold: 17});
  await deferred(1, {deferThreshold: 0});
  for (const bad of [-1, 'abc', 2.5, '2', null, NaN]) {
    await direct(16, {deferThreshold: bad});
    await deferred(17, {deferThreshold: bad});
  }
  await deferred(6, {}, {PI_MCP_DEFER_THRESHOLD: '2'});
  await direct(17, {}, {PI_MCP_DEFER_THRESHOLD: '20'});
  for (const bad of ['-1', 'abc', '2.5', '', ' 2']) await direct(16, {}, {PI_MCP_DEFER_THRESHOLD: bad});
  // The config's own value wins over the env's.
  await direct(6, {deferThreshold: 16}, {PI_MCP_DEFER_THRESHOLD: '2'});

  // A change announced before the first tools/list: the session start
  // joins that fetch (one list, plus its follow-up), never a second list
  // racing it.
  {
    const {handlers, tools} = load({ZERON_CHAT_ID:'early', FIXTURE_LARGE:'1', FIXTURE_NOTIFY_ON_INIT:'1'});
    try {
      await handlers.session_start();
      assert.deepEqual(Object.keys(tools).sort(), META);
      assert.equal(json(await tools.zeron_search_tools.execute('s',{})).total, 40);
      await new Promise(r => setTimeout(r, 30));
      assert.equal(text(await tools.zeron_call_tool.execute('c',{name:'whoami', arguments:{mode:'lists'}})), '2');
    } finally { handlers.session_shutdown(); }
  }

  // A first tools/list without a tools array fails the handshake: said on
  // stderr, never thrown, and the two meta-tools stand in (B101). Every
  // server process answers so, so a call's reconnects fail too, saying why.
  {
    const {handlers, tools} = load({ZERON_CHAT_ID:'bad', FIXTURE_LARGE:'1', FIXTURE_BAD_FIRST_LIST:'1'});
    const said = [], write = process.stderr.write;
    try {
      process.stderr.write = chunk => { said.push(String(chunk)); return true; };
      try {
        await handlers.session_start();
      } finally { process.stderr.write = write; }
      assert.match(said.join(''), /starting the MCP server zeron failed \(.*without a tools array\)/);
      assert.deepEqual(Object.keys(tools).sort(), META);
      await assert.rejects(tools.zeron_call_tool.execute('c',{name:'whoami'}), /could not be reached after 3 attempts \(.*without a tools array\)/);
    } finally { handlers.session_shutdown(); }
  }

  // A large server registers only its two meta-tools.
  const {handlers, tools} = load({ZERON_CHAT_ID:'large', FIXTURE_LARGE:'1'});
  try {
    await handlers.session_start();
    assert.deepEqual(Object.keys(tools).sort(), ['zeron_call_tool','zeron_search_tools']);
    const bytes = Object.values(tools).reduce((n, t) => n + JSON.stringify({name:t.name,description:t.description,parameters:t.parameters}).length, 0);
    assert.ok(bytes < 4096, `meta-tool schemas are ${bytes} bytes`);
    const search = tools.zeron_search_tools, call = tools.zeron_call_tool;
    assert.ok(search.description.length <= 250, search.description);
    assert.match(search.description, /40 tools/);
    assert.match(search.description, /board, item, thread/);
    assert.match(call.description, /40 tools/);

    // An empty query lists the domains, largest first.
    const listed = json(await search.execute('s',{}));
    assert.equal(listed.total, 40);
    assert.deepEqual(listed.domains.slice(0, 3).map(d => d.domain), ['board','item','thread']);
    assert.equal(listed.domains[0].count, 10);
    assert.ok(listed.domains[0].examples.length <= 3);

    // Keywords match names and descriptions, case aside; one-line
    // descriptions; schemas whole; the limit holds (default 10, at most 30).
    let found = json(await search.execute('s',{query:'Board Task'}));
    assert.deepEqual(found.tools.slice(0, 3).map(t => t.name).sort(), ['board_task_claim','board_task_complete','board_task_create']);
    assert.equal(found.tools[0].description.includes('\n'), true);
    assert.equal(found.tools[0].inputSchema.properties.text.description.length, 400);
    assert.equal(json(await search.execute('s',{query:'zeron_board_post'})).tools[0].name, 'board_post');
    assert.equal(json(await search.execute('s',{query:'board'})).tools.length, 5);
    assert.equal(json(await search.execute('s',{query:'board', limit:3})).tools.length, 3);
    assert.equal(json(await search.execute('s',{query:'board', limit:null})).tools.length, 5);
    assert.equal(json(await search.execute('s',{query:'on the', limit:500})).tools.length, 20);
    // The best three in full, the rest in a line; an exact name in full.
    const shown = json(await search.execute('s',{query:'board', limit:6})).tools.map(t => t.description);
    assert.deepEqual(shown.map(d => d.includes('\nA second line')), [true, true, true, false, false, false]);
    for (const query of ['board_post', 'zeron_board_post']) {
      const [first] = json(await search.execute('s',{query})).tools;
      assert.equal(first.name, 'board_post');
      assert.equal(first.description, 'post on the board.\nA second line shown only in full.');
    }
    found = json(await search.execute('s',{query:'nothing-like-this'}));
    assert.equal(found.matches, 0);
    assert.match(found.hint, /No tool matched/);

    // A call by raw or prefixed name reaches the server with its arguments.
    let ran = await call.execute('c',{name:'board_post', arguments:{mode:'x'}});
    assert.equal(text(ran), 'large');
    assert.deepEqual(ran.details, {name:'board_post', arguments:{mode:'x'}});
    ran = await call.execute('c',{name:'zeron_send_message'});
    assert.deepEqual(ran.details, {name:'send_message', arguments:{}});
    // Pi runs prepareArguments before it checks the schema: a JSON string
    // or null becomes an object; anything else is left for the check.
    const prepare = call.prepareArguments;
    assert.deepEqual(prepare({name:'wiki_read', arguments:'{"mode":"s"}'}), {name:'wiki_read', arguments:{mode:'s'}});
    assert.deepEqual(prepare({name:'wiki_read', arguments:' '}), {name:'wiki_read', arguments:{}});
    assert.deepEqual(prepare({name:'wiki_read', arguments:null}), {name:'wiki_read', arguments:{}});
    const object = {name:'wiki_read', arguments:{mode:'s'}};
    assert.equal(prepare(object), object);
    assert.deepEqual(prepare({name:'wiki_read', arguments:'not json'}), {name:'wiki_read', arguments:'not json'});
    assert.equal(prepare(undefined), undefined);
    ran = await call.execute('c', prepare({name:'wiki_read', arguments:'{"mode":"s"}'}));
    assert.deepEqual(ran.details, {name:'wiki_read', arguments:{mode:'s'}});
    await assert.rejects(call.execute('c',{name:'wiki_read', arguments:[1]}), /must be a JSON object/);
    await assert.rejects(call.execute('c',{name:'wiki_read', arguments:'{"mode":"s"}'}), /must be a JSON object/);
    await assert.rejects(call.execute('c',{name:'board_pots'}), err => /no tool named "board_pots"/.test(err.message) && /zeron_search_tools/.test(err.message) && /Close: board_/.test(err.message));
    await assert.rejects(call.execute('c',{}), /zeron_search_tools/);
    // The server's isError fails the call with its text.
    await assert.rejects(call.execute('c',{name:'item_close', arguments:{mode:'error'}}), /large/);
    // A server request reusing the waiting id is not its answer.
    assert.deepEqual((await call.execute('c',{name:'whoami', arguments:{mode:'collide'}})).details.name, 'whoami');
    // The server's own requests are answered: ping with {}, any other
    // method with -32601.
    const asked = (await call.execute('c',{name:'whoami', arguments:{mode:'ask'}})).details;
    assert.deepEqual(asked['srv-1'], {jsonrpc:'2.0', id:'srv-1', result:{}});
    assert.equal(asked['srv-2'].error.code, -32601);
    assert.match(asked['srv-2'].error.message, /roots\/list/);
    // Abort cancels.
    const controller = new AbortController();
    const waiting = call.execute('c',{name:'wait_for_turn', arguments:{mode:'hang'}}, controller.signal);
    controller.abort();
    await assert.rejects(waiting, /cancelled/);

    // tools/list_changed refreshes the catalog without failing a call in
    // flight; three notices make at most two refreshes.
    const has = async name => json(await tools.zeron_search_tools.execute('s',{query:name})).tools.some(t => t.name === name);
    assert.equal(await has('wiki_grown'), false);
    const slow = call.execute('c',{name:'thread_send', arguments:{mode:'slow'}});
    await call.execute('c',{name:'wiki_write', arguments:{mode:'grow'}});
    for (let i = 0; i < 100 && !await has('wiki_grown'); i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(json(await search.execute('s',{query:'wiki_grown'})).tools[0].name, 'wiki_grown');
    assert.equal(text(await slow), 'slow');
    assert.deepEqual((await call.execute('c',{name:'wiki_grown'})).details.name, 'wiki_grown');
    await new Promise(r => setTimeout(r, 50));
    const lists = Number(text(await call.execute('c',{name:'whoami', arguments:{mode:'lists'}})));
    assert.ok(lists >= 2 && lists <= 3, `tools/list ran ${lists} times`);

    // A tool added and announced while a refresh is in flight is not in
    // that refresh's answer: only the queued follow-up finds it.
    const before = Number(text(await call.execute('c',{name:'whoami', arguments:{mode:'lists'}})));
    await call.execute('c',{name:'whoami', arguments:{mode:'grow-during'}});
    for (let i = 0; i < 100 && !await has('wiki_late'); i++) await new Promise(r => setTimeout(r, 10));
    assert.equal(await has('wiki_late'), true);
    assert.equal(Number(text(await call.execute('c',{name:'whoami', arguments:{mode:'lists'}}))) - before, 2);

    // A refresh that fails with a change queued is tried once more, and
    // says nothing.
    {
      const said = [], write = process.stderr.write;
      process.stderr.write = chunk => { said.push(String(chunk)); return true; };
      try {
        await call.execute('c',{name:'whoami', arguments:{mode:'error-grow'}});
        for (let i = 0; i < 100 && !await has('wiki_retried'); i++) await new Promise(r => setTimeout(r, 10));
      } finally { process.stderr.write = write; }
      assert.equal(await has('wiki_retried'), true);
      assert.equal(said.join(''), '');
    }

    // A refresh answered without a tools array, or with an error, is said
    // on stderr and keeps the catalog as it was.
    const total = json(await search.execute('s',{})).total;
    for (const how of ['list-null', 'list-error']) {
      const said = [], write = process.stderr.write;
      process.stderr.write = chunk => { said.push(String(chunk)); return true; };
      try {
        await call.execute('c',{name:'whoami', arguments:{mode:how}});
        for (let i = 0; i < 100 && !said.join('').includes('refreshing the tools'); i++) await new Promise(r => setTimeout(r, 10));
      } finally { process.stderr.write = write; }
      assert.match(said.join(''), how === 'list-null' ? /refreshing the tools of the MCP server zeron failed: .*without a tools array/ : /refreshing the tools of the MCP server zeron failed: list failed/);
      assert.equal(json(await search.execute('s',{})).total, total);
      assert.equal(await has('wiki_late'), true);
      assert.equal((await call.execute('c',{name:'board_post'})).details.name, 'board_post');
    }

    // A crashed server fails the call; a restart serves again.
    await assert.rejects(call.execute('c',{name:'whoami', arguments:{mode:'crash'}}), /exited/);
    await handlers.session_start();
    assert.equal(text(await tools.zeron_call_tool.execute('c',{name:'whoami'})), 'large');
    assert.equal(await has('wiki_grown'), false);
  } finally { handlers.session_shutdown(); }
  await assert.rejects(tools.zeron_call_tool.execute('c',{name:'whoami'}), /not connected/);
}
