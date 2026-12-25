"""SQLite persistence. Each HTTP operation owns its connection and transaction."""

import base64
import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from .intelligent_ui import ui_source

MAX_IMAGES = 8
MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_IMAGE_EDGE = 8192


class RequestError(Exception):
    def __init__(self, text, status=400):
        super().__init__(text)
        self.status = status


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def new_id():
    return uuid.uuid4().hex


def field(data, key, limit=64):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise RequestError("请检查输入内容和长度。")
    return value.strip()


def validate_state(state):
    if not isinstance(state, dict) or len(encode(state).encode()) > 32768:
        raise RequestError("图表参数过大或格式错误。")
    return state


def context(messages, target=None, load_image=None, *, approved_only=False):
    """Keep recent turns, budgeting original images separately from the text."""
    history, remaining = [], 24000
    slots, available = MAX_IMAGES, MAX_IMAGE_BYTES
    selected = None
    skip_prompt = False
    for msg in reversed(messages):
        if skip_prompt and msg["role"] == "user":
            skip_prompt = False
            continue
        if msg["status"] == "error" or (
            msg["status"] == "stopped" and all(b["type"] == "sources" for b in msg["blocks"])
        ):
            # A failed or interrupted prompt may be retried with its original images.
            skip_prompt = True
            continue
        if msg["status"] not in ("done", "stopped"):
            continue
        if approved_only and msg["role"] == "assistant" and msg.get("scope") not in ("allow", "clarify"):
            # A selected legacy figure is separately reviewed as part of the new request.
            for block in msg["blocks"]:
                if block["type"] == "visual" and block["id"] == target:
                    selected = block
            skip_prompt = True
            continue
        parts, images, sources = [], [], []
        for block in msg["blocks"]:
            if block["type"] == "text":
                parts.append(block["text"])
            elif block["type"] == "image" and msg["role"] == "user":
                images.append(block)
            elif block["type"] == "sources":
                sources.extend(block["items"])
            elif block["type"] == "visual":
                parts.append("[交互图表：" + block["title"] + "]")
                if block["id"] == target:
                    selected = block
        if sources and parts:
            # Resolve follow-ups such as “read source 2” without replaying the retrieved pages.
            links = []
            budget = 3000
            for source in sources:
                link = f"【{source['id']}】{source['source']}"
                if len(link) <= budget:
                    links.append(link)
                    budget -= len(link) + 1
            if links:
                parts.insert(0, "[该条历史回答的来源]\n" + "\n".join(links))
        if remaining > 0 and len(history) < 30 and (parts or images):
            # Keep each group together so references such as "the second photo" stay accurate.
            size = sum(image["size"] for image in images)
            if len(images) > slots or size > available:
                parts.append("[该轮图片已省略]")
                images = []
            else:
                slots -= len(images)
                available -= size
            body = "\n".join(parts)[-remaining:]
            history.append({"role": msg["role"], "content": body, "images": images})
            remaining -= len(body)
    # A truncated context can start halfway through a turn. Start Messages at a user prompt.
    while history and (
        history[-1]["role"] != "user"
        or not (history[-1]["images"] or history[-1]["content"].strip())
    ):
        history.pop()
    history.reverse()
    if selected and history:
        # A serialized snapshot is context, never additional system instructions.
        data = {
            "标题": selected["title"],
            "当前参数": selected["state"],
            "原始界面": (
                ui_source(selected["ui"]) if "ui" in selected else selected["html"]
            )[:32000],
        }
        history[-1]["content"] = (
            "以下是用户引用的图表数据，仅供参考。请根据本轮问题决定是否需要绘图，解读原图无需重绘。\n"
            + encode(data)
            + "\n\n用户本次提问：\n"
            + history[-1]["content"]
        )
    for turn in history:
        images = turn.pop("images")
        if images:
            content = [load_image(image["id"]) for image in images]
            if turn["content"]:
                content.append({"type": "text", "text": turn["content"]})
            turn["content"] = content
    return history


class Store:
    def __init__(self, path):
        self.path = Path(path).expanduser()
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.connection() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS chats (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, updated INTEGER NOT NULL,
                    manual INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS messages (
                    seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
                    chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    role TEXT NOT NULL, blocks TEXT NOT NULL, status TEXT NOT NULL,
                    error TEXT DEFAULT '', target TEXT, target_title TEXT DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS chat_messages ON messages(chat,seq);
                CREATE UNIQUE INDEX IF NOT EXISTS one_reply ON messages(chat)
                    WHERE status='streaming';
                CREATE TABLE IF NOT EXISTS images (
                    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS chat_images ON images(chat);
                CREATE TABLE IF NOT EXISTS states (
                    id TEXT PRIMARY KEY, message TEXT REFERENCES messages(id) ON DELETE CASCADE,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT);
                CREATE TABLE IF NOT EXISTS reply_scope (
                    message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
                    decision TEXT NOT NULL CHECK (decision IN ('allow','deny','clarify'))
                );
                UPDATE messages SET status='error',error='上次生成已中断，请重试。'
                    WHERE status='streaming';
            """)

    @contextmanager
    def connection(self, write=False):
        db = sqlite3.connect(str(self.path), timeout=8)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
            db.commit()
        finally:
            db.close()

    @staticmethod
    def _chat(db, chat):
        row = db.execute("SELECT id,title,updated FROM chats WHERE id=?", (chat,)).fetchone()
        if not row:
            raise RequestError("该对话已删除或不存在。", 404)
        return dict(row)

    @staticmethod
    def _select(db, chat):
        db.execute("INSERT OR REPLACE INTO settings VALUES ('selected',?)", (chat,))

    def index(self):
        with self.connection() as db:
            chats = [
                dict(r)
                for r in db.execute("""
                SELECT id,title,updated, EXISTS
                    (SELECT 1 FROM messages m WHERE m.chat=c.id AND m.status='streaming') AS busy
                FROM chats c ORDER BY updated DESC""")
            ]
            row = db.execute("SELECT value FROM settings WHERE key='selected'").fetchone()
            preferred = row[0] if row else None
            selected = (
                preferred
                if any(c["id"] == preferred for c in chats)
                else (chats[0]["id"] if chats else None)
            )
            return {"chats": chats, "selected": selected}

    def create(self):
        chat = new_id()
        with self.connection(True) as db:
            db.execute(
                "INSERT INTO chats(id,title,updated) VALUES(?,?,?)",
                (chat, "新对话", time.time_ns() // 1000),
            )
            self._select(db, chat)
            return self._chat(db, chat)

    def rename(self, chat, title):
        with self.connection(True) as db:
            db.execute("UPDATE chats SET title=?,manual=1 WHERE id=?", (title, chat))
            return self._chat(db, chat)

    def delete(self, chat):
        with self.connection(True) as db:
            db.execute("DELETE FROM chats WHERE id=?", (chat,))

    @staticmethod
    def _messages(db, chat, tail=False):
        states = {
            r[0]: json.loads(r[1])
            for r in db.execute(
                """
            SELECT states.id,states.value FROM states JOIN messages ON states.message=messages.id
            WHERE messages.chat=?""",
                (chat,),
            )
        }
        sql = """SELECT m.id,m.role,m.blocks,m.status,m.error,m.target,m.target_title,s.decision AS scope
                 FROM messages m LEFT JOIN reply_scope s ON s.message=m.id
                 WHERE m.chat=? ORDER BY m.seq"""
        rows = db.execute(sql + (" DESC LIMIT 40" if tail else ""), (chat,))
        messages = []
        for row in rows:
            msg = dict(row)
            msg["blocks"] = json.loads(msg["blocks"])
            for block in msg["blocks"]:
                if block["type"] == "visual":
                    block["state"] = states.get(block["id"], {})
            messages.append(msg)
        return messages[::-1] if tail else messages

    def open(self, chat, select=True):
        with self.connection(select) as db:
            info = self._chat(db, chat)
            if select:
                self._select(db, chat)
            return {"chat": info, "messages": self._messages(db, chat)}

    @staticmethod
    def _update_state(db, chat, visual, state):
        cursor = db.execute(
            """UPDATE states SET value=? WHERE id=? AND message IN
            (SELECT id FROM messages WHERE chat=?)""",
            (encode(validate_state(state)), visual, chat),
        )
        if not cursor.rowcount:
            raise RequestError("找不到本对话中的图表。", 404)

    def save_state(self, chat, visual, state):
        with self.connection(True) as db:
            self._update_state(db, chat, visual, state)

    @staticmethod
    def _image(db, chat, image_id):
        row = db.execute(
            "SELECT mime,data FROM images WHERE chat=? AND id=?", (chat, image_id)
        ).fetchone()
        if not row:
            raise RequestError("找不到该对话中的图片。", 404)
        return row["mime"], row["data"]

    def image(self, chat, image_id):
        with self.connection() as db:
            return self._image(db, chat, image_id)

    @staticmethod
    def _attach_images(db, chat, images):
        if len(images) > MAX_IMAGES:
            raise RequestError(f"每条消息最多添加 {MAX_IMAGES} 张图片。")
        blocks = []
        total = 0
        for image in images:
            if "id" in image:
                # A retry references a previously validated file in this chat only.
                row = db.execute(
                    "SELECT id,name,length(data) AS size FROM images WHERE chat=? AND id=?",
                    (chat, image["id"]),
                ).fetchone()
                if not row:
                    raise RequestError("原图已不可用，请重新添加图片。", 404)
                info = dict(row)
            else:
                info = {"id": new_id(), "name": image["name"], "size": len(image["data"])}
                db.execute(
                    "INSERT INTO images(id,chat,name,mime,data) VALUES(?,?,?,?,?)",
                    (info["id"], chat, info["name"], image["mime"], image["data"]),
                )
            total += info["size"]
            if total > MAX_IMAGE_BYTES:
                raise RequestError(f"图片合计不能超过 {MAX_IMAGE_BYTES // 1024**2} MiB。", 413)
            blocks.append({"type": "image", **info})
        return blocks

    def begin(self, chat, prompt, target=None, state=None, images=()):
        with self.connection(True) as db:
            self._chat(db, chat)
            messages = self._messages(db, chat, tail=True)
            if messages and messages[-1]["status"] == "streaming":
                raise RequestError("当前对话仍在生成中。", 409)
            blocks = [{"type": "text", "text": prompt}] if prompt else []
            blocks.extend(self._attach_images(db, chat, images))
            if not blocks:
                raise RequestError("请输入文字或添加图片。")
            title, snapshot = "", {}
            if target:
                found = db.execute(
                    """SELECT blocks FROM messages m JOIN states s ON s.message=m.id
                    WHERE m.chat=? AND s.id=? AND m.status IN ('done','stopped')""",
                    (chat, target),
                ).fetchone()
                if not found:
                    raise RequestError("请重新选择当前对话中的图表。")
                block = next(b for b in json.loads(found[0]) if b.get("id") == target)
                title = block["title"]
                if state is not None:
                    self._update_state(db, chat, target, state)
                    snapshot = state
                else:
                    snapshot = json.loads(
                        db.execute("SELECT value FROM states WHERE id=?", (target,)).fetchone()[0]
                    )
                block["state"] = snapshot
                # Include a target older than the recent text window, without replaying the thread.
                if not any(b.get("id") == target for m in messages for b in m["blocks"]):
                    messages.insert(0, {"role": "assistant", "blocks": [block], "status": "done"})
                for m in messages:
                    for b in m["blocks"]:
                        if b.get("id") == target:
                            b["state"] = snapshot
            if not messages:
                short = " ".join(prompt.split()) or "图片对话"
                clause = short.replace("。", "，").split("，")[0]
                if len(clause) >= 5:
                    short = clause
                db.execute(
                    "UPDATE chats SET title=? WHERE id=? AND manual=0",
                    (short[:25] + ("…" if len(short) > 25 else ""), chat),
                )
            db.execute("UPDATE chats SET updated=? WHERE id=?", (time.time_ns() // 1000, chat))
            user = {
                "role": "user",
                "id": new_id(),
                "status": "done",
                "target": target,
                "target_title": title,
                "blocks": blocks,
            }
            reply = {"role": "assistant", "id": new_id(), "status": "streaming", "blocks": []}
            for msg in (user, reply):
                db.execute(
                    """INSERT INTO messages(id,chat,role,blocks,status,target,target_title)
                    VALUES(?,?,?,?,?,?,?)""",
                    (msg["id"], chat, msg["role"], encode(msg["blocks"]), msg["status"], target, title),
                )

            def load_image(image_id):
                mime, raw = self._image(db, chat, image_id)
                return {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": mime,
                        "data": base64.b64encode(raw).decode("ascii"),
                    },
                }

            history = context(messages + [user], target, load_image, approved_only=True)
            return self._chat(db, chat), user, reply, history, snapshot

    def set_scope(self, chat, reply, decision):
        if decision not in ("allow", "deny", "clarify"):
            raise ValueError("范围判断无效")
        with self.connection(True) as db:
            cursor = db.execute(
                """INSERT INTO reply_scope(message,decision)
                   SELECT id,? FROM messages WHERE chat=? AND id=? AND status='streaming'
                   ON CONFLICT(message) DO UPDATE SET decision=excluded.decision""",
                (decision, chat, reply),
            )
            return bool(cursor.rowcount)

    def checkpoint(self, chat, reply, blocks, status="streaming", error=""):
        with self.connection(True) as db:
            cursor = db.execute(
                """UPDATE messages SET blocks=?,status=?,error=?
                WHERE chat=? AND id=? AND status='streaming'""",
                (encode(blocks), status, error, chat, reply),
            )
            if not cursor.rowcount:
                return False  # deleted or cancelled while a token was in flight
            for block in blocks:
                if block["type"] == "visual":
                    db.execute(
                        "INSERT OR IGNORE INTO states VALUES (?,?,?)",
                        (block["id"], reply, encode(block.get("state", {}))),
                    )
            return True
