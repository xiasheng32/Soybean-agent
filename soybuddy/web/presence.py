"""按局域网浏览器统计在线人数，同一浏览器的多个标签页只计一次。"""
import asyncio
import secrets


class Presence:
    # /api/watch 最多每 20 秒续一次。给后台标签页和短暂网络中断留出余量。
    timeout = 60

    def __init__(self):
        self.on_change = None
        self.numbers = {}
        self.pages = {}

    def summary(self):
        return f"局域网在线：{len(self.pages)} 人"

    def join(self, user):
        page = secrets.token_hex(16)
        if user[0]:
            return None, page
        number = self.numbers.setdefault(user, len(self.numbers) + 1)
        self.touch(user, page)
        return f"#{number:03d}", page

    def touch(self, user, page):
        if user[0]:
            return
        pages = self.pages.setdefault(user, {})
        if not pages and self.on_change:
            self.on_change()
        if page in pages:
            pages[page].cancel()
        pages[page] = asyncio.get_running_loop().call_later(self.timeout, self.leave, user, page)

    def leave(self, user, page):
        pages = self.pages.get(user)
        if not pages or page not in pages:
            return
        pages.pop(page).cancel()
        if not pages:
            del self.pages[user]
            if self.on_change:
                self.on_change()

    def clear(self):
        if self.pages:
            for pages in self.pages.values():
                for timer in pages.values():
                    timer.cancel()
            self.pages.clear()
            if self.on_change:
                self.on_change()
