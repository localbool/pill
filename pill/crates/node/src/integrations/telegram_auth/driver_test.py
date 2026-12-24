"""Tests for telegram-auth-driver.py, on a stand-in Telethon:
`python3 -I -B crates/node/src/integrations/telegram_auth/driver_test.py`.

The driver runs whole, as the node runs it: a process of its own, spoken to
over stdin and stdout, in an empty folder that must stay empty.
"""

import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest

HERE = pathlib.Path(__file__).resolve().parent
DRIVER = HERE.parent / "telegram-auth-driver.py"
FAKE = HERE / "fake_telethon.py"
HASH = "0123456789abcdef0123456789abcdef"


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


driver = load(DRIVER, "telegram_auth_driver")
fake = load(FAKE, "fake_telethon")


class Run:
    """The driver running on a scenario."""

    def __init__(self, scenario, mode="qr", first=None, python=(str(FAKE),)):
        self.dir = tempfile.TemporaryDirectory()
        self.home = pathlib.Path(self.dir.name, "home")
        self.home.mkdir()
        self.log = pathlib.Path(self.dir.name, "log")
        # A `.env` that would change the sign-in, were one read.
        env = {"PATH": os.environ.get("PATH", ""), "HOME": str(self.home), "FAKE_TELEGRAM": json.dumps(scenario), "FAKE_TELEGRAM_LOG": str(self.log)}
        self.child = subprocess.Popen([sys.executable, "-I", "-B", "-u", *python, str(DRIVER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=self.home, env=env, text=True)
        self.timer = threading.Timer(30, self.child.kill)
        self.timer.start()
        self.send(first if first is not None else {"api_id": 12345, "api_hash": HASH, "mode": mode})

    def send(self, said):
        self.child.stdin.write(json.dumps(said) + "\n")
        self.child.stdin.flush()

    def answer(self, kind, value):
        self.send({"kind": kind, "value": value})

    def next(self):
        line = self.child.stdout.readline()
        assert line, "the driver ended without a word: " + self.child.stderr.read()
        return json.loads(line)

    def end(self):
        rest = self.child.stdout.read()
        self.err = self.child.stderr.read()
        code = self.child.wait()
        self.timer.cancel()
        self.calls = self.log.read_text().split("\n")[:-1] if self.log.exists() else []
        left = sorted(str(p.relative_to(self.home)) for p in self.home.rglob("*"))
        for pipe in (self.child.stdin, self.child.stdout, self.child.stderr):
            pipe.close()
        self.dir.cleanup()
        assert left == [], f"the driver left {left} on disk"
        assert rest == "", rest
        return code


class Driver(unittest.TestCase):
    def done(self, run):
        self.assertEqual(run.next(), {"event": "session", "session_string": fake.SESSION})
        self.assertEqual(run.end(), 0)
        self.assertEqual(run.calls[-1], "disconnect", "closed before the session is said")
        self.assertNotIn("log_out", run.calls)
        self.assertNotIn(fake.SESSION, run.err)
        self.assertNotIn(HASH, run.err)

    def failed(self, run, words):
        said = run.next()
        self.assertEqual(said["event"], "error", said)
        self.assertIn(words, said["message"])
        self.assertNotIn("SECRET", said["message"])
        self.assertNotEqual(run.end(), 0)

    def asks(self, run, kind, **words):
        said = run.next()
        self.assertEqual((said.pop("event"), said.pop("kind")), ("prompt", kind))
        for key, value in words.items():
            self.assertIn(value, said.pop(key))
        self.assertEqual(said, {})

    def test_a_qr_scanned(self):
        run = Run({"qr": ["scan"], "noise": True})
        said = run.next()
        self.assertEqual(said["event"], "qr")
        self.assertRegex(said["url"], r"^tg://login\?token=[A-Za-z0-9_-]{8,256}$")
        self.assertIn(said["expires_in"], range(27, 31))
        self.done(run)

    def test_a_qr_that_runs_out_is_made_again(self):
        run = Run({"qr": ["timeout", "timeout", "scan"]})
        shown = [run.next()["url"] for _ in range(3)]
        self.assertEqual(len(set(shown)), 3)
        self.done(run)

    def test_a_qr_no_one_scans_ends_expired(self):
        run = Run({"qr": ["timeout"]})
        for _ in range(driver.QR_REFRESHES + 1):
            self.assertEqual(run.next()["event"], "qr")
        self.assertEqual(run.next(), {"event": "expired"})
        self.assertNotEqual(run.end(), 0)

    def test_a_scan_as_the_qr_is_made_again(self):
        for last in ("raced", "migrate"):
            with self.subTest(last):
                run = Run({"qr": ["timeout", last]})
                self.assertEqual(run.next()["event"], "qr")
                self.done(run)
                self.assertEqual("dc 4" in run.calls, last == "migrate")
        run = Run({"qr": ["timeout", "raced_password"], "password": "right"})
        self.assertEqual(run.next()["event"], "qr")
        self.asks(run, "password")
        run.answer("password", "right")
        self.done(run)

    def test_a_qr_then_the_cloud_password(self):
        run = Run({"qr": ["password"], "password": " a pass phrase ", "hint": "my dog"})
        self.assertEqual(run.next()["event"], "qr")
        self.asks(run, "password", hint="my dog")
        run.answer("password", "wrong")
        self.asks(run, "password", hint="my dog", error="not right")
        # Another prompt's answer, or an empty one, is none.
        run.answer("code", " a pass phrase ")
        run.answer("password", "   ")
        run.send(["password"])
        run.answer("password", " a pass phrase ")
        self.done(run)

    def test_a_phone_number_and_code(self):
        run = Run({"phone": "15555550100", "code": "12345", "delivery": "SentCodeTypeSms"}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "+1 (555) 555-0199")
        self.asks(run, "phone", error="country code")
        run.answer("phone", "+1 (555) 555-0100")
        self.asks(run, "code", delivery="SMS")
        run.answer("code", "00000")
        self.asks(run, "code", delivery="SMS", error="not right")
        run.answer("code", " 12345 ")
        self.done(run)

    def test_a_phone_a_code_and_the_cloud_password(self):
        run = Run({"phone": "15555550100", "code": "12345", "password": "right", "hint": ""}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "15555550100")
        self.asks(run, "code", delivery="Telegram app")
        run.answer("code", "12345")
        self.asks(run, "password")
        run.answer("password", "right")
        self.done(run)

    def test_a_code_that_ran_out_is_sent_again(self):
        run = Run({"phone": "15555550100", "code": "12345", "expire": 1}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "15555550100")
        self.asks(run, "code", delivery="Telegram app")
        run.answer("code", "12345")
        self.asks(run, "code", delivery="Telegram app", error="sent a new one")
        run.answer("code", "12345")
        self.done(run)
        run = Run({"phone": "15555550100", "code": "12345", "expire": 9}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "15555550100")
        for _ in range(driver.RESENDS + 1):
            self.assertEqual(run.next()["kind"], "code")
            run.answer("code", "12345")
        self.failed(run, "ran out")

    def test_wrong_codes_and_numbers_end_it(self):
        run = Run({"phone": "15555550100", "code": "12345"}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "15555550100")
        for _ in range(driver.TRIES):
            self.assertEqual(run.next()["kind"], "code")
            run.answer("code", "99999")
        self.failed(run, "Too many wrong codes")
        run = Run({"phone": "15555550100", "code": "12345"}, mode="phone")
        for _ in range(driver.TRIES):
            self.assertEqual(run.next()["kind"], "phone")
            run.answer("phone", "15555550199")
        self.failed(run, "does not know that phone number")

    def test_what_telegram_refuses_is_said_in_words(self):
        for where, error, words in [
            ("connect", ["ConnectionError", 0], "could not be reached"),
            ("connect", ["ApiIdInvalidError", 0], "Update Pill"),
            ("connect", ["ApiIdPublishedFloodError", 0], "session string"),
            ("qr", ["FloodWaitError", 299], "wait 5 minutes"),
            ("qr", ["KeyError", 0], "(KeyError)"),
        ]:
            with self.subTest(error):
                self.failed(Run({"qr": ["scan"], "raise": {where: error}}), words)
        for error, words in [(["FloodWaitError", 1], "wait 1 second "), (["FloodWaitError", 7201], "wait 3 hours"), (["PhoneNumberBannedError", 0], "banned")]:
            with self.subTest(error):
                run = Run({"phone": "15555550100", "code": "1", "raise": {"send": error}}, mode="phone")
                self.asks(run, "phone")
                run.answer("phone", "15555550100")
                self.failed(run, words)
        run = Run({"phone": "15555550100", "code": "1", "delivery": "SentCodeTypeSetUpEmailRequired"}, mode="phone")
        self.asks(run, "phone")
        run.answer("phone", "15555550100")
        self.failed(run, "sign-in email")
        run = Run({"qr": ["password"], "password": "x", "raise": {"password": ["FloodWaitError", 60]}})
        self.assertEqual(run.next()["event"], "qr")
        self.asks(run, "password")
        run.answer("password", "x")
        self.failed(run, "wait 1 minute ")

    def test_a_sign_in_not_kept_is_signed_out_again(self):
        run = Run({"qr": ["scan"], "bot": True})
        self.assertEqual(run.next()["event"], "qr")
        self.failed(run, "bot")
        self.assertEqual(run.calls[-2:], ["log_out", "disconnect"])
        run = Run({"qr": ["scan"], "nobody": True})
        self.assertEqual(run.next()["event"], "qr")
        self.failed(run, "did not finish")
        self.assertEqual(run.calls[-2:], ["log_out", "disconnect"])
        # A scan that landed as the QR was made again too.
        for last in ("raced", "migrate"):
            for who, words in (("bot", "bot"), ("nobody", "did not finish")):
                with self.subTest(last=last, who=who):
                    run = Run({"qr": ["timeout", last], who: True})
                    self.assertEqual(run.next()["event"], "qr")
                    self.failed(run, words)
                    self.assertEqual(run.calls[-2:], ["log_out", "disconnect"])

    def test_the_node_gone_ends_it(self):
        for scenario, mode in [({"qr": ["hold"]}, "qr"), ({"phone": "1", "code": "1"}, "phone")]:
            with self.subTest(mode):
                run = Run(scenario, mode=mode)
                run.next()
                run.child.stdin.close()
                self.assertNotEqual(run.end(), 0)
                self.assertEqual(run.calls[-1], "disconnect")

    def test_a_request_not_whole_starts_nothing(self):
        for first in ({}, {"api_id": "12345", "api_hash": HASH, "mode": "qr"}, {"api_id": 1, "api_hash": HASH, "mode": "sms"}):
            run = Run({"qr": ["scan"]}, first=first)
            self.failed(run, "asked for whole")
            self.assertEqual(run.calls, [])

    def test_an_install_without_telethon_says_so(self):
        self.failed(Run({}, python=()), "not whole")

    def test_waits_are_said_in_words(self):
        said = {0: "1 second", 59: "59 seconds", 60: "1 minute", 61: "2 minutes", 3600: "1 hour", 86400: "24 hours"}
        self.assertEqual({s: driver.wait_words(s) for s in said}, said)


if __name__ == "__main__":
    unittest.main()
