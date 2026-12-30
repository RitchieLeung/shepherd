import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import history as h

answer = "这是一条压缩前的正式回复，需要在没有新消息的情况下直接显示为对话。" * 3


def read(app, before=None, key=None):
    return h.history(dict(app=app, screen=answer, before=before, key=key))


with tempfile.TemporaryDirectory() as tmp:
    h.home = Path(tmp).resolve()
    root = h.home / ".codex"
    sessions = root / "sessions"
    sessions.mkdir(parents=True)
    sid = str(uuid.uuid4())
    path = sessions / (sid + ".jsonl")
    h.proc = lambda q: (123, tmp, set(), sid)
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute(
            "create table threads(id,cwd,rollout_path,archived,source,updated_at)"
        )
        db.execute("insert into threads values(?,?,?,0,'cli',1)", (sid, tmp, str(path)))

    def write(f, obj):
        f.write(json.dumps(obj, ensure_ascii=False) + "\n")

    with path.open("w") as f:
        for i in range(43):
            item = dict(
                type="AgentMessage",
                content=[dict(type="Text", text=answer if i == 42 else str(i))],
            )
            write(
                f,
                dict(type="event_msg", payload=dict(type="item_completed", item=item)),
            )
        write(f, dict(type="world_state", payload="x" * 17_000_000))
        write(f, dict(type="event_msg", payload=dict(type="task_complete")))
    page = read("Codex")
    assert len(page["items"]) == 40 and page["items"][-1]["text"] == answer
    assert [m["text"] for m in read("Codex", page["before"], page["key"])["items"]] == [
        "0",
        "1",
        "2",
    ]

    with sqlite3.connect(root / "thread_history_1.sqlite") as index:
        index.execute(
            "create table thread_history_projection_state(thread_id,next_rollout_byte_offset)"
        )
        index.execute(
            "create table thread_items(thread_id,rollout_ordinal,item_type,item_json)"
        )
        index.execute(
            "insert into thread_history_projection_state values(?,?)",
            (sid, path.stat().st_size),
        )
        for i in range(43):
            item = dict(type="agentMessage", text=answer if i == 42 else f"indexed {i}")
            if i == 41:
                item = dict(
                    type="userMessage",
                    content=[
                        dict(type="text", text="用户"),
                        dict(type="localImage", path="private"),
                    ],
                )
            index.execute(
                "insert into thread_items values(?,?,?,?)",
                (sid, i, item["type"], json.dumps(item)),
            )
        index.execute("insert into thread_items values(?,43,'reasoning','{}')", (sid,))
    page = read("Codex")
    assert len(page["items"]) == 40 and page["items"][-1]["text"] == answer
    assert page["items"][-2]["text"] == "用户" and page["items"][-2]["role"] == "user"
    assert read("Codex", page["before"], page["key"])["items"][0]["text"] == "indexed 0"
    with sqlite3.connect(root / "thread_history_1.sqlite") as index:
        index.execute("alter table thread_items add column started_at_ms")
        index.execute("alter table thread_items add column completed_at_ms")
        index.execute(
            "insert into thread_items values(?,44,'contextCompaction',?,1000,67000)",
            (sid, json.dumps({"type": "contextCompaction"})),
        )
    marker = read("Codex")["items"][-1]
    assert marker["role"] == "compact" and "66 秒" in marker["text"]
    with path.open("a") as f:
        write(f, dict(type="turn_context", payload={"model": "new"}))
    assert read("Codex")["items"][0]["text"] == "3"
    other = str(uuid.uuid4())
    twin = sessions / (other + ".jsonl")
    twin.write_bytes(path.read_bytes())
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute(
            "insert into threads values(?,?,?,0,'cli',2)", (other, tmp, str(twin))
        )
    try:
        read("Codex")
        raise AssertionError("ambiguous history was displayed")
    except ValueError:
        pass

    # Shared daemon. The TUI may have cleared all messages from the viewport.
    stamp = 1798179488377
    q = dict(app="Codex", screen="", before=None, key=None, state="done", changed=stamp)
    with path.open("a") as f:
        write(
            f,
            dict(
                timestamp="2026-12-25T06:18:08.365Z",
                type="event_msg",
                payload=dict(type="task_complete"),
            ),
        )
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("update threads set updated_at=? where id=?", (stamp // 1000, sid))

    def reject(query):
        try:
            h.history(query)
        except ValueError:
            return
        raise AssertionError("displayed history without a unique binding")

    page = h.history(q)
    assert page["items"][-1]["text"] == answer
    earlier = h.history(dict(q, before=page["before"], key=page["key"]))
    assert len(earlier["items"]) == 3
    reject(dict(q, changed=stamp + 10000))
    assert h.history(dict(q, state="idle", turn=1))["key"] == page["key"]
    reject(dict(q, state="idle", turn=0))
    reject(dict(q, state="working"))
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("update threads set updated_at=? where id=?", (stamp // 1000, other))
    reject(q)
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("update threads set updated_at=2 where id=?", (other,))
    h.proc = lambda q: (123, tmp, set(), other)
    reject(q)
    h.proc = lambda q: (123, tmp, set(), None)
    reject(q)
    h.proc = lambda q: (123, tmp, set(), sid)
    with path.open("a") as f:
        write(
            f,
            dict(
                timestamp="2026-12-25T06:18:09.365Z",
                type="event_msg",
                payload=dict(type="task_started"),
            ),
        )
    reject(q)

    # During generation updated_at moves, but the turn start is immutable.
    active = dict(q, state="working", changed=stamp + 1000)
    offset = path.stat().st_size
    with path.open("a") as f:
        write(
            f,
            dict(
                timestamp="2026-12-25T06:18:09.365Z",
                type="event_msg",
                payload=dict(type="task_started", turn_id="turn-2"),
            ),
        )
    with sqlite3.connect(root / "thread_history_1.sqlite") as index:
        index.execute(
            "create table thread_turns(thread_id,turn_id,status,rollout_byte_offset,rollout_ordinal)"
        )
        index.execute(
            "insert into thread_turns values(?, 'turn-2', 'inProgress',?,2)",
            (sid, offset),
        )
        index.execute(
            "update thread_history_projection_state set next_rollout_byte_offset=?",
            (path.stat().st_size,),
        )
    assert h.history(active)["items"][-1]["role"] == "compact"
    reject(dict(active, changed=stamp + 5000))
    with path.open("a") as f:
        write(
            f,
            dict(
                timestamp="2026-12-25T06:18:10.365Z",
                type="event_msg",
                payload=dict(type="task_complete"),
            ),
        )
    reject(active)

    # A single Codex process can own the root, child and temporary locks.
    lock = root / "thread-writer-locks"
    child = str(uuid.uuid4())
    locks = {lock / (s + ".lock") for s in (sid, child, str(uuid.uuid4()))}
    h.proc = lambda q: (123, tmp, locks, None)
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute(
            "insert into threads values(?,?,?,0,?,3)",
            (child, tmp, str(twin), '{"subagent":{}}'),
        )
    assert h.history(q)["items"][-1]["text"] == answer
    locks.add(lock / (other + ".lock"))
    reject(q)
    locks.clear()
    locks.add(lock / (child + ".lock"))
    reject(q)

    cc = h.home / ".claude"
    (cc / "sessions").mkdir(parents=True)
    (cc / "sessions/123.json").write_text(
        json.dumps(dict(sessionId=sid, pid=123, cwd=tmp))
    )
    folder = cc / "projects/demo"
    folder.mkdir(parents=True)
    with (folder / (sid + ".jsonl")).open("w") as f:
        write(
            f,
            dict(
                type="assistant",
                sessionId=sid,
                message=dict(role="assistant", content=answer),
            ),
        )
        write(f, dict(type="system", content="x" * 15_000_000))
    assert read("Claude Code")["items"][0]["text"] == answer

    with (folder / (sid + ".jsonl")).open("a") as f:
        write(f, dict(type="system", subtype="compact_boundary", sessionId=sid))
    assert read("Claude Code")["items"][-1]["role"] == "compact"
    with (folder / (sid + ".jsonl")).open("a") as f:
        write(
            f,
            dict(
                type="user",
                sessionId=sid,
                message=dict(role="user", content="<bash-input>1072 review</bash-input>"),
            ),
        )
        write(
            f,
            dict(
                type="user",
                sessionId=sid,
                message=dict(
                    role="user",
                    content="<bash-stdout></bash-stdout><bash-stderr>command not found: 1072</bash-stderr>",
                ),
            ),
        )
        write(
            f,
            dict(
                type="user",
                sessionId=sid,
                message=dict(
                    role="user",
                    content="<bash-stdout></bash-stdout><bash-stderr></bash-stderr>",
                ),
            ),
        )
    cc_items = read("Claude Code")["items"]
    assert cc_items[-2] == {"id": cc_items[-2]["id"], "role": "shell", "text": "! 1072 review"}
    assert cc_items[-1] == {"id": cc_items[-1]["id"], "role": "shell", "text": "command not found: 1072"}

    # Codex userShell (both SQLite index and JSONL fallback) is visible while agent commands stay hidden
    shell_sid = str(uuid.uuid4())
    shell_path = sessions / (shell_sid + ".jsonl")
    with shell_path.open("w") as f:
        write(
            f,
            dict(
                type="event_msg",
                payload=dict(
                    type="item_completed",
                    item=dict(
                        type="CommandExecution",
                        source="unified_exec_startup",
                        command=["/bin/zsh", "-lc", "ls"],
                        aggregated_output="hidden\n",
                        exit_code=0,
                    ),
                ),
            ),
        )
        write(
            f,
            dict(
                type="event_msg",
                payload=dict(
                    type="item_completed",
                    item=dict(
                        type="CommandExecution",
                        source="user_shell",
                        command=["/bin/zsh", "-lc", "1072 !320有review评论"],
                        parsed_cmd=[dict(type="unknown", cmd="1072 !320有review评论")],
                        aggregated_output="zsh:1: command not found: 1072\n",
                        exit_code=127,
                    ),
                ),
            ),
        )
    h.proc = lambda q: (123, tmp, {lock / (shell_sid + ".lock")}, None)
    with sqlite3.connect(root / "state_5.sqlite") as db:
        db.execute("insert into threads values(?,?,?,0,'cli',9)", (shell_sid, tmp, str(shell_path)))
    shell_jsonl = read("Codex")["items"]
    assert len(shell_jsonl) == 1
    assert shell_jsonl[0]["role"] == "shell"
    assert "! 1072 !320有review评论" in shell_jsonl[0]["text"]
    assert "退出码 127" in shell_jsonl[0]["text"]
    assert "command not found: 1072" in shell_jsonl[0]["text"]
    with sqlite3.connect(root / "thread_history_1.sqlite") as index:
        index.execute(
            "insert into thread_history_projection_state values(?,?)",
            (shell_sid, shell_path.stat().st_size),
        )
        index.execute(
            "insert into thread_items values(?,1,'commandExecution',?,NULL,NULL)",
            (
                shell_sid,
                json.dumps(
                    dict(
                        type="commandExecution",
                        source="unifiedExecStartup",
                        command="/bin/zsh -lc 'ls'",
                        aggregatedOutput="hidden\n",
                        exitCode=0,
                    )
                ),
            ),
        )
        index.execute(
            "insert into thread_items values(?,2,'commandExecution',?,NULL,NULL)",
            (
                shell_sid,
                json.dumps(
                    dict(
                        type="commandExecution",
                        source="userShell",
                        command="/bin/zsh -lc '1072 !320有review评论'",
                        commandActions=[dict(type="unknown", command="1072 !320有review评论")],
                        aggregatedOutput="zsh:1: command not found: 1072\n",
                        exitCode=127,
                    )
                ),
            ),
        )
    shell_idx = read("Codex")["items"]
    assert len(shell_idx) == 1
    assert shell_idx[0]["role"] == "shell"
    assert "退出码 127" in shell_idx[0]["text"]
    assert "command not found: 1072" in shell_idx[0]["text"]
    agy = h.home / ".gemini/antigravity-cli"
    (agy / "conversations").mkdir(parents=True)
    h.proc = lambda q: (123, tmp, {agy / "presence" / (sid + ".lock")}, None)
    with sqlite3.connect(agy / "conversations" / (sid + ".db")) as db:
        db.execute("create table steps(idx,step_type,step_payload,status,step_format)")
        db.execute(
            "insert into steps values(0,15,?,3,0)",
            (b"\x08\x0f\x20\x03\xa2\x01\x07\x0a\x05hello",),
        )
        db.execute("insert into steps values(1,1,zeroblob(15000000),3,0)")
    assert read("Antigravity")["items"] == [
        {"role": "assistant", "text": "hello", "id": "0"}
    ]
