"""路径相对项目根目录定位，不依赖启动时的工作目录。"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "ui"
WORKSPACE = ROOT / "workspace"
DATA = Path.home() / ".local/share/soyagent02"
