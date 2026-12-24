#!/usr/bin/env python3
"""A bare Antigravity ACP server for the bare standby tests (acp_standby.rs).

Says where it is: its pid (FAKE_AGY_PIDFILE), the GEMINI_HOME it was given
(FAKE_AGY_HOME), and every JSON-RPC method it is sent, one per line
(FAKE_AGY_LOG): a `session/prompt` there is a model request it would have
sent. Its sessions open in the asking `default` mode. A prompt is answered
with `echo:` and its text, then `end_turn`; it stays up after (as agy does).
FAKE_AGY_AFTER_NEW=exit: it ends on its own soon after `session/new`;
=tool: it reports a tool call then (a standby cut off while it waited).
"""
import json
import os
import sys
import threading
import time


def put(name, body):
    path = os.environ.get(name)
    if path:
        with open(path, 'w') as f:
            f.write(body)


def record(method):
    path = os.environ.get('FAKE_AGY_LOG')
    if path:
        with open(path, 'a') as f:
            f.write(method + '\n')


put('FAKE_AGY_PIDFILE', str(os.getpid()))
put('FAKE_AGY_HOME', os.environ.get('GEMINI_HOME', ''))

lock = threading.Lock()


def emit(frame):
    frame['jsonrpc'] = '2.0'
    with lock:
        sys.stdout.write(json.dumps(frame) + '\n')
        sys.stdout.flush()


def update(update):
    emit({'method': 'session/update', 'params': {'sessionId': 'agy-standby', 'update': update}})


def after_new(what):
    time.sleep(0.3)
    if what == 'exit':
        os._exit(4)
    update({'sessionUpdate': 'tool_call', 'toolCallId': 't-1', 'title': 'Read lib.rs', 'kind': 'read', 'status': 'pending'})


OPTIONS = [{
    'id': 'mode', 'name': 'Session Mode', 'category': 'mode', 'type': 'select', 'currentValue': 'default',
    'options': [{'value': 'default', 'name': 'Default'}, {'value': 'yolo', 'name': 'YOLO'}],
}]

for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get('method')
    rid = msg.get('id')
    if method:
        record(method)
    if rid is None or method is None:
        continue
    if method == 'initialize':
        emit({'id': rid, 'result': {'protocolVersion': 1, 'agentCapabilities': {'loadSession': False}}})
    elif method == 'session/new':
        emit({'id': rid, 'result': {'sessionId': 'agy-standby', 'configOptions': OPTIONS}})
        what = os.environ.get('FAKE_AGY_AFTER_NEW')
        if what:
            threading.Thread(target=after_new, args=(what,), daemon=True).start()
    elif method == 'session/set_config_option':
        emit({'id': rid, 'result': {'configOptions': OPTIONS}})
    elif method == 'session/prompt':
        text = ''.join(b.get('text', '') for b in msg['params'].get('prompt', []))
        update({'sessionUpdate': 'agent_message_chunk', 'content': {'type': 'text', 'text': 'echo:' + text}})
        emit({'id': rid, 'result': {'stopReason': 'end_turn'}})
    else:
        emit({'id': rid, 'result': {}})
