#!/usr/bin/env python3
"""سكون test participant: joins a room, speaks a clip, records what it hears.

Modes:
  --list                list the rooms that are live right now
  --join ROOM           join ROOM as NAME, play CLIP, record audio to OUT
  --selftest            make a throwaway room, two bots, prove publish + record
"""
import argparse
import asyncio
import json
import os
import sys
import time
import wave

from livekit import rtc
from livekit import api

# الإعدادات من البيئة، مش من ملف: الخدمة بتشغّل على استضافة مفيهاش ملفات سر.
CFG = {
    "url": os.environ.get("LIVEKIT_URL", ""),
    "key": os.environ.get("LIVEKIT_KEY", ""),
    "secret": os.environ.get("LIVEKIT_SECRET", ""),
}
if not all(CFG.values()):
    raise SystemExit("LIVEKIT_URL / LIVEKIT_KEY / LIVEKIT_SECRET are not set")
HTTP = CFG["url"].replace("wss://", "https://")


def token_for(room: str, identity: str, name: str) -> str:
    return (
        api.AccessToken(CFG["key"], CFG["secret"])
        .with_identity(identity)
        .with_name(name)
        .with_grants(
            api.VideoGrants(
                room_join=True,
                room=room,
                can_publish=True,
                can_subscribe=True,
                can_publish_data=True,
            )
        )
        .to_jwt()
    )


def read_wav(path: str):
    with wave.open(path, "rb") as w:
        assert w.getframerate() == 48000, w.getframerate()
        assert w.getnchannels() == 1, w.getnchannels()
        assert w.getsampwidth() == 2, w.getsampwidth()
        return w.readframes(w.getnframes())


class Recorder:
    """Writes every subscribed audio track into one wav, and counts frames."""

    def __init__(self, out_path: str):
        self.out = out_path
        self.w = wave.open(out_path, "wb")
        self.w.setnchannels(1)
        self.w.setsampwidth(2)
        self.w.setframerate(48000)
        self.frames = 0
        self.tracks = []
        self._tasks = []

    def attach(self, room: rtc.Room):
        @room.on("track_subscribed")
        def _on(track, publication, participant):
            if track.kind != rtc.TrackKind.KIND_AUDIO:
                return
            self.tracks.append((participant.identity, track.sid))
            print(f"  subscribed: {participant.identity} ({track.sid})", flush=True)
            self._tasks.append(asyncio.create_task(self._drain(track)))

    async def _drain(self, track):
        stream = rtc.AudioStream(track, sample_rate=48000, num_channels=1)
        async for ev in stream:
            f = ev.frame
            self.w.writeframes(bytes(f.data))
            self.frames += f.samples_per_channel

    def close(self):
        for t in self._tasks:
            t.cancel()
        try:
            self.w.close()
        except Exception:
            pass
        return self.frames / 48000.0


async def play(path: str, room: rtc.Room, repeat: int = 1):
    pcm = read_wav(path)
    src = rtc.AudioSource(48000, 1, queue_size_ms=200)
    track = rtc.LocalAudioTrack.create_audio_track("voice", src)
    opts = rtc.TrackPublishOptions()
    opts.source = rtc.TrackSource.SOURCE_MICROPHONE
    await room.local_participant.publish_track(track, opts)
    chunk = 480 * 2  # 10 ms at 48 kHz, 16 bit
    for _ in range(repeat):
        for i in range(0, len(pcm) - chunk + 1, chunk):
            frame = rtc.AudioFrame(pcm[i : i + chunk], 48000, 1, 480)
            await src.capture_frame(frame)
            await asyncio.sleep(0.010)
        await asyncio.sleep(0.4)
    print("  clip played", flush=True)


async def join(room_name: str, identity: str, name: str, clip: str | None, out: str | None, seconds: float):
    room = rtc.Room()
    rec = Recorder(out) if out else None
    if rec:
        rec.attach(room)
    await room.connect(CFG["url"], token_for(room_name, identity, name))
    print(f"joined {room_name} as {identity}; others: {[p.identity for p in room.remote_participants.values()]}", flush=True)
    tasks = []
    if clip:
        tasks.append(asyncio.create_task(play(clip, room)))
    await asyncio.sleep(seconds)
    for t in tasks:
        t.cancel()
    dur = rec.close() if rec else 0
    await room.disconnect()
    print(f"left {room_name}; recorded {dur:.1f}s of audio", flush=True)
    return dur


async def selftest(clip: str):
    """A throwaway room, a speaker and a listener: proves both directions."""
    room_name = f"selftest-{int(time.time())}"
    async with api.LiveKitAPI(HTTP, CFG["key"], CFG["secret"]) as lk:
        await lk.room.create_room(api.CreateRoomRequest(name=room_name, empty_timeout=60))
    print("room", room_name, flush=True)
    out = "/downloads/heard_selftest.wav"
    listener = asyncio.create_task(join(room_name, "listener", "مستمع", None, out, 9))
    await asyncio.sleep(2)
    speaker = asyncio.create_task(join(room_name, "speaker", "متكلم", clip, None, 8))
    await asyncio.gather(listener, speaker)
    async with api.LiveKitAPI(HTTP, CFG["key"], CFG["secret"]) as lk:
        await lk.room.delete_room(api.DeleteRoomRequest(room=room_name))
    # is it real audio, or silence?
    with wave.open(out, "rb") as w:
        data = w.readframes(w.getnframes())
    peak = 0
    for i in range(0, len(data) - 1, 2):
        v = int.from_bytes(data[i : i + 2], "little", signed=True)
        peak = max(peak, abs(v))
    print(f"selftest: {len(data)//2/48000:.1f}s recorded, peak amplitude {peak}", flush=True)
    print("PASS" if peak > 500 else "FAIL: nothing audible arrived", flush=True)


async def list_rooms():
    async with api.LiveKitAPI(HTTP, CFG["key"], CFG["secret"]) as lk:
        res = await lk.room.list_rooms(api.ListRoomsRequest())
    if not res.rooms:
        print("no live rooms")
    for r in res.rooms:
        print(f"{r.name}  participants={r.num_participants}  created={r.creation_time}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--join")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--identity", default="salma")
    ap.add_argument("--name", default="سلمى")
    ap.add_argument("--clip")
    ap.add_argument("--out")
    ap.add_argument("--seconds", type=float, default=60)
    a = ap.parse_args()
    if a.list:
        asyncio.run(list_rooms())
    elif a.selftest:
        asyncio.run(selftest(a.clip))
    elif a.join:
        asyncio.run(join(a.join, a.identity, a.name, a.clip, a.out, a.seconds))
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
