"""Shared macOS Codex daemon. No terminal text, no actual processes."""

import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from unittest.mock import patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import history as h


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    root = home / ".codex"
    for name in ("sessions", "log/tui", "thread-writer-locks", "app-server-daemon"):
        (root / name).mkdir(parents=True)
    (root / "app-server-daemon/daemon.pid").write_text('{"pid":999}')
    log = root / "log/tui" / (str(uuid.uuid4()) + ".1.log")
    log.touch()
    if hasattr(log.stat(), "st_birthtime"):
        assert h.tui_start_ms({log}, root) == round(log.stat().st_birthtime * 1000)
    assert h.tui_start_ms({root / log.name}, root) is None
    sid, other, child = [str(uuid.uuid4()) for _ in range(3)]
    stamp = 1798179488377
    base = dict(
        app="Codex",
        cwd=str(home),
        pid=123,
        resume=None,
        state="done",
        changed=stamp,
        turn=4,
        before=None,
    )
    client = f"p123\nccodex\nfcwd\ntDIR\nn{home}\nf17\ntunix\nd0xc1\nn->0xab\nf20\ntREG\nn{log}\n"
    daemon = "p999\nccodex\nf12\ntunix\nd0xab\nn/private/tmp/test.sock\n"

    def lock(thread):
        return f"f34\ntREG\nn{root}/thread-writer-locks/{thread}.lock\n"

    def read(owners, server=daemon, **kw):
        def lsof(args, **kwargs):
            assert args[0] == "/usr/sbin/lsof"
            return (
                client
                + (server + owners if "999" in args[args.index("-p") + 1] else "")
            ).encode()

        with patch.object(h.subprocess, "check_output", lsof):
            return h.history(dict(base, **kw))

    with (
        patch.object(h, "home", home),
        patch.object(h.sys, "platform", "darwin"),
        patch.object(h, "tui_start_ms", return_value=12000),
        sqlite3.connect(root / "state_5.sqlite") as db,
    ):
        db.execute(
            "create table threads(id,cwd,rollout_path,archived,source,updated_at,created_at_ms,updated_at_ms,originator)"
        )
        for thread, text, created in [
            (sid, "好", 12040),
            (other, "串台", 1000),
            (child, "子任务", 12040),
        ]:
            path = root / "sessions" / (thread + ".jsonl")
            item = dict(type="AgentMessage", content=[dict(type="Text", text=text)])
            events = [
                dict(type="event_msg", payload=dict(type="item_completed", item=item)),
                dict(
                    type="event_msg",
                    timestamp="2026-12-25T06:18:08.365Z",
                    payload=dict(type="task_complete"),
                ),
            ]
            path.write_text("".join(json.dumps(e) + "\n" for e in events))
            db.execute(
                "insert into threads values(?,?,?,0,?,?,?,?,?)",
                (
                    thread,
                    str(home),
                    str(path),
                    "subagent" if thread == child else "vscode",
                    stamp // 1000,
                    created,
                    stamp - 12,
                    "codex-tui",
                ),
            )
        db.commit()
        locks = lock(sid) + lock(child)
        assert read(locks)["items"][-1]["text"] == "好"
        assert (
            read(locks, state="idle", seen=True, changed=stamp + 80000)["items"][-1][
                "text"
            ]
            == "好"
        )
        assert read(locks, state="idle", seen=False, changed=stamp + 80000).get(
            "needsScreen"
        )
        assert read(locks, changed=stamp + 80000).get("needsScreen")
        with patch.object(h, "started_turn", return_value=True) as started:
            assert read(locks, state="working")["items"][-1]["text"] == "好"
            started.assert_called_once_with(root / "sessions" / (sid + ".jsonl"), stamp)
        assert read(locks, state="working").get("needsScreen")
        assert read(locks, server=daemon.replace("d0xab", "d0xac")).get("needsScreen")
        assert read(lock(other)).get("needsScreen")
        assert read(locks + lock(other)).get("needsScreen")
        assert read(locks, resume=other).get("needsScreen")
        assert read(locks + lock(str(uuid.uuid4()))).get("needsScreen")
        with patch.object(h, "tui_start_ms", return_value=None):
            assert read(locks).get("needsScreen")
            assert (
                read(locks, resume=sid, state="idle", seen=True, changed=stamp + 80000)[
                    "items"
                ][-1]["text"]
                == "好"
            )
        # A sibling on the same daemon and cwd has its own launch and turn.
        twin = root / "sessions" / (other + ".jsonl")
        twin.write_text(twin.read_text().replace("06:18:08", "06:17:08"))
        db.execute(
            "update threads set updated_at_ms=? where id=?", (stamp - 60000, other)
        )
        db.commit()
        assert read(locks + lock(other))["items"][-1]["text"] == "好"
        assert read(locks + lock(other), state="idle", seen=True).get("needsScreen")
        db.execute("update threads set created_at_ms=12010 where id=?", (other,))
        db.commit()
        assert read(locks).get("needsScreen")

    # Rotated TUI log (<uuid>.2.log) resolves launch time from sibling <uuid>.1.log
    # and never falls back to .2.log's own creation time if .1.log is missing.
    cid = str(uuid.uuid4())
    log1 = root / "log/tui" / f"{cid}.1.log"
    log2 = root / "log/tui" / f"{cid}.2.log"
    log1.touch()
    log2.touch()
    if hasattr(log1.stat(), "st_birthtime"):
        assert h.tui_start_ms({log2}, root) == round(log1.stat().st_birthtime * 1000)
        log1.unlink()
        assert h.tui_start_ms({log2}, root) is None
