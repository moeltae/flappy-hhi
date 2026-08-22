#!/usr/bin/env python3
"""
Serial -> WebSocket bridge for flappy-hhi.

    pip install pyserial websockets
    python3 bridge/serial_bridge.py --port /dev/tty.usbmodem1101

Then choose "WebSocket" as the input device in the app. This is usually the
better option in a lab: it works in any browser, survives a page reload, and can
sit alongside an existing acquisition program.

It reads the line protocol that firmware/button_emg_serial speaks and forwards
JSON frames that src/hardware/WebSocketInput.ts understands.

A note on timestamps: this bridge does NOT send a `t` field, because it cannot
know the browser's `performance.now()` origin. The browser therefore stamps
events on arrival, which folds the bridge's own scheduling into the measured
latency. That is honest — the delay is real — but if you need it out of the
measurement, synchronise the two clocks and emit `t` yourself.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys

try:
    import serial  # type: ignore
    import websockets
except ImportError:
    sys.exit("needs pyserial and websockets:  pip install pyserial websockets")

clients: set = set()


async def broadcast(message: str) -> None:
    if not clients:
        return
    await asyncio.gather(
        *(c.send(message) for c in list(clients)), return_exceptions=True
    )


def parse(line: str) -> dict | None:
    """Translate one firmware line into a WebSocketInput frame."""
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    if line in ("B1", "B0"):
        return {"type": "button", "down": line == "B1"}
    if line.startswith("E"):
        parts = line.split()
        try:
            if len(parts) == 2:
                return {"type": "emg", "value": int(parts[1]), "channel": 0}
            if len(parts) == 3:
                return {"type": "emg", "value": int(parts[2]), "channel": int(parts[1])}
        except ValueError:
            return None
    return None


async def read_serial(port: str, baud: int) -> None:
    loop = asyncio.get_running_loop()
    ser = serial.Serial(port, baud, timeout=0.1)
    print(f"listening on {port} @ {baud}", file=sys.stderr)
    try:
        while True:
            # pyserial is blocking; keep it off the event loop thread.
            raw = await loop.run_in_executor(None, ser.readline)
            if not raw:
                continue
            frame = parse(raw.decode("utf-8", errors="replace"))
            if frame:
                await broadcast(json.dumps(frame))
    finally:
        ser.close()


async def handler(websocket) -> None:
    clients.add(websocket)
    peer = getattr(websocket, "remote_address", "?")
    print(f"client connected: {peer}", file=sys.stderr)
    try:
        await websocket.send(json.dumps({"type": "hello", "device": "serial_bridge"}))
        await websocket.wait_closed()
    finally:
        clients.discard(websocket)
        print(f"client gone: {peer}", file=sys.stderr)


async def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", required=True, help="serial device, e.g. /dev/tty.usbmodem1101")
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--ws-port", type=int, default=8765)
    args = ap.parse_args()

    async with websockets.serve(handler, args.host, args.ws_port):
        print(f"ws://{args.host}:{args.ws_port}", file=sys.stderr)
        await read_serial(args.port, args.baud)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
