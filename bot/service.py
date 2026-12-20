#!/usr/bin/env python3
"""سكون: خدمة صغيرة بتخلّي سلمى ترد على المكالمات ٢٤ ساعة.

A tiny web service for a free host (Render). Two things run inside it:

  * an HTTP server with /ping, so the host sees traffic and keeps the service
    awake (the free plan sleeps a web service after 15 idle minutes);
  * a poller that asks the app's server every few seconds whether anyone is
    calling سلمى, and when a call appears it joins that room, says a short line
    and listens.

Secrets come from the environment only: LIVEKIT_URL, LIVEKIT_KEY,
LIVEKIT_SECRET, SALMA_ID, SALMA_SECRET, PROFILE_BASE.
"""
import asyncio
import json
import os
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

import bot

PROFILE_BASE = os.environ.get("PROFILE_BASE", "https://quran-rooms-profile.ahmedghonim0007.workers.dev").rstrip("/")
SALMA_ID = os.environ.get("SALMA_ID", "")
SALMA_SECRET = os.environ.get("SALMA_SECRET", "")
CLIP = os.environ.get("CLIP", "clip.wav")
POLL_SECONDS = int(os.environ.get("POLL_SECONDS", "30"))
CALL_SECONDS = int(os.environ.get("CALL_SECONDS", "60"))
PORT = int(os.environ.get("PORT", "8080"))
SELF_URL = os.environ.get("RENDER_EXTERNAL_URL", "").rstrip("/")

_token = {"value": "", "at": 0.0}
_answered = set()


def _post(path, body, token=None):
    data = json.dumps(body).encode()
    headers = {"content-type": "application/json", "user-agent": "sokoon-bot/1.0"}
    if token:
        headers["authorization"] = "Bearer " + token
    req = urllib.request.Request(PROFILE_BASE + path, data=data, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode() or "{}")


def _get(path, token):
    req = urllib.request.Request(PROFILE_BASE + path, headers={
        "authorization": "Bearer " + token, "user-agent": "sokoon-bot/1.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode() or "{}")


def session_token():
    """A fresh session token, minted from سلمى's device secret."""
    now = time.time()
    if _token["value"] and now - _token["at"] < 600:
        return _token["value"]
    if not SALMA_ID or not SALMA_SECRET:
        raise RuntimeError("SALMA_ID / SALMA_SECRET are not set")
    tok = _post("/api/device/session", {"id": SALMA_ID, "secret": SALMA_SECRET}).get("token", "")
    if not tok:
        raise RuntimeError("no session token")
    _token["value"] = tok
    _token["at"] = now
    return tok


def poll_once():
    tok = session_token()
    calls = _get("/api/calls/mine", tok).get("calls") or []
    for c in calls:
        rid = str(c.get("id") or "")
        if not rid or rid in _answered:
            continue
        _answered.add(rid)
        _status["calls_at"] = int(time.time())
        _status["calls_seen"] += 1
        print("answering", rid, json.dumps(c, ensure_ascii=False)[:160], flush=True)
        try:
            asyncio.run(bot.join(rid, "salma", "سلمى", CLIP, None, CALL_SECONDS))
        except Exception as e:  # keep the service alive whatever happens
            print("call failed:", repr(e)[:200], flush=True)


PEER_ID = os.environ.get("PEER_ID", "z2xgas7z5q")
CHAT_EVERY = int(os.environ.get("CHAT_EVERY", "30"))
_answered_msgs = set()
_chat_state = {"init": False}
_status = {"chat_at": 0, "chat_seen": "", "chat_reply": "", "calls_at": 0, "calls_seen": 0}

# What سلمى says back: short, everyday Egyptian Arabic. It follows the message
# it answers, so the conversation reads like a person, not an echo.
_REPLIES = [
    ("فينك", "معلش كنت بعيدة عن التليفون، خير في حاجة؟"),
    ("ازيك", "الحمد لله بخير، وانت عامل إيه؟"),
    ("عامل ايه", "الحمد لله تمام، وانت؟"),
    ("سلام", "وعليكم السلام، أخبارك إيه؟"),
    ("برن", "معلش ما سمعتش، ممكن تاني؟"),
]


def _reply_for(text):
    low = (text or "").strip()
    for key, answer in _REPLIES:
        if key in low:
            return answer
    return "تمام، قولّي أكتر."


def chat_once():
    """Answer any new line from him, as سلمى, on the server clock."""
    tok = session_token()
    thread = _get("/api/chat/thread?with=" + PEER_ID, tok)
    msgs = thread.get("messages") or []
    _status["chat_at"] = int(time.time())
    if not msgs:
        return
    if not _chat_state["init"]:
        # The first pass only learns where the conversation stands: answering
        # the whole backlog would look like a flood.
        _chat_state["init"] = True
        for m in msgs[:-1]:
            _answered_msgs.add(str(m.get("id") or ""))
    last = msgs[-1]
    mid = str(last.get("id") or "")
    if last.get("mine") or not mid or mid in _answered_msgs:
        return
    _answered_msgs.add(mid)
    text = _reply_for(str(last.get("text") or ""))
    _post("/api/chat/send", {"to": PEER_ID, "text": text}, tok)
    _status["chat_at"] = int(time.time())
    _status["chat_seen"] = str(last.get("text") or "")[:80]
    _status["chat_reply"] = text
    print("chat reply to", mid, "->", text, flush=True)


def chat_poller():
    while True:
        try:
            chat_once()
        except Exception as e:
            print("chat error:", repr(e)[:200], flush=True)
        time.sleep(CHAT_EVERY)


def poller():
    while True:
        try:
            poll_once()
        except Exception as e:
            print("poll error:", repr(e)[:200], flush=True)
        time.sleep(POLL_SECONDS)


def self_ping():
    """Our own /ping every ten minutes: traffic keeps the free host awake."""
    while True:
        time.sleep(600)
        if not SELF_URL:
            continue
        try:
            urllib.request.urlopen(SELF_URL + "/ping", timeout=30).read()
        except Exception as e:
            print("self-ping failed:", repr(e)[:120], flush=True)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/status"):
            body = json.dumps(_status, ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = b"ok" if self.path.startswith("/ping") else b"sokoon bot"
        self.send_response(200)
        self.send_header("content-type", "text/plain; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        """إشعار ويب: يُرسل لعنوان اشتراك واحد.

        The worker owns the subscriptions; this only carries the sealed push to
        the browser's endpoint, because pywebpush does the VAPID signing and
        the aes128gcm encryption that a Worker would have to hand-roll.
        """
        if not self.path.startswith("/notify"):
            self.send_response(404)
            self.end_headers()
            return
        if self.headers.get("x-secret", "") != os.environ.get("NOTIFY_SECRET", ""):
            self.send_response(403)
            self.end_headers()
            return
        try:
            length = int(self.headers.get("content-length", "0"))
            data = json.loads(self.rfile.read(length) or b"{}")
            sub = data.get("sub") or {}
            payload = data.get("payload") or {}
            from pywebpush import webpush
            webpush(
                subscription_info=sub,
                data=json.dumps(payload, ensure_ascii=False),
                vapid_private_key=os.environ.get("VAPID_PRIVATE", ""),
                vapid_claims={"sub": os.environ.get("VAPID_SUBJECT", "mailto:ahmed@ghonim-dml.pages.dev")},
                timeout=20,
            )
            out = {"ok": True}
            code = 200
        except Exception as e:
            out = {"ok": False, "error": repr(e)[:160]}
            code = 500
        body = json.dumps(out).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def main():
    threading.Thread(target=poller, daemon=True).start()
    threading.Thread(target=chat_poller, daemon=True).start()
    threading.Thread(target=self_ping, daemon=True).start()
    print("listening on", PORT, flush=True)
    HTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
