"""独立进程中的 QuickJS。只通过 JSON 收发工具请求，不向脚本注册任何 Python 回调。"""

import json
import sys

import quickjs

BRIDGE = r"""
((names, code) => {
    const calls = [], pending = [], output = [];
    let done = false, error = '', size = 0;
    const text = value => {
        if (value === undefined) return;
        const s = typeof value === 'string' ? value : JSON.stringify(value);
        if ((size += s.length) > 64000 || output.length >= 512) throw Error('输出过大，请先筛选');
        output.push(s);
    };
    const tools = Object.create(null);
    for (const name of names) tools[name] = (args = {}) => new Promise((resolve, reject) => {
        calls.push([name, args]);
        pending.push({resolve, reject});
    });
    const AsyncFunction = (async () => {}).constructor;
    Object.assign(globalThis, {tools, text});
    new AsyncFunction('"use strict";\n' + code)()
        .then(text).catch(e => { error = String(e) || '脚本失败'; }).finally(() => { done = true; });
    return report => {
        if (report !== null) {
            for (const result of JSON.parse(report)) {
                const {resolve, reject} = pending.shift();
                if (result.error) reject(Error(result.error));
                else resolve(result.value);
            }
            return;
        }
        return JSON.stringify(done ? {error, output: output.join('\n')} : {calls: calls.splice(0)});
    };
})
"""


def main():
    names, code = json.loads(input())
    vm = quickjs.Context()
    vm.set_memory_limit(32 * 1024**2)
    vm.set_max_stack_size(512 * 1024)
    vm.set_time_limit(1)
    bridge = vm.eval(BRIDGE)(vm.parse_json(json.dumps(names)), code)
    while True:
        for _ in range(4096):
            if not vm.execute_pending_job():
                break
        else:
            raise ValueError("微任务过多")
        packet = bridge(None)
        if not isinstance(packet, str) or len(packet) > 512000:
            raise ValueError("脚本消息过大")
        print(packet, flush=True)
        reply = sys.stdin.readline()
        if not reply:
            return
        bridge(reply)


if __name__ == "__main__":
    try:
        main()
    except (quickjs.JSException, ValueError, MemoryError) as exc:
        print(json.dumps({"error": str(exc)[:500] or "脚本超过资源限制", "output": ""}), flush=True)
