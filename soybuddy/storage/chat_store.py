"""SQLite persistence. Each HTTP operation owns its connection and transaction."""

import base64
import json
import re
import shutil
import sqlite3
import stat
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from soybuddy.agent.context_budget import AUTO_AT, MEMORY_LIMIT, cost, digest, memory, usage
from soybuddy.agent.plans import plan_steps
from soybuddy.agent.sources import clean_source_echo, history_prose, requested_sources
from soybuddy.protocol import MAX_IMAGES, MAX_IMAGE_BYTES, MEDIA_FILE, RequestError, encode, field, media_prefix


def new_id():
    return uuid.uuid4().hex


def _link_media(source, saved):
    """让资料库和编辑版对话能单独保留作品。跨文件系统时退回普通复制。"""
    try:
        saved.hardlink_to(source)
    except FileExistsError:
        if saved.is_symlink() or not saved.is_file():
            raise
    except OSError:
        shutil.copy2(source, saved)


def _history_block(block):
    """兼容旧记录，只调整显示和对话上下文，不回写数据库。"""
    if block["type"] == "visual":
        return {"type": "archive", "title": block.get("title") or "图表"}
    # 只移除旧版生成工具追加的金额，普通对话和其他追问保留原文。
    if block["type"] == "clarified" and block.get("question") in (
            "选择文生图模型", "选择文生视频模型"):
        key = "answer"
    elif block["type"] == "tool" and block.get("name") in ("generate_image", "generate_video"):
        key = "label"
    else:
        return block
    if isinstance(block.get(key), str):
        block[key] = re.sub(r" · 约 ¥[0-9]+\.[0-9]{2}$", "", block[key])
    return block


def clean_answer(blocks):
    prefix = None
    for block in blocks:
        if block["type"] == "gallery":
            # 旧版曾缓存网络配图。只恢复本地项，不改写历史数据库。
            items = [item for item in block["items"] if not item.get("link")]
            if not items:
                continue
            block = dict(type="gallery", items=items)
        if block["type"] == "text":
            cleaned = clean_source_echo(block["text"])
            if not cleaned:
                continue
            block = dict(block, text=cleaned)
        if block["type"] == "media":
            prefix = media_prefix(block)
        elif prefix and block["type"] == "text":
            text = block["text"]
            if text.lstrip().startswith(prefix):
                text = text.lstrip()[len(prefix):].lstrip("\r\n")
                if not text.strip():
                    continue
                block = dict(block, text=text)
            prefix = None
        yield block


def context(messages, load_image=None, *, approved_only=False, prompt="", vision=True):
    """只提取可继续使用的轮次。图片独立限量，文本预算由工作上下文管理。"""
    history = []
    slots, available = MAX_IMAGES if vision else 0, MAX_IMAGE_BYTES
    table_budget = 40_000
    skip_prompt = False
    for index in range(len(messages) - 1, -1, -1):
        msg = messages[index]
        if skip_prompt and msg["role"] == "user":
            skip_prompt = False
            continue
        if (msg["status"] in ("stopped", "error") and index > 0 and msg["role"] == "assistant"
                and any(b["type"] == "execution" for b in messages[index - 1]["blocks"])):
            # Build 可能已产生外部效果。保留通过核验的步骤和中断边界，不能像普通失败问答一样丢弃。
            verified = [b for b in msg["blocks"] if b["type"] == "step"]
            notice = dict(type="text", text="计划执行中断。未核验的步骤可能已有部分操作，请先核对现场，不自动重试。")
            msg = dict(msg, status="stopped", blocks=[*verified, notice])
        if msg["status"] in ("error", "streaming") or (
            msg["status"] == "stopped" and all(b["type"] in ("sources", "thinking_time") for b in msg["blocks"])
        ):
            # A failed or interrupted prompt may be retried with its original images.
            skip_prompt = True
            continue
        if msg["status"] not in ("done", "stopped"):
            continue
        if approved_only and msg["role"] == "assistant" and msg.get("scope") not in ("allow", "clarify"):
            skip_prompt = True
            continue
        parts, images, sources = [], [], []
        for block in msg["blocks"]:
            if block["type"] == "text":
                parts.append(block["text"])
            elif block["type"] in ("plan", "execution"):
                if block["type"] == "execution":
                    parts.append("用户确认的步骤")
                elif block["status"] == "approved":
                    # 下一条用户消息包含确认的完整快照，避免向模型重复发送。
                    parts.append("计划已确认。")
                    continue
                elif block["status"] == "declined":
                    parts.append("用户已拒绝该计划，不执行。")
                    continue
                else:
                    parts.append("待确认的计划，尚未执行")
                parts.extend(f"{i}. {step}" for i, step in enumerate(block["steps"], 1))
            elif block["type"] == "step":
                parts.append(f"已完成第 {block['number']} 步，{block['summary']}")
            elif block["type"] == "image" and msg["role"] == "user":
                images.append(block)
            elif block["type"] == "sources":
                sources.extend(block["items"])
            elif block["type"] == "clarified":
                parts.append(f"追问：{block['question']}\n用户补充：{block['answer']}")
            elif block["type"] == "table":
                # 近期表格保留数据，早期超长表格只带标题和列名。
                table = encode(block)
                if len(table) > table_budget:
                    table = block.get("title", "") + "（" + "、".join(block["columns"]) + "，行已省略）"
                else:
                    table_budget -= len(table)
                parts.append("[已展示表格]" + table)
            elif block["type"] == "gallery":
                if block["items"]:
                    parts.append("[已展示图片]" + "、".join(item["caption"] for item in block["items"]))
            elif block["type"] == "archive":
                parts.append("[历史图表：" + block["title"] + "]")
            elif block["type"] == "media":
                kind = "视频" if block["file"].endswith(".mp4") else "图片"
                parts.append(f"历史工具记录（勿复述）：{kind}已交付。{block.get('scale', '')}")
        if sources and parts and msg["role"] == "assistant":
            parts = [history_prose(part, sources) for part in parts]
            if links := requested_sources(prompt, sources):
                parts.append(links)
            prompt = ""  # 编号只对最近一条带检索资料的回答有效。
        if parts or images:
            # Keep each group together so references such as "the second photo" stay accurate.
            size = sum(image["size"] for image in images)
            if len(images) > slots or size > available:
                parts.append("[该轮图片已省略]")
                images = []
            else:
                slots -= len(images)
                available -= size
            body = "\n".join(parts)
            history.append({"role": msg["role"], "content": body, "images": images})
    # 不以缺少提问的回答开头。
    while history and (
        history[-1]["role"] != "user"
        or not (history[-1]["images"] or history[-1]["content"].strip())
    ):
        history.pop()
    history.reverse()
    for turn in history:
        images = turn.pop("images")
        if images:
            content = [load_image(image["id"]) if load_image else {"type": "image"} for image in images]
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
                    error TEXT DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS chat_messages ON messages(chat,seq);
                CREATE UNIQUE INDEX IF NOT EXISTS one_reply ON messages(chat)
                    WHERE status='streaming';
                CREATE TABLE IF NOT EXISTS images (
                    id TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                    name TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS chat_images ON images(chat);
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT);
                CREATE TABLE IF NOT EXISTS library (
                    file TEXT PRIMARY KEY, model TEXT NOT NULL,
                    title TEXT NOT NULL, created INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS chat_memory (
                    chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
                    through TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
                    summary TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS reply_scope (
                    message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
                    decision TEXT NOT NULL CHECK (decision IN ('allow','deny','clarify'))
                );
                UPDATE messages SET status='error',error='上次生成已中断，请重试。'
                    WHERE status='streaming';
            """)
        # 旧版只在消息中记录生成结果。仅回填一次，避免重启后恢复用户已移除的资料。
        with self.connection(True) as db:
            if not db.execute("SELECT 1 FROM settings WHERE key='library_imported'").fetchone():
                rows = db.execute("""SELECT chat,blocks FROM messages
                                     WHERE role='assistant' AND blocks LIKE '%"media"%' ORDER BY seq""")
                for row in rows:
                    blocks = json.loads(row["blocks"])
                    for i, block in enumerate(blocks):
                        if block["type"] == "media":
                            self._collect(db, row["chat"], block, blocks[i-1] if i else {})
                db.execute("INSERT INTO settings VALUES ('library_imported','1')")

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
        row = db.execute("SELECT id,title,updated,manual FROM chats WHERE id=?", (chat,)).fetchone()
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
                SELECT id,title,updated,manual, EXISTS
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
        with self.connection(True) as db:
            # Check and insert under the same write lock, including across browser tabs.
            empty = db.execute("""
                SELECT id FROM chats c WHERE manual=0 AND title='新对话'
                AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat=c.id)
                ORDER BY updated DESC LIMIT 1
            """).fetchone()
            if empty:
                chat = empty["id"]
            else:
                chat = new_id()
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

    def media_dir(self, chat):
        if not re.fullmatch(r"[0-9a-f]{32}", chat):
            raise RequestError("无效的对话编号。", 404)
        return self.path.parent / "media" / self.path.stem / chat

    @property
    def library_dir(self):
        return self.path.parent / "media" / self.path.stem / "library"

    def _collect(self, db, chat, block, previous):
        folder = self.media_dir(chat)
        name = block.get("file", "")
        if not MEDIA_FILE.fullmatch(name) or folder.is_symlink():
            return
        source = folder / name
        if source.is_symlink() or not source.is_file():
            return
        self.library_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

        _link_media(source, self.library_dir / name)
        title = previous.get("subject") if previous.get("name") in (
            "generate_image", "generate_video") else None
        title = block.get("subject") or title or block["model"]
        db.execute("INSERT OR IGNORE INTO library(file,model,title,created) VALUES(?,?,?,?)",
                   (name, block["model"], title[:100], source.stat().st_mtime_ns // 1000000))

    def library(self):
        with self.connection() as db:
            if self.library_dir.is_symlink():
                return []
            rows = db.execute("SELECT file,model,title,created FROM library ORDER BY created DESC, rowid DESC")
            items = []
            for row in rows:
                name = row["file"]
                if not MEDIA_FILE.fullmatch(name):
                    continue
                try:
                    info = (self.library_dir / name).lstat()
                except OSError:
                    continue
                if stat.S_ISREG(info.st_mode):
                    items.append(dict(row, size=info.st_size))
            return items

    def library_image(self, name, remaining):
        """只读取当前资料库里仍在索引的图片，入队时就固定内容。"""
        if not MEDIA_FILE.fullmatch(name) or name.endswith(".mp4"):
            raise RequestError("请选择资料空间中的图片。")
        path = self.library_dir / name
        with self.connection() as db:
            row = db.execute("SELECT title FROM library WHERE file=?", (name,)).fetchone()
            if row and not self.library_dir.is_symlink() and path.is_file() and not path.is_symlink():
                try:
                    with path.open("rb") as source:
                        return row["title"] + path.suffix, source.read(remaining + 1)
                except OSError:
                    pass
        raise RequestError("引用的资料已移除或无法读取，请重新选择。", 404)

    def remove_item(self, name):
        with self.connection(True) as db:
            if not MEDIA_FILE.fullmatch(name) or not db.execute("DELETE FROM library WHERE file=?", (name,)).rowcount:
                raise RequestError("该资料已移除或不存在。", 404)
            (self.library_dir / name).unlink(missing_ok=True)

    def clear(self, chat):
        with self.connection(True) as db:
            self._chat(db, chat)
            db.execute("DELETE FROM messages WHERE chat=?", (chat,))
            db.execute("DELETE FROM images WHERE chat=?", (chat,))
        shutil.rmtree(self.media_dir(chat), ignore_errors=True)

    def delete(self, chat):
        with self.connection(True) as db:
            removed = db.execute("DELETE FROM chats WHERE id=?", (chat,)).rowcount
        if removed:
            shutil.rmtree(self.media_dir(chat), ignore_errors=True)

    @staticmethod
    def _messages(db, chat, after=0, *, before=None):
        sql = """SELECT m.id,m.role,m.blocks,m.status,m.error,s.decision AS scope
                 FROM messages m LEFT JOIN reply_scope s ON s.message=m.id
                 WHERE m.chat=? AND m.seq>? AND m.seq<? ORDER BY m.seq"""
        rows = db.execute(sql, (chat, after, before or 2**63 - 1))
        messages = []
        for row in rows:
            msg = dict(row)
            msg["blocks"] = [_history_block(block) for block in json.loads(msg["blocks"])
                             if block["type"] not in ("agents", "pulse")
                             and not (block["type"] == "tool" and block.get("name") == "subagent")
                             and (block["type"] != "media" or MEDIA_FILE.fullmatch(block.get("file", "")))]
            if msg["role"] == "assistant":
                msg["blocks"] = list(clean_answer(msg["blocks"]))
            messages.append(msg)
        return messages

    def _working(self, db, chat, *, incoming=None, action="inspect", load_image=None, visible=None, vision=True):
        """同一事务内选取可见历史，按完整问答压缩。只持久化摘要与边界。"""
        row = db.execute("""SELECT m.seq,c.through,c.summary FROM chat_memory c
                            JOIN messages m ON c.through=m.id WHERE c.chat=?""", (chat,)).fetchone()
        # 旧服务的加密压缩项无法跨供应商还原，从公开消息重建。旧摘要若含来源清单也重新提取。
        if row and "[该条历史回答的来源]" in row["summary"]:
            row = None
        summary = row["summary"] if row else ""
        if visible is None:
            messages = self._messages(db, chat, row["seq"] if row else 0)
        elif row:
            messages = visible[next(i for i, msg in enumerate(visible) if msg["id"] == row["through"]) + 1:]
        else:
            messages = visible
        if messages and messages[-1]["status"] == "streaming" and action != "inspect":
            raise RequestError("当前对话仍在生成中。", 409)
        pending = [incoming] if incoming else []
        prompt = next((b["text"] for msg in pending for b in msg["blocks"] if b["type"] == "text"), "")

        def recent(items, loader=None):
            return context(items + pending, loader, approved_only=True, prompt=prompt, vision=vision)

        history = memory(summary) + recent(messages)
        changed = False
        if messages and action == "auto" and cost(history) >= AUTO_AT:
            # 从完整问答的边界开始。尽量保留最近两轮。
            starts = [i for i, msg in enumerate(messages) if i and msg["role"] == "user"]
            for split in [*starts[-2:], len(messages)]:
                tail = recent(messages[split:])
                if split < len(messages) and cost(tail) >= AUTO_AT - MEMORY_LIMIT:
                    continue
                new_summary = digest(context(messages[:split], approved_only=True), summary)
                candidate = memory(new_summary) + tail
                if not new_summary or cost(candidate) >= cost(history):
                    continue
                db.execute("INSERT OR REPLACE INTO chat_memory VALUES(?,?,?)",
                           (chat, messages[split - 1]["id"], new_summary))
                summary, messages, history = new_summary, messages[split:], candidate
                changed = True
                break
        if load_image and any(isinstance(item.get("content"), list) for item in history):
            history = memory(summary) + recent(messages, load_image)
        return history, usage(history, compacted=changed)

    def context_usage(self, chat):
        with self.connection(True) as db:
            self._chat(db, chat)
            _, info = self._working(db, chat, action="auto")
            return info

    def prediction_context(self, chat, message):
        """只预测最新成功回答的下一问。复用对话权限过滤，不取图片或工具日志。"""
        with self.connection() as db:
            self._chat(db, chat)
            rows = db.execute("""SELECT m.id,m.role,m.blocks,m.status,s.decision AS scope
                                 FROM messages m LEFT JOIN reply_scope s ON s.message=m.id
                                 WHERE m.chat=? ORDER BY m.seq DESC LIMIT 4""", (chat,))
            messages = [dict(row, blocks=json.loads(row["blocks"])) for row in rows]
        if not messages:
            return []
        last = messages[0]
        if (last["id"] != message or last["role"] != "assistant" or last["status"] != "done"
                or last["scope"] not in ("allow", "clarify")):
            return []
        if any(b["type"] == "media" or b.get("name") == "generate_image" for b in last["blocks"]):
            return []
        for msg in messages:
            parts = []
            for block in msg["blocks"]:
                if block["type"] in ("text", "clarified", "gallery"):
                    parts.append(block)
                elif block["type"] == "table":
                    parts.append(dict(type="text", text="已展示表格：" + "、".join(block["columns"])))
                elif block["type"] == "media":
                    parts.append(dict(type="text", text="已生成作品：" + block.get("subject", "")))
            msg["blocks"] = list(clean_answer(parts)) if msg["role"] == "assistant" else parts
        history = context(messages[::-1], approved_only=True)
        for turn in history:
            text = turn["content"]
            if len(text) > 800:
                turn["content"] = text[:400] + "…" + text[-400:]
        return history

    def open(self, chat, select=True):
        with self.connection(select) as db:
            info = self._chat(db, chat)
            if select:
                self._select(db, chat)
            messages = self._messages(db, chat)
            _, info["context"] = self._working(db, chat, visible=messages)
            return {"chat": info, "messages": messages}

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

    def save_gallery(self, chat, images):
        with self.connection(True) as db:
            self._chat(db, chat)
            return [item["id"] for item in self._attach_images(db, chat, images)]

    @staticmethod
    def _change_plan(db, chat, data, status):
        message = field(data, "message")
        row = db.execute("""SELECT id, role, status, blocks FROM messages
                            WHERE chat=? ORDER BY seq DESC LIMIT 1""", (chat,)).fetchone()
        if not row or row["id"] != message or row["role"] != "assistant" or row["status"] != "done":
            raise RequestError("对话已更新，请刷新后查看最新计划。", 409)
        blocks = json.loads(row["blocks"])
        plan = blocks[-1] if blocks else {"type": None}
        version = data.get("version")
        if (plan["type"] != "plan" or plan["status"] != "pending"
                or type(version) is not int or plan["version"] != version):
            raise RequestError("计划已修改或处理，请刷新后核对。", 409)
        if "steps" in data:
            try:
                plan["steps"] = plan_steps(data["steps"])
            except ValueError as exc:
                raise RequestError(str(exc)) from None
        plan.update(status=status, version=version + 1)
        db.execute("UPDATE messages SET blocks=? WHERE id=?", (encode(blocks), message))
        # 手动压缩可能已把这条计划写进摘要，不能沿用修改前的步骤。
        db.execute("DELETE FROM chat_memory WHERE chat=? AND through=?", (chat, message))
        return plan

    def edit_plan(self, chat, data, *, decline=False):
        with self.connection(True) as db:
            return self._change_plan(db, chat, data, "declined" if decline else "pending")

    def begin(self, chat, prompt, images=(), *, vision=True, approval=None):
        with self.connection(True) as db:
            return self._begin(db, chat, prompt, images, vision, approval)

    def begin_edit(self, chat, message, prompt, *, vision, image_error):
        """从被编辑的提问之前另开对话。只复制该处可见的历史，旧回答和摘要不进入新上下文。"""
        branch = new_id()
        folder = self.media_dir(branch)
        created = False
        try:
            with self.connection(True) as db:
                source = self._chat(db, chat)
                target = db.execute("""SELECT seq,blocks FROM messages
                                      WHERE chat=? AND id=? AND role='user'""", (chat, message)).fetchone()
                if not target:
                    raise RequestError("找不到要编辑的消息，请刷新后重试。", 404)
                blocks = json.loads(target["blocks"])
                if any(b["type"] == "execution" for b in blocks):
                    raise RequestError("计划确认记录不能作为普通消息编辑。")
                images = [b for b in blocks if b["type"] == "image"]
                if images and image_error:
                    raise RequestError(image_error)
                title = (" ".join(prompt.split())[:25] or source["title"]) + " · 编辑版"
                db.execute("INSERT INTO chats(id,title,updated) VALUES(?,?,?)", (branch, title, time.time_ns() // 1000))
                image_ids, message_ids = {}, {}

                def copy_image(item):
                    old = item["id"]
                    if old not in image_ids:
                        image_ids[old] = new_id()
                        copied = db.execute("""INSERT INTO images(id,chat,name,mime,data)
                                               SELECT ?,?,name,mime,data FROM images WHERE chat=? AND id=?""",
                                            (image_ids[old], branch, chat, old))
                        if not copied.rowcount:
                            raise RequestError("原图已不可用，请重新添加图片。", 404)
                    item["id"] = image_ids[old]

                history = self._messages(db, chat, before=target["seq"])
                for msg in history:
                    message_ids[msg["id"]] = new_id()
                    msg["id"] = message_ids[msg["id"]]
                    for block in msg["blocks"]:
                        if block["type"] == "image":
                            copy_image(block)
                        elif block["type"] == "gallery":
                            for item in block["items"]:
                                copy_image(item)
                        elif block["type"] == "execution":
                            block["message"] = message_ids[block["message"]]
                        elif block["type"] == "media":
                            source_file = self.media_dir(chat) / block["file"]
                            if source_file.parent.is_symlink() or source_file.is_symlink() or not source_file.is_file():
                                continue
                            if not created:
                                folder.mkdir(parents=True, mode=0o700)
                                created = True
                            _link_media(source_file, folder / block["file"])
                    db.execute("""INSERT INTO messages(id,chat,role,blocks,status,error) VALUES(?,?,?,?,?,?)""",
                               (msg["id"], branch, msg["role"], encode(msg["blocks"]), msg["status"], msg["error"]))
                    if msg["scope"]:
                        db.execute("INSERT INTO reply_scope VALUES(?,?)", (msg["id"], msg["scope"]))
                for image in images:
                    copy_image(image)
                self._select(db, branch)
                return self._begin(db, branch, prompt, images, vision, None), history
        except Exception:
            if created:
                shutil.rmtree(folder, ignore_errors=True)
            raise

    def _begin(self, db, chat, prompt, images, vision, approval):
        self._chat(db, chat)
        has_messages = db.execute("SELECT 1 FROM messages WHERE chat=? LIMIT 1", (chat,)).fetchone()
        blocks = [{"type": "text", "text": prompt}] if prompt else []
        if approval is not None:
            # 版本检查、审批和创建 Build 轮次同事务提交。失败回滚，重放不能再次执行。
            plan = self._change_plan(db, chat, approval, "approved")
            blocks.append(dict(type="execution", message=field(approval, "message"),
                               version=plan["version"], steps=plan["steps"], web=plan["web"]))
        blocks.extend(self._attach_images(db, chat, images))
        if not blocks:
            raise RequestError("请输入文字或添加图片。")
        if not has_messages:
            short = " ".join(prompt.split()) or "图片对话"
            clause = short.replace("。", "，").split("，")[0]
            if len(clause) >= 5:
                short = clause
            db.execute(
                "UPDATE chats SET title=? WHERE id=? AND manual=0 AND title='新对话'",
                (short[:25] + ("…" if len(short) > 25 else ""), chat),
            )
        db.execute("UPDATE chats SET updated=? WHERE id=?", (time.time_ns() // 1000, chat))
        user = {
            "role": "user",
            "id": new_id(),
            "status": "done",
            "blocks": blocks,
        }
        reply = {"role": "assistant", "id": new_id(), "status": "streaming", "blocks": []}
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

        info = self._chat(db, chat)
        history, info["context"] = self._working(
            db, chat, incoming=user, action="auto", load_image=load_image, vision=vision)
        for msg in (user, reply):
            db.execute(
                "INSERT INTO messages(id,chat,role,blocks,status) VALUES(?,?,?,?,?)",
                (msg["id"], chat, msg["role"], encode(msg["blocks"]), msg["status"]),
            )

        return info, user, reply, history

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
            # Reply.emit 在每个生成结果到达时立即保存。后续文本和完成事件不重复收录。
            if status == "streaming" and blocks and blocks[-1]["type"] == "media":
                self._collect(db, chat, blocks[-1], blocks[-2] if len(blocks) > 1 else {})
            return True
