"""固定服务的本机密钥配置，不向浏览器返回已保存的密钥。"""

import os
import re

from dotenv import set_key

VARIABLES = {
    "deepseek": "DEEPSEEK_API_KEY",
    "ling": "ANT_LING_API_KEY",
    "exa": "EXA_API_KEY",
    "tavily": "TAVILY_API_KEY",
    "anysearch": "ANYSEARCH_API_KEY",
}


def save_key(path, service, value):
    if service not in VARIABLES:
        raise ValueError("未知的服务。")
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9._~+/=-]{8,512}", value.strip()):
        raise ValueError("请输入完整的 API Key，请勿包含空格、引号或换行。")
    key = value.strip()
    if service == "deepseek" and (not key.startswith("sk-") or key.startswith(("sk-studio-", "sk-sp-", "sk-ws-"))):
        raise ValueError("请填写 DeepSeek 开放平台的 API Key。")
    if service == "tavily" and not key.startswith("tvly-"):
        raise ValueError("Tavily 密钥应以 tvly- 开头。")
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise OSError("invalid settings file")
    if path.exists():
        path.chmod(0o600)
    variable = VARIABLES[service]
    # python-dotenv 在原目录创建临时文件，写完后原子替换。
    set_key(path, variable, key, quote_mode="never")
    os.environ[variable] = key
    return key
