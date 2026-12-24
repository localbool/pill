// Exercises the Pi history repair extension (src/pi/history.mjs, argv[2]).
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL(process.argv[2]).href);
const { repairHistory, ABORTED, MEDIA_TRIMMED } = mod;

const user = (text, timestamp = 1) => ({ role: 'user', content: [{ type: 'text', text }], timestamp });
const call = (id, name = 'bash', extra = {}) => ({ type: 'toolCall', id, name, arguments: { command: 'ls' }, ...extra });
const assistant = (content, extra = {}) => ({
  role: 'assistant', content, api: 'anthropic-messages', provider: 'pill', model: 'claude', usage: {},
  stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop', timestamp: 100, ...extra,
});
const result = (toolCallId, text = 'ok') => ({ role: 'toolResult', toolCallId, toolName: 'bash', content: [{ type: 'text', text }], isError: false, timestamp: 2 });
const ids = (messages) => messages.map((m) => m.role === 'toolResult' ? `r:${m.toolCallId}` : m.role === 'assistant' ? `a:${m.content.filter((b) => b.type === 'toolCall').map((b) => b.id).join(',')}` : m.role);

// A healthy history is returned as it is, the same array.
{
  const healthy = [user('hi'), assistant([{ type: 'thinking', thinking: 't', thinkingSignature: 'sig' }, call('t1')]), result('t1'), assistant([{ type: 'text', text: 'done' }]), user('next')];
  assert.equal(repairHistory(healthy), healthy);
  const withSystem = [user('hi'), assistant([call('t1')]), { role: 'system', content: 'note' }, result('t1')];
  assert.equal(repairHistory(withSystem), withSystem, 'Pi itself holds a system message back');
}

// A result whose call sat in an errored turn (Pi leaves that turn out) is dropped.
{
  const errored = assistant([call('t1')], { stopReason: 'error', errorMessage: '500' });
  const repaired = repairHistory([user('hi'), errored, result('t1'), user('again')]);
  assert.deepEqual(ids(repaired), ['user', 'a:t1', 'user']);
  assert.equal(repaired[1], errored, 'the errored turn itself is left to Pi');
}

// A second result for one call, and a result with no call at all, are dropped.
{
  const repaired = repairHistory([user('hi'), assistant([call('t1')]), result('t1'), result('t1', 'dup'), result('ghost'), user('next')]);
  assert.deepEqual(ids(repaired), ['user', 'a:t1', 'r:t1', 'user']);
  assert.equal(repaired[2].content[0].text, 'ok', 'the first result wins');
}

// A result that only follows a later message still follows its call.
{
  const repaired = repairHistory([user('hi'), assistant([call('t1'), call('t2')]), result('t1'), user('steer'), result('t2')]);
  assert.deepEqual(ids(repaired), ['user', 'a:t1,t2', 'r:t1', 'r:t2', 'user']);
  assert.equal(repaired[4].content[0].text, 'steer');
}

// A call left without a result gets the same stand-in every time.
{
  const history = [user('hi'), assistant([call('t1'), call('t2')], { timestamp: 555 }), result('t1'), user('next')];
  const once = repairHistory(history);
  const twice = repairHistory(structuredClone(history));
  assert.deepEqual(ids(once), ['user', 'a:t1,t2', 'r:t1', 'r:t2', 'user']);
  assert.deepEqual(once[3], { role: 'toolResult', toolCallId: 't2', toolName: 'bash', content: [{ type: 'text', text: ABORTED }], isError: true, timestamp: 555 });
  assert.deepEqual(once, twice, 'deterministic: the prompt cache holds');
  const trailing = repairHistory([user('hi'), assistant([call('t9')])]);
  assert.deepEqual(ids(trailing), ['user', 'a:t9', 'r:t9']);
}

// Two calls with one id: the later one is renamed, and its result follows.
{
  const repaired = repairHistory([user('hi'), assistant([call('dup')]), result('dup', 'first'), assistant([call('dup')]), result('dup', 'second'), user('next')]);
  const renamed = repaired[3].content[0].id;
  assert.notEqual(renamed, 'dup');
  assert.deepEqual(ids(repaired), ['user', 'a:dup', 'r:dup', `a:${renamed}`, `r:${renamed}`, 'user']);
  assert.equal(repaired[4].content[0].text, 'second');
  assert.equal(repairHistory([user('hi'), assistant([call('dup')]), result('dup'), assistant([call('dup')]), result('dup')])[3].content[0].id, renamed, 'renamed the same way each time');
  const sameTurn = repairHistory([user('hi'), assistant([call('x'), call('x')]), result('x', 'one'), result('x', 'two')]);
  const [a, b] = sameTurn[1].content;
  assert.equal(a.id, 'x');
  assert.notEqual(b.id, 'x');
  assert.deepEqual(ids(sameTurn), ['user', `a:x,${b.id}`, 'r:x', `r:${b.id}`]);
}

// A call with no id or no name is dropped, with its result; a turn left empty goes.
{
  const repaired = repairHistory([user('hi'), assistant([{ type: 'text', text: 'trying' }, call('', 'bash'), call('t2', '')]), result(''), result('t2'), user('next')]);
  assert.deepEqual(ids(repaired), ['user', 'a:', 'user']);
  assert.equal(repaired[1].content.length, 1);
  const empty = repairHistory([user('hi'), assistant([call(undefined)]), user('next')]);
  assert.deepEqual(ids(empty), ['user', 'user']);
}

// After a signature refusal, signatures from before its own tool loop are
// not sent again; what came after it keeps its own.
{
  const signed = assistant([
    { type: 'thinking', thinking: 'plan', thinkingSignature: 'sigA' },
    { type: 'thinking', thinking: '', thinkingSignature: 'enc', redacted: true },
    { type: 'text', text: 'hello', textSignature: 'ts' },
    call('t1', 'bash', { thoughtSignature: 'ths' }),
  ]);
  const refused = assistant([], { stopReason: 'error', errorMessage: '400 messages.1.content.0: Invalid `signature` in `thinking` block' });
  const later = assistant([{ type: 'thinking', thinking: 'new', thinkingSignature: 'sigB' }, { type: 'text', text: 'fine' }]);
  const history = [user('hi'), signed, result('t1'), user('again'), refused, user('retry'), later, user('more')];
  const repaired = repairHistory(history);
  assert.deepEqual(repaired[1].content, [{ type: 'text', text: 'hello' }, { type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'ls' } }]);
  assert.equal(repaired[4], refused);
  assert.equal(repaired[6], later, 'a turn after the refusal keeps its signatures');
  assert.ok(signed.content[0].thinkingSignature, 'the session file\'s message is never changed');
  assert.deepEqual(repairHistory(structuredClone(history)), repaired, 'deterministic');
  for (const said of ['invalid_encrypted_content', 'Function call is missing a thought_signature', 'Corrupted thought signature.', 'The encrypted content could not be verified']) {
    const out = repairHistory([user('hi'), signed, result('t1'), user('again'), assistant([], { stopReason: 'error', errorMessage: said }), user('retry')]);
    assert.ok(!out[1].content.some((b) => b.type === 'thinking' || b.thoughtSignature), said);
  }
  const other = [user('hi'), signed, result('t1'), user('again'), assistant([], { stopReason: 'error', errorMessage: '529 Overloaded' }), user('retry')];
  assert.equal(repairHistory(other), other, 'any other error keeps the signatures');
}

// A refusal in the middle of a tool loop (Anthropic, thinking on) leaves that
// loop's own turns signed: its last turn must still start with its thinking.
{
  const first = assistant([{ type: 'thinking', thinking: 'a', thinkingSignature: 'sig1' }, call('t1')]);
  const second = assistant([{ type: 'thinking', thinking: 'b', thinkingSignature: 'sig2' }, call('t2')]);
  const refused = assistant([], { stopReason: 'error', errorMessage: 'messages.3.content.0: Invalid `signature` in `thinking` block' });
  const history = [user('go'), first, result('t1'), second, result('t2'), refused, user('retry')];
  assert.equal(repairHistory(history), history, 'nothing of the refused loop is stripped');
  const older = assistant([{ type: 'thinking', thinking: 'o', thinkingSignature: 'sig0' }, { type: 'text', text: 'earlier' }]);
  const withOlder = [user('before'), older, ...history];
  const out = repairHistory(withOlder);
  assert.deepEqual(out[1].content, [{ type: 'text', text: 'earlier' }], 'an earlier turn loses its signature');
  assert.equal(out[3], first);
  assert.equal(out[5], second);
}

// OpenAI Responses: a stripped turn's `call|fc` ids lose their item half, on
// the call and its result, as Pi sends another model's calls; the refused
// loop's Responses turns lose their reasoning and item ids too, so no call
// pairs with reasoning that is gone.
{
  const reasoned = assistant([
    { type: 'thinking', thinking: '', thinkingSignature: '{"type":"reasoning","id":"rs_1","encrypted_content":"x"}' },
    call('call_1|fc_1'),
  ], { api: 'openai-responses' });
  const loop = assistant([
    { type: 'thinking', thinking: '', thinkingSignature: '{"type":"reasoning","id":"rs_2","encrypted_content":"y"}' },
    call('call_2|fc_2'),
  ], { api: 'openai-responses' });
  const refused = assistant([], { stopReason: 'error', errorMessage: '400 {"error":{"code":"invalid_encrypted_content"}}' });
  const history = [user('one'), reasoned, result('call_1|fc_1'), assistant([{ type: 'text', text: 'ok' }]), user('two'), loop, result('call_2|fc_2'), refused, user('retry')];
  const out = repairHistory(history);
  assert.deepEqual(out[1].content, [{ type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'ls' } }]);
  assert.equal(out[2].toolCallId, 'call_1', 'the result follows its call');
  assert.deepEqual(out[5].content, [{ type: 'toolCall', id: 'call_2', name: 'bash', arguments: { command: 'ls' } }], 'the refused loop\'s Responses turn is stripped like an earlier one');
  assert.equal(out[6].toolCallId, 'call_2');
  assert.ok(loop.content[0].thinkingSignature, 'the session file\'s message is never changed');
  assert.deepEqual(ids(out), ['user', 'a:call_1', 'r:call_1', 'a:', 'user', 'a:call_2', 'r:call_2', 'a:', 'user']);
  assert.deepEqual(repairHistory(structuredClone(history)), out, 'deterministic');
  const unrefused = [user('one'), reasoned, result('call_1|fc_1'), user('two')];
  assert.equal(repairHistory(unrefused), unrefused, 'item ids stay without a refusal');
}

// Pi's codemode `custom_tool_call` ids (`call|ctc_…`) lose their item half
// on a stripped turn the same way, earlier turns and the refused loop's
// Responses turns alike; an id whose second half is no item id is kept.
{
  const reasoning = (id) => ({ type: 'thinking', thinking: '', thinkingSignature: `{"type":"reasoning","id":"${id}","encrypted_content":"x"}` });
  const responses = { api: 'openai-codex-responses' };
  const earlier = assistant([reasoning('rs_1'), call('call_1|ctc_1', 'exec'), call('call_x|fc_x'), call('call_y|other')], responses);
  const loop = assistant([reasoning('rs_2'), call('call_2|ctc_2', 'exec')], responses);
  const refused = assistant([], { stopReason: 'error', errorMessage: 'The encrypted content could not be verified' });
  const history = [user('one'), earlier, result('call_1|ctc_1'), result('call_x|fc_x'), result('call_y|other'), user('two'), loop, result('call_2|ctc_2'), refused, user('retry')];
  const out = repairHistory(history);
  assert.deepEqual(ids(out), ['user', 'a:call_1,call_x,call_y|other', 'r:call_1', 'r:call_x', 'r:call_y|other', 'user', 'a:call_2', 'r:call_2', 'a:', 'user']);
  assert.ok(!out[1].content.some((b) => b.type === 'thinking'));
  assert.ok(!out[6].content.some((b) => b.type === 'thinking'), 'the refused loop\'s reasoning goes with its item ids');
  assert.deepEqual(repairHistory(structuredClone(history)), out, 'deterministic');
  const unrefused = [user('one'), earlier, result('call_1|ctc_1'), result('call_x|fc_x'), result('call_y|other'), user('two')];
  assert.equal(repairHistory(unrefused), unrefused, 'item ids stay without a refusal');
}

// The refused loop's Anthropic and Gemini turns keep their signatures; only
// its Responses turns are stripped.
{
  const gemini = assistant([{ type: 'text', text: 'look' }, call('g1', 'bash', { thoughtSignature: 'gsig' })], { api: 'google-generative-ai' });
  const claude = assistant([{ type: 'thinking', thinking: 'c', thinkingSignature: 'csig' }, call('c1')]);
  const openai = assistant([{ type: 'thinking', thinking: '', thinkingSignature: '{"type":"reasoning","id":"rs_9"}' }, call('call_9|fc_9')], { api: 'openai-responses' });
  const refused = assistant([], { stopReason: 'error', errorMessage: 'Corrupted thought signature.' });
  const history = [user('go'), gemini, result('g1'), claude, result('c1'), openai, result('call_9|fc_9'), refused, user('retry')];
  const out = repairHistory(history);
  assert.equal(out[1], gemini, 'a Gemini turn in the refused loop keeps its thought signature');
  assert.equal(out[3], claude, 'an Anthropic turn in the refused loop keeps its thinking');
  assert.deepEqual(out[5].content, [{ type: 'toolCall', id: 'call_9', name: 'bash', arguments: { command: 'ls' } }]);
  assert.equal(out[6].toolCallId, 'call_9');
  const after = assistant([{ type: 'thinking', thinking: '', thinkingSignature: '{"type":"reasoning","id":"rs_10"}' }, call('call_10|fc_10')], { api: 'openai-responses' });
  const later = [...history, after, result('call_10|fc_10')];
  assert.equal(repairHistory(later)[9], after, 'a Responses turn after the refusal keeps its reasoning and item id');
}

// A renamed call never slices into a `|fc_` or `|ctc_` item id, and never
// takes an id already in use.
{
  const responses = repairHistory([user('a'), assistant([call('call_9|fc_9')]), result('call_9|fc_9'), assistant([call('call_9|fc_9')]), result('call_9|fc_9')]);
  const renamed = responses[3].content[0].id;
  assert.equal(renamed, 'call_9_r3_0');
  assert.equal(responses[4].toolCallId, renamed);
  const custom = repairHistory([user('a'), assistant([call('call_8|ctc_8')]), result('call_8|ctc_8'), assistant([call('call_8|ctc_8')]), result('call_8|ctc_8')]);
  assert.equal(custom[3].content[0].id, 'call_8_r3_0');
  assert.equal(custom[4].toolCallId, 'call_8_r3_0');
  const taken = repairHistory([user('a'), assistant([call('dup')]), result('dup'), assistant([call('dup_r5_0')]), result('dup_r5_0'), assistant([call('dup')]), result('dup')]);
  assert.equal(taken[5].content[0].id, 'dup_r5_0_1');
  assert.equal(taken[6].toolCallId, 'dup_r5_0_1');
}

// Media a provider refused: every image sent before the refusal goes as a
// note, in user messages and tool results alike; text, calls and images
// sent after it stay as they are, the same way every time.
{
  const image = (data = 'AAAA') => ({ type: 'image', data, mimeType: 'image/png' });
  const shot = (toolCallId) => ({ role: 'toolResult', toolCallId, toolName: 'screenshot', content: [{ type: 'text', text: 'here' }, image('BBBB')], isError: false, timestamp: 2 });
  const asked = { role: 'user', content: [{ type: 'text', text: 'look' }, image()], timestamp: 1 };
  const refusals = [
    'messages.0.content.1.image.source.base64: image exceeds 5 MB maximum: 7340032 bytes > 5242880 bytes',
    'messages.2.content.1.image.source.base64.data: Image dimensions exceed max allowed size: 8000 pixels',
    '400 Too many images in request',
    'Could not process image',
    "400 {\"error\":{\"code\":\"image_parse_error\",\"message\":\"The image data you provided does not represent a valid image.\"}}",
    'You uploaded an unsupported image. Please make sure your image is valid.',
    'Unable to process input image. Please retry or report in https://developers.generativeai.google/guide/troubleshooting',
    // Gemini refusing a file or media part it could not decode, both ways.
    'The provided file is malformed or corrupted and could not be decoded.',
    '400 INVALID_ARGUMENT: Unable to process input: the file or media data is empty, corrupted, or malformed.',
    'UNABLE TO PROCESS INPUT: THE FILE OR MEDIA DATA IS EMPTY, CORRUPTED, OR MALFORMED',
  ];
  for (const errorMessage of refusals) {
    const refused = assistant([], { stopReason: 'error', errorMessage });
    const later = { role: 'user', content: [{ type: 'text', text: 'and this' }, image('CCCC')], timestamp: 3 };
    const history = [asked, assistant([call('s1', 'screenshot')]), shot('s1'), refused, later];
    const repaired = repairHistory(history);
    assert.notEqual(repaired, history, errorMessage);
    assert.deepEqual(repaired[0].content, [{ type: 'text', text: 'look' }, { type: 'text', text: MEDIA_TRIMMED }], errorMessage);
    assert.deepEqual(repaired[2].content, [{ type: 'text', text: 'here' }, { type: 'text', text: MEDIA_TRIMMED }], errorMessage);
    assert.equal(repaired[2].toolCallId, 's1', 'the result still follows its call');
    assert.equal(repaired[1], history[1], 'a turn of the model is left as it is');
    assert.equal(repaired[3], refused, 'the refused turn is left to Pi');
    assert.equal(repaired[4], later, 'an image sent after the refusal goes as it is');
    assert.deepEqual(repaired, repairHistory(structuredClone(history)), 'deterministic: the prompt cache holds');
    assert.equal(history[0].content[1].type, 'image', 'never changes what Pi holds');
  }
  // No media refusal, or one about something else: images go as they are.
  const plain = [asked, assistant([{ type: 'text', text: 'a cat' }]), user('next')];
  assert.equal(repairHistory(plain), plain);
  const overflow = [asked, assistant([], { stopReason: 'error', errorMessage: 'prompt is too long: 210000 tokens > 200000 maximum' }), user('next')];
  assert.equal(repairHistory(overflow), overflow, 'Pi compacts for the length itself');
  const tooLate = [asked, assistant([], { stopReason: 'error', errorMessage: 'image exceeds 5 MB maximum' }), user('next')];
  assert.equal(repairHistory(tooLate)[0].content[1].text, MEDIA_TRIMMED);
  // With a signature refusal too, both repairs hold.
  const both = [
    asked,
    assistant([{ type: 'thinking', thinking: 't', thinkingSignature: 'sig' }, { type: 'text', text: 'saw it' }]),
    assistant([], { stopReason: 'error', errorMessage: 'Could not process image' }),
    user('again'),
    assistant([], { stopReason: 'error', errorMessage: 'messages.1.content.0: Invalid `signature` in `thinking` block' }),
    user('once more'),
  ];
  const fixed = repairHistory(both);
  assert.equal(fixed[0].content[1].text, MEDIA_TRIMMED);
  assert.deepEqual(fixed[1].content, [{ type: 'text', text: 'saw it' }]);
}

// The extension repairs on Pi's context event, and leaves a healthy one be.
{
  let handler;
  mod.default({ on: (event, fn) => { assert.equal(event, 'context'); handler = fn; } });
  assert.equal(typeof handler, 'function');
  const healthy = [user('hi')];
  assert.equal(handler({ type: 'context', messages: healthy }), undefined);
  const broken = [user('hi'), result('ghost')];
  assert.deepEqual(handler({ type: 'context', messages: broken }), { messages: [broken[0]] });
  assert.equal(repairHistory(undefined), undefined);
}

console.log('pi history repair: ok');
