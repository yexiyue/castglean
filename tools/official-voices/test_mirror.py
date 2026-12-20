"""Only synthetic fixtures are served, on a private loopback socket."""
import http.client
from copy import deepcopy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from mirror import mirror, read_public
from production import PLAN, digest
from test_voices import fixture
from voices import build, check, encode


class Mirror(unittest.TestCase):
    def test_bad_pin_and_host_are_rejected_before_any_connection(self):
        with patch("http.client.HTTPSConnection") as client:
            for url in ("https://huggingface.co.example/file", "http://huggingface.co/file",
                        "https://name@huggingface.co/file", "https://127.0.0.1/file",
                        "https://huggingface.co:1234/file"):
                with self.assertRaises(ValueError):
                    read_public(url, 12)
            for repo, revision in (("../escape", "a"*40), ("owner/name", "main"),
                                   ("owner/name?q=1", "a"*40)):
                with self.assertRaises(ValueError):
                    mirror(repo, revision, "b"*64, Path("output"))
            client.assert_not_called()

    def test_anonymous_readback_and_rollback(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            for i, key in enumerate(PLAN, 1):
                for suffix, data in zip((".json", ".wav", ".preview.wav"), fixture(key, i)):
                    (root/(key+suffix)).write_bytes(encode(data) if isinstance(data, dict) else data)
            prior = root/"prior"
            prior_pin = build(root, prior, "pilot", "1.0.0-rc.1", "0.1.0")
            full = root/"origin"
            pin = build(root, full, "full", "1.0.0", "0.1.0", [(prior, prior_pin)])
            calls = []
            commit = "e"*40
            prefix = "/datasets/example/library/resolve/" + commit + "/"
            files = {prefix+p.relative_to(full).as_posix(): p.read_bytes()
                     for p in full.rglob("*") if p.is_file()}
            metadata = "/api/datasets/example/library/revision/" + commit
            names = [key.removeprefix(prefix) for key in files] + ["README.md", ".gitattributes"]
            dataset = dict(id="example/library", sha=commit, private=False, gated=False,
                           disabled=False, siblings=[{"rfilename": name} for name in names])
            files[metadata] = encode(dataset)
            redirected = prefix+"quality.json"
            rules = {redirected: "https://cdn.hf.co/public/quality.json"}
            files["/public/quality.json"] = files.pop(redirected)

            class Handler(BaseHTTPRequestHandler):
                def do_GET(self):
                    calls.append((self.path, dict(self.headers)))
                    if self.path in rules:
                        self.send_response(302)
                        self.send_header("Location", rules[self.path])
                        self.send_header("Set-Cookie", "ignore=fixture")
                        self.end_headers()
                        return
                    data = files.get(self.path)
                    if not data:
                        self.send_error(404)
                        return
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)

                def log_message(self, *_):
                    pass

            def loopback(host, timeout):
                self.assertIn(host, ("huggingface.co", "cdn.hf.co"))
                return http.client.HTTPConnection(*server.server_address, timeout=timeout)

            with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                thread = Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    with patch("http.client.HTTPSConnection", loopback), patch.dict(
                            os.environ, HF_TOKEN="unused-fixture", HTTP_PROXY="unused-fixture"):
                        target = root/"copy"
                        catalog = mirror("example/library", commit, pin, target, [(prior, prior_pin)])
                        self.assertEqual(len(catalog["voices"]), 32)
                        self.assertEqual(len(calls), 100)
                        self.assertEqual([path for path, _ in calls[:2]], [prefix+"catalog.json", metadata])
                        self.assertIn(prefix+"voices/young-f/young-f-01.voice", files)
                        self.assertEqual(set(path for path, _ in calls), set(files) | set(rules))
                        for _, headers in calls:
                            self.assertTrue(set(k.lower() for k in headers) <= {"host","accept-encoding"})
                        self.assertEqual((target/"catalog.json").read_bytes(), files[prefix+"catalog.json"])

                        def reject(expected=pin):
                            with self.assertRaises(ValueError):
                                mirror("example/library", commit, expected, root/"bad")
                            self.assertFalse((root/"bad").exists())

                        reject("0"*64)
                        # Never request an undeclared object, even if the declared files are valid.
                        siblings = dataset["siblings"]
                        for change in [
                            dict(id="another/library"), dict(sha="f"*40), dict(private=True),
                            dict(gated="manual"), dict(disabled=True), dict(siblings=None),
                            dict(siblings=siblings[1:]), dict(siblings=siblings + [siblings[0]]),
                            dict(siblings=siblings + [{"rfilename": "voices/young-f/retired.voice"}]),
                            dict(siblings=siblings + [{"rfilename": "private/proof.json"}]),
                            dict(siblings=siblings + [{"rfilename": "voices/README.md"}]),
                        ]:
                            files[metadata] = encode({**dataset, **change})
                            before = len(calls)
                            reject()
                            self.assertEqual([key for key, _ in calls[before:]],
                                             [prefix+"catalog.json", metadata])
                        files[metadata] = encode(dataset)
                        for location in ("https://outside.example/file", "http://huggingface.co/a",
                                         "https://huggingface.co"+redirected):
                            rules[redirected] = location
                            reject()
                        rules.pop(redirected)
                        files[redirected] = b"corrupt"
                        reject()
                        files[redirected] = files["/public/quality.json"] + b"x"
                        reject()
                        # An invalid but correctly pinned catalog must not trigger any member fetch.
                        for field, corrupt in [
                            ("profile", lambda v: v.update(gender="男")),
                            ("age", lambda v: v.update(age="成熟")),
                            ("route", lambda v: v["matrix"][0].update(use="design")),
                            ("path", lambda v: v["files"]["preview"].update(path="../escape")),
                            ("group", lambda v: v["files"]["package"].update(path="voices/young-m/young-f-01.voice")),
                            ("flat", lambda v: v["files"]["license"].update(path="young-f-01.license.json")),
                        ]:
                            with self.subTest(field=field):
                                broken = deepcopy(catalog)
                                corrupt(next(v for v in broken["voices"] if v["id"] == "young-f-01"))
                                raw = encode(broken)
                                files[prefix+"catalog.json"] = raw
                                before = len(calls)
                                reject(digest(raw))
                                self.assertEqual(len(calls), before+1)
                        self.assertEqual(check(prior, prior_pin)["stage"], "pilot")
                        self.assertEqual(check(target, pin)["stage"], "full")
                finally:
                    server.shutdown()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
