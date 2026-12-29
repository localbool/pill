#!/usr/bin/env python3
"""Puts Pill's Authenticode signature, with an RFC 3161 timestamp, on one
Windows file (a program, a library, an .msi or a .ps1), and checks it.

    python3 -I pill/scripts/sign-windows-file.py [--backend <name>] [--timestamp-url <url>] <file>
    python3 -I pill/scripts/sign-windows-file.py [--backend <name>] --verify <file>...

sign-windows-release.py signs a release with it. sign-windows-file.ps1 is the
same for what can only run a command: Tauri's bundle.windows.signCommand, and
through it NSIS's !uninstfinalize.

The file is signed as a copy in a folder of its own beside it, checked there,
and only then put in its place: one that could not be signed is left as it was,
and the exit is not 0. NSIS hands its uninstaller over as a .tmp, which signtool
does not know for a program: the copy is named .exe.

PILL_WIN_SIGN_BACKEND, or --backend, says who signs. There is no default:

  azure-keyvault    AzureSignTool, with a certificate in Azure Key Vault
    PILL_WIN_SIGN_KEYVAULT_URL           https://<vault>.vault.azure.net
    PILL_WIN_SIGN_KEYVAULT_CERTIFICATE   the certificate's name there
    PILL_WIN_SIGN_KEYVAULT_AUTH          managed-identity (the default): -kvm, Azure's
                                         own chain (OIDC, a managed identity, az login, or
                                         AZURE_* in the environment), so that no secret is
                                         on a command line; access-token: -kva, from
                                         PILL_WIN_SIGN_KEYVAULT_ACCESS_TOKEN; client-secret:
                                         -kvt, -kvi and -kvs, from AZURE_TENANT_ID,
                                         AZURE_CLIENT_ID and AZURE_CLIENT_SECRET
  esigner           SSL.com's CodeSignTool, which takes its secrets as arguments alone
    PILL_WIN_SIGN_ESIGNER_USERNAME, _PASSWORD, _TOTP_SECRET, and _CREDENTIAL_ID
                                         (needed where the account has several)
  artifact-signing  signtool, with Azure Artifact Signing's library
    PILL_WIN_SIGN_ARTIFACT_DLIB          Azure.CodeSigning.Dlib.dll
    PILL_WIN_SIGN_ARTIFACT_METADATA      its metadata.json
  command           stand-ins, for the tests: refused without PILL_WIN_SIGN_ALLOW_TEST_BACKEND=1
    PILL_WIN_SIGN_COMMAND                run as <program> <file> <timestamp-url>; signs in place
    PILL_WIN_VERIFY_COMMAND              run as <program> <file>; answers as VERDICT below

  PILL_WIN_SIGN_TIMESTAMP_URL   the timestamp server (http or https); each backend has its own
                                default. CodeSignTool reads its own from its configuration
                                (TSA_URL), which must be the same one.
  PILL_WIN_SIGN_ATTEMPTS        tries when the timestamp server cannot be reached (3), each
  PILL_WIN_SIGN_RETRY_DELAY     this many seconds (5), doubled every time, after the last
  PILL_WIN_SIGN_PUBLISHER       the certificate's name, when given: no other's passes
  PILL_WIN_SIGN_DONE            a file of SHA-256s, one a line: a file that has one of them is
                                checked and left as it is. Tauri has Pill.exe signed again for
                                each installer, and signing twice would change what was listed.

  PILL_WIN_SIGNTOOL, PILL_WIN_AZURESIGNTOOL, PILL_WIN_CODESIGNTOOL, PILL_WIN_POWERSHELL
                                the programs, where they are not on PATH

Every signature is checked by Windows itself (Get-AuthenticodeSignature: Valid,
with a timestamp), and a program's, a library's or an .msi's by signtool too
(verify /pa /all /tw). A backend's word for it is never taken.

Secrets: what a tool prints is passed on with every secret in it taken out, and
a tool that printed one has failed. None is put on a command line but where the
tool has no other way, and command lines are never printed.
"""

import base64
import contextlib
import glob
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import quote, urlsplit

NAME = "sign-windows-file.py"
TIMESTAMP = {
    "azure-keyvault": "http://timestamp.digicert.com",
    "esigner": "http://ts.ssl.com",
    "artifact-signing": "http://timestamp.acs.microsoft.com",
    "command": "http://timestamp.digicert.com",
}
PE = (".exe", ".dll")
SIGNABLE = (*PE, ".msi", ".ps1")
# How long one run of a tool may take: none may wait for an answer nobody gives.
LIMIT = 600

# What signtool, AzureSignTool and CodeSignTool say when the timestamp server
# did not answer. Anything else is not tried again.
TRANSIENT = re.compile(
    r"timestamp server either could not be reached|timestamp server.{0,80}(timed out|unavailable|invalid response)"
    r"|(tsa|timestamp).{0,120}(connection (reset|refused)|timed? ?out|unreachable|temporarily|50[0234])"
    # WinHTTP's own (no answer, no such host, no connection), and TRUST_E_TIME_STAMP.
    r"|80072e(e[27d]|f[de])|80096005",
    re.I | re.S,
)

SECRET_NAME = re.compile(r"SECRET|PASSWORD|PASSWD|PASSPHRASE|TOKEN|TOTP|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY", re.I)
# Names that say where a secret is, or whose, and not what it is.
NOT_SECRET = re.compile(r"_(FILE|PATH|DIR|URL|URI|ID|NAME|ENDPOINT|TYPE)$", re.I)
# Shorter than this, a value (1, true) is in any text.
SHORTEST = 6
# What Azure's own chain signs in with: left to a tool that uses it.
AZURE_CHAIN = re.compile(r"^(AZURE_|ACTIONS_ID_TOKEN_|IDENTITY_|MSI_|IMDS_)", re.I)
# The secrets each backend signs with, for a program that runs this one: no other's.
OWN = {
    "azure-keyvault": re.compile(rf"^PILL_WIN_SIGN_KEYVAULT_|{AZURE_CHAIN.pattern}", re.I),
    "esigner": re.compile(r"^PILL_WIN_SIGN_ESIGNER_", re.I),
    "artifact-signing": AZURE_CHAIN,
    "command": None,
}

# What a check answers, on a line of its own. The signer's name is base64 of its
# UTF-8: a console's code page would lose the letters of it that are not ASCII.
VERDICT = re.compile(r"^pill-signature status=(\w+) timestamped=(True|False) signer=([A-Za-z0-9+/=]*)\s*$", re.M)
# The file is named in the environment, so no name is ever read as PowerShell.
LOOK = (
    "$ErrorActionPreference = 'Stop'; "
    "$s = Get-AuthenticodeSignature -LiteralPath $env:PILL_WIN_VERIFY_PATH; "
    "$n = ''; if ($s.SignerCertificate) { $n = $s.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false) }; "
    "$b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$n)); "
    "[Console]::Out.WriteLine('pill-signature status=' + $s.Status + ' timestamped=' + ($null -ne $s.TimeStamperCertificate) + ' signer=' + $b)"
)


class Refused(Exception):
    """Why nothing was signed, or a signature was not taken."""


class Leaked(Refused):
    """A secret was in what a tool printed, or would have been where it may not."""


def say(text):
    print(text, file=sys.stderr, flush=True)


# --- Secrets. ---


def secrets(env=None):
    """The values no log may hold: of every variable whose name says it is one."""
    env = os.environ if env is None else env
    return {v for k, v in env.items() if SECRET_NAME.search(k) and not NOT_SECRET.search(k) and len(v.strip()) >= SHORTEST}


def forms(value):
    """A secret as it is, and as an address or JSON would hold it; and each line of
    one that has several (a PEM key), for what a tool prints is read by the line."""
    value = value.strip()
    lines = {line.strip() for line in value.splitlines()} if len(value.splitlines()) > 1 else set()
    return {value, quote(value, safe=""), json.dumps(value)[1:-1]} | {line for line in lines if len(line) >= SHORTEST}


def redact(text, hidden):
    """`text` with no secret in it, and whether there was one."""
    found = False
    for form in sorted({f for value in hidden for f in forms(value)}, key=len, reverse=True):
        if form in text:
            text, found = text.replace(form, "[redacted]"), True
    return text, found


def without_secrets(env=None, keep=None):
    """The environment for a program that needs no secret, or only those `keep` matches."""
    env = os.environ if env is None else env
    return {k: v for k, v in env.items() if not SECRET_NAME.search(k) or NOT_SECRET.search(k) or (keep and keep.search(k))}


# --- Running a tool. ---


def run(argv, env=None, cwd=None, limit=LIMIT, may_hold=(), quiet=False):
    """Runs a tool to its end: (exit code, what it printed). It is passed on as it
    comes, unless `quiet`, no secret in it. `may_hold` are the arguments a secret
    may be in, for a tool with no other way to be given one."""
    hidden = secrets()
    tool = os.path.basename(argv[0])
    for arg in argv:
        if arg not in may_hold and redact(arg, hidden)[1]:
            raise Leaked(f"a secret would be on {tool}'s command line, where it has no place")
    try:
        child = subprocess.Popen(
            argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
        )
    except OSError as err:
        raise Refused(f"{tool} did not start: {err.strerror}") from None
    late = threading.Event()

    def end():
        # With all it started: one left would hold what is read here open.
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(child.pid)], stdin=subprocess.DEVNULL, capture_output=True, check=False)
        else:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)

    def stop():
        late.set()
        end()

    clock = threading.Timer(limit, stop)
    clock.start()
    said, leaked = [], False
    try:
        for line in child.stdout:
            line, found = redact(line.decode("utf-8", "replace"), hidden)
            leaked = leaked or found
            said.append(line)
            if not quiet:
                say("  " + line.rstrip("\r\n"))
        code = child.wait()
    except BaseException:
        end()
        child.wait()
        raise
    finally:
        clock.cancel()
        child.stdout.close()
    said = "".join(said)
    # A secret over more than one line, or cut in two by one.
    whole, found = redact(said, hidden)
    if leaked or found:
        raise Leaked(f"{tool} printed a secret (taken out above): it is not used, and the secret is best replaced")
    if late.is_set():
        raise Refused(f"{tool} did not end in {limit} seconds")
    return code, whole


def tool(variable, *names, places=()):
    """A program: the one the variable names, else on PATH, else the newest at `places`."""
    given = os.environ.get(variable)
    if given:
        if not os.path.isfile(given):
            raise Refused(f"{variable} names no file")
        return given
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    for place in places:
        found = sorted(glob.glob(os.path.expandvars(place)), key=lambda p: [int(n) for n in re.findall(r"\d+", p)])
        if found:
            return found[-1]
    raise Refused(f"no {names[0]}: put it on PATH, or name it in {variable}")


def signtool():
    return tool("PILL_WIN_SIGNTOOL", "signtool", places=(r"${ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe",))


def needed(name):
    value = os.environ.get(name, "")
    if not value.strip():
        raise Refused(f"{name} is not set")
    if any(ord(c) < 32 for c in value):
        raise Refused(f"{name} holds a control character")
    return value


def number(name, default, least, most):
    value = os.environ.get(name, str(default))
    if not re.fullmatch(r"[0-9]{1,4}", value) or not least <= int(value) <= most:
        raise Refused(f"{name} is a number from {least} to {most}")
    return int(value)


# --- Who signs. ---


def chosen(given=None):
    """The backend's name: said outright, and one of those there are."""
    name = given if given is not None else os.environ.get("PILL_WIN_SIGN_BACKEND", "")
    if not name:
        raise Refused(f"no signing backend: PILL_WIN_SIGN_BACKEND, or --backend, is one of {', '.join(TIMESTAMP)}")
    if name not in TIMESTAMP:
        raise Refused(f"{name!r} is no signing backend: it is one of {', '.join(TIMESTAMP)}")
    if name == "command" and os.environ.get("PILL_WIN_SIGN_ALLOW_TEST_BACKEND") != "1":
        raise Refused("the command backend is for tests alone, which PILL_WIN_SIGN_ALLOW_TEST_BACKEND=1 says this is: it signs nothing Windows trusts")
    return name


def timestamp_url(backend, given=None):
    """The timestamp server: an http or https address, with nobody's name in it."""
    url = given if given is not None else os.environ.get("PILL_WIN_SIGN_TIMESTAMP_URL", TIMESTAMP[backend])
    if not url:
        raise Refused("the timestamp URL is empty: a signature with no timestamp ends with its certificate")
    try:
        parts = urlsplit(url)
        good = parts.scheme in ("http", "https") and parts.hostname and parts.username is None and parts.port != 0
    except ValueError:
        good = False
    if not good or not re.fullmatch(r"[A-Za-z0-9.:/_~?=&-]+", url):
        raise Refused("the timestamp URL is not an http or https address")
    return url


def azure_keyvault(file, url, _folder):
    vault = needed("PILL_WIN_SIGN_KEYVAULT_URL")
    if not re.fullmatch(r"https://[A-Za-z0-9.-]+/?", vault):
        raise Refused("PILL_WIN_SIGN_KEYVAULT_URL is not a vault's https address")
    argv = [tool("PILL_WIN_AZURESIGNTOOL", "AzureSignTool", "azuresigntool"), "sign", "-kvu", vault, "-kvc", needed("PILL_WIN_SIGN_KEYVAULT_CERTIFICATE")]
    how, held, keep = os.environ.get("PILL_WIN_SIGN_KEYVAULT_AUTH", "managed-identity"), [], None
    if how == "managed-identity":
        argv += ["-kvm"]
        keep = AZURE_CHAIN
    elif how == "access-token":
        held = [needed("PILL_WIN_SIGN_KEYVAULT_ACCESS_TOKEN")]
        argv += ["-kva", *held]
    elif how == "client-secret":
        held = [needed("AZURE_CLIENT_SECRET")]
        argv += ["-kvt", needed("AZURE_TENANT_ID"), "-kvi", needed("AZURE_CLIENT_ID"), "-kvs", *held]
    else:
        raise Refused("PILL_WIN_SIGN_KEYVAULT_AUTH is managed-identity, access-token or client-secret")
    argv += ["-tr", url, "-td", "sha256", "-fd", "sha256", "-v", file]
    return run(argv, env=without_secrets(keep=keep), may_hold=held)


def esigner(file, url, folder):
    program = tool("PILL_WIN_CODESIGNTOOL", "CodeSignTool", "CodeSignTool.sh")
    home = os.path.dirname(os.path.realpath(program))
    # It takes no timestamp server as an argument: its configuration names one.
    conf = os.path.join(home, "conf", "code_sign_tool.properties")
    own = None  # said nowhere; "" is said, and none
    if os.path.isfile(conf):
        with open(conf, encoding="utf-8", errors="replace") as f:
            for line in f:
                key, _, value = line.partition("=")
                if key.strip() == "TSA_URL":
                    own = value.strip().replace("\\:", ":")
    if own == "":
        raise Refused("CodeSignTool's configuration names an empty TSA_URL: it would sign with no timestamp")
    if (TIMESTAMP["esigner"] if own is None else own).rstrip("/") != url.rstrip("/"):
        raise Refused(f"CodeSignTool timestamps by its own configuration ({own or 'which names no TSA_URL'}), not by {url}: set TSA_URL in conf/code_sign_tool.properties to the same")
    signed = os.path.join(folder, "signed")
    os.mkdir(signed)
    held = [f"-password={needed('PILL_WIN_SIGN_ESIGNER_PASSWORD')}", f"-totp_secret={needed('PILL_WIN_SIGN_ESIGNER_TOTP_SECRET')}"]
    argv = [program, "sign", f"-username={needed('PILL_WIN_SIGN_ESIGNER_USERNAME')}", *held]
    if os.environ.get("PILL_WIN_SIGN_ESIGNER_CREDENTIAL_ID"):
        argv.append(f"-credential_id={needed('PILL_WIN_SIGN_ESIGNER_CREDENTIAL_ID')}")
    argv += [f"-input_file_path={file}", f"-output_dir_path={signed}"]
    # A .bat's arguments are read again by cmd.exe, which would run part of one.
    if program.lower().endswith((".bat", ".cmd")) and any(re.search(r'[%"&|<>^!\r\n]', arg) for arg in argv[1:]):
        raise Refused('CodeSignTool.bat cannot be given a value with any of % " & | < > ^ ! in it: name its .exe or a wrapper in PILL_WIN_CODESIGNTOOL')
    # Run in its own folder, it finds the configuration read here. Never by
    # CODE_SIGN_TOOL_PATH: its launchers do not quote that, and a space would cut it.
    env = without_secrets()
    env.pop("CODE_SIGN_TOOL_PATH", None)
    code, said = run(argv, env=env, cwd=home, may_hold=held)
    made = os.path.join(signed, os.path.basename(file))
    # It has said 0 of a file it did not sign: then there is none here.
    if code == 0 and os.path.isfile(made):
        os.replace(made, file)
    return code, said


def artifact_signing(file, url, _folder):
    dlib, metadata = needed("PILL_WIN_SIGN_ARTIFACT_DLIB"), needed("PILL_WIN_SIGN_ARTIFACT_METADATA")
    for name, at in (("PILL_WIN_SIGN_ARTIFACT_DLIB", dlib), ("PILL_WIN_SIGN_ARTIFACT_METADATA", metadata)):
        if not os.path.isfile(at):
            raise Refused(f"{name} names no file")
    try:
        with open(metadata, encoding="utf-8-sig") as f:
            said = json.load(f)
        whole = all(isinstance(said.get(k), str) and said[k] for k in ("Endpoint", "CodeSigningAccountName", "CertificateProfileName")) and said["Endpoint"].startswith("https://")
    except (OSError, ValueError, AttributeError):
        whole = False
    if not whole:
        raise Refused("PILL_WIN_SIGN_ARTIFACT_METADATA names no https Endpoint, CodeSigningAccountName and CertificateProfileName")
    argv = [signtool(), "sign", "/v", "/fd", "SHA256", "/tr", url, "/td", "SHA256", "/dlib", dlib, "/dmdf", metadata, file]
    return run(argv, env=without_secrets(keep=AZURE_CHAIN))


def command(file, url, _folder):
    return run([needed("PILL_WIN_SIGN_COMMAND"), file, url])


SIGN = {"azure-keyvault": azure_keyvault, "esigner": esigner, "artifact-signing": artifact_signing, "command": command}


# --- What is signed. ---


def verify(file, backend):
    """The signer's name, of a file whose signature is whole, trusted and timestamped."""
    file = os.path.abspath(file)
    name = os.path.basename(file)
    if os.path.islink(file) or not os.path.isfile(file):
        raise Refused(f"{name} is no plain file")
    env = without_secrets()
    if backend == "command":
        code, said = run([needed("PILL_WIN_VERIFY_COMMAND"), file], env=env, quiet=True)
    else:
        if name.lower().endswith((*PE, ".msi")):
            # 2 is a warning: /tw makes one of a missing timestamp.
            code, said = run([signtool(), "verify", "/pa", "/all", "/tw", file], env=env, quiet=True)
            if code != 0:
                say("  " + said.strip().replace("\n", "\n  "))
                raise Refused(f"{name}: signtool does not take its signature (exit {code})")
        env["PILL_WIN_VERIFY_PATH"] = file
        # PowerShell 7's own modules, which Windows PowerShell cannot load.
        for key in [k for k in env if k.upper() == "PSMODULEPATH"]:
            del env[key]
        code, said = run([tool("PILL_WIN_POWERSHELL", "powershell"), "-NoProfile", "-NonInteractive", "-Command", LOOK], env=env, quiet=True)
    answers = VERDICT.findall(said)
    if code != 0 or len(answers) != 1:
        say("  " + said.strip().replace("\n", "\n  "))
        raise Refused(f"{name}: its signature could not be read (exit {code})")
    status, timestamped, signer = answers[0]
    if status != "Valid":
        raise Refused(f"{name}: its signature is not valid ({status})")
    if timestamped != "True":
        raise Refused(f"{name}: its signature has no timestamp")
    try:
        signer = base64.b64decode(signer, validate=True).decode("utf-8")
    except ValueError:
        signer = ""
    if not signer:
        raise Refused(f"{name}: its signature names no signer")
    publisher = os.environ.get("PILL_WIN_SIGN_PUBLISHER")
    if publisher and signer != publisher:
        raise Refused(f"{name}: signed by {signer}, not {publisher}")
    return signer


def sha256(file):
    digest = hashlib.sha256()
    with open(file, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def put(new, old):
    """`new` in the place of `old`: a scanner may hold a file on Windows for a moment."""
    for left in range(9, -1, -1):
        try:
            return os.replace(new, old)
        except PermissionError:
            if not left:
                raise
            time.sleep(0.3)


def done():
    at = os.environ.get("PILL_WIN_SIGN_DONE")
    if not at:
        return set()
    with open(at, encoding="ascii") as f:
        return {line.strip() for line in f}


def sign(file, backend, url, was=None):
    """Signs `file` in place, whole or not at all: its signer's name, and the SHA-256
    of the very bytes whose signature was checked. `was` is the SHA-256 it must have
    until then, where one was written down."""
    file = os.path.abspath(file)
    name = os.path.basename(file)
    if os.path.islink(file) or not os.path.isfile(file):
        raise Refused(f"{name} is no plain file")
    with open(file, "rb") as f:
        program = f.read(2) == b"MZ"
    ending = os.path.splitext(name)[1].lower()
    if ending in PE and not program:
        raise Refused(f"{name} is no Windows program")
    if ending not in SIGNABLE:
        if not program:
            raise Refused(f"{name} is nothing that can be signed: it is no program, and not one of {' '.join(SIGNABLE)}")
        ending = ".exe"
    before = sha256(file)
    if was is not None and before != was:
        raise Refused(f"{name} has changed since its SHA-256 was taken")
    if before in done():
        signer = verify(file, backend)
        say(f"{NAME}: {name} is signed already, and left as it is")
        return signer, before
    attempts, delay = number("PILL_WIN_SIGN_ATTEMPTS", 3, 1, 10), number("PILL_WIN_SIGN_RETRY_DELAY", 5, 0, 300)
    for attempt in range(1, attempts + 1):
        # Beside the file, so putting it there is a rename; and from the file as
        # it came each time, so nothing is ever signed twice. A scanner may hold
        # what is in it for a moment: that fails nothing already signed.
        with tempfile.TemporaryDirectory(prefix=".pill-sign-", dir=os.path.dirname(file), ignore_cleanup_errors=True) as folder:
            copy = os.path.join(folder, (os.path.splitext(name)[0] or "file") + ending)
            shutil.copyfile(file, copy)
            code, said = SIGN[backend](copy, url, folder)
            # Not taken from the tool: one that signed nothing may say 0, and
            # what was signed by another before would then pass for ours. One that
            # failed may have left no copy to read.
            if code == 0 and (after := sha256(copy)) != before:
                signer = verify(copy, backend)
                if sha256(copy) != after or sha256(file) != before:
                    raise Refused(f"{name} was changed while it was signed")
                shutil.copymode(file, copy)
                put(copy, file)
                say(f"{NAME}: {name}: signed by {signer}, timestamped by {url}")
                return signer, after
        why = f"{backend} failed (exit {code})" if code else f"{backend} said it signed it, and did not"
        if not TRANSIENT.search(said):
            raise Refused(f"{name}: {why}")
        say(f"{NAME}: {name}: the timestamp server did not answer: try {attempt} of {attempts}")
        if attempt < attempts:
            time.sleep(delay * 2 ** (attempt - 1))
    raise Refused(f"{name}: not signed: the timestamp server did not answer in {attempts} tries")


USAGE = f"usage: {NAME} [--backend <{'|'.join(TIMESTAMP)}>] [--timestamp-url <url>] <file>\n       {NAME} [--backend <name>] --verify <file>..."


def main(args):
    backend = url = None
    check = False
    while args and args[0].startswith("--"):
        if args[0] == "--verify":
            check, args = True, args[1:]
        elif args[0] in ("--backend", "--timestamp-url") and len(args) > 1:
            if args[0] == "--backend":
                backend = args[1]
            else:
                url = args[1]
            args = args[2:]
        else:
            sys.exit(USAGE)
    if not args or (len(args) != 1 and not check) or (check and url is not None):
        sys.exit(USAGE)
    try:
        backend = chosen(backend)
        if check:
            for file in args:
                say(f"{NAME}: {os.path.basename(file)}: signed by {verify(file, backend)}, and timestamped")
        else:
            sign(args[0], backend, timestamp_url(backend, url))
    except (Refused, OSError) as err:
        # Never a traceback, which would show what a call was given.
        sys.exit(f"{NAME}: {redact(str(err), secrets())[0]}")


if __name__ == "__main__":
    main(sys.argv[1:])
