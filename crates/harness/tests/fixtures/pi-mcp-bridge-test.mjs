// Hill-Climb 5A-Pi: the Pi bridge in front of a server that has the hub's
// own meta-tools (`tool_find`, `tool_run`), as Pill's does.
// 1. `pill_call_tool` runs a tool the server does not list through
//    `tool_run`, its answer (text, `isError`) as the server said it; only a
//    server without `tool_run` says there is no such tool.
// 2. Names are normalized (`mcp__pill__`, `pill.`, `pill_`, `.` -> `_`),
//    `pill_call_tool`/`tool_run` envelopes are taken off (<= 3 deep, `args`
//    or `arguments`), and a name with the call run into it
//    (`record_rows","args":{...}`) is recovered or says the call shape.
// 3. `pill_search_tools` searches through `tool_find`: matches once each
//    (a `core: true` one listed here taken as `already_listed` is, with its
//    own full schema, Wave 5A-Hub's shape beside the old one),
//    `tool_run`/`tool_find` hints rewritten, the server's listed tools kept
//    behind the meta-tools found too, and one line (<= 300 B) naming the
//    matching tools registered directly; at most `limit` matches (the
//    server's and the listed tools whose name holds the query first, ones
//    matched only by description filling), what is cut counted in `more`.
//    An empty query lists the domains here and the unlisted families. A
//    failing `tool_find` falls back to the local search (no hub names); a
//    cancelled one does not. A server without it: as before.
// 5. `args` stands for `arguments` only where it cannot be a tool's own
//    argument (a `run_script`'s `args: [...]` stays one).
// 4. `tool_find`/`tool_run` are never registered as Pi tools, past the
//    threshold or within it (Hill-Climb 6A: keyed on the tools, never the
//    catalog's size), yet run internally. Within it every other tool is
//    registered directly beside `pill_search_tools`/`pill_call_tool`, whose
//    folding, name recovery and unwrapping match the deferred path's; a
//    server without them registers every tool directly, as before. Either
//    meta-tool alone takes that path too: `tool_run` alone forwards unlisted
//    calls and searches here; `tool_find` alone searches through it and
//    refuses unlisted calls. The descriptions count no hub meta-tool and
//    `pill_call_tool`'s names unlisted tools only with `tool_run`.
import assert from 'node:assert/strict';
import {appendFileSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

const obj = properties => ({type:'object', properties});
const FIND = {name:'tool_find', description:'Find a tool you may call that is not listed here. Run one with `tool_run`.', inputSchema:{...obj({query:{type:'string'}, family:{type:'string'}}), required:['query']}};
const FIND_LIMIT = {...FIND, inputSchema:{...FIND.inputSchema, properties:{...FIND.inputSchema.properties, limit:{type:'number'}}}};
const RUN = {name:'tool_run', description:'Run a tool you may call that is not listed here.', inputSchema:{...obj({name:{type:'string'}, args:{type:'object'}}), required:['name']}};
const LONG = Array.from({length:14}, (_, i) => `board_extremely_long_eager_tool_name_number_${i}`);
// A tiered Worker's surface: 13 core tools (the 4 listed below first).
const CORE_MORE = ['item_claim', 'item_renew', 'item_close', 'item_stuck', 'thread_register', 'ask_raise', 'job_start', 'job_output', 'board_reply'];

function catalog(which) {
  const listed = [
    {name:'board_read', description:'Read the board.', inputSchema:obj({channel:{type:'string'}})},
    {name:'wiki_read', description:'Read a wiki page.', inputSchema:obj({slug:{type:'string'}})},
    {name:'board_post', description:'Post on the board.', inputSchema:obj({text:{type:'string'}})},
    {name:'record_rows', description:'Read record rows of a collection.', inputSchema:obj({collection:{type:'string'}})},
  ];
  const filler = Array.from({length:16}, (_, i) => ({name:`misc_${i}`, description:`Misc ${i}.`, inputSchema:{type:'object'}}));
  // Listed tools only a description of matches `note` with.
  const memos = Array.from({length:8}, (_, i) => ({name:`memo_${i}`, description:`Keeps note ${i}.\nSecond line.`, inputSchema:{type:'object'}}));
  switch (which) {
    case 'hub': return [FIND, RUN, ...listed, ...filler];
    case 'hub-limit': return [FIND_LIMIT, RUN, ...listed, ...filler];
    case 'hub-long': return [FIND, RUN, ...listed, ...LONG.map(name => ({name, description:'Board thing.', inputSchema:{type:'object'}})), ...filler];
    // Within the threshold: every tool but the hub's registered directly.
    case 'hub-small': return [FIND, RUN, ...listed];
    // Within it, one meta-tool alone, or both and nothing else.
    case 'hub-run-small': return [RUN, ...listed];
    case 'hub-find-small': return [FIND, ...listed];
    case 'hub-meta-only': return [FIND, RUN];
    // Hill-Climb 6A: a tiered Worker's 15 (13 core, tool_find, tool_run).
    case 'tiered': return [...listed, ...CORE_MORE.map(name => ({name, description:`${name} it.`, inputSchema:obj({item:{type:'string'}})})), FIND, RUN];
    // The same past the threshold (filler added): the deferred path.
    case 'tiered-big': return [...catalog('tiered'), ...filler];
    // 15 tools and no hub meta-tools: every one registered directly.
    case 'flat-small': return [...listed, ...Array.from({length:11}, (_, i) => ({name:`misc_${i}`, description:`Misc ${i}.`, inputSchema:{type:'object'}}))];
    case 'hub-notes': return [FIND, RUN, ...listed, ...memos, ...filler];
    // No hub meta-tools: the bridge's own search and rejection.
    case 'flat': return [...listed, {name:'run_script', description:'Run a script.', inputSchema:obj({command:{type:'string'}, args:{type:'array', items:{type:'string'}}})}, ...filler];
  }
  throw new Error(`no catalog ${which}`);
}

if (process.argv[2] === 'server') {
  const which = process.env.FIXTURE_CATALOG;
  const tools = catalog(which);
  const log = process.env.FIXTURE_LOG;
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'hub', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    appendFileSync(log, JSON.stringify({name, arguments:args})+'\n');
    const reply = result => send({jsonrpc:'2.0', id:msg.id, result});
    if (name === 'tool_find') {
      // The hub's answer to an empty query: no match, its families.
      if (args.query === '' && !args.family) return reply({content:[{type:'text', text:JSON.stringify({matches:[], more:0, note:'No unlisted tool matches (check your listed tools): try other words, or a family. Families: note (2), secret (1)'})}]});
      if (args.query.startsWith('boom')) return reply({content:[{type:'text', text:'tool_find exploded; retry with tool_run'}], isError:true});
      // Never answered: only a cancel ends it.
      if (args.query === 'slow') return;
      if (args.query === 'plain') return reply({content:[{type:'text', text:'Not JSON: run it with tool_run, find more with tool_find.'}]});
      if (args.query === 'none') return reply({content:[{type:'text', text:JSON.stringify({matches:[], more:0, note:'No unlisted tool matches (check your listed tools): try other words, or a family. Families: note (2)'})}]});
      if (args.query === 'board') {
        return reply({content:[{type:'text', text:JSON.stringify({matches:[], more:0, already_listed:LONG.slice(0, 3), note:'No unlisted tool matches. Already listed (call directly, never through `tool_run`): `x`.'})}]});
      }
      // Wave 5A-Hub: the tools the server lists are matches too, as blurbs
      // marked `core: true` (no schema), and no `already_listed`.
      if (args.query === 'record_rows' || args.query === 'wiki_read') {
        return reply({content:[{type:'text', text:JSON.stringify({matches:[{name:args.query, description:'Listed: call directly.', core:true}], more:0})}]});
      }
      if (args.query === 'core note') {
        const blurb = name => ({name, description:`${name} (listed).`, core:true});
        return reply({content:[{type:'text', text:JSON.stringify({
          matches:[blurb('wiki_read'), blurb('record_rows'), blurb('ghost_core'), {name:'note_add', description:'Add a note.', input_schema:obj({text:{type:'string'}})}, blurb('board_read'), blurb('record_rows'), {name:'note_list', description:'List notes.', input_schema:{type:'object'}}],
          more:1,
        })}]});
      }
      // Both shapes at once (a server in between): each listed tool once.
      if (args.query === 'core both') {
        return reply({content:[{type:'text', text:JSON.stringify({matches:[{name:'record_rows', description:'Listed.', core:true}, {name:'note_list', description:'List notes.', input_schema:{type:'object'}}], more:0, already_listed:['record_rows', 'wiki_read']})}]});
      }
      const said = `query=${args.query};limit=${args.limit ?? '-'};family=${args.family ?? '-'}`;
      const note_add = {name:'note_add', description:`Add a note (${said}). Run it with tool_run.`, input_schema:obj({text:{type:'string'}})};
      return reply({content:[{type:'text', text:JSON.stringify({
        matches:[note_add, {name:'board_read', description:'Read the board.', input_schema:obj({})}, {...note_add}, {name:'note_list', description:'List notes.', input_schema:{type:'object'}}],
        more:2,
        ...(args.query === 'note' ? {} : {already_listed:['wiki_read', 'record_rows']}),
        note:'Already listed (call directly, never through `tool_run`): `wiki_read`, `record_rows`. Run a match with tool_run (its name, and args as its input_schema says).',
      })}]});
    }
    if (name === 'tool_run') {
      if (args.name === 'secret_fail') return reply({content:[{type:'text', text:'hub: no tool `secret_fail` you may call (tool_find finds one)'}], isError:true});
      return reply({content:[{type:'text', text:`ran ${args.name} via tool_run`}, {type:'text', text:JSON.stringify(args.args)}], structuredContent:{via:'tool_run', name:args.name, args:args.args}});
    }
    reply({content:[{type:'text', text:'ok'}], structuredContent:{name, arguments:args}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const dir = mkdtempSync(join(tmpdir(), 'pi-mcp-bridge-'));
  try {
  let runs = 0;
  const load = (which, env = {}) => {
    const log = join(dir, `calls-${++runs}`);
    appendFileSync(log, '');
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{FIXTURE_CATALOG:which, FIXTURE_LOG:log, ...env}});
    const handlers = {}, tools = {}, order = [];
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => { tools[tool.name] = tool; order.push(tool.name); }});
    const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    return {handlers, tools, order, calls};
  };
  const session = async (which, env, test) => {
    const loaded = load(which, env);
    try {
      await loaded.handlers.session_start();
      await test(loaded);
    } finally { loaded.handlers.session_shutdown(); }
  };
  // As Pi runs a call: prepareArguments, its schema check, then execute.
  const validate = (schema, args) => {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Validation failed: root: must be object');
    for (const key of schema.required ?? []) if (!(key in args)) throw new Error(`Validation failed: root: must have required property '${key}'`);
    if ('name' in args && typeof args.name !== 'string') throw new Error('Validation failed: name: must be string');
    if ('arguments' in args && (args.arguments === null || typeof args.arguments !== 'object' || Array.isArray(args.arguments))) throw new Error('Validation failed: arguments: must be object');
    return args;
  };
  const viaPi = (tool, raw) => {
    const args = tool.prepareArguments ? tool.prepareArguments(raw) : raw;
    try { validate(tool.parameters, args); } catch (error) { return Promise.reject(error); }
    return tool.execute('c', args);
  };
  const text = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  const EAGER = {PI_MCP_EAGER_TOOLS:'tool_find,tool_run,board_read,wiki_read', PI_MCP_EAGER_UNPREFIXED:'1'};
  const SHAPE = '{"name": "<tool>", "arguments": {...}}';

  await session('hub', EAGER, async ({tools, order, calls}) => {
    // 4. tool_find and tool_run are not Pi tools; the eager ones and the
    // meta-tools are, and the search names only the eager ones as direct.
    assert.deepEqual(order, ['board_read', 'wiki_read', 'pill_search_tools', 'pill_call_tool']);
    assert.match(tools.pill_search_tools.description, /Registered directly already: board_read, wiki_read;/);
    // The counts leave tool_find and tool_run out (22 listed, 20 counted);
    // search and call both say the tools pill does not list.
    assert.match(tools.pill_search_tools.description, /^Search the 20 tools of pill /);
    assert.match(tools.pill_search_tools.description, /; search finds the 18 others and those pill does not list\.$/);
    assert.match(tools.pill_call_tool.description, /^Run one of the 20 tools of pill \(or any tool pill does not list\) by name with its arguments\./);
    const call = tools.pill_call_tool;
    const ran = async (raw, expectedLog) => {
      const before = calls().length;
      const result = await viaPi(call, raw);
      assert.deepEqual(calls().slice(before), expectedLog, JSON.stringify(raw));
      return result;
    };
    const viaRun = (name, args) => [{name:'tool_run', arguments:{name, args}}];
    const direct = (name, args) => [{name, arguments:args}];

    // 1. An unlisted tool runs through tool_run, its answer verbatim.
    {
      const result = await ran({name:'note_add', arguments:{text:'hi'}}, viaRun('note_add', {text:'hi'}));
      assert.deepEqual(result.content, [{type:'text', text:'ran note_add via tool_run'}, {type:'text', text:'{"text":"hi"}'}]);
      assert.deepEqual(result.details, {via:'tool_run', name:'note_add', args:{text:'hi'}});
      // No arguments: an empty object.
      await ran({name:'note_add'}, viaRun('note_add', {}));
      // The server's error, as it said it.
      const before = calls().length;
      await assert.rejects(viaPi(call, {name:'secret_fail', arguments:{}}), error => error.message === 'hub: no tool `secret_fail` you may call (tool_find finds one)');
      assert.deepEqual(calls().slice(before), viaRun('secret_fail', {}));
      // Arguments that are no object never reach the server.
      await assert.rejects(call.execute('c', {name:'note_add', arguments:'[1]'}), /arguments for note_add must be a JSON object/);
      // A listed tool runs directly, never through tool_run.
      await ran({name:'board_post', arguments:{text:'x'}}, direct('board_post', {text:'x'}));
      await ran({name:'board_read', arguments:{channel:'c'}}, direct('board_read', {channel:'c'}));
      // tool_find and tool_run still run internally (no Pi tool of their own).
      const eagerOnly = await tools.board_read.execute('e', {channel:'d'});
      assert.deepEqual(eagerOnly.details, {name:'board_read', arguments:{channel:'d'}});
    }

    // 2a. Name normalization, for listed and unlisted tools alike.
    for (const name of ['mcp__pill__note_add', 'pill.note_add', 'pill_note_add', 'note.add', 'pill.note.add', ' mcp__pill__note.add ']) {
      await ran({name, arguments:{text:'n'}}, viaRun('note_add', {text:'n'}));
    }
    for (const name of ['mcp__pill__board_post', 'pill.board_post', 'pill_board_post', 'board.post', 'pill.board.post']) {
      await ran({name, arguments:{text:'n'}}, direct('board_post', {text:'n'}));
    }
    // `args` stands for `arguments`.
    await ran({name:'board_post', args:{text:'a'}}, direct('board_post', {text:'a'}));
    await ran({name:'note_add', args:'{"text":"a"}'}, viaRun('note_add', {text:'a'}));
    // 5. Not when it cannot be the arguments: an array, or beside others.
    await ran({name:'note_add', args:['x']}, viaRun('note_add', {args:['x']}));
    await ran({name:'note_add', text:'t', args:{a:1}}, viaRun('note_add', {text:'t', args:{a:1}}));

    // 2b. pill_call_tool / tool_run envelopes, up to 3 deep, `args` or
    // `arguments`, objects or JSON text: the call meant runs once.
    const meant = {name:'note_add', args:{text:'deep'}};
    const envelopes = [
      {name:'tool_run', arguments:meant},
      {name:'tool_run', args:meant},
      {name:'pill_call_tool', arguments:{name:'tool_run', args:meant}},
      {name:'mcp__pill__tool_run', arguments:JSON.stringify(meant)},
      {name:'pill.tool_run', args:{name:'pill_call_tool', arguments:{name:'note_add', arguments:{text:'deep'}}}},
      {name:'pill_call_tool', args:{name:'tool_run', arguments:JSON.stringify({name:'tool_run', args:meant})}},
      JSON.stringify({name:'tool_run', arguments:{name:'pill_call_tool', args:meant}}),
    ];
    for (const raw of envelopes) {
      assert.deepEqual(call.prepareArguments(raw), {name:'note_add', arguments:{text:'deep'}}, JSON.stringify(raw));
      await ran(raw, viaRun('note_add', {text:'deep'}));
    }
    // tool_run around a listed tool: run directly (the hub refuses those
    // through tool_run).
    await ran({name:'tool_run', arguments:{name:'board_post', args:{text:'t'}}}, direct('board_post', {text:'t'}));
    // Four deep stops at three and says the shape, with nothing run.
    const four = {name:'tool_run', args:{name:'tool_run', args:{name:'tool_run', args:{name:'tool_run', args:meant}}}};
    {
      const before = calls().length;
      await assert.rejects(viaPi(call, four), error => error.message.includes(SHAPE) && /tool_run wraps no tool to run \(or is nested more than 3 deep\)/.test(error.message));
      // tool_run naming nothing: the shape, never a bare tool_run call.
      for (const raw of [{name:'tool_run'}, {name:'tool_run', args:{}}, {name:'tool_run', arguments:{text:'x'}}]) {
        await assert.rejects(viaPi(call, raw), error => error.message.includes(SHAPE), JSON.stringify(raw));
      }
      assert.equal(calls().length, before, 'nothing reached the server');
    }

    // 2c. A name with the call run into it.
    await ran({name:'record_rows","args":{"collection":"items"}'}, direct('record_rows', {collection:'items'}));
    await ran({name:'record_rows","args":{"collection":"items"}}', arguments:{}}, direct('record_rows', {collection:'items'}));
    await ran({name:'wiki_search","arguments":{"query":"x \\" } {"}}'}, viaRun('wiki_search', {query:'x " } {'}));
    await ran({name:'pill_board_post", "args": {"text":"run in"}'}, direct('board_post', {text:'run in'}));
    // Arguments given beside it win; the name is its head.
    await ran({name:'record_rows","args":{"collection":"ignored"}', arguments:{collection:'given'}}, direct('record_rows', {collection:'given'}));
    // A name with a stray quote and no arguments in it: its head.
    await ran({name:'board_post"', arguments:{text:'q'}}, direct('board_post', {text:'q'}));
    // Single quotes run in, too.
    await ran({name:`record_rows','arguments':{"collection":"items"}`}, direct('record_rows', {collection:'items'}));
    // A literal null is no arguments.
    await ran({name:'record_rows","args":null}'}, direct('record_rows', {}));
    // Inside an envelope too.
    await ran({name:'pill_call_tool', arguments:{name:'record_rows","args":{"collection":"inner"}'}}, direct('record_rows', {collection:'inner'}));
    // Arguments that cannot be read from it: the call shape, nothing run.
    {
      const before = calls().length;
      for (const raw of [{name:'record_rows","args":{"collection":'}, {name:'record_rows","args":[1]'}, {name:'record_rows","arguments": "text"'}, {name:'record_rows","args":nullish'}]) {
        await assert.rejects(viaPi(call, raw), error => {
          assert.match(error.message, /malformed tool name/);
          assert.ok(error.message.includes('{"name": "record_rows", "arguments": {...}}'), error.message);
          return true;
        }, JSON.stringify(raw));
      }
      assert.equal(calls().length, before);
    }

    // 2d. tool_find or pill_search_tools through call_tool (or tool_run):
    // a search, through the server's tool_find.
    for (const raw of [
      {name:'tool_find', arguments:{query:'note'}},
      {name:'pill_search_tools', args:{query:'note'}},
      {name:'tool_run', arguments:{name:'tool_find', args:{query:'note'}}},
      {name:'pill_call_tool', arguments:{name:'mcp__pill__search_tools', arguments:{query:'note'}}},
    ]) {
      const before = calls().length;
      const result = await viaPi(call, raw);
      assert.deepEqual(calls().slice(before), [{name:'tool_find', arguments:{query:'note'}}], JSON.stringify(raw));
      const said = JSON.parse(text(result).split('\n')[0]);
      assert.ok(said.matches.some(match => match.name === 'note_add'), JSON.stringify(said));
      assert.match(said.note, /pill_search_tools can be called directly/);
    }

    // 3. pill_search_tools through tool_find.
    {
      const before = calls().length;
      const result = await tools.pill_search_tools.execute('s', {query:'note read', limit:3});
      // No limit in tool_find's schema: not sent.
      assert.deepEqual(calls().slice(before), [{name:'tool_find', arguments:{query:'note read'}}]);
      const out = text(result);
      assert.doesNotMatch(out, /\btool_run\b|\btool_find\b/, 'no hub meta-tool named');
      const [json, line, ...rest] = out.split('\n');
      assert.deepEqual(rest, []);
      const said = JSON.parse(json);
      const names = said.matches.map(match => match.name);
      // Listed record_rows (the server's already_listed, behind the
      // meta-tools here) first, the server's matches once each, the eager
      // board_read and wiki_read only in the line.
      assert.deepEqual(names, ['record_rows', 'note_add', 'note_list']);
      assert.equal(new Set(names).size, names.length);
      assert.deepEqual(said.matches[0].input_schema, {type:'object', properties:{collection:{type:'string'}}});
      assert.match(said.matches[1].description, /Run it with pill_call_tool\./);
      assert.equal(said.more, 2);
      assert.equal(said.note, undefined, 'the server\'s run hint is `call` here');
      assert.equal(said.call, 'pill_call_tool {"name": "<tool>", "arguments": {...}}');
      assert.equal(line, 'Direct (eager, call directly): board_read, wiki_read');
      assert.ok(Buffer.byteLength(line) <= 300);
      assert.deepEqual(result.details, {matches:3, direct:['board_read', 'wiki_read']});
    }
    // 3. Wave 5A-Hub: a server marking its listed tools `core: true` in its
    // matches (blurbs, no schema) instead of `already_listed`. One listed
    // here is taken as listed: its full local schema when not registered
    // directly, the line when it is; never the server's blurb. One not
    // listed here stays the server's match.
    {
      // Exact search for a listed tool Pi does not register directly (as
      // `item_file` for a Worker): its full schema and description.
      const result = await tools.pill_search_tools.execute('s', {query:'record_rows'});
      const [json, ...rest] = text(result).split('\n');
      assert.deepEqual(rest, [], 'nothing registered directly matches');
      const said = JSON.parse(json);
      assert.deepEqual(said.matches, [{name:'record_rows', description:'Read record rows of a collection.', input_schema:{type:'object', properties:{collection:{type:'string'}}}}]);
      assert.equal(said.matches[0].core, undefined);
      assert.deepEqual(result.details, {matches:1});
    }
    {
      // Exact search for a listed tool registered directly: in the line,
      // never a match (record_rows, matched here by "read" in its
      // description, only fills what is left).
      const result = await tools.pill_search_tools.execute('s', {query:'wiki_read'});
      const [json, line, ...rest] = text(result).split('\n');
      assert.deepEqual(rest, []);
      assert.deepEqual(JSON.parse(json).matches.map(match => match.name), ['record_rows']);
      assert.equal(line, 'Direct (eager, call directly): wiki_read');
      assert.deepEqual(result.details, {matches:1, direct:['wiki_read']});
    }
    {
      // Several: listed ones first with their schema, each once; eager ones
      // in the line; `core: true` for a tool not listed here kept as said.
      const result = await tools.pill_search_tools.execute('s', {query:'core note'});
      const [json, line, ...rest] = text(result).split('\n');
      assert.deepEqual(rest, []);
      const said = JSON.parse(json);
      assert.deepEqual(said.matches.map(match => match.name), ['record_rows', 'ghost_core', 'note_add', 'note_list']);
      assert.deepEqual(said.matches[0], {name:'record_rows', description:'Read record rows of a collection.', input_schema:{type:'object', properties:{collection:{type:'string'}}}});
      assert.deepEqual(said.matches[1], {name:'ghost_core', description:'ghost_core (listed).', core:true});
      assert.equal(said.more, 1);
      assert.equal(line, 'Direct (eager, call directly): wiki_read, board_read');
      assert.deepEqual(result.details, {matches:4, direct:['wiki_read', 'board_read']});
    }
    {
      // `core: true` and `already_listed` both: each listed tool once.
      const result = await tools.pill_search_tools.execute('s', {query:'core both'});
      const [json, line] = text(result).split('\n');
      const said = JSON.parse(json);
      assert.deepEqual(said.matches.map(match => match.name), ['record_rows', 'note_list']);
      assert.ok(said.matches[0].input_schema.properties.collection);
      assert.equal(said.already_listed, undefined);
      assert.equal(line, 'Direct (eager, call directly): wiki_read');
    }
    {
      // Nothing matches: the server's note (its families), rewritten, and
      // no line.
      const result = await tools.pill_search_tools.execute('s', {query:'none'});
      const said = JSON.parse(text(result));
      assert.deepEqual(said.matches, []);
      assert.match(said.note, /^No unlisted tool matches/);
      // An answer that is no JSON: as said, rewritten.
      const plain = await tools.pill_search_tools.execute('s', {query:'plain'});
      assert.equal(text(plain), 'Not JSON: run it with pill_call_tool, find more with pill_search_tools.');
      // An empty query still goes to the server (it lists the families),
      // and answers with the domains listed here beside those.
      const before = calls().length;
      const view = await tools.pill_search_tools.execute('s', {});
      assert.deepEqual(calls().slice(before), [{name:'tool_find', arguments:{query:''}}]);
      const out = text(view);
      assert.doesNotMatch(out, /No unlisted tool matches/);
      assert.doesNotMatch(out, /\btool_run\b|\btool_find\b/, 'no hub meta-tool named');
      const listing = JSON.parse(out);
      assert.equal(listing.total, 20, 'tool_find and tool_run not counted');
      assert.deepEqual(listing.domains.map(d => d.domain).sort(), ['board', 'misc', 'record', 'wiki']);
      assert.deepEqual(listing.unlisted_families, [{family:'note', count:2}, {family:'secret', count:1}]);
      assert.equal(listing.matches, undefined);
      assert.equal(listing.call, 'pill_call_tool {"name": "<tool>", "arguments": {...}}');
    }
    {
      // tool_find failing: the local search, its note naming no hub tool.
      const result = await tools.pill_search_tools.execute('s', {query:'boom record'});
      const out = text(result);
      assert.doesNotMatch(out, /\btool_run\b|\btool_find\b/, out);
      const said = JSON.parse(out);
      assert.equal(said.note, 'Server search failed (pill_search_tools exploded; retry with pill_call_tool); these are the tools pill lists.');
      assert.equal(said.tools[0].name, 'record_rows');
      // Cancelled while tool_find runs: the cancel, never a local search.
      const before = calls().length;
      const cancel = new AbortController();
      const pending = tools.pill_search_tools.execute('s', {query:'slow'}, cancel.signal);
      setTimeout(() => cancel.abort(), 50);
      await assert.rejects(pending, /cancelled/);
      assert.deepEqual(calls().slice(before), [{name:'tool_find', arguments:{query:'slow'}}]);
    }
  });

  // 3. tool_find taking a limit gets it; a family is passed on.
  await session('hub-limit', {}, async ({tools, calls}) => {
    assert.deepEqual(Object.keys(tools).sort(), ['pill_call_tool', 'pill_search_tools']);
    const result = await tools.pill_search_tools.execute('s', {query:'note', limit:2, family:'note'});
    assert.deepEqual(calls().at(-1), {name:'tool_find', arguments:{query:'note', limit:2, family:'note'}});
    assert.match(JSON.parse(text(result)).matches.find(match => match.name === 'note_add').description, /limit=2;family=note/);
    // No eager tools: no line.
    assert.doesNotMatch(text(result), /Direct \(eager/);
    // A family alone is a search of that family, never the domains.
    const family = JSON.parse(text(await tools.pill_search_tools.execute('s', {family:'note'})));
    assert.deepEqual(calls().at(-1), {name:'tool_find', arguments:{query:'', family:'note'}});
    assert.equal(family.domains, undefined);
    assert.ok(family.matches.some(match => match.name === 'note_add'), JSON.stringify(family));
  });

  // 3. At most `limit` matches: the server's first, listed tools only a
  // description matches filling what is left; what is cut counted in `more`.
  await session('hub-notes', {}, async ({tools, calls}) => {
    const one = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'note', limit:1})));
    assert.deepEqual(calls().at(-1), {name:'tool_find', arguments:{query:'note'}});
    assert.deepEqual(one.matches.map(match => match.name), ['note_add']);
    assert.equal(one.more, 4, 'the server\'s 2, and board_read and note_list cut here');
    const five = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'note'})));
    assert.deepEqual(five.matches.map(match => match.name), ['note_add', 'board_read', 'note_list', 'memo_0', 'memo_1']);
    assert.equal(five.more, 2);
    // A local entry is compact: its description's first line.
    assert.equal(five.matches[3].description, 'Keeps note 0.');
    assert.deepEqual(five.matches[3].input_schema, {type:'object'});
  });

  // 3. The direct line stays within 300 bytes however many match.
  await session('hub-long', {PI_MCP_EAGER_TOOLS:LONG.join(','), PI_MCP_EAGER_UNPREFIXED:'1', PI_MCP_EAGER_BUDGET:'100000'}, async ({tools}) => {
    assert.ok(LONG.every(name => tools[name]), 'every long eager tool registered');
    const result = await tools.pill_search_tools.execute('s', {query:'board'});
    const lines = text(result).split('\n');
    assert.equal(lines.length, 2);
    const line = lines[1];
    assert.ok(line.startsWith('Direct (eager, call directly): board_extremely_long_eager_tool_name_number_0, '), line);
    assert.ok(Buffer.byteLength(line) <= 300, `${Buffer.byteLength(line)} B`);
    assert.ok(line.split(', ').length < LONG.length, 'cut to fit');
    // The eager ones are never matches too.
    assert.ok(JSON.parse(lines[0]).matches.every(match => !LONG.includes(match.name)));
  });

  // 4. Within the threshold the hub's meta-tools are still never Pi tools
  // (Hill-Climb 6A): the rest directly, and the two wrapped ones.
  await session('hub-small', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order}) => {
    assert.deepEqual(order, ['board_read', 'wiki_read', 'board_post', 'record_rows', 'pill_search_tools', 'pill_call_tool']);
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'tool_run', args:{name:'note_add', args:{}}})).details, {via:'tool_run', name:'note_add', args:{}});
  });

  // 4. Within the threshold, `tool_run` alone: the rest directly and the
  // two wrapped ones; the search is the bridge's own (no `tool_find` to
  // search through, so it says nothing of unlisted tools), and an unlisted
  // call runs through tool_run.
  const SMALL = ['board_read', 'wiki_read', 'board_post', 'record_rows', 'pill_search_tools', 'pill_call_tool'];
  await session('hub-run-small', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order, calls}) => {
    assert.deepEqual(order, SMALL);
    assert.equal(tools.tool_run, undefined);
    const search = tools.pill_search_tools.description;
    assert.match(search, /^Search the 4 tools of pill /);
    assert.match(search, / Registered directly already: board_read, wiki_read, board_post, record_rows\.$/);
    assert.doesNotMatch(search, /search finds|does not list/);
    assert.match(tools.pill_call_tool.description, /^Run one of the 4 tools of pill \(or any tool pill does not list\) by name with its arguments\./);
    const found = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'record rows'})));
    assert.equal(found.server, 'pill');
    assert.equal(found.tools[0].name, 'record_rows');
    assert.equal(found.tools[0].registered_as, 'record_rows');
    const listing = JSON.parse(text(await tools.pill_search_tools.execute('s', {})));
    assert.equal(listing.total, 4, 'tool_run not counted');
    // tool_find through call_tool: the bridge's own search too.
    const searched = JSON.parse(text(await viaPi(tools.pill_call_tool, {name:'tool_find', arguments:{query:'board post'}})));
    assert.equal(searched.tools[0].name, 'board_post');
    assert.equal(calls().length, 0, 'searched here');
    // An unlisted tool (flat arguments folded) through tool_run; a listed
    // one directly.
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'note_add', text:'r'})).details, {via:'tool_run', name:'note_add', args:{text:'r'}});
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'tool_run', args:{name:'board_post', args:{text:'p'}}})).details, {name:'board_post', arguments:{text:'p'}});
    assert.deepEqual(calls(), [{name:'tool_run', arguments:{name:'note_add', args:{text:'r'}}}, {name:'board_post', arguments:{text:'p'}}]);
  });

  // 4. Within the threshold, `tool_find` alone: the rest directly and the
  // two wrapped ones; the search goes through tool_find, and an unlisted
  // call is refused here with close names (no `tool_run` to run it).
  await session('hub-find-small', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order, calls}) => {
    assert.deepEqual(order, SMALL);
    assert.equal(tools.tool_find, undefined);
    assert.match(tools.pill_search_tools.description, /^Search the 4 tools of pill /);
    assert.match(tools.pill_search_tools.description, / Registered directly already: board_read, wiki_read, board_post, record_rows; search finds the tools pill does not list\.$/);
    assert.equal(tools.pill_call_tool.description, 'Run one of the 4 tools of pill by name with its arguments. Find the name and input schema with pill_search_tools first.');
    const result = await tools.pill_search_tools.execute('s', {query:'note'});
    assert.deepEqual(calls(), [{name:'tool_find', arguments:{query:'note'}}]);
    const out = text(result);
    assert.doesNotMatch(out, /\btool_run\b|\btool_find\b/, out);
    assert.ok(JSON.parse(out.split('\n')[0]).matches.some(match => match.name === 'note_add'), out);
    const before = calls().length;
    await assert.rejects(viaPi(tools.pill_call_tool, {name:'board_list', arguments:{}}), error => error.message === 'pill has no tool named "board_list". Close: board_post, board_read. Find it with pill_search_tools.');
    assert.equal(calls().length, before, 'nothing forwarded');
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'pill.board.post', args:{text:'f'}})).details, {name:'board_post', arguments:{text:'f'}});
  });

  // 4. Both meta-tools and nothing else: only the two wrapped ones, their
  // descriptions count-less, no tool said registered directly.
  await session('hub-meta-only', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order, calls}) => {
    assert.deepEqual(order, ['pill_search_tools', 'pill_call_tool']);
    assert.equal(tools.pill_search_tools.description, 'Search the tools of pill by keyword; returns names, descriptions and input schemas. Run one with pill_call_tool.');
    assert.doesNotMatch(tools.pill_search_tools.description, /Registered directly already:/);
    assert.equal(tools.pill_call_tool.description, 'Run one of the tools of pill (or any tool pill does not list) by name with its arguments. Find the name and input schema with pill_search_tools first.');
    const found = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'note'})));
    assert.ok(found.matches.some(match => match.name === 'note_add'), JSON.stringify(found));
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'note_add', arguments:{text:'m'}})).details, {via:'tool_run', name:'note_add', args:{text:'m'}});
    assert.deepEqual(calls(), [{name:'tool_find', arguments:{query:'note'}}, {name:'tool_run', arguments:{name:'note_add', args:{text:'m'}}}]);
  });

  // 4. Hill-Climb 6A: a tiered Worker's 15 tools (13 core, tool_find,
  // tool_run), within the threshold of 16, take the wrapped path: each
  // malformed call that reached a raw `tool_run` before (flat arguments,
  // the call run into the name, wrappers nested) is prepared exactly as on
  // the deferred path (the same tools and 16 more) and runs the same.
  const CASES = [
    // Flat arguments beside the name: a listed tool and an unlisted one.
    {name:'record_rows', collection:'items'},
    {name:'item_renew', item:'itm_1'},
    {name:'note_add', text:'flat'},
    // `args` for `arguments`, as tool_run takes it.
    {name:'board_post', args:{text:'a'}},
    {name:'note_add', args:'{"text":"a"}'},
    // A name with the call run into it.
    {name:'record_rows","args":{"collection":"items"}'},
    {name:`record_rows','arguments':{"collection":"items"}`},
    {name:'record_rows","args":{"collection":"ignored"}', arguments:{collection:'given'}},
    {name:'tool_run","args":{"name":"note_add","args":{"text":"q"}}'},
    // Wrappers nested, as objects and as JSON text.
    {name:'tool_run', arguments:{name:'note_add', args:{text:'deep'}}},
    {name:'tool_run', args:{name:'record_rows', collection:'c'}},
    {name:'pill_call_tool', arguments:{name:'tool_run', args:{name:'note_add', args:{text:'deep'}}}},
    {name:'mcp__pill__tool_run', arguments:JSON.stringify({name:'note_add', args:{text:'deep'}})},
    {name:'pill_call_tool', arguments:{name:'record_rows","args":{"collection":"inner"}'}},
    JSON.stringify({name:'tool_run', arguments:{name:'pill_call_tool', args:{name:'record_rows', args:{collection:'j'}}}}),
    // A nameless call wrapped in its arguments.
    {arguments:{name:'note_add', arguments:{text:'nameless'}}},
  ];
  const outcome = async (tool, calls, raw) => {
    const before = calls().length;
    const prepared = tool.prepareArguments(raw);
    const result = await viaPi(tool, raw).then(got => ({details:got.details}), error => ({error:error.message}));
    return {prepared, result, sent:calls().slice(before)};
  };
  const deferred = [];
  await session('tiered-big', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, calls}) => {
    assert.equal(tools.record_rows, undefined, 'deferred: behind the meta-tools');
    for (const raw of CASES) deferred.push(await outcome(tools.pill_call_tool, calls, raw));
  });
  await session('tiered', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order, calls}) => {
    // 13 core tools directly, then the two wrapped ones; no tool_find or
    // tool_run of their own.
    assert.deepEqual(order, ['board_read', 'wiki_read', 'board_post', 'record_rows', ...CORE_MORE, 'pill_search_tools', 'pill_call_tool']);
    assert.equal(tools.tool_run, undefined);
    assert.equal(tools.tool_find, undefined);
    // The counts leave the hub's meta-tools out; search finds what the
    // server does not list.
    assert.match(tools.pill_search_tools.description, /^Search the 13 tools of pill /);
    assert.match(tools.pill_search_tools.description, /Registered directly already: board_read, wiki_read, board_post, record_rows, item_claim, [a-z_, ]+, board_reply; search finds the tools pill does not list\.$/);
    assert.match(tools.pill_call_tool.description, /^Run one of the 13 tools of pill \(or any tool pill does not list\) by name with its arguments\./);
    const call = tools.pill_call_tool;
    for (const [at, raw] of CASES.entries()) {
      const got = await outcome(call, calls, raw);
      assert.deepEqual(got, deferred[at], `as on the deferred path: ${JSON.stringify(raw)}`);
      assert.ok(!got.result.error, `${JSON.stringify(raw)}: ${got.result.error}`);
    }
    // What each runs: flat arguments fold, a listed tool runs directly and
    // an unlisted one through tool_run, the run-in name recovered, the
    // wrappers taken off.
    const sent = raw => outcome(call, calls, raw).then(({sent}) => sent);
    assert.deepEqual(await sent(CASES[0]), [{name:'record_rows', arguments:{collection:'items'}}]);
    assert.deepEqual(await sent(CASES[1]), [{name:'item_renew', arguments:{item:'itm_1'}}]);
    assert.deepEqual(await sent(CASES[2]), [{name:'tool_run', arguments:{name:'note_add', args:{text:'flat'}}}]);
    assert.deepEqual(await sent(CASES[5]), [{name:'record_rows', arguments:{collection:'items'}}]);
    assert.deepEqual(await sent(CASES[8]), [{name:'tool_run', arguments:{name:'note_add', args:{text:'q'}}}]);
    assert.deepEqual(await sent(CASES[10]), [{name:'record_rows', arguments:{collection:'c'}}]);
    assert.deepEqual(await sent(CASES[11]), [{name:'tool_run', arguments:{name:'note_add', args:{text:'deep'}}}]);
    assert.deepEqual(await sent(CASES[14]), [{name:'record_rows', arguments:{collection:'j'}}]);
    // Unreadable arguments run into the name: the call shape, nothing run.
    {
      const before = calls().length;
      await assert.rejects(viaPi(call, {name:'record_rows","args":{"collection":'}), error => error.message.includes('{"name": "record_rows", "arguments": {...}}'));
      await assert.rejects(viaPi(call, {name:'tool_run'}), error => error.message.includes(SHAPE));
      assert.equal(calls().length, before, 'nothing reached the server');
    }
    // A core tool registered directly runs straight through.
    assert.deepEqual((await tools.item_claim.execute('d', {item:'i'})).details, {name:'item_claim', arguments:{item:'i'}});
    // The search goes through tool_find, naming the core tools it matches
    // as direct, and its domains count no hub meta-tool.
    {
      const before = calls().length;
      const result = await tools.pill_search_tools.execute('s', {query:'board read'});
      assert.deepEqual(calls().slice(before), [{name:'tool_find', arguments:{query:'board read'}}]);
      const out = text(result);
      assert.doesNotMatch(out, /\btool_run\b|\btool_find\b/, out);
      assert.match(out, /\nDirect \(eager, call directly\): board_read/);
      const listing = JSON.parse(text(await tools.pill_search_tools.execute('s', {})));
      assert.equal(listing.total, 13);
      assert.ok(!listing.domains.some(d => d.domain === 'tool'), JSON.stringify(listing.domains));
      // tool_find through call_tool: the same search.
      const via = JSON.parse(text(await viaPi(call, {name:'tool_find', arguments:{query:'note'}})).split('\n')[0]);
      assert.ok(via.matches.some(match => match.name === 'note_add'));
    }
  });

  // 4. 15 tools and no hub meta-tools: every one registered directly, in
  // order, and no meta-tool, exactly as before.
  await session('flat-small', {PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, order, calls}) => {
    assert.deepEqual(order, catalog('flat-small').map(tool => tool.name));
    assert.equal(order.length, 15);
    assert.equal(tools.pill_call_tool, undefined);
    assert.equal(tools.pill_search_tools, undefined);
    assert.deepEqual((await tools.record_rows.execute('d', {collection:'c'})).details, {name:'record_rows', arguments:{collection:'c'}});
    assert.deepEqual(calls(), [{name:'record_rows', arguments:{collection:'c'}}]);
  });
  await session('flat-small', {}, async ({order}) => {
    assert.deepEqual(order, catalog('flat-small').map(tool => `pill_${tool.name}`));
  });

  // 1, 3. A server without the hub's meta-tools: the bridge's own search
  // and its own "no tool named" rejection, unchanged; names still
  // normalized.
  await session('flat', {PI_MCP_EAGER_TOOLS:'board_read', PI_MCP_EAGER_UNPREFIXED:'1'}, async ({tools, calls}) => {
    assert.deepEqual(Object.keys(tools).sort(), ['board_read', 'pill_call_tool', 'pill_search_tools']);
    const found = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'record rows'})));
    assert.equal(found.server, 'pill');
    assert.equal(found.tools[0].name, 'record_rows');
    assert.equal(found.tools[0].registered_as, undefined);
    // A tool registered directly says so.
    const eager = JSON.parse(text(await tools.pill_search_tools.execute('s', {query:'board read'})));
    assert.equal(eager.tools[0].name, 'board_read');
    assert.equal(eager.tools[0].registered_as, 'board_read');
    assert.equal(calls().length, 0, 'searched here');
    await assert.rejects(viaPi(tools.pill_call_tool, {name:'note_add', arguments:{}}), /^Error: pill has no tool named "note_add"\./);
    await assert.rejects(tools.pill_call_tool.execute('c', {name:'note_add', arguments:{}}), error => /pill has no tool named "note_add"\. .*Find it with pill_search_tools\./.test(error.message));
    assert.equal(calls().length, 0, 'nothing forwarded');
    assert.deepEqual((await viaPi(tools.pill_call_tool, {name:'pill.record.rows', args:{collection:'c'}})).details, {name:'record_rows', arguments:{collection:'c'}});
    // tool_find through call_tool there: the bridge's own search.
    const searched = JSON.parse(text(await viaPi(tools.pill_call_tool, {name:'tool_find', arguments:{query:'board post'}})));
    assert.equal(searched.tools[0].name, 'board_post');
    // 5. A tool's own `args` stays its argument.
    const script = {name:'run_script', command:'echo', args:['a', 'b']};
    assert.deepEqual(tools.pill_call_tool.prepareArguments(script), {name:'run_script', arguments:{command:'echo', args:['a', 'b']}});
    assert.deepEqual((await viaPi(tools.pill_call_tool, script)).details, {name:'run_script', arguments:{command:'echo', args:['a', 'b']}});
  });
  } finally { rmSync(dir, {recursive:true, force:true}); }
}
