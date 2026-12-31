"""运行 python bot02-web.py 启动 SoyBuddy。"""
import asyncio
import sys

sys.dont_write_bytecode = True

from soybuddy.cli import main


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
