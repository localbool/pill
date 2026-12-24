#!/usr/bin/env python3
"""A fake ACP agent for deferred steer confirmation (bugs #9139). How it
answers each prompt of a process that loaded no session is given in order by
$FAKE_CONFIRM_PLAN (comma-separated); any later prompt, and every prompt of
a process that loaded one, answers "reply:<text>" and ends its turn.
$FAKE_CONFIRM_PLANS instead gives each process its own plan, whether it
loaded a session or not: `|`-separated, in the order the processes start
(an empty or missing one answers every prompt).

  silent   nothing at all until cancelled, then settles `cancelled`
           ($FAKE_CONFIRM_SETTLE_MS later, after $FAKE_CONFIRM_ECHO if set)
  stream   streams "working " until cancelled, then settles as `silent`
  hang     nothing ever, and never settles (agy_acp_server's post-cancel wedge)
  empty    ends its turn at once with no output
  thought  a thought, then 0.3s later its reply
  ignore   streams "working " until cancelled, then nothing ever (it
           ignores the cancel and never settles: agy_acp_server 1.1.1)
  slow     nothing for $FAKE_CONFIRM_SLOW_MS (default 1000), then its reply
  request  asks a permission, then 0.4s after the answer ends its turn
           with no output
  quota    streams $FAKE_CONFIRM_BANNER as its reply and ends its turn
  slow     nothing for 1s, then its reply
  reply    "reply:<text>"

Every prompt, cancel and load is appended to $FAKE_CONFIRM_LOG as a JSON
line with the process id.
"""
import json
import os
import sys
import threading
import time

LOG = os.environ.get("FAKE_CONFIRM_LOG")
PLAN = [step for step in os.environ.get("FAKE_CONFIRM_PLAN", "").split(",") if step]
SETTLE_MS = int(os.environ.get("FAKE_CONFIRM_SETTLE_MS", "0"))
ECHO = os.environ.get("FAKE_CONFIRM_ECHO", "")
BANNER = os.environ.get("FAKE_CONFIRM_BANNER", "")
SLOW_MS = int(os.environ.get("FAKE_CONFIRM_SLOW_MS", "1000"))
lock = threading.Lock()
state = {"loaded": False, "prompts": 0, "cancelled": False}
answers = {}


def log(event, **fields):
    if not LOG:
        return
    with lock:
        with open(LOG, "a") as handle:
            handle.write(json.dumps({"pid": os.getpid(), "event": event, **fields}) + "\n")


def emit(frame):
    with lock:
        sys.stdout.write(json.dumps(frame) + "\n")
        sys.stdout.flush()


def chunk(session, text, kind="agent_message_chunk"):
    emit({"method": "session/update", "params": {"sessionId": session, "update": {
        "sessionUpdate": kind, "content": {"type": "text", "text": text}}}})


def settle(ident, reason):
    emit({"id": ident, "result": {"stopReason": reason}})


def read_log():
    if not LOG or not os.path.exists(LOG):
        return []
    with open(LOG) as handle:
        return [json.loads(line) for line in handle if line.strip()]


PLANS = os.environ.get("FAKE_CONFIRM_PLANS")


def start():
    """Which process of the test this is, in the order they initialized,
    and so which of $FAKE_CONFIRM_PLANS it follows."""
    global PLAN
    index = sum(1 for entry in read_log() if entry.get("event") == "start")
    log("start", index=index)
    if PLANS is not None:
        plans = PLANS.split("|")
        PLAN = [step for step in (plans[index] if index < len(plans) else "").split(",") if step]


def until_cancelled(session, ident, stream):
    for _ in range(400):
        if state["cancelled"]:
            time.sleep(SETTLE_MS / 1000)
            if ECHO:
                chunk(session, ECHO)
            settle(ident, "cancelled")
            return
        if stream:
            chunk(session, "working ")
        time.sleep(0.05)
    settle(ident, "end_turn")


def run(session, ident, how, text, n):
    if how == "silent":
        until_cancelled(session, ident, False)
    elif how == "stream":
        until_cancelled(session, ident, True)
    elif how == "hang":
        return
    elif how == "ignore":
        while not state["cancelled"]:
            chunk(session, "working ")
            time.sleep(0.05)
        return
    elif how == "slow":
        time.sleep(SLOW_MS / 1000)
        chunk(session, "reply:" + text)
        settle(ident, "end_turn")
    elif how == "empty":
        settle(ident, "end_turn")
    elif how == "thought":
        chunk(session, "thinking", "agent_thought_chunk")
        time.sleep(0.3)
        chunk(session, "reply:" + text)
        settle(ident, "end_turn")
    elif how == "request":
        ask = 900 + n
        answered = threading.Event()
        answers[ask] = answered
        emit({"id": ask, "method": "session/request_permission", "params": {
            "sessionId": session, "toolCall": {"toolCallId": "perm-%d" % n},
            "options": [{"optionId": "once", "name": "Allow once", "kind": "allow_once"},
                        {"optionId": "no", "name": "Reject", "kind": "reject_once"}]}})
        answered.wait(10)
        log("answered", id=ask)
        time.sleep(0.4)
        settle(ident, "end_turn")
    elif how == "quota":
        chunk(session, BANNER)
        settle(ident, "end_turn")
    elif how == "slow":
        time.sleep(1.0)
        chunk(session, "reply:" + text)
        settle(ident, "end_turn")
    else:
        chunk(session, "reply:" + text)
        settle(ident, "end_turn")


for line in sys.stdin:
    frame = json.loads(line)
    method = frame.get("method")
    ident = frame.get("id")
    params = frame.get("params") or {}
    if method is None:
        if ident in answers:
            answers[ident].set()
        continue
    if method == "initialize":
        start()
        emit({"id": ident, "result": {"protocolVersion": 1, "agentCapabilities": {
            "loadSession": True, "sessionCapabilities": {"list": {}, "resume": {}}}}})
    elif method == "session/new":
        log("new")
        emit({"id": ident, "result": {"sessionId": "confirm-session"}})
    elif method in ("session/load", "session/resume"):
        state["loaded"] = True
        log("load", method=method, sessionId=params.get("sessionId"))
        emit({"id": ident, "result": {}})
    elif method == "session/cancel":
        log("cancel")
        state["cancelled"] = True
    elif method in ("session/set_config_option", "session/set_mode", "session/set_model"):
        emit({"id": ident, "result": {}})
    elif method == "session/prompt":
        session = params.get("sessionId")
        text = "".join(block.get("text", "") for block in params.get("prompt", []))
        state["prompts"] += 1
        n = state["prompts"]
        state["cancelled"] = False
        planned = PLANS is not None or not state["loaded"]
        how = PLAN[n - 1] if planned and n <= len(PLAN) else "reply"
        log("prompt", text=text, how=how)
        threading.Thread(target=run, args=(session, ident, how, text, n), daemon=True).start()
    elif ident is not None:
        emit({"id": ident, "error": {"code": -32601, "message": "Method not found"}})
