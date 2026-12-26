"""本次服务运行期间的匿名浏览器编号和在线标签页。"""
import asyncio
import secrets


class Presence:
    # /api/watch 最多每 20 秒续一次。给后台标签页和短暂网络中断留出余量。
    timeout = 60

    def __init__(self, report=None):
        self.report = report
        self.numbers = {}
        self.pages = {}

    def summary(self):
        parts = [f"在线 {len(self.pages)} 人"]
        for local, label in ((True, "本机"), (False, "局域网")):
            numbers = sorted(self.numbers[user] for user in self.pages if user[0] == local)
            if numbers:
                parts.append(label + " " + "、".join(f"#{n:03d}" for n in numbers))
        return " · ".join(parts)

    def changed(self):
        if self.report:
            self.report(self.summary())

    def join(self, user):
        number = self.numbers.setdefault(user, len(self.numbers) + 1)
        page = secrets.token_hex(16)
        self.touch(user, page)
        return f"#{number:03d}", page

    def touch(self, user, page):
        pages = self.pages.setdefault(user, {})
        first = not pages
        if page in pages:
            pages[page].cancel()
        pages[page] = asyncio.get_running_loop().call_later(self.timeout, self.leave, user, page)
        if first:
            self.changed()

    def leave(self, user, page):
        pages = self.pages.get(user)
        if not pages or page not in pages:
            return
        pages.pop(page).cancel()
        if not pages:
            del self.pages[user]
            self.changed()

    def clear(self):
        if self.pages:
            for pages in self.pages.values():
                for timer in pages.values():
                    timer.cancel()
            self.pages.clear()
            self.changed()
