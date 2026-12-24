#!/usr/bin/env python3
"""A Pi RPC peer for the mid-turn watchdog tests (tests/pi_watchdog.rs).

The prompt's text picks the scenario:
  quick      a turn that completes at once
  silent     streams "working", then goes silent mid-turn for good
  keepalive  streams "working", then only frames that map to no event
  question   asks the person (a select dialog), completes once answered
Its pid goes to `pi.pid` in its working directory.
"""
import json
import os
import sys
import threading
import time

if '--version' in sys.argv:
    print('0.85.1')
    sys.exit(0)

with open('pi.pid', 'w') as f:
    f.write(str(os.getpid()))

SESSION = 'pi-watchdog-session'
lock = threading.Lock()
streaming = False


def emit(frame):
    with lock:
        sys.stdout.write(json.dumps(frame) + '\n')
        sys.stdout.flush()


def text(t):
    emit({'type': 'message_update',
          'assistantMessageEvent': {'type': 'text_delta', 'contentIndex': 0, 'delta': t}})


def end(t):
    global streaming
    emit({'type': 'message_end', 'message': {
        'role': 'assistant', 'content': [{'type': 'text', 'text': t}], 'stopReason': 'stop'}})
    emit({'type': 'agent_end'})
    streaming = False
    emit({'type': 'agent_settled'})


def keepalive():
    while True:
        time.sleep(0.3)
        # A streaming frame that maps to no event.
        emit({'type': 'message_update',
              'assistantMessageEvent': {'type': 'toolcall_delta', 'contentIndex': 0, 'delta': '{'}})


for line in sys.stdin:
    req = json.loads(line)
    kind = req['type']
    if kind == 'extension_ui_response':
        text('answered')
        end('answered')
        continue
    data = {}
    if kind == 'get_state':
        data = {'sessionId': SESSION, 'isStreaming': streaming, 'isCompacting': False,
                'pendingMessageCount': 0, 'model': {'id': 'mock'}}
    if kind == 'get_commands':
        data = {'commands': []}
    emit({'id': req.get('id'), 'type': 'response', 'command': kind, 'success': True, 'data': data})
    if kind != 'prompt':
        continue
    message = req['message']
    streaming = True
    emit({'type': 'agent_start'})
    emit({'type': 'message_start', 'message': {'role': 'user'}})
    if message == 'quick':
        text('done')
        end('done')
    elif message == 'silent':
        text('working')
    elif message == 'keepalive':
        text('working')
        threading.Thread(target=keepalive, daemon=True).start()
    elif message == 'question':
        emit({'type': 'extension_ui_request', 'id': 'q1', 'method': 'select',
              'title': 'Choose', 'options': ['first', 'second']})
