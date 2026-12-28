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
                source = path.read_text(encoding="utf-8-sig")
                head, end, body = source.removeprefix("---\n").partition("\n---\n")
                if not source.startswith("---\n") or not end or not body.strip() or len(head) > 4096:
                    continue
                meta = YAML(typ="safe").load(head)
                if not isinstance(meta, dict) or meta.get("name") != name:
                    continue
                title, desc = meta.get("title", name), meta.get("description")
                if not all(isinstance(s, str) and s.strip() for s in (title, desc)) or len(title) > 80 or len(desc) > 512:
                    continue
                catalog[name] = Skill(name, title.strip(), desc.strip(), body.strip())
            except (OSError, UnicodeError, YAMLError, RecursionError, ValueError):
                continue
    return catalog


def selected(catalog, prompt):
    match = re.match(r"^\$([a-z0-9-]+)(?:\s|$)", prompt.lstrip())
    return catalog.get(match[1]) if match else None
