import json
import os
import sqlite3
import sys
from pathlib import Path

data = json.load(sys.stdin)
with sqlite3.connect(Path(__file__).with_name("bindings.sqlite")) as db:
    db.execute("create table if not exists events (terminal, sid, event)")
    db.execute(
        "insert into events values (?,?,?)",
        (os.getenv("HC_TERMINAL_ID"), data["session_id"], data["hook_event_name"]),
    )
