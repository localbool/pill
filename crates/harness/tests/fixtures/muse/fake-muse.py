#!/usr/bin/env python3
"""A stand-in `muse serve`: replays an MSP scenario.

A scenario is NDJSON, one step per line:
  {"expect": "<method>" | "@reply", "bind": {"$NAME": ["params", "sessionId"]}}
      wait for the client to send that frame (frames arriving out of order are
      kept for later expects); bind values from it. With
      "reject_mcp_conflict": true, as Muse Code 1.5.0 does on session/start and
      session/resume: when a session MCP server (params.config.mcpServers)
      (or one the host adds on the way, MUSE_FAKE_ADDED) is named, in any case, as
      a host one ($XDG_CONFIG_HOME/muse/settings.json mcpServers, or
      ~/.config's) or one of "host_plugin_servers" on the step,
      the request is refused and the rest of the scenario is skipped.
  {"emit": <frame>}   write a frame; "$NAME" strings are replaced by bound values.
  {"stderr": "..."} / {"sleep": ms} / {"exit": code}
  {"close_stdout": true}   close stdout while staying alive (a wedged host)
  {"spawn_holder": secs}   start a `sleep secs` child that inherits stdout and
      stderr (a grandchild holding the pipes open); its pid goes to holder.ndjson
After the last step it reads until the client closes stdin.

It answers `initialize` as MUSE_FAKE_VERSION ("1.5.4" when unset), whatever
build a scenario was recorded from, and as Muse Code 1.5.1+ does it says which
session MCP servers it admitted when session/start or session/resume asks
(config.admitSessionMcpServers); MUSE_FAKE_ADMISSION=silent leaves that out, as
a build that does not know the member would, =extra names one more, and
=unserved refuses the request, as =session_mcp_<reason> does for the folder it
is opened in. With "-reopen" after it, only session/resume's.
In a VM, where the host adds servers on the way, MUSE_FAKE_ADDED (a JSON array)
names those admitted beside the ones asked.

`session/read` is answered at any time, as no scenario expects it: the session
is stored for the working folder, or for MUSE_FAKE_STORED_ROOT (empty: Muse
does not say; "refused", "gone": those errors).

Environment: MUSE_FAKE_SCENARIO (session runs) and MUSE_FAKE_LOG (a directory
receiving launch.ndjson and inbound.ndjson). A read-only discovery host answers
model/list from models.json beside this script.
"""
import json
import os
import subprocess
import sys
import time

args = sys.argv[1:]
if args[:1] == ["--version"]:
    print("1.4.3-R5018.1")
    sys.exit(0)

log = os.environ.get("MUSE_FAKE_LOG")


def record(name, value):
    if log:
        with open(os.path.join(log, name), "a") as f:
            f.write(json.dumps(value) + "\n")


record("launch.ndjson", {
    "pid": os.getpid(),
    "args": args,
    "env": {k: os.environ.get(k) for k in ("META_API_KEY", "MUSE_NO_AUTO_UPDATE", "MUSE_EXPERIMENTAL_SESSION_MCP_ADMISSION",
                                           "ZERON_MUSE_GUEST_MCP_SERVERS")},
})


admission = os.environ.get("MUSE_FAKE_ADMISSION", "")
# The session MCP servers each open request asked to admit, by request id.
admitted = {}


def write(frame):
    result = frame.get("result")
    if isinstance(result, dict) and "schema" in result:
        result.setdefault("serverInfo", {"name": "muse"})["version"] = os.environ.get("MUSE_FAKE_VERSION", "1.5.4")
    if isinstance(result, dict) and frame.get("id") in admitted:
        result["admittedSessionMcpServers"] = admitted[frame["id"]]
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()


def stored_for(frame):
    root = os.environ.get("MUSE_FAKE_STORED_ROOT", os.path.realpath(os.getcwd()))
    if root in ("refused", "gone"):
        kind = {"refused": "internal", "gone": "sessionNotFound"}[root]
        write({"jsonrpc": "2.0", "id": frame["id"], "error": {
            "code": {"refused": -32603, "gone": -32020}[root], "message": root, "data": {"kind": kind}}})
        return
    session = {"sessionId": frame["params"]["sessionId"], **({"workspaceRoot": root} if root else {})}
    write({"jsonrpc": "2.0", "id": frame["id"], "result": {"session": session}})


def read_frame():
    while True:
        frame = read_any()
        if frame is None or frame.get("method") != "session/read":
            return frame
        stored_for(frame)


def read_any():
    line = sys.stdin.readline()
    if not line:
        return None
    frame = json.loads(line)
    record("inbound.ndjson", frame)
    params = frame.get("params") or {}
    if frame.get("method") in ("session/start", "session/resume"):
        config = params.get("config") or {}
        if config.get("admitSessionMcpServers") is True:
            how = admission.removesuffix("-reopen")
            if admission.endswith("-reopen") and frame["method"] == "session/start":
                how = ""
            if how.startswith("session_mcp_"):
                write({"jsonrpc": "2.0", "id": frame["id"], "error": {
                    "code": -32602, "message": "%s.admitSessionMcpServers: %s" % (frame["method"], how),
                    "data": {"kind": "invalidParams", "reason": how}}})
            elif how == "unserved":
                write({"jsonrpc": "2.0", "id": frame["id"], "error": {
                    "code": -32602,
                    "message": "%s.admitSessionMcpServers is not served by this host" % frame["method"],
                    "data": {"kind": "invalidParams", "reason": "session_mcp_admission_unserved"}}})
            elif how != "silent":
                added = json.loads(os.environ.get("MUSE_FAKE_ADDED", "[]")) + (["folders"] if how == "extra" else [])
                admitted[frame["id"]] = sorted(config.get("mcpServers") or {}) + added
    # The real host refuses a sticky workspace-root change on a steer (it may
    # launch no turn to bind it to): fail loudly, as a real run would.
    if frame.get("method") == "turn/start" and params.get("ifBusy") == "steer" \
            and "workspaceRoots" in params:
        sys.stderr.write("Invalid params: workspaceRoots cannot ride ifBusy \"steer\"\n")
        sys.exit(97)
    return frame


if "--disable-write" in args and not os.environ.get("MUSE_FAKE_SCENARIO"):
    # A read-only discovery host (a title run brings its own scenario).
    beside = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models.json")
    models = json.load(open(beside)) if os.path.exists(beside) else {"providerId": "meta", "models": []}
    while True:
        frame = read_frame()
        if frame is None:
            sys.exit(0)
        if frame.get("method") == "initialize":
            write({"jsonrpc": "2.0", "id": frame["id"], "result": {
                "schema": {"version": 1, "fingerprint": "sha256:fake"},
                "grantedCapabilities": []}})
        elif frame.get("method") == "model/list":
            write({"jsonrpc": "2.0", "id": frame["id"], "result": models})

steps = [json.loads(line) for line in open(os.environ["MUSE_FAKE_SCENARIO"]) if line.strip()]
values = {}
buffered = []


def matches(frame, method):
    if method == "@reply":
        return "method" not in frame
    return frame.get("method") == method


def take(method):
    for index, frame in enumerate(buffered):
        if matches(frame, method):
            return buffered.pop(index)
    while True:
        frame = read_frame()
        if frame is None:
            sys.exit(0)
        if matches(frame, method):
            return frame
        buffered.append(frame)


def host_mcp_names(step):
    """The host's own MCP server names, lowercased: its settings' and the
    step's plugin servers."""
    config = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    names = {name.lower() for name in step.get("host_plugin_servers", [])}
    try:
        with open(os.path.join(config, "muse", "settings.json")) as f:
            servers = json.load(f).get("mcpServers") or {}
        names.update(name.lower() for name in servers)
    except (OSError, ValueError):
        pass
    return names


def mcp_conflict(frame, step):
    session = list(((frame.get("params") or {}).get("config") or {}).get("mcpServers") or {})
    session += json.loads(os.environ.get("MUSE_FAKE_ADDED", "[]"))
    clashes = sorted(name for name in session if name.lower() in host_mcp_names(step))
    record("mcp_check.ndjson", {"method": frame.get("method"), "session": sorted(session), "clashes": clashes})
    return clashes


def substitute(value):
    if isinstance(value, dict):
        return {k: substitute(v) for k, v in value.items()}
    if isinstance(value, list):
        return [substitute(v) for v in value]
    if isinstance(value, str):
        if value in values:
            return values[value]
        for name in sorted(values, key=len, reverse=True):
            if isinstance(values[name], str):
                value = value.replace(name, values[name])
    return value


for step in steps:
    if "expect" in step:
        frame = take(step["expect"])
        if step.get("reject_mcp_conflict") and mcp_conflict(frame, step):
            write({"jsonrpc": "2.0", "id": frame["id"], "error": {
                "code": -32602,
                "message": "command %s rejected: session MCP server name conflicts with a host or plugin server"
                % ((frame.get("params") or {}).get("sessionId") or frame["id"]),
                "data": {"kind": "invalidParams", "retryable": False}}})
            break
        for name, path in step.get("bind", {}).items():
            value = frame
            for key in path:
                value = value[key]
            values[name] = value
    elif "emit" in step:
        write(substitute(step["emit"]))
    elif "stderr" in step:
        sys.stderr.write(step["stderr"] + "\n")
        sys.stderr.flush()
    elif "sleep" in step:
        time.sleep(step["sleep"] / 1000)
    elif "exit" in step:
        sys.exit(step["exit"])
    elif "close_stdout" in step:
        sys.stdout.flush()
        os.close(1)
    elif "spawn_holder" in step:
        holder = subprocess.Popen(["sleep", str(step["spawn_holder"])])
        record("holder.ndjson", {"pid": holder.pid})

while read_frame() is not None:
    pass
