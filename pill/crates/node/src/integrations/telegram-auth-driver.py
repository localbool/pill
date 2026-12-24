"""Pill's Telegram sign-in (`dev.pill.telegram`), run by pill-node.

The node (`telegram_auth.rs`) runs this file with the Python of its own
telegram-mcp install (`python -I -B -u <driver>`), so Telethon and the device
identity are the very ones the server uses. It connects straight to Telegram
and nowhere else.

In, on stdin, one JSON object a line:
    {"api_id": 1, "api_hash": "...", "mode": "qr" | "phone"}    first, once
    {"kind": "phone" | "code" | "password", "value": "..."}     answers a prompt
Its end (the node gone, the sign-in called off) ends the sign-in.

Out, on stdout, one JSON object a line, read by the node and never shown as
it is:
    {"event": "qr", "url": "tg://login?token=...", "expires_in": 29}
    {"event": "prompt", "kind": ..., "hint"?: ..., "delivery"?: ..., "error"?: ...}
    {"event": "session", "session_string": "1..."}              last, on success
    {"event": "expired"}                                        last
    {"event": "error", "message": "..."}                        last

Nothing is written to disk: the session is Telethon's `StringSession`, in
memory alone, and no `.env` is read or written. No exception's own text is
ever said: only the words below, or the exception's type.
"""

import asyncio
import datetime
import json
import os
import sys
import threading

# How many times a QR that ran out is made again before giving up.
QR_REFRESHES = 10
# How many wrong codes, and wrong phone numbers, are asked again.
TRIES = 3
# How many times a code that ran out is sent again.
RESENDS = 2
# How long the connection may take to close.
CLOSE_SECS = 5
# The longest line read from the node.
LINE_MOST = 8 * 1024

DELIVERY = {
    "SentCodeTypeApp": "Sent to your Telegram app, in the chat named Telegram.",
    "SentCodeTypeSms": "Sent by SMS.",
    "SentCodeTypeSmsWord": "Sent by SMS, as a word.",
    "SentCodeTypeSmsPhrase": "Sent by SMS, as a phrase.",
    "SentCodeTypeFirebaseSms": "Sent by SMS.",
    "SentCodeTypeCall": "Telegram is calling you with it.",
    "SentCodeTypeFlashCall": "Telegram is calling you: the code is in the caller's number.",
    "SentCodeTypeMissedCall": "Telegram is calling you: the code is the end of the caller's number.",
    "SentCodeTypeEmailCode": "Sent to your sign-in email.",
    "SentCodeTypeFragmentSms": "Sent to your number on Fragment.",
}


class Stop(Exception):
    """The sign-in ends here: why, in words of this file's own."""


class Expired(Exception):
    """No one scanned the QR in time."""


class Gone(Exception):
    """The node closed stdin."""


class Pipe:
    """The node's end: events out, answers in."""

    def __init__(self, loop, read_fd, write):
        self._loop = loop
        self._read_fd = read_fd
        self._write = write
        self._lines = asyncio.Queue()
        self.closed = asyncio.Event()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        # Read by its descriptor: a thread left waiting on `sys.stdin`
        # holds its lock as Python ends.
        held = b""
        while True:
            try:
                piece = os.read(self._read_fd, 4096)
            except OSError:
                piece = b""
            if not piece:
                break
            held += piece
            while b"\n" in held:
                line, held = held.split(b"\n", 1)
                self._hand(self._lines.put_nowait, line)
            if len(held) > LINE_MOST:
                break
        self._hand(self._lines.put_nowait, None)
        self._hand(self.closed.set)

    def _hand(self, call, *args):
        try:
            self._loop.call_soon_threadsafe(call, *args)
        except RuntimeError:
            pass  # The sign-in has ended already.

    def say(self, event, **fields):
        said = {"event": event, **{k: v for k, v in fields.items() if v is not None}}
        self._write(json.dumps(said, ensure_ascii=True, separators=(",", ":")) + "\n")

    async def line(self):
        line = await self._lines.get()
        if line is None:
            raise Gone()
        try:
            said = json.loads(line)
        except ValueError:
            said = None
        return said if isinstance(said, dict) else {}

    async def ask(self, kind, **words):
        self.say("prompt", kind=kind, **words)
        while True:
            said = await self.line()
            value = said.get("value")
            if said.get("kind") == kind and isinstance(value, str) and value.strip():
                return value


def wait_words(seconds):
    """How long Telegram asks to wait: "5 minutes"."""
    seconds = max(1, int(seconds or 1))
    for size, name in ((3600, "hour"), (60, "minute"), (1, "second")):
        if seconds >= size:
            count = -(-seconds // size)
            return f"{count} {name}{'' if count == 1 else 's'}"


def seconds_left(expires):
    """How long a QR still works, a second short of its end."""
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=datetime.timezone.utc)
    left = (expires - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
    return max(1.0, left - 1.0)


async def settled(client, functions, resp):
    """Whether an answer to a new QR token says it was scanned already.

    A scan that lands just as a QR is made again answers the new token's
    request with the sign-in itself. Telethon marks the client signed in
    only where it reads that answer itself: marked here, so a sign-in not
    kept after all is still signed out again (`sign_in`).
    """
    name = type(resp).__name__
    if name == "LoginTokenMigrateTo":
        await client._switch_dc(resp.dc_id)
        resp = await client(functions.auth.ImportLoginTokenRequest(resp.token))
        name = type(resp).__name__
    if name != "LoginTokenSuccess":
        return False
    client._authorized = True
    return True


async def by_qr(client, pipe, errors, functions):
    try:
        qr = await client.qr_login()
        for left in range(QR_REFRESHES, -1, -1):
            if await settled(client, functions, getattr(qr, "_resp", None)):
                return
            wait = seconds_left(qr.expires)
            pipe.say("qr", url=qr.url, expires_in=max(1, round(wait)))
            try:
                await qr.wait(timeout=wait)
                return
            except asyncio.TimeoutError:
                if not left:
                    raise Expired() from None
                await qr.recreate()
    except errors.SessionPasswordNeededError:
        await by_password(client, pipe, errors, functions)


async def send_code(client, phone):
    sent = await client.send_code_request(phone)
    kind = type(getattr(sent, "type", None)).__name__
    if kind == "SentCodeTypeSetUpEmailRequired":
        raise Stop("Telegram needs a sign-in email for this account first. Add one in the Telegram app, or use the QR code.")
    return sent, DELIVERY.get(kind, "Sent by Telegram.")


async def by_phone(client, pipe, errors, functions):
    said = None
    for left in range(TRIES - 1, -1, -1):
        phone = (await pipe.ask("phone", error=said)).strip()
        try:
            sent, delivery = await send_code(client, phone)
            break
        except (errors.PhoneNumberInvalidError, TypeError, ValueError):
            if not left:
                raise Stop("Telegram does not know that phone number. Check it, then try again.") from None
            said = "Telegram does not know that number. Enter it with its country code."

    said, wrong, resent = None, 0, 0
    while True:
        code = (await pipe.ask("code", delivery=delivery, error=said)).strip()
        try:
            await client.sign_in(phone=phone, code=code, phone_code_hash=sent.phone_code_hash)
            return
        except errors.SessionPasswordNeededError:
            return await by_password(client, pipe, errors, functions)
        except (errors.PhoneCodeInvalidError, errors.PhoneCodeEmptyError):
            wrong += 1
            if wrong >= TRIES:
                raise Stop("Too many wrong codes. Try again for a new one.") from None
            said = "That code is not right. Enter the newest one."
        except errors.PhoneCodeExpiredError:
            resent += 1
            if resent > RESENDS:
                raise Stop("The code ran out. Try again for a new one.") from None
            sent, delivery = await send_code(client, phone)
            said = "That code ran out. Telegram sent a new one."


async def by_password(client, pipe, errors, functions):
    said = None
    while True:
        hint = getattr(await client(functions.account.GetPasswordRequest()), "hint", None)
        # As it was typed: a password's own spaces are kept.
        password = await pipe.ask("password", hint=hint or None, error=said)
        try:
            await client.sign_in(password=password)
            return
        except errors.PasswordHashInvalidError:
            said = "That password is not right. Try again."


def why(error, errors):
    """What a failure says: never the exception's own text.

    Plain words alone: the sheet hides a sentence that reads as code, an
    address such as `my.telegram.org` among them.
    """
    name = type(error).__name__
    if isinstance(error, (errors.FloodWaitError, errors.FloodPremiumWaitError)):
        return f"Telegram asks you to wait {wait_words(getattr(error, 'seconds', 0))} before trying again."
    known = {
        "ApiIdInvalidError": "Telegram did not accept Pill's sign-in from this machine. Update Pill on it, then try again.",
        "ApiIdPublishedFloodError": "Telegram is not taking sign-ins from Pill right now. Try again later, or connect with a session string.",
        "PhoneNumberBannedError": "Telegram has banned that phone number.",
        "PhoneNumberFloodError": "Too many codes were asked for with that number. Try again later, or use the QR code.",
        "PhonePasswordFloodError": "Too many sign-ins were tried. Try again later.",
        "PhonePasswordProtectedError": "That number is protected by a password in Telegram. Use the QR code.",
        "PhoneNumberUnoccupiedError": "No Telegram account uses that phone number.",
        "SendCodeUnavailableError": "Telegram has no more ways to send you a code now. Try again later, or use the QR code.",
        "UpdateAppToLoginError": "Telegram does not let this app sign in with a code now. Use the QR code.",
    }
    if name in known:
        return known[name]
    if isinstance(error, (ConnectionError, OSError, asyncio.TimeoutError)):
        return "Telegram could not be reached from this machine."
    return f"Telegram did not finish the sign-in ({name})."


async def sign_in(pipe, client, mode, errors, functions):
    """Signs in and gives back the session, its connection closed."""
    kept = False
    try:
        await client.connect()
        await (by_phone if mode == "phone" else by_qr)(client, pipe, errors, functions)
        # A round trip: a sign-in still waiting for a password is none.
        me = await client.get_me()
        if me is None:
            raise Stop("Telegram did not finish the sign-in.")
        if getattr(me, "bot", False):
            raise Stop("That signs in as a bot. Use your own account.")
        session = client.session.save()
        if not session:
            raise Stop("Telegram did not finish the sign-in.")
        kept = True
        return session
    finally:
        try:
            # Signed in, and not to be kept: never left in Settings, Devices.
            if not kept and getattr(client, "_authorized", False):
                await asyncio.wait_for(client.log_out(), CLOSE_SECS)
            # Closed before the server opens the same session.
            await asyncio.wait_for(client.disconnect(), CLOSE_SECS)
        except Exception:
            pass


async def run(read_fd, write):
    pipe = Pipe(asyncio.get_running_loop(), read_fd, write)
    try:
        asked = await pipe.line()
        try:
            from telethon import TelegramClient, errors, functions
            from telethon.sessions import StringSession
            from telegram_mcp.client_identity import client_identity_kwargs
        except ImportError:
            raise Stop("This machine's Telegram install is not whole. Add it again.") from None
        api_id, api_hash, mode = asked.get("api_id"), asked.get("api_hash"), asked.get("mode")
        if not isinstance(api_id, int) or not isinstance(api_hash, str) or mode not in ("qr", "phone"):
            raise Stop("The sign-in was not asked for whole.")
        # Every wait Telegram asks for is said, never slept through unseen.
        client = TelegramClient(StringSession(), api_id, api_hash, **{**client_identity_kwargs(), "flood_sleep_threshold": 0})
        work = asyncio.ensure_future(sign_in(pipe, client, mode, errors, functions))
        closed = asyncio.ensure_future(pipe.closed.wait())
        await asyncio.wait({work, closed}, return_when=asyncio.FIRST_COMPLETED)
        if not work.done():
            work.cancel()
            await asyncio.wait({work}, timeout=2 * CLOSE_SECS)
            return 1
        closed.cancel()
        try:
            session = work.result()
        except (Stop, Expired, Gone):
            raise
        except Exception as error:
            raise Stop(why(error, errors)) from None
        pipe.say("session", session_string=session)
        return 0
    except Gone:
        return 1
    except Expired:
        pipe.say("expired")
        return 1
    except Stop as stop:
        pipe.say("error", message=str(stop))
        return 1


def main():
    # The events' own line: anything a library prints goes to stderr.
    out = os.fdopen(os.dup(1), "w", encoding="ascii", newline="\n")
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    def write(line):
        out.write(line)
        out.flush()

    code = asyncio.run(run(0, write))
    out.close()
    sys.stderr.flush()
    # Never held up by the thread that reads stdin.
    os._exit(code)


if __name__ == "__main__":
    main()
