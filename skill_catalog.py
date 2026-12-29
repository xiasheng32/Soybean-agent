"""只从受信任的技能目录读取 SKILL.md。模型只能按已登记名称加载文字。"""
import re
from dataclasses import dataclass
from pathlib import Path

from ruamel.yaml import YAML, YAMLError

ROOT = Path(__file__).resolve().with_name("skills")
NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MAX_BYTES = 32 * 1024


@dataclass(frozen=True)
class Skill:
    name: str
    title: str
    description: str
    body: str

    def metadata(self):
        return dict(name=self.name, title=self.title, description=self.description)


def parse(source):
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_BYTES or "\0" in source:
        raise ValueError("请选择不超过 32 KB 的 UTF-8 文本文件。")
    source = source.removeprefix("\ufeff").replace("\r\n", "\n")
    head, end, body = source.removeprefix("---\n").partition("\n---\n")
    if not source.startswith("---\n") or not end or not body.strip() or len(head) > 4096:
        raise ValueError("SKILL.md 需包含由 --- 包围的 YAML 信息和正文。")
    try:
        meta = YAML(typ="safe").load(head)
    except (YAMLError, RecursionError, ValueError, TypeError, OverflowError, IndexError, KeyError):
        raise ValueError("无法解析 SKILL.md 的 YAML 信息。") from None
    name = meta.get("name") if isinstance(meta, dict) else None
    if not isinstance(name, str) or len(name) > 64 or not NAME.fullmatch(name):
        raise ValueError("name 请使用小写字母、数字和连接短横线，最多 64 个字符。")
    metadata = meta.get("metadata")
    title = meta.get("title", metadata.get("title", name) if isinstance(metadata, dict) else name)
    desc = meta.get("description")
    if not all(isinstance(s, str) and s.strip() for s in (title, desc)) or len(title) > 80 or len(desc) > 512:
        raise ValueError("请填写 description（最多 512 字），可选的 title 最多 80 字。")
    try:
        (title + desc).encode("utf-8")
    except UnicodeError:
        raise ValueError("请使用有效的 UTF-8 文本。") from None
    return Skill(name, title.strip(), desc.strip(), body.strip())


def import_skill(root, source, catalog):
    skill = parse(source)
    if skill.name in catalog:
        raise ValueError("已存在同名技能，请修改 name 后重试。")
    if len(catalog) >= 64:
        raise ValueError("技能数量已达到 64 个。")
    if root.is_symlink():
        raise OSError("invalid skills directory")
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder = root / skill.name
    try:
        folder.mkdir(mode=0o700)
    except FileExistsError:
        raise ValueError("已存在同名目录，请修改 name 后重试。") from None
    path = folder / "SKILL.md"
    try:
        with path.open("x", encoding="utf-8") as out:
            path.chmod(0o600)
            out.write(source)
    except OSError:
        path.unlink(missing_ok=True)
        folder.rmdir()
        raise
    return skill


def discover(*roots):
    catalog = {}
    for root in roots:
        try:
            if root.is_symlink() or not root.is_dir():
                continue
            dirs = sorted(root.iterdir())
        except OSError:
            continue
        for folder in dirs:
            name = folder.name
            if len(catalog) >= 64:
                return catalog
            if name in catalog or len(name) > 64 or not NAME.fullmatch(name):
                continue
            path = folder / "SKILL.md"
            try:
                if folder.is_symlink() or path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
                    continue
                skill = parse(path.read_text(encoding="utf-8-sig"))
                if skill.name == name:
                    catalog[name] = skill
            except (OSError, ValueError):
                continue
    return catalog


def selected(catalog, prompt):
    match = re.match(r"^\$([a-z0-9-]+)(?:\s|$)", prompt.lstrip())
    return catalog.get(match[1]) if match else None
