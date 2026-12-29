"""Offline experiment, invoked only with the isolated lab directory."""

import sys
import json
from pathlib import Path

sys.path.insert(0, str(Path.cwd() / "src"))
import history as h

h.home = Path(sys.argv[1])
root = h.home / ".codex"


def lookup(q, events):
    _, cwd, files, resume = h.proc(q)
    locks = {
        p.stem
        for p in files
        if p.parent == root / "thread-writer-locks"
        and p.suffix == ".lock"
        and h.valid(p.stem)
    }
    if not locks:
        return {"reason": "no foreground lock"}
    # A resume may not emit SessionStart until the first message.
    if locks == {resume}:
        sid = resume
    else:
        own = [e for e in events if e[0] == q["terminal"]]
        if not own or own[-1][2] == "SessionEnd":
            return {"reason": "not registered"}
        # /new retains the old lock. Invalidate the old mapping even before
        # the new session emits its first hook. Never choose a lock by recency.
        if locks.difference(e[1] for e in own):
            return {"reason": "unregistered lock"}
        sid = own[-1][1]
    if sid not in locks:
        return {"reason": "stale mapping"}
    with h.db(root / "state_5.sqlite", root) as db:
        path = db.execute(
            "select rollout_path from threads where id=? and archived=0 and cwd=? and source in ('cli','vscode')",
            (sid, cwd),
        ).fetchone()
    if not path:
        return {"reason": "unavailable"}
    p = h.safe(Path(path[0]), root / "sessions")
    h.check(p.name.endswith(sid + ".jsonl"))
    return dict(
        sid=sid,
        users=[
            m[1] for _, m in h.codex_messages(p, h.indexed(p, 2**60)) if m[0] == "user"
        ][::-1],
    )


for line in sys.stdin:
    query = json.loads(line)
    with h.db(h.home / "bindings.sqlite", h.home) as conn:
        events = conn.execute(
            "select terminal,sid,event from events order by rowid"
        ).fetchall()
    print(json.dumps(dict(events=events, **lookup(query, events))), flush=True)
