// B116 follow-up: Pi hands the model a tool's input schema without the
// upper bounds (`maxLength`, `maxItems`, `maxProperties`) a provider may
// enforce by cutting under schema-constrained decoding, so an over-long
// argument reaches the server whole and the server refuses it itself.
// - Directly registered tools (a small server's, and a deferred server's
//   eager ones) carry no upper bound at any depth; every other keyword,
//   and a property that happens to be named `maxLength`, stays.
// - A 9,000-character command goes through Pi's order (prepareArguments,
//   its schema check, execute) and reaches the server whole, tail and
//   all, directly and through `pill_call_tool`.
// - The server's own schema is left as it was: a schema error still shows
//   the 8,000 limit.
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

const JOB_START = {
  type:'object',
  properties:{
    command:{type:'string', maxLength:8000, description:'At most 8,000 characters.'},
    thread:{type:'string', pattern:'^thr_[0-9A-Z]{26}$', minLength:30},
    sandbox:{anyOf:[{type:'object', properties:{folder:{type:'string', maxLength:4096}}, maxProperties:9}, {type:'null'}]},
    tags:{type:'array', maxItems:2, minItems:1, items:{type:'string', maxLength:3}},
    tuple:{type:'array', items:[{type:'string', maxLength:1}]},
    secrets:{type:'object', additionalProperties:{type:'string', maxLength:64}},
    limits:{type:'object', properties:{maxLength:{type:'integer', maximum:10}}},
  },
  required:['command'],
  $defs:{name:{type:'string', maxLength:5}},
};
// What the model gets: the same schema, no upper bound anywhere.
const SENT = {
  type:'object',
  properties:{
    command:{type:'string', description:'At most 8,000 characters.'},
    thread:{type:'string', pattern:'^thr_[0-9A-Z]{26}$', minLength:30},
    sandbox:{anyOf:[{type:'object', properties:{folder:{type:'string'}}}, {type:'null'}]},
    tags:{type:'array', minItems:1, items:{type:'string'}},
    tuple:{type:'array', items:[{type:'string'}]},
    secrets:{type:'object', additionalProperties:{type:'string'}},
    limits:{type:'object', properties:{maxLength:{type:'integer', maximum:10}}},
  },
  required:['command'],
  $defs:{name:{type:'string'}},
};
const PLAIN = {type:'object', properties:{channel:{type:'string'}}};
const LIMIT = 8000;

function catalog(which) {
  const tools = [
    {name:'job_start', description:'Run a command.', inputSchema:JOB_START},
    {name:'board_read', description:'Read the board.', inputSchema:PLAIN},
  ];
  if (which === 'deferred') {
    tools.push({name:'tool_find', description:'Find a tool.', inputSchema:{type:'object', properties:{query:{type:'string'}}}});
    tools.push({name:'tool_run', description:'Run a tool.', inputSchema:{type:'object', properties:{name:{type:'string'}}}});
    for (let i = 0; i < 20; i++) tools.push({name:`other_${i}`, description:`Other ${i}.`, inputSchema:{type:'object'}});
  }
  return tools;
}

if (process.argv[2] === 'server') {
  const tools = catalog(process.env.FIXTURE_CATALOG);
  const send = message => process.stdout.write(JSON.stringify(message)+'\n');
  createInterface({input: process.stdin}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') return send({jsonrpc:'2.0', id:msg.id, result:{protocolVersion:'2024-11-05', capabilities:{tools:{}}, serverInfo:{name:'bounds', version:'1'}}});
    if (msg.method === 'tools/list') return send({jsonrpc:'2.0', id:msg.id, result:{tools}});
    if (msg.method !== 'tools/call') return;
    const {name, arguments: args} = msg.params;
    // The hub's own guard: over the limit is refused, never cut.
    if (name === 'job_start' && typeof args?.command === 'string' && args.command.length > LIMIT) {
      return send({jsonrpc:'2.0', id:msg.id, error:{code:-32602, message:'invalid length: A command is at most 8,000 characters; put a longer script in a file the command runs'}});
    }
    send({jsonrpc:'2.0', id:msg.id, result:{content:[{type:'text', text:'ok'}], structuredContent:{name, arguments:args}}});
  });
} else {
  const {default: extension} = await import(process.argv[2]);
  process.setMaxListeners(100);
  const session = async (which, env, test) => {
    process.env.ZERON_PI_MCP = JSON.stringify({name:'pill', command:process.execPath, args:[process.argv[1], 'server'], env:{FIXTURE_CATALOG:which, ...env}});
    const handlers = {}, tools = {};
    extension({on:(event, fn) => handlers[event] = fn, registerTool:tool => { tools[tool.name] = tool; }});
    try {
      await handlers.session_start();
      await test(tools);
    } finally { handlers.session_shutdown(); }
  };

  // Every upper-bound keyword anywhere in a schema, by its path.
  const bounds = (node, path = '$') => {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap((n, i) => bounds(n, `${path}[${i}]`));
    const found = ['maxLength', 'maxItems', 'maxProperties'].filter(k => k in node && typeof node[k] === 'number').map(k => `${path}.${k}`);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' || key === '$defs') {
        for (const [name, child] of Object.entries(value)) found.push(...bounds(child, `${path}.${key}.${name}`));
      } else if (value && typeof value === 'object') found.push(...bounds(value, `${path}.${key}`));
    }
    return found;
  };
  // Pi's order (prepareArguments, its schema check, execute), its check cut
  // down to what matters here: a string over a `maxLength` it is given is
  // refused, as pi-schema does. Constrained decoding cuts it instead, which
  // a test cannot show: either way, no bound may reach the model.
  const validate = (schema, args) => {
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      if (typeof args[key] === 'string' && typeof property.maxLength === 'number' && args[key].length > property.maxLength) {
        throw new Error(`Validation failed: ${key}: must NOT have more than ${property.maxLength} characters`);
      }
    }
    return args;
  };
  const viaPi = (tool, raw) => {
    const args = tool.prepareArguments ? tool.prepareArguments(raw) : raw;
    try { validate(tool.parameters, args); } catch (error) { return Promise.reject(error); }
    return tool.execute('c', args);
  };
  // 9,000 characters with a tail that must arrive: an unterminated quote
  // at 8,000 is what a cut leaves.
  const TAIL = '"\necho PAD_LEN=9000\necho END_MARKER_OK';
  const head = 'echo "';
  const long = head + '0123456789'.repeat(900).slice(0, 9000 - head.length - TAIL.length) + TAIL;
  assert.equal(long.length, 9000);
  const atLimit = head + 'x'.repeat(LIMIT - head.length - 1) + '"';
  assert.equal(atLimit.length, LIMIT);

  const checks = async (tools, jobStart, callTool) => {
    assert.deepEqual(jobStart.parameters, SENT);
    assert.deepEqual(bounds(jobStart.parameters), []);
    // A schema without bounds is handed over as it is.
    assert.deepEqual(tools.board_read.parameters, PLAIN);
    // At the limit: passes, whole.
    const ok = await viaPi(jobStart, {command:atLimit});
    assert.equal(ok.details.arguments.command, atLimit);
    // Past it: Pi lets it through whole, and the server refuses it in its
    // own words, showing its own schema with the limit in it.
    await assert.rejects(viaPi(jobStart, {command:long}), error => {
      assert.match(error.message, /^invalid length: A command is at most 8,000 characters/);
      assert.ok(error.message.includes(`job_start input schema: ${JSON.stringify(JOB_START)}`), error.message);
      return true;
    });
    // Through JSON text of the whole object (prepareArguments) too.
    await assert.rejects(viaPi(jobStart, JSON.stringify({command:long})), /at most 8,000 characters/);
    if (callTool) {
      // `pill_call_tool` takes `arguments` as an open object: no bound to
      // cut on either, and the server refuses whole.
      await assert.rejects(callTool.execute('c', {name:'job_start', arguments:{command:long}}), /at most 8,000 characters/);
      const ran = await callTool.execute('c', {name:'job_start', arguments:{command:atLimit}});
      assert.equal(ran.details.arguments.command.length, LIMIT);
    }
  };

  // 1. A small server: every tool registered directly.
  await session('direct', {PI_MCP_EAGER_UNPREFIXED:'1'}, async tools => {
    assert.deepEqual(Object.keys(tools).sort(), ['board_read', 'job_start']);
    await checks(tools, tools.job_start);
  });

  // 2. A deferred server with the hub's meta-tools: job_start eager, by its
  // bare name, beside `pill_call_tool`.
  await session('deferred', {PI_MCP_EAGER_TOOLS:'job_start,board_read', PI_MCP_EAGER_UNPREFIXED:'1'}, async tools => {
    assert.ok(tools.job_start && tools.pill_call_tool && tools.pill_search_tools, Object.keys(tools).join(','));
    await checks(tools, tools.job_start, tools.pill_call_tool);
  });

  // 3. A server whose tool needs a 9,000-character argument and sets no
  // bound: it arrives whole, tail included (what the B116 probe sent).
  await session('direct', {PI_MCP_EAGER_UNPREFIXED:'1'}, async tools => {
    const echo = await viaPi(tools.board_read, {channel:long});
    assert.equal(echo.details.arguments.channel.length, 9000);
    assert.ok(echo.details.arguments.channel.endsWith('END_MARKER_OK'));
  });
  console.log('pi-mcp-bounds: ok');
}
