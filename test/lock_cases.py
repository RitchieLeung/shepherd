"""Replay a Linux host with unreadable CLI file descriptors, without a terminal."""

import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
from unittest.mock import patch
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import history as h


def rejected(q):
    try:
        h.history(q)
    except ValueError:
        return
    raise AssertionError("ambiguous session")


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp).resolve()
    proc = home / "proc"
    shell, cli = proc / "11", proc / "22"
    children = shell / "task/11/children"
    children.parent.mkdir(parents=True)
    children.write_text("22")
    (shell / "comm").write_text("bash")
    (shell / "cwd").symlink_to(home)
    cli.mkdir()
    (cli / "stat").write_text("22 (test) " + "0 " * 19 + "123")
    sid, other = str(uuid.uuid4()), str(uuid.uuid4())
    (cli / "cmdline").write_bytes(b"codex\0resume\0" + other.encode())
    real_readlink = os.readlink

    def restricted(path, *args, **kwargs):
        if path == cli / "cwd":
            raise PermissionError()
        return real_readlink(path, *args, **kwargs)

    def held(folder, session, owner=22):
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / (session + ".lock")
        path.touch()
        st = path.stat()
        key = f"{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}"
        return f"5: FLOCK ADVISORY WRITE {owner} {key} 0 EOF\n"

    q = dict(
        app="Codex",
        root=11,
        pid=None,
        cwd=str(home),
        resume=None,
        state="idle",
        changed=500000,
        turn=2,
        before=None,
        key=None,
    )
    with (
        patch.object(h, "home", home),
        patch.object(h, "procfs", proc, create=True),
        patch.object(sys, "platform", "linux"),
        patch.object(os, "readlink", restricted),
    ):
        (cli / "comm").write_text("codex")
        root = home / ".codex"
        (root / "sessions").mkdir(parents=True)
        with sqlite3.connect(root / "state_5.sqlite") as db:
            db.execute(
                "create table threads(id,cwd,rollout_path,archived,source,updated_at)"
            )
            for session, text in [(sid, "好的"), (other, "另一条回复")]:
                path = root / "sessions" / (session + ".jsonl")
                msg = dict(type="AgentMessage", content=[dict(type="Text", text=text)])
                path.write_text(
                    json.dumps(
                        dict(
                            type="event_msg",
                            payload=dict(type="item_completed", item=msg),
                        )
                    )
                )
                db.execute(
                    "insert into threads values(?,?,?,0,'cli',1)",
                    (session, "/project", str(path)),
                )
        locks = root / "thread-writer-locks"
        table = proc / "locks"
        first = held(locks, sid)
        second = held(locks, other)
        table.write_text(
            first + held(locks, other, 33) + second.replace("FLOCK", "-> FLOCK")
        )
        page = h.history(q)
        assert page["items"][-1]["text"] == "好的"
        table.write_text(second)
        assert h.history(q)["key"] != page["key"]
        rejected(dict(q, key=page["key"], before=123))
        table.write_text(first + second)
        rejected(dict(q, screen=""))
        for garbage in [
            first.replace("WRITE", "READ"),
            "bad\n",
            held(locks, sid, 44),
            "",
        ]:
            table.write_text(garbage)
            assert h.history(q) == {"needsScreen": True}
        table.unlink()
        assert h.history(q) == {"needsScreen": True}
        (cli / "comm").write_text("agy")
        agy = home / ".gemini/antigravity-cli"
        (agy / "conversations").mkdir(parents=True)
        with sqlite3.connect(agy / "conversations" / (sid + ".db")) as db:
            db.execute(
                "create table steps(idx,step_type,step_payload,status,step_format)"
            )
            db.execute(
                "insert into steps values(0,15,?,3,0)",
                (b"\x08\x0f\x20\x03\xa2\x01\x04\x0a\x02ok",),
            )
        table.write_text(held(agy / "presence", sid))
        assert h.history(dict(q, app="Antigravity"))["items"][0]["text"] == "ok"
        (cli / "comm").write_text("claude")
        cc = home / ".claude"
        (cc / "sessions").mkdir(parents=True)
        (cc / "projects/demo").mkdir(parents=True)
        (cc / "projects/demo" / (sid + ".jsonl")).write_text(
            json.dumps(
                dict(
                    type="assistant",
                    sessionId=sid,
                    message=dict(role="assistant", content="hello"),
                )
            )
        )
        reg = cc / "sessions/22.json"
        info = dict(sessionId=sid, pid=22, cwd="/project")
        reg.write_text(json.dumps(dict(info, procStart=123)))
        assert h.history(dict(q, app="Claude Code"))["items"][0]["text"] == "hello"
        for start in [124, None]:
            reg.write_text(json.dumps(dict(info, procStart=start)))
            rejected(dict(q, app="Claude Code"))
