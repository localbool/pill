#!/usr/bin/env python3
"""An ACP agent that replays a contract fixture's captured handshake
(tests/harness_contracts.rs): `initialize` answers with the fixture's
`initialize_raw`, `session/new` and `session/load` with the session at
$REPLAY_SESSION (a JSON pointer into $REPLAY_FIXTURE, default
/session_new_raw; $REPLAY_CURRENT, a JSON object of config id to value,
replaces those options' currentValue), `session/set_config_option` and
`session/set_model`
update and echo its current values, and `session/prompt` answers "OK".
Every config and prompt call is appended to $REPLAY_LOG as a JSON line.
Runs in place (never copied: a just-written file exec'd races fork)."""
import copy, json, os, sys

fixture = json.load(open(os.environ["REPLAY_FIXTURE"]))

def pointer(doc, path):
    for part in [p for p in path.split("/") if p]:
        doc = doc[int(part)] if isinstance(doc, list) else doc[part]
    return doc

init = pointer(fixture, os.environ.get("REPLAY_INIT", "/initialize_raw"))
session = copy.deepcopy(pointer(fixture, os.environ.get("REPLAY_SESSION", "/session_new_raw")))
session["sessionId"] = "replay-session"
for option_id, value in json.loads(os.environ.get("REPLAY_CURRENT") or "{}").items():
    for option in session.get("configOptions", []):
        if option.get("id") == option_id:
            option["currentValue"] = value
log = open(os.environ["REPLAY_LOG"], "a")

def note(entry):
    log.write(json.dumps(entry) + "\n")
    log.flush()

def send(msg):
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()

for line in sys.stdin:
    try:
        msg = json.loads(line)
    except ValueError:
        continue
    method, mid, params = msg.get("method"), msg.get("id"), msg.get("params") or {}
    if mid is None or method is None:
        continue
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": init})
    elif method in ("session/new", "session/load", "session/resume"):
        send({"jsonrpc": "2.0", "id": mid, "result": session})
    elif method == "session/set_config_option":
        note({"method": method, "configId": params.get("configId"), "value": params.get("value")})
        option = next((o for o in session.get("configOptions", []) if o.get("id") == params.get("configId")), None)
        values = [c.get("value") for c in (option or {}).get("options", [])]
        if option is None or params.get("value") not in values:
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "no such option value"}})
            continue
        option["currentValue"] = params.get("value")
        send({"jsonrpc": "2.0", "id": mid, "result": {"configOptions": session["configOptions"]}})
    elif method == "session/set_model":
        note({"method": method, "modelId": params.get("modelId")})
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
    elif method == "session/prompt":
        note({"method": method})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "replay-session", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "OK"}}}})
        send({"jsonrpc": "2.0", "id": mid, "result": {"stopReason": "end_turn"}})
    elif method == "session/cancel":
        continue
    else:
        send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "not replayed: " + method}})
