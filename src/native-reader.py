"""Fixed, read-only Herdr machine.exec worker. Only public text leaves the host."""
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import unicodedata
from contextlib import closing

HOME = Path.home().resolve()
UUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
MIB = 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError()


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def checked(path):
    require(path.is_absolute() and path.resolve() == path and HOME in path.parents
            and path.is_file() and path.stat().st_uid == os.getuid())
    return path


def database(path):
    # Closed WAL-mode databases need immutable reads when no sidecars exist.
    # Recheck the snapshot after the query to detect concurrent writes.
    mode = "?mode=ro" if Path(str(path)+"-wal").exists() else "?mode=ro&immutable=1"
    db = sqlite3.connect(checked(path).as_uri() + mode, uri=True, timeout=0.12)
    db.execute("pragma trusted_schema=off")
    db.execute("pragma query_only=on")
    return closing(db)


def process(request):
    """Resolve the live foreground. Linux relays sometimes expose only a shell PID."""
    pid = request.get("pid")
    agent = request["agent"]
    files = []
    if sys.platform == "darwin":
        require(pid)
        data = subprocess.run(["/usr/sbin/lsof", "-nP", "-p", str(pid), "-Fn"],
                              capture_output=True, timeout=1, check=True).stdout
        files = [s[1:] for s in data.decode().splitlines() if s.startswith("n/")]
        cwd = request["cwd"]
        require(cwd in files)
    else:
        if not pid:
            require(agent == "Codex")
            candidates = [request["root"]]
            found = []
            for n in candidates:
                proc = Path("/proc") / str(n)
                require(proc.stat().st_uid == os.getuid())
                if (proc / "comm").read_text().strip() == "codex":
                    found.append(n)
                    continue
                children = (proc / "task" / str(n) / "children").read_text()
                candidates.extend(map(int, children.split()))
                require(len(candidates) <= 16)
            require(len(found) == 1)
            pid = found[0]
        proc = Path("/proc") / str(pid)
        require(proc.stat().st_uid == os.getuid())
        try:
            cwd = os.readlink(proc / "cwd")
        except PermissionError:
            # Some Codex builds do not publish a readable cwd. Use only
            # the parent shell's directory to narrow the reply comparison.
            require(not request.get("pid") and agent == "Codex")
            cwd = os.readlink(Path("/proc") / str(request["root"]) / "cwd")
        if agent in ("Antigravity", "Codex"):
            try:
                descriptors = list((proc / "fd").iterdir())
            except PermissionError:
                descriptors = []
            for fd in descriptors:
                try:
                    files.append(os.readlink(fd))
                except (FileNotFoundError, PermissionError):
                    pass
    return pid, cwd, files


def claude_file(pid, cwd):
    root = HOME / ".claude"
    index = checked(root / "sessions" / (str(pid) + ".json"))
    require(index.stat().st_size < 65536)
    info = json.loads(index.read_bytes())
    sid = info["sessionId"]
    require(info["pid"] == pid and info["cwd"] == cwd and UUID.fullmatch(sid))
    if sys.platform.startswith("linux") and info.get("procStart") is not None:
        started = (Path("/proc") / str(pid) / "stat").read_text().rsplit(") ", 1)[1].split()[19]
        require(str(info["procStart"]) == started)
    path, = (root / "projects").glob("*/" + sid + ".jsonl")
    return checked(path), sid


def claude(event, sid):
    role = event.get("type")
    if (event.get("sessionId") != sid or event.get("isSidechain") or event.get("isMeta")
            or event.get("isCompactSummary") or event.get("isVisibleInTranscriptOnly")
            or role not in ("user", "assistant")):
        return
    msg = event["message"]
    if msg["role"] != role:
        return
    parts = msg["content"]
    text = parts if isinstance(parts, str) else "\n".join(
        x["text"] for x in parts if x.get("type") == "text")
    if text.lstrip().startswith(("<local-command-", "<command-", "<system-reminder>",
                                "<task-notification>", "<tick>", "<teammate-message")):
        return
    return role, text


def codex(event):
    if event.get("type") != "event_msg" or event["payload"].get("type") != "item_completed":
        return
    item = event["payload"]["item"]
    if item["type"] not in ("UserMessage", "AgentMessage"):
        return
    user = item["type"] == "UserMessage"
    text = "\n".join(x["text"] for x in item["content"]
                     if x["type"] == ("text" if user else "Text"))
    return ("user" if user else "assistant"), text


def lines(path, end, size, sid=None):
    # Byte offsets stay on JSONL boundaries, even across multibyte characters.
    with path.open("rb") as stream:
        start = max(0, end - size)
        stream.seek(start)
        data = stream.read(end - start)
    require(len(data) == end - start)
    pos = len(data)
    while pos:
        last = pos - int(data[pos-1] == 10)
        prev = data.rfind(b"\n", 0, last) + 1
        if not prev and start:
            require(pos < len(data))
            return
        raw = data[prev:last]
        pos = prev
        parsed = None
        if raw.strip() and (sid or b'"item_completed"' in raw):
            event = json.loads(raw)
            parsed = claude(event, sid) if sid else codex(event)
        yield start + prev, parsed


def codex_writer(files):
    # Only an in-process writer identifies the live thread this way. Never
    # inspect the shared daemon's descriptors on behalf of a TUI client.
    root = HOME / ".codex"
    locks = [Path(x).stem for x in files if Path(x).parent == root / "thread-writer-locks"
             and x.endswith(".lock") and UUID.fullmatch(Path(x).stem)]
    if len(locks) != 1:
        return
    paths = {Path(x) for x in files if root / "sessions" in Path(x).parents
             and Path(x).name.endswith("-" + locks[0] + ".jsonl")}
    if len(paths) == 1:
        return checked(paths.pop())


def normalized(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text) if c.isalnum()).lower()


def codex_match(path, proof):
    # With a shared daemon the UI process holds no log. On a cold,
    # scrolled view require both the question and the beginning of its
    # answer. Reject a copy in an older turn, including a forked thread.
    progress = proof.startswith("turn:")
    prefix = progress or proof.startswith("pair:")
    fragment = proof.startswith("part:")
    if fragment:
        _, first, expected = proof.split(":")
        first = chr(int(first))
        budget = 16000
    latest = True
    found = False
    last_answer = None
    for _, msg in lines(path, path.stat().st_size, MIB):
        if not msg or not msg[1].strip():
            continue
        if msg[0] == "assistant":
            label = re.sub(r"\[([^\]\n]*)\]\([^\n)]*\)", r"\1", msg[1])
            plain = normalized(label)
            if fragment:
                # This fragment must be unique even across older turns or
                # forks. Only the latest public reply can be selected.
                pos = plain.find(first)
                while 0 <= pos <= len(plain) - 160:
                    budget -= 1
                    require(budget >= 0)
                    if digest(plain[pos:pos+160]) == expected:
                        require(latest and not found)
                        found = True
                    pos = plain.find(first, pos + 1)
                latest = False
                continue
            if not prefix:
                return len(plain) >= 28 and digest(plain[-28:]) == proof
            if progress:
                last_answer = plain[:48]
            elif last_answer is None:
                last_answer = plain[:96]
        else:
            if fragment:
                latest = False
                continue
            if not prefix:
                return False
            kind = "turn:" if progress else "pair:"
            if last_answer and kind + digest(normalized(msg[1]) + "\0" + last_answer) == proof:
                require(not found and latest)
                found = True
            last_answer = None
            latest = False
    return found


def source_id(pid, path):
    stat = path.stat()
    birth = None
    if sys.platform.startswith("linux"):
        proc = Path("/proc") / str(pid) / "stat"
        if proc.exists():
            birth = proc.read_text().rsplit(") ", 1)[1].split()[19]
    return digest(str((pid, birth, path.name, stat.st_dev, stat.st_ino)))


def indexed_turn(path, request, size):
    """Prove a changed turn in the same process-bound log without a TUI sample."""
    running = request.get("startedAt") is not None
    at = request.get("startedAt" if running else "stoppedAt")
    require(isinstance(at, int) and at > 0 and request.get("before") is None)
    second = at // 1000
    column = "started_at" if running else "completed_at"
    with database(HOME / ".codex/thread_history_1.sqlite") as db:
        (thread, turn, offset, status, end), = db.execute(
            "select thread_id,turn_id,rollout_byte_offset,status,rollout_end_byte_offset "
            "from thread_turns where " + column + " between ? and ? limit 2",
            (second - 1, second + 1)).fetchall()
    require(UUID.fullmatch(thread) and path.name.endswith("-"+thread+".jsonl")
            and turn and 0 <= offset < size and status == ("inProgress" if running else "completed"))
    with path.open("rb") as stream:
        stream.seek(offset)
        event = json.loads(stream.readline(8192))
        require(event["type"] == "event_msg" and event["payload"]["type"] == "task_started"
                and event["payload"]["turn_id"] == turn)
        if not running:
            require(end == size)
            stream.seek(max(0, end - MIB))
            data = stream.read(MIB)
            require(data.endswith(b"\n") and b"\n" in data[:-1])
            event = json.loads(data.rsplit(b"\n", 2)[-2])
            require(event["type"] == "event_msg" and event["payload"]["type"] == "task_complete"
                    and event["payload"]["turn_id"] == turn)
    instant = datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
    require(instant.tzinfo and abs(instant.timestamp() * 1000 - at) <= 250)


def codex_resume(pid):
    """A Linux relay may expose only the login shell cwd for a resumed TUI."""
    if not sys.platform.startswith("linux"):
        return None
    proc = Path("/proc") / str(pid)
    try:
        if (proc / "comm").read_text().strip() != "codex":
            return None
        with (proc / "cmdline").open("rb") as stream:
            raw = stream.read(8193)
        if len(raw) > 8192 or not raw.endswith(b"\0"):
            return None
        args = raw[:-1].decode().split("\0")
    except (OSError, UnicodeError):
        return None
    if len(args) not in (3, 5) or os.path.basename(args[0]) != "codex" or args[1] != "resume":
        return None
    if len(args) == 5 and (args[2] not in ("-C", "--cd") or not os.path.isabs(args[3])):
        return None
    return args[-1] if UUID.fullmatch(args[-1]) else None


def codex_file(cwd, proof, pid, locator):
    require(proof or locator)
    # A resume ID adds one candidate, never authority. /new may have changed
    # the thread since startup. Require the same proof or process-bound locator
    # as before and reject ambiguous matches across both directories.
    resume = codex_resume(pid)
    root = HOME / ".codex"
    with database(root / "state_5.sqlite") as db:
        source = "source='cli'"
        if "originator" in [r[1] for r in db.execute("pragma table_info(threads)")]:
            source = "(source='cli' or (source='vscode' and originator='codex-tui'))"
        candidates = db.execute(
            "select id,rollout_path from threads where (cwd=? or id=?) and archived=0 and "
            + source + " limit 26", (cwd, resume)).fetchall()
    require(0 < len(candidates) <= (25 if resume else 24))
    matches = []
    for sid, raw in candidates:
        path = Path(raw)
        require(UUID.fullmatch(sid) and path.name.endswith("-"+sid+".jsonl")
                and root / "sessions" in path.parents)
        if not path.exists():
            continue
        checked(path)
        if (source_id(pid, path) == locator if locator else codex_match(path, proof)):
            matches.append(path)
    path, = matches
    return path


def fields(data):
    """Read only the supported protobuf wire types, without recursive decoding."""
    i = 0

    def varint():
        nonlocal i
        result = 0
        for shift in range(0, 70, 7):
            x = data[i]
            i += 1
            result |= (x & 127) << shift
            if x < 128:
                return result
        raise ValueError()

    while i < len(data):
        tag = varint()
        key, wire = tag >> 3, tag & 7
        require(key)
        if wire == 0:
            yield key, varint()
        elif wire in (1, 5):
            i += 8 if wire == 1 else 4
        elif wire == 2:
            length = varint()
            yield key, data[i:i+length]
            i += length
        else:
            raise ValueError()
        require(i <= len(data))


def agy_file(files):
    root = HOME / ".gemini" / "antigravity-cli"
    sid, = [Path(x).stem for x in files if Path(x).parent == root / "presence"
            and x.endswith(".lock") and UUID.fullmatch(Path(x).stem)]
    return checked(root / "conversations" / (sid + ".db"))


def steps(db, end):
    # Type 14 = user input, 15 = planner response. Never export thought,
    # tool calls, tool output, permission details, images or prompt metadata.
    total = 0
    query = ("select idx,step_type,step_payload,step_format from steps "
             "where idx<? and step_type in (14,15) and status=3 order by idx desc")
    for idx, kind, payload, fmt in db.execute(query, (end,)):
        total += len(payload)
        if total > 16 * MIB:
            return
        step = dict(fields(payload))
        require(fmt == 0 and step[1] == kind and step[4] == 3)
        user = kind == 14
        body = dict(fields(step[19 if user else 20]))
        value = body.get(2 if user else 1, b"")
        yield idx, ("user" if user else "assistant", value.decode("utf-8"))
    # The earliest visible step may follow hidden steps or compaction.
    yield 0, None


def page(records, end):
    messages = []
    left = 140000
    pos = end
    for prev, msg in records:
        if msg and msg[1].strip():
            text = msg[1].strip()
            if len(text) > left or len(messages) >= 80:
                break
            messages.append({"role": msg[0], "text": text})
            left -= len(text)
        pos = prev
    require(pos < end)
    return {"messages": messages[::-1], "before": pos}


def read(request):
    pid, cwd, files = process(request)
    agent = request["agent"]
    sid = None
    direct = True
    if agent == "Antigravity":
        path = agy_file(files)
    elif agent == "Claude Code":
        path, sid = claude_file(pid, cwd)
    else:
        require(agent == "Codex")
        path = codex_writer(files)
        direct = path is not None
        if not direct:
            path = codex_file(cwd, request.get("proof"), pid, request.get("locator"))
    stat = path.stat()
    before = request.get("before")
    if agent == "Antigravity":
        with database(path) as db:
            db.execute("begin")
            require(db.execute("select cascade_id from trajectory_meta limit 2").fetchall() == [(path.stem,)])
            end = db.execute("select max(idx)+1 from steps").fetchone()[0]
            require(before is None or 0 < before < end)
            result = page(steps(db, before or end), before or end)
    else:
        end = stat.st_size
        require(before is None or 0 < before < end)
        result = page(lines(path, before or end, (16 if before else 4) * MIB, sid), before or end)
    require(stat.st_ino == path.stat().st_ino and stat.st_mtime_ns == path.stat().st_mtime_ns)
    if not direct:
        # Persist only digests. A different user turn or a rewritten log
        # invalidates inferred bindings, including after a service restart.
        anchor = None
        for offset, msg in lines(path, end, 4 * MIB):
            if msg and msg[0] == "user":
                anchor = digest(str(offset) + ":" + msg[1])
                break
        if not anchor:
            anchor = digest(str((stat.st_size, stat.st_mtime_ns)))
        if request.get("locator") and (request.get("advance") or anchor != request.get("anchor")):
            indexed_turn(path, request, end)
            result["indexed"] = True
        result["anchor"] = anchor
        current_pid, current_cwd, current_files = process(request)
        require(current_pid == pid and current_cwd == cwd and not codex_writer(current_files))
    if direct:
        # A switch or /clear between locating the session and reading it
        # invalidates even a perfectly consistent snapshot of the old file.
        current_pid, current_cwd, current_files = process(request)
        require(current_pid == pid and current_cwd == cwd)
        if agent == "Claude Code":
            require(claude_file(pid, cwd) == (path, sid))
        elif agent == "Antigravity":
            require(agy_file(current_files) == path)
        else:
            require(codex_writer(current_files) == path)
        result["direct"] = True
    result["source"] = source_id(pid, path)
    require(stat.st_ino == path.stat().st_ino and stat.st_mtime_ns == path.stat().st_mtime_ns)
    result["binding"] = digest(str((pid, path.name, stat.st_ino, stat.st_mtime_ns, end)))
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(read(json.load(sys.stdin)), ensure_ascii=False))
    except Exception:
        # Never put private paths, SQL errors or message content in diagnostics.
        print("null")
