#!/usr/bin/env python3
"""A bare Pi (`pi --mode rpc`) for the bare standby tests (pi_standby.rs).

Says where it is: its argv (FAKE_PI_ARGV, JSON), its pid (FAKE_PI_PIDFILE),
and, the moment any `prompt` line reaches it, a mark (FAKE_PI_PROMPT_MARK):
a model request it would have sent. `--system-prompt` is read as Pi reads it
(the file's contents where the value is an existing path), and its reply
says what it read. FAKE_PI_EXIT_AFTER_STATE=1: it ends on its own soon after
its bootstrap's `get_state` (a standby that died while it waited).
FAKE_PI_FAIL_BOOTSTRAP=1: it refuses `get_commands` (a bootstrap that fails).
"""
import json
import os
import sys
import threading
import time
import uuid

if '--version' in sys.argv:
    print('1.5.2')
    sys.exit(0)


def put(name, body):
    path = os.environ.get(name)
    if path:
        with open(path, 'w') as f:
            f.write(body)


put('FAKE_PI_ARGV', json.dumps(sys.argv))
put('FAKE_PI_PIDFILE', str(os.getpid()))

system = None
if '--system-prompt' in sys.argv:
    value = sys.argv[sys.argv.index('--system-prompt') + 1]
    system = open(value).read() if os.path.exists(value) else value

session = str(uuid.uuid4())


def emit(frame):
    print(json.dumps(frame), flush=True)


def leave():
    time.sleep(0.2)
    os._exit(3)


for line in sys.stdin:
    req = json.loads(line)
    kind = req['type']
    data = {}
    if kind == 'get_state':
        data = {'sessionId': session, 'isStreaming': False, 'isCompacting': False, 'model': {'id': 'mock'}}
    if kind == 'get_commands':
        data = {'commands': []}
    if kind == 'prompt':
        put('FAKE_PI_PROMPT_MARK', req['message'])
    ok = not (kind == 'get_commands' and os.environ.get('FAKE_PI_FAIL_BOOTSTRAP') == '1')
    emit({'id': req.get('id'), 'type': 'response', 'command': kind, 'success': ok, 'data': data, 'error': 'bootstrap refused'})
    if kind == 'get_state' and os.environ.get('FAKE_PI_EXIT_AFTER_STATE') == '1':
        threading.Thread(target=leave, daemon=True).start()
    if kind == 'prompt':
        text = 'system:%s|reply:%s' % (system, req['message'])
        emit({'type': 'agent_start'})
        emit({'type': 'message_start', 'message': {'role': 'user'}})
        emit({'type': 'message_end', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': text}], 'stopReason': 'stop'}})
        emit({'type': 'agent_end'})
        emit({'type': 'agent_settled'})
