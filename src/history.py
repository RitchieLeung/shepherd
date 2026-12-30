"""Read only visible conversation messages from the foreground CLI's own history."""

from datetime import datetime
import json
import os
import re
import shlex
import sys
import sqlite3
import subprocess
import hashlib
import uuid
import unicodedata
from pathlib import Path
from contextlib import closing

home = Path.home().resolve()
procfs = Path("/proc")


def check(ok):
    if not ok:
        raise ValueError()


def valid(s):
    try:
        return str(uuid.UUID(s)) == s
    except (ValueError, TypeError, AttributeError):
        return False


def safe(p, root):
    check(
        root in p.parents
        and p.resolve() == p
        and p.stat().st_uid == os.getuid()
        and p.is_file()
    )
    return p


def db(p, root):
    mode = "?mode=ro" if Path(str(p) + "-wal").exists() else "?mode=ro&immutable=1"
    conn = sqlite3.connect(safe(p, root).as_uri() + mode, uri=True, timeout=0.3)
    conn.execute("pragma trusted_schema=off")
    conn.execute("pragma query_only=on")
    return closing(conn)


def held_locks(pid, folder):
    """Match a live whole-file writer to a provider lock by device and inode."""
    owned = set()
    try:
        with (procfs / "locks").open() as table:
            for line in table:
                fields = line.split()
                if (
                    len(fields) != 8
                    or fields[1:5] != ["FLOCK", "ADVISORY", "WRITE", str(pid)]
                    or fields[6:] != ["0", "EOF"]
                ):
                    continue
                try:
                    major, minor, ino = fields[5].split(":")
                    owned.add((int(major, 16), int(minor, 16), int(ino)))
                except ValueError:
                    continue
        if not owned or folder.resolve() != folder:
            return set()
        result = set()
        for path in folder.glob("*.lock"):
            if not valid(path.stem):
                continue
            try:
                st = path.lstat()
            except FileNotFoundError:
                continue
            if (
                st.st_uid == os.getuid()
                and st.st_nlink == 1
                and (os.major(st.st_dev), os.minor(st.st_dev), st.st_ino) in owned
                and path.is_file()
                and not path.is_symlink()
            ):
                result.add(path)
        return result
    except OSError:
        return set()


VALUE_FLAGS = {
    "-C",
    "--cd",
    "-m",
    "--model",
    "-c",
    "--config",
    "-p",
    "--profile",
    "-s",
    "--sandbox",
    "-a",
    "--ask-for-approval",
    "-i",
    "--image",
}


def extract_resume(args):
    if len(args) < 3:
        return None
    try:
        idx = args.index("resume", 1)
    except ValueError:
        return None
    tail = [a for a in args[idx + 1 :] if a]
    for arg in tail:
        if valid(arg):
            return arg
    i = 0
    while i < len(tail):
        arg = tail[i]
        if arg in VALUE_FLAGS:
            i += 2
            continue
        if arg.startswith("-"):
            i += 1
            continue
        return arg
    return None


def proc(q):
    pid = q["pid"]
    cwd = q["cwd"]
    paths = []
    resume = q["resume"]
    if sys.platform == "darwin":
        check(pid)
        out = subprocess.check_output(
            ["/usr/sbin/lsof", "-nP", "-p", str(pid), "-Fn"], timeout=2
        )
        paths = [
            Path(line[1:])
            for line in out.decode("utf-8", "replace").splitlines()
            if line.startswith("n/")
        ]
        cwd_path = Path(cwd)
        check(cwd_path in paths or cwd_path.resolve() in paths)
    else:
        if not pid:
            name = {"Codex": "codex", "Antigravity": "agy", "Claude Code": "claude"}[
                q["app"]
            ]
            ids, matches = [q["root"]], []
            for n in ids:
                d = procfs / str(n)
                check(d.stat().st_uid == os.getuid() and len(ids) < 48)
                if (d / "comm").read_text().strip() == name:
                    matches.append(n)
                else:
                    ids.extend(
                        map(int, (d / "task" / str(n) / "children").read_text().split())
                    )
            (pid,) = matches
        d = procfs / str(pid)
        check(d.stat().st_uid == os.getuid())
        if q["app"] == "Codex":
            args = (
                (d / "cmdline")
                .read_bytes()
                .rstrip(b"\0")
                .decode("utf-8", "replace")
                .split("\0")
            )
            found = extract_resume(args)
            if found:
                resume = found
        try:
            cwd = os.readlink(d / "cwd")
        except PermissionError:
            # Core may know only the parent shell. Its cwd is not the CLI's.
            cwd = None
        if q["app"] != "Claude Code":
            folder = (
                home / ".codex/thread-writer-locks"
                if q["app"] == "Codex"
                else home / ".gemini/antigravity-cli/presence"
            )
            if cwd is not None:
                try:
                    for f in (d / "fd").iterdir():
                        try:
                            paths.append(Path(os.readlink(f)))
                        except OSError:
                            pass
                except PermissionError:
                    pass
            if not any(p.parent == folder and p.suffix == ".lock" for p in paths):
                paths = held_locks(pid, folder)
            if not paths and cwd is None:
                cwd = q["cwd"]
    return pid, cwd, set(paths), resume


def records(f, end):
    """Walk JSONL backwards, keeping byte cursors and skipping oversized rows.

    A single snapshot can outweigh the whole page of messages. Bound memory
    per record instead of treating a fixed number of trailing bytes as a page.
    """
    f.seek(0, 2)
    pos = min(f.tell(), end)
    suffix = b""
    while pos:
        start = max(0, pos - 256 * 1024)
        f.seek(start)
        block = f.read(pos - start)
        check(len(block) == pos - start)
        right = len(block)
        while True:
            sep = block.rfind(b"\n", 0, right)
            if suffix is not None:
                if right - sep - 1 + len(suffix) > 3000000:
                    suffix = None
                else:
                    suffix = block[sep + 1 : right] + suffix
            if sep < 0 and start:
                break
            if suffix:
                try:
                    item = json.loads(suffix)
                    if isinstance(item, dict):
                        yield start + sep + 1, item
                except (ValueError, UnicodeError):
                    pass
            suffix = b""
            if sep < 0:
                break
            right = sep
        pos = start


def compact_marker(start, end):
    label = "上下文已压缩"
    if isinstance(start, int) and isinstance(end, int) and end > start:
        label += f" · 耗时 {max(1, round((end - start) / 1000))} 秒"
    return ["compact", label]


def unwrap_shell_command(cmd, actions=None):
    if isinstance(actions, list) and len(actions) == 1 and isinstance(actions[0], dict):
        raw = actions[0].get("command") or actions[0].get("cmd")
        if isinstance(raw, str) and raw.strip():
            return raw.strip()
    if isinstance(cmd, list) and cmd:
        if len(cmd) >= 3 and isinstance(cmd[-2], str) and cmd[-2] in ("-c", "-lc"):
            return str(cmd[-1]).strip()
        return " ".join(str(x) for x in cmd).strip()
    if isinstance(cmd, str):
        s = cmd.strip()
        try:
            parts = shlex.split(s)
            if len(parts) >= 3 and parts[-2] in ("-c", "-lc"):
                return parts[-1].strip()
        except ValueError:
            pass
        return s
    return ""


def format_user_shell(cmd, output=None, exit_code=None):
    cmd = (cmd or "").strip()
    if not cmd:
        return None
    head = f"! {cmd}"
    if isinstance(exit_code, int) and exit_code != 0:
        head += f"  (退出码 {exit_code})"
    out = (output or "").strip("\r\n")
    if out:
        return ["shell", head + "\n" + out[:40000]]
    return ["shell", head]


def claude_bash_message(text):
    m = re.fullmatch(r"\s*<bash-input>(.*?)</bash-input>\s*", text, re.S)
    if m:
        return format_user_shell(m.group(1))
    if "<bash-stdout>" in text or "<bash-stderr>" in text:
        chunks = []
        for tag in ("bash-stdout", "bash-stderr"):
            for part in re.findall(rf"<{tag}>(.*?)</{tag}>", text, re.S):
                cleaned = part.strip("\r\n")
                if cleaned:
                    chunks.append(cleaned)
        if chunks:
            return ["shell", "\n".join(chunks)[:40000]]
        return None
    return False


def message(e, app, sid):
    if app == "Claude Code":
        if (
            e.get("type") == "system"
            and e.get("subtype") == "compact_boundary"
            and e.get("sessionId") == sid
            and not e.get("isSidechain")
        ):
            return ["compact", "上下文已压缩"]
        role = e.get("type")
        if (
            role not in ["user", "assistant"]
            or e.get("sessionId") != sid
            or any(
                e.get(k)
                for k in [
                    "isMeta",
                    "isSidechain",
                    "isCompactSummary",
                    "isVisibleInTranscriptOnly",
                ]
            )
        ):
            return
        msg = e.get("message", {})
        if msg.get("role") != role:
            return
        parts = msg.get("content", [])
        text = (
            parts
            if isinstance(parts, str)
            else "\n".join(x["text"] for x in parts if x.get("type") == "text")
        )
        if role == "user":
            bash = claude_bash_message(text)
            if bash is not False:
                return bash
        if text.startswith(
            ("<local-command-", "<command-", "<system-reminder>", "<task-notification>")
        ):
            return
    else:
        if e.get("type") != "event_msg":
            return
        payload = e.get("payload", {})
        if payload.get("type") != "item_completed":
            return
        item = payload.get("item", {})
        if item.get("type") == "ContextCompaction":
            return compact_marker(
                payload.get("started_at_ms"), payload.get("completed_at_ms")
            )
        if item.get("type") == "CommandExecution" and item.get("source") == "user_shell":
            cmd = unwrap_shell_command(item.get("command"), item.get("parsed_cmd"))
            return format_user_shell(
                cmd, item.get("aggregated_output"), item.get("exit_code")
            )
        role = {"AgentMessage": "assistant", "UserMessage": "user"}.get(
            item.get("type")
        )
        if not role:
            return
        text = "\n".join(
            part["text"]
            for part in item.get("content", [])
            if part.get("type") in ["text", "Text"]
        )
    if text.strip():
        return [role, text]


def signature(s):
    return "".join(x for x in unicodedata.normalize("NFKC", s).lower() if x.isalnum())


def indexed(path, end):
    """Use the CLI's public message projection only when caught up with this file."""
    root = home / ".codex"
    sid = path.stem[-36:]
    try:
        with db(root / "thread_history_1.sqlite", root) as conn:
            conn.execute("BEGIN")
            row = conn.execute(
                "SELECT next_rollout_byte_offset FROM thread_history_projection_state WHERE thread_id=?",
                (sid,),
            ).fetchone()
            if not row or row[0] != path.stat().st_size:
                return None
            result = []
            columns = {
                col[1] for col in conn.execute("pragma table_info(thread_items)")
            }
            timing = (
                "started_at_ms,completed_at_ms"
                if {"started_at_ms", "completed_at_ms"} <= columns
                else "NULL,NULL"
            )
            for n, kind, raw, start, finish in conn.execute(
                f"SELECT rollout_ordinal,item_type,item_json,{timing} FROM thread_items "
                "WHERE thread_id=? AND rollout_ordinal<? "
                "AND (item_type IN ('userMessage','agentMessage','contextCompaction') "
                "OR (item_type='commandExecution' AND json_extract(item_json,'$.source')='userShell')) "
                "ORDER BY rollout_ordinal DESC",
                (sid, end),
            ):
                item = json.loads(raw)
                check(kind == item["type"])
                if kind == "contextCompaction":
                    if not finish:
                        continue
                    role, text = compact_marker(start, finish)
                elif kind == "commandExecution":
                    if item.get("source") != "userShell":
                        continue
                    cmd = unwrap_shell_command(
                        item.get("command"), item.get("commandActions")
                    )
                    shell_msg = format_user_shell(
                        cmd, item.get("aggregatedOutput"), item.get("exitCode")
                    )
                    if not shell_msg:
                        continue
                    role, text = shell_msg
                elif kind == "agentMessage":
                    role, text = "assistant", item["text"]
                else:
                    role = "user"
                    text = "\n".join(
                        a["text"] for a in item["content"] if a.get("type") == "text"
                    )
                if text.strip():
                    result.append((n, [role, text[:150000]]))
                    if len(result) >= 41:
                        break
            return result or None
    except (sqlite3.Error, OSError, KeyError, ValueError, TypeError, AttributeError):
        return None


def codex_tail_model(path):
    try:
        with path.open("rb") as f:
            f.seek(0, 2)
            size = f.tell()
            start = max(0, size - 256 * 1024)
            f.seek(start)
            chunk = f.read(size - start)
        for line in reversed(chunk.splitlines()):
            if b'"turn_context"' not in line:
                continue
            item = json.loads(line)
            if item.get("type") == "turn_context":
                m = item.get("payload", {}).get("model")
                if isinstance(m, str) and m:
                    return m
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def codex_messages(path, page):
    if page:
        yield from page
        return
    with path.open("rb") as f:
        for off, e in records(f, 2**60):
            m = message(e, "Codex", path.stem[-36:])
            if m:
                yield off, m


def same_event(event, changed):
    # Both events are stamped on the CLI host. Reject delayed/replayed events.
    try:
        when = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
        return (
            when.tzinfo is not None and abs(when.timestamp() * 1000 - changed) <= 1000
        )
    except (KeyError, ValueError, AttributeError, OverflowError):
        return False


def started_turn(path, changed):
    """Seek straight to the current turn, even in a very large rollout."""
    root = home / ".codex"
    try:
        with db(root / "thread_history_1.sqlite", root) as conn:
            row = conn.execute(
                "SELECT turn_id,rollout_byte_offset,status FROM thread_turns t "
                "JOIN thread_history_projection_state p USING(thread_id) "
                "WHERE t.thread_id=? AND p.next_rollout_byte_offset=? "
                "ORDER BY t.rollout_ordinal DESC LIMIT 1",
                (path.stem[-36:], path.stat().st_size),
            ).fetchone()
        if not row or row[2] != "inProgress":
            return False
        with path.open("rb") as f:
            f.seek(row[1])
            event = json.loads(f.readline(65536))
        payload = event.get("payload", {})
        return (
            event.get("type") == "event_msg"
            and payload.get("type") == "task_started"
            and payload.get("turn_id") == row[0]
            and same_event(event, changed)
        )
    except (
        sqlite3.Error,
        OSError,
        ValueError,
        TypeError,
        AttributeError,
        OverflowError,
    ):
        return False


def completed_turn(path, changed):
    """Corroborate a resume id with the last turn, not the file mtime."""
    with path.open("rb") as f:
        for _, e in records(f, 2**60):
            if e.get("type") != "event_msg":
                continue
            kind = e.get("payload", {}).get("type")
            if kind in ("task_started", "turn_aborted"):
                return False
            if kind == "task_complete":
                return same_event(e, changed)
    return False


def tui_start_ms(files, root):
    # Only stat the foreground TUI's original .1.log. Its contents are private
    # and its UUID identifies the client process, not the conversation.
    # Long-lived TUIs rotate to <uuid>.2.log, <uuid>.3.log, etc.; always resolve
    # back to <uuid>.1.log for the original launch timestamp.
    client_ids = set()
    for path in files:
        if path.parent != root / "log/tui" or not path.name.endswith(".log"):
            continue
        parts = path.name[:-4].rsplit(".", 1)
        if len(parts) == 2 and parts[1].isdigit() and int(parts[1]) >= 1 and valid(parts[0]):
            client_ids.add(parts[0])
    if len(client_ids) == 1:
        (cid,) = client_ids
        first = root / "log/tui" / f"{cid}.1.log"
        if first.exists():
            birth = getattr(safe(first, root).stat(), "st_birthtime", None)
            if birth:
                return round(birth * 1000)


def connected_writers(pid, root):
    """Find the daemon's writers only if it is this TUI's Unix socket peer."""
    info = safe(root / "app-server-daemon/daemon.pid", root)
    daemon = json.loads(info.read_bytes())["pid"]
    check(type(daemon) is int and daemon > 0 and daemon != pid)
    out = subprocess.check_output(
        ["/usr/sbin/lsof", "-nP", "-p", f"{pid},{daemon}", "-Fpcftdn"], timeout=2
    )
    peers, sockets, writers = set(), set(), set()
    owner = kind = device = None
    for line in out.decode().splitlines():
        field, value = line[:1], line[1:]
        if field == "p":
            owner = int(value)
        elif field == "c":
            check(value == "codex")
        elif field == "f":
            kind = device = None
        elif field == "t":
            kind = value
        elif field == "d":
            device = value
        elif field == "n" and kind == "unix":
            if owner == pid and value.startswith("->0x"):
                peers.add(value[2:])
            elif owner == daemon and device:
                sockets.add(device)
        elif field == "n" and owner == daemon and kind == "REG":
            path = Path(value)
            if (
                path.parent == root / "thread-writer-locks"
                and path.suffix == ".lock"
                and valid(path.stem)
            ):
                writers.add(path.stem)
    check(peers & sockets and 0 < len(writers) <= 512)
    return writers


def daemon_thread(conn, root, cwd, files, resume, q):
    """A socket identifies a server, never a thread. Require independent evidence."""
    try:
        changed = q.get("changed")
        check(isinstance(changed, int) and changed > 0)
        writers = connected_writers(q["pid"], root)
        marks = ",".join("?" for _ in writers)
        rows = conn.execute(
            f"select id,rollout_path,cwd,source,archived,updated_at_ms from threads where id in ({marks})",
            tuple(writers),
        ).fetchall()
        # /new may already hold a writer before registering the new thread.
        check(len(rows) == len(writers))
        roots = [
            r for r in rows if r[2] == cwd and r[3] in ("cli", "vscode") and not r[4]
        ]
        # With several primary writers, require a unique completion in
        # addition to the client's own launch. Never pick the newest thread.
        if len(roots) > 1:
            check(q["state"] == "done")
            roots = [r for r in roots if abs(r[5] - changed) <= 1000]
        (row,) = roots
        sid, raw = row[:2]
        if resume is not None:
            check(valid(resume) and resume == sid)
        else:
            launch = tui_start_ms(files, root)
            check(launch is not None)
            # Include other processes, even those not sharing this daemon.
            starts = conn.execute(
                "select id from threads where cwd=? and source in ('cli','vscode') "
                "and originator='codex-tui' and created_at_ms between ? and ? limit 2",
                (cwd, launch - 1000, launch + 1000),
            ).fetchall()
            check(starts == [(sid,)])
        path = safe(Path(raw), root / "sessions")
        check(path.name.endswith(sid + ".jsonl"))
        if q["state"] == "working":
            check(started_turn(path, changed))
        elif q["state"] == "done":
            check(completed_turn(path, changed))
        else:
            # Marking a turn as seen replaces Core's completion timestamp.
            check(q["state"] == "idle" and q.get("seen") and q.get("turn", 0) > 0)
            check(row[5] <= changed + 1000 and completed_turn(path, row[5]))
        return path
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        sqlite3.Error,
        subprocess.SubprocessError,
    ):
        return None


def codex(cwd, files, resume, q):
    root = home / ".codex"
    direct = {
        x.stem
        for x in files
        if x.parent == root / "thread-writer-locks"
        and x.suffix == ".lock"
        and valid(x.stem)
    }

    def resolve(sid, raw):
        path = safe(Path(raw), root / "sessions")
        check(path.name.endswith(sid + ".jsonl"))
        return path

    with db(root / "state_5.sqlite", root) as conn:
        if direct:
            # Subagents and temporary writers also have locks. Only registered
            # primary threads held by this foreground process are candidates.
            check(len(direct) <= 512)
            marks = ",".join("?" for _ in direct)
            roots = conn.execute(
                f"select id,rollout_path from threads where id in ({marks}) "
                "and archived=0 and source in ('cli','vscode')",
                tuple(direct),
            ).fetchall()
            check(roots)
            if len(roots) == 1:
                path = resolve(*roots[0])
                return path, indexed(path, 2**60)
        # A shared daemon owns the locks. The original resume id may be stale
        # after /new, so also require a matching directory and a live turn event.
        changed = q.get("changed")
        if not direct and valid(resume) and isinstance(changed, int) and changed > 0:
            state = q.get("state")
            query = (
                "select id,rollout_path from threads where cwd=? and archived=0 "
                "and source in ('cli','vscode') "
            )
            if state == "working":
                row = conn.execute(query + "and id=?", (cwd, resume)).fetchone()
                if row:
                    path = resolve(*row)
                    if started_turn(path, changed):
                        return path, indexed(path, 2**60)
            elif state == "done" or (state == "idle" and q.get("turn", 0) > 0):
                candidates = conn.execute(
                    query + "and updated_at between ? and ? limit 2",
                    (cwd, changed // 1000 - 1, changed // 1000 + 1),
                ).fetchall()
                if len(candidates) == 1 and candidates[0][0] == resume:
                    path = resolve(*candidates[0])
                    if completed_turn(path, changed):
                        return path, indexed(path, 2**60)

        if not direct and sys.platform == "darwin" and q.get("pid"):
            path = daemon_thread(conn, root, cwd, files, resume, q)
            if path:
                return path, indexed(path, 2**60)

        # Last resort: compare only provider messages, never classify VT rows.
        if "screen" not in q:
            return None
        screen = q["screen"]
        view = signature(screen)
        check(len(view) >= 32)
        origin = (
            "or (source='vscode' and originator='codex-tui')"
            if any(
                x[1] == "originator" for x in conn.execute("pragma table_info(threads)")
            )
            else ""
        )
        rows = (
            roots
            if direct
            else conn.execute(
                f"select id,rollout_path from threads where (cwd=? or id=?) and archived=0 and (id=? or source=? {origin}) order by updated_at desc limit 16",
                (
                    cwd,
                    resume if valid(resume) else "",
                    resume if valid(resume) else "",
                    "cli",
                ),
            ).fetchall()
        )
        hits = []
        for sid, raw in rows:
            p = Path(raw)
            if not valid(sid) or not p.name.endswith(sid + ".jsonl") or not p.exists():
                continue
            safe(p, root / "sessions")
            page = indexed(p, 2**60)
            for _, m in codex_messages(p, page):
                if m[0] in ("compact", "shell"):
                    continue
                # TUI renders Markdown links [label](url) without showing the raw URL.
                visible = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", m[1])
                candidates = [signature(m[1])]
                vis_sig = signature(visible)
                if vis_sig != candidates[0]:
                    candidates.append(vis_sig)
                matched = False
                for s in candidates:
                    width = 48 if len(s) >= 48 else 32
                    if len(s) >= width and any(
                        s[i : i + width] in view
                        for i in range(0, len(s) - width + 1, width // 2)
                    ):
                        matched = True
                        break
                if matched:
                    hits.append((p, page))
                    break
                if m[0] == "user":
                    break
        (hit,) = hits
        return hit


def proto(buf):
    it = iter(buf)

    def num(first):
        val = first & 127
        for n in range(1, 11):
            if first < 128:
                return val
            first = next(it)
            val |= (first & 127) << (7 * n)
        raise ValueError()

    import itertools

    result = {}
    for b in it:
        k, w = divmod(num(b), 8)
        if w == 0:
            result[k] = num(next(it))
        else:
            check(w in (1, 2, 5))
            length = num(next(it)) if w == 2 else (8 if w == 1 else 4)
            check(length <= len(buf))
            data = bytes(itertools.islice(it, length))
            check(len(data) == length)
            if w == 2:
                result[k] = data
    return result


def history(q):
    app = q["app"]
    page = None
    pid, cwd, files, resume = proc(q)
    if app == "Antigravity":
        root = home / ".gemini" / "antigravity-cli"
        (sid,) = [
            p.stem
            for p in files
            if p.parent == root / "presence" and p.suffix == ".lock" and valid(p.stem)
        ]
        path = safe(root / "conversations" / (sid + ".db"), root)
    elif app == "Claude Code":
        root = home / ".claude"
        info = json.loads(
            safe(root / "sessions" / (str(pid) + ".json"), root).read_bytes()
        )
        sid = info["sessionId"]
        check(valid(sid) and info["pid"] == pid)
        has_start = sys.platform == "linux" and info.get("procStart") is not None
        check(has_start if cwd is None else info["cwd"] == cwd)
        if has_start:
            stat = (procfs / str(pid) / "stat").read_text()
            check(str(info["procStart"]) == stat.rsplit(")", 1)[1].split()[19])
        candidates = list((root / "projects").glob("*/" + sid + ".jsonl"))
        if len(candidates) > 1 and info.get("cwd"):
            expected_cwd = info["cwd"]
            matched = []
            for cand in candidates:
                try:
                    safe(cand, root / "projects")
                    with cand.open("rb") as f:
                        for _ in range(16):
                            raw = f.readline(65536)
                            if not raw:
                                break
                            row = json.loads(raw)
                            if isinstance(row, dict) and row.get("cwd") == expected_cwd:
                                matched.append(cand)
                                break
                except (OSError, ValueError):
                    continue
            candidates = matched
        (path,) = candidates
        safe(path, root / "projects")
    else:
        binding = codex(cwd, files, resume, q)
        if binding is None:
            return {"needsScreen": True}
        path, page = binding
        sid = path.stem[-36:]
    # A byte position must never be interpreted as a projection ordinal.
    source = "index" if page else "file"
    key = hashlib.sha256((str(pid) + str(path) + source).encode()).hexdigest()[:24]
    check(not q["before"] or q["key"] == key)
    end = q["before"] or 2**60
    items = []
    more = None
    total = 0
    model = None

    def add(n, m):
        nonlocal total, more
        if not m or not m[1].strip():
            return False
        text = m[1][:150000]
        total += len(text)
        items.append({"id": str(n), "role": m[0], "text": text})
        if len(items) >= 40 or total >= 200000:
            more = n or None
            return True

    if app == "Antigravity":
        with db(path, root) as conn:
            sql = "SELECT idx,step_type,step_payload FROM steps WHERE status=3 AND step_format=0 AND step_type IN (14,15) AND idx<? ORDER BY idx DESC LIMIT 600"
            for n, k, payload in conn.execute(sql, (end,)):
                step = proto(payload)
                if step.get(1) != k or step.get(4) != 3:
                    continue
                body = proto(step.get(19 if k == 14 else 20, b""))
                text = body.get(2 if k == 14 else 1, b"").decode("utf-8", "replace")
                if add(n, ["user" if k == 14 else "assistant", text]):
                    break
    elif page:
        if q["before"]:
            page = indexed(path, end)
            check(page)
        else:
            model = codex_tail_model(path)
        for i, (n, m) in enumerate(page):
            if add(n, m):
                if i + 1 == len(page):
                    more = None
                break
    else:
        with path.open("rb") as f:
            for n, e in records(f, end):
                if not model:
                    if e.get("type") == "turn_context":
                        model = e["payload"].get("model")
                    elif app == "Claude Code" and e.get("type") == "assistant":
                        model = e.get("message", {}).get("model")
                if add(n, message(e, app, sid)):
                    break
    return dict(key=key, items=items[::-1], before=more, model=model)


if __name__ == "__main__":
    try:
        print(json.dumps(history(json.load(sys.stdin)), ensure_ascii=False))
    except Exception as exc:
        if os.environ.get("SHEPHERD_DEBUG") == "1":
            print(f"[history.py] {type(exc).__name__}: {exc}", file=sys.stderr)
        print("null")
