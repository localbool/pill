"""A stand-in for Telethon and telegram-mcp, for the tests of
`telegram-auth-driver.py` alone: no network, no file, no account.

`install(scenario)` puts it in `sys.modules`; run as a program
(`fake_telethon.py <driver>`), it reads its scenario from `FAKE_TELEGRAM` and
runs the driver on it, as a telegram-mcp install's own Python would.

A scenario:
    "qr":        what each QR shown comes to: "timeout", "scan", "password"
                 (scanned, a cloud password asked), "raced" and
                 "raced_password" (scanned as the token was made again),
                 "migrate" (likewise, on another data centre), "hold", or
                 "approve" (scanned once the file "approve" names is there)
    "ttl":       how many seconds a QR works (30)
    "password":  the cloud password; "hint": its hint
    "phone":     the number Telegram knows; "code": its code
    "expire":    how many right codes run out first
    "delivery":  the SentCodeType's name
    "hold_send": a file: while it is there, a code asked for is not sent yet
    "raise":     {"connect" | "qr" | "send" | "code" | "password": [error, seconds]}
    "bot", "nobody":  who `get_me` says
    "noise":     prints to stdout, as a library may
"""

import asyncio
import base64
import datetime
import json
import os
import sys
import types

# A whole session string's shape: "1" and url-safe base64.
SESSION = "1" + base64.urlsafe_b64encode(bytes(range(256)) + b"pill").decode("ascii")

ERRORS = [
    "ApiIdInvalidError", "ApiIdPublishedFloodError", "FloodPremiumWaitError", "FloodWaitError", "PasswordHashInvalidError", "PhoneCodeEmptyError",
    "PhoneCodeExpiredError", "PhoneCodeInvalidError", "PhoneNumberBannedError", "PhoneNumberInvalidError", "PhoneNumberUnoccupiedError",
    "SessionPasswordNeededError", "RPCError",
]


class RPCError(Exception):
    def __init__(self, seconds=0):
        # What Telethon's own text may hold is never said.
        super().__init__("SECRET-EXCEPTION-TEXT")
        self.seconds = seconds


errors = types.ModuleType("telethon.errors")
errors.RPCError = RPCError
for _name in ERRORS[:-1]:
    setattr(errors, _name, type(_name, (RPCError,), {}))


def named(name, **fields):
    return type(name, (), fields)()


class StringSession:
    def __init__(self, string=None):
        assert string is None, "a sign-in starts from no session"
        self.key = None

    def save(self):
        return SESSION if self.key else ""


class QR:
    def __init__(self, client):
        self.client, self.made, self._resp = client, 0, None

    async def make(self):
        told = self.client.scenario["qr"][min(self.made, len(self.client.scenario["qr"]) - 1)]
        self.made += 1
        self.client.tell("qr")
        self.client.fail("qr")
        self.told = told
        if told == "raced_password":
            self.client.scanned = True
            raise errors.SessionPasswordNeededError()
        if told == "raced":
            self.client.authorize(told=False)
            self._resp = named("LoginTokenSuccess")
        elif told == "migrate":
            self._resp = named("LoginTokenMigrateTo", dc_id=4, token=b"moved")
        else:
            token = bytes([self.made]) * 32
            now = datetime.datetime.now(datetime.timezone.utc)
            self._resp = named("LoginToken", token=token, expires=now + datetime.timedelta(seconds=self.client.scenario.get("ttl", 30)))

    recreate = make

    @property
    def url(self):
        return "tg://login?token=" + base64.urlsafe_b64encode(self._resp.token).decode("ascii").rstrip("=")

    @property
    def expires(self):
        return self._resp.expires

    async def wait(self, timeout=None):
        assert timeout and timeout > 0
        if self.told == "timeout":
            raise asyncio.TimeoutError()
        if self.told == "hold":
            await asyncio.sleep(3600)
        if self.told == "approve":
            left = timeout
            while not os.path.exists(self.client.scenario["approve"]):
                await asyncio.sleep(0.1)
                left -= 0.1
                if left <= 0:
                    raise asyncio.TimeoutError()
            if "password" in self.client.scenario:
                self.told = "password"
        if self.told == "password":
            self.client.scanned = True
            raise errors.SessionPasswordNeededError()
        assert self.told in ("scan", "approve"), self.told
        self.client.authorize()


class TelegramClient:
    scenario = {}
    made = []

    def __init__(self, session, api_id, api_hash, **kwargs):
        assert isinstance(session, StringSession), "the session is in memory alone"
        assert isinstance(api_id, int) and isinstance(api_hash, str)
        assert kwargs.get("flood_sleep_threshold") == 0, "no wait is slept through"
        self.session, self.calls, self._authorized, self.scanned, self.sent = session, [], False, False, 0
        TelegramClient.made.append(self)

    def tell(self, call):
        self.calls.append(call)
        log = os.environ.get("FAKE_TELEGRAM_LOG")
        if log:
            with open(log, "a", encoding="utf-8") as out:
                out.write(call + "\n")

    def fail(self, where):
        said = self.scenario.get("raise", {}).get(where)
        if said:
            name, seconds = said
            raise getattr(errors, name)(seconds) if hasattr(errors, name) else {"ConnectionError": ConnectionError, "KeyError": KeyError}[name]("SECRET-EXCEPTION-TEXT")

    def authorize(self, told=True):
        """Signed in at Telegram; `told`, and the client marked so, as
        Telethon marks it only where it reads the sign-in's answer itself."""
        self.session.key = b"key"
        self._authorized = self._authorized or told

    async def connect(self):
        self.tell("connect")
        if self.scenario.get("noise"):
            print("a library's own line")
        self.fail("connect")

    async def disconnect(self):
        self.tell("disconnect")

    async def log_out(self):
        self.tell("log_out")

    async def qr_login(self):
        qr = QR(self)
        await qr.make()
        return qr

    async def _switch_dc(self, dc):
        self.tell(f"dc {dc}")

    async def __call__(self, request):
        kind = type(request).__name__
        self.tell(kind)
        if kind == "ImportLoginTokenRequest":
            assert request.token == b"moved"
            self.authorize(told=False)
            return named("LoginTokenSuccess")
        assert kind == "GetPasswordRequest", kind
        return named("Password", hint=self.scenario.get("hint"))

    async def send_code_request(self, phone):
        self.tell("send")
        while os.path.exists(self.scenario.get("hold_send", "")):
            await asyncio.sleep(0.05)
        self.fail("send")
        if "".join(c for c in phone if c.isdigit()) != self.scenario["phone"]:
            raise errors.PhoneNumberInvalidError()
        self.sent += 1
        return named("SentCode", type=named(self.scenario.get("delivery", "SentCodeTypeApp")), phone_code_hash=f"hash-{self.sent}")

    async def sign_in(self, phone=None, code=None, *, password=None, phone_code_hash=None):
        if password is not None:
            assert self.scanned
            self.fail("password")
            if password != self.scenario["password"]:
                raise errors.PasswordHashInvalidError()
            return self.authorize()
        self.fail("code")
        assert phone_code_hash == f"hash-{self.sent}", "the newest code's own hash"
        if code != self.scenario["code"]:
            raise errors.PhoneCodeInvalidError()
        if self.sent <= self.scenario.get("expire", 0):
            raise errors.PhoneCodeExpiredError()
        if "password" in self.scenario:
            self.scanned = True
            raise errors.SessionPasswordNeededError()
        self.authorize()

    async def get_me(self):
        if not self.session.key or self.scenario.get("nobody"):
            return None
        return named("User", bot=bool(self.scenario.get("bot")))


def install(scenario):
    """Puts the stand-in where the driver imports from."""
    TelegramClient.scenario, TelegramClient.made = scenario, []
    request = lambda name: type(name, (), {"__init__": lambda self, token=None: setattr(self, "token", token)})
    functions = types.ModuleType("telethon.functions")
    functions.auth = types.SimpleNamespace(ImportLoginTokenRequest=request("ImportLoginTokenRequest"))
    functions.account = types.SimpleNamespace(GetPasswordRequest=request("GetPasswordRequest"))
    telethon = types.ModuleType("telethon")
    telethon.TelegramClient, telethon.errors, telethon.functions = TelegramClient, errors, functions
    sessions = types.ModuleType("telethon.sessions")
    sessions.StringSession = StringSession
    identity = types.ModuleType("telegram_mcp.client_identity")
    identity.client_identity_kwargs = dict
    sys.modules.update({
        "telethon": telethon, "telethon.errors": errors, "telethon.functions": functions, "telethon.sessions": sessions,
        "telegram_mcp": types.ModuleType("telegram_mcp"), "telegram_mcp.client_identity": identity,
    })


if __name__ == "__main__":
    import runpy

    install(json.loads(os.environ["FAKE_TELEGRAM"]))
    sys.argv = sys.argv[1:]
    runpy.run_path(sys.argv[0], run_name="__main__")
