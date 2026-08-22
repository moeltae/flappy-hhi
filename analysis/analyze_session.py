#!/usr/bin/env python3
"""
Load and summarise a flappy-hhi session export.

    python3 analysis/analyze_session.py session.json
    python3 analysis/analyze_session.py session.csv --plot

Works on either export format. Uses only the standard library unless --plot is
given, in which case it needs matplotlib.

What it reconstructs, and why it can:

Every stage of the control pipeline shares a `requestId`, so the intent -> flap
chain can be rebuilt from a flat event list without any assumptions about
ordering. The stage boundaries are:

    BOT_FLAP_REQUESTED -> STIM_REQUESTED    software decision cost
    STIM_REQUESTED     -> STIM_STARTED      transport / device cost
    STIM_STARTED       -> BUTTON_DOWN       the participant
    BUTTON_DOWN        -> FLAP_EXECUTED     simulation input quantisation

A chain that ends in STIM_REJECTED, STIM_MISSED, or nothing at all is a failed
command, and those are counted separately -- a rejected request and an
unresponsive participant look identical in the score and completely different
in the log.
"""

from __future__ import annotations

import argparse
import csv
import json
import statistics
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

STAGES = [
    ("decision_to_request", "BOT_FLAP_REQUESTED", "STIM_REQUESTED"),
    ("request_to_stim", "STIM_REQUESTED", "STIM_STARTED"),
    ("stim_to_input", "STIM_STARTED", "BUTTON_DOWN"),
    ("input_to_flap", "BUTTON_DOWN", "FLAP_EXECUTED"),
    ("total", "BOT_FLAP_REQUESTED", "FLAP_EXECUTED"),
]

TERMINAL = {"FLAP_EXECUTED": "executed", "STIM_MISSED": "missed",
            "STIM_REJECTED": "rejected", "STIM_FAILED": "failed"}


@dataclass
class Chain:
    request_id: str
    times: dict[str, float] = field(default_factory=dict)
    outcome: str = "open"

    def stage(self, start: str, end: str) -> float | None:
        a, b = self.times.get(start), self.times.get(end)
        return None if a is None or b is None else b - a


def load(path: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return (session_metadata, events) from a .json or .csv export."""
    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text())
        if data.get("format") != "flappy-hhi/session":
            sys.exit(f"{path} is not a flappy-hhi session export")
        return data.get("session", {}), data["events"]

    events: list[dict[str, Any]] = []
    with path.open(newline="") as fh:
        for row in csv.DictReader(fh):
            event: dict[str, Any] = {
                "sessionId": row["sessionId"],
                "type": row["type"],
                "tick": int(row["tick"]) if row["tick"] else 0,
                "timestamp": float(row["timestamp"]) if row["timestamp"] else 0.0,
            }
            if row.get("requestId"):
                event["requestId"] = row["requestId"]
            if row.get("simTimeMs"):
                event["simTimeMs"] = float(row["simTimeMs"])
            if row.get("metadata"):
                try:
                    event["metadata"] = json.loads(row["metadata"])
                except json.JSONDecodeError:
                    pass
            state = {k: row[k] for k in
                     ("birdY", "birdVelocityY", "nextPipeX", "nextPipeGapTop",
                      "nextPipeGapBottom", "score", "alive", "flapped") if row.get(k)}
            if state:
                event["gameState"] = {
                    k: (float(v) if k not in ("score", "alive", "flapped") else
                        int(float(v)) if k == "score" else v == "1")
                    for k, v in state.items()
                }
            events.append(event)
    return {"sessionId": events[0]["sessionId"] if events else "?"}, events


def build_chains(events: Iterable[dict[str, Any]]) -> dict[str, Chain]:
    chains: dict[str, Chain] = {}
    for e in events:
        rid = e.get("requestId")
        if not rid:
            continue
        chain = chains.setdefault(rid, Chain(rid))
        chain.times.setdefault(e["type"], e["timestamp"])
        if e["type"] in TERMINAL and chain.outcome == "open":
            chain.outcome = TERMINAL[e["type"]]
    return chains


def describe(values: list[float]) -> str:
    if not values:
        return "no samples"
    values = sorted(values)
    n = len(values)
    p95 = values[min(n - 1, int(round(0.95 * (n - 1))))]
    sd = statistics.stdev(values) if n > 1 else 0.0
    return (f"n={n:<5d} median={statistics.median(values):7.1f}  "
            f"mean={statistics.fmean(values):7.1f}  p95={p95:7.1f}  "
            f"jitter={sd:6.1f}  min={values[0]:6.1f}  max={values[-1]:6.1f}")


def runs(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Split into runs at GAME_RESET; ticks restart there."""
    out: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for e in events:
        if e["type"] == "GAME_RESET":
            current = {"seed": (e.get("metadata") or {}).get("seed"),
                       "score": 0, "flaps": 0, "survival_ms": 0.0, "ended": False}
            out.append(current)
            continue
        if current is None:
            continue
        if e["type"] == "FLAP_EXECUTED":
            current["flaps"] += 1
        elif e["type"] == "SCORE":
            current["score"] = (e.get("metadata") or {}).get("score", current["score"])
        elif e["type"] == "GAME_OVER":
            meta = e.get("metadata") or {}
            current["score"] = meta.get("score", current["score"])
            current["survival_ms"] = meta.get("survivalMs", 0.0)
            current["ended"] = True
        current["survival_ms"] = max(current["survival_ms"], e.get("simTimeMs") or 0.0)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", type=Path)
    ap.add_argument("--plot", action="store_true", help="plot the bird trajectory and latencies")
    args = ap.parse_args()

    session, events = load(args.path)
    print(f"session   {session.get('sessionId', '?')}")
    if session.get("startedAt"):
        print(f"started   {session['startedAt']}")
    print(f"events    {len(events)}")

    counts = Counter(e["type"] for e in events)
    print("\nevent counts")
    for kind, n in sorted(counts.items(), key=lambda kv: -kv[1]):
        print(f"  {kind:<24} {n}")

    print("\nruns")
    for i, r in enumerate(runs(events), 1):
        print(f"  run {i:<3} seed={r['seed']:<12} score={r['score']:<5} "
              f"flaps={r['flaps']:<5} survival={r['survival_ms'] / 1000:6.1f}s "
              f"{'(ended)' if r['ended'] else '(still running at export)'}")

    chains = build_chains(events)
    if not chains:
        print("\nno stimulation chains in this session (unmediated control)")
        return

    outcomes = Counter(c.outcome for c in chains.values())
    total = len(chains)
    print(f"\ncommand outcomes  ({total} requests)")
    for name in ("executed", "missed", "rejected", "failed", "open"):
        n = outcomes.get(name, 0)
        if n:
            print(f"  {name:<10} {n:>5}  {n / total:6.1%}")

    print("\nlatency by stage (ms)")
    by_stage: dict[str, list[float]] = defaultdict(list)
    for chain in chains.values():
        for name, start, end in STAGES:
            dt = chain.stage(start, end)
            if dt is not None and dt >= 0:
                by_stage[name].append(dt)
    for name, _, _ in STAGES:
        print(f"  {name:<22} {describe(by_stage[name])}")

    if args.plot:
        plot(events, by_stage)


def plot(events: list[dict[str, Any]], by_stage: dict[str, list[float]]) -> None:
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        sys.exit("--plot needs matplotlib (pip install matplotlib)")

    samples = [e for e in events if e["type"] == "GAME_SAMPLE" and e.get("gameState")]
    fig, axes = plt.subplots(2, 1, figsize=(11, 7), height_ratios=[2, 1])

    if samples:
        t = [(e.get("simTimeMs") or 0) / 1000 for e in samples]
        y = [e["gameState"]["birdY"] for e in samples]
        gap_lo = [e["gameState"]["nextPipeGapTop"] for e in samples]
        gap_hi = [e["gameState"]["nextPipeGapBottom"] for e in samples]
        axes[0].fill_between(t, gap_lo, gap_hi, alpha=0.18, label="next gap", color="tab:green")
        axes[0].plot(t, y, lw=1.2, label="bird Y", color="tab:orange")
        for e in events:
            if e["type"] == "FLAP_EXECUTED":
                axes[0].axvline((e.get("simTimeMs") or 0) / 1000, color="tab:blue",
                                alpha=0.25, lw=0.6)
        axes[0].invert_yaxis()
        axes[0].set_xlabel("simulation time (s)")
        axes[0].set_ylabel("y (px, screen coords)")
        axes[0].set_title("Bird trajectory; vertical lines are executed flaps")
        axes[0].legend(loc="upper right")

    labels = [n for n, _, _ in STAGES if by_stage.get(n)]
    if labels:
        axes[1].boxplot([by_stage[n] for n in labels], labels=labels, vert=False)
        axes[1].set_xlabel("ms")
        axes[1].set_title("Latency by pipeline stage")

    fig.tight_layout()
    plt.show()


if __name__ == "__main__":
    main()
