"""网页端的 Responses 输出流。只传递公开正文和阶段，不转发推理原文。"""


async def consume_stream(result, write, set_phase, wait=None):
    """逐段交付正文，兼容只在消息结束时提供正文的服务。"""
    written = {}

    def complete(key, text):
        # 有些兼容服务只发送 done，或仅流式交付正文的前半段。
        offset = written.get(key, 0)
        if text and len(text) > offset:
            write(text[offset:])
            written[key] = len(text)

    try:
        async for event in result.stream_events():
            if event.type != "raw_response_event":
                continue
            if wait:
                await wait()
            data = event.data
            kind = data.type
            if kind == "response.created":
                written.clear()
                set_phase("waiting")
            elif kind in ("response.reasoning_text.delta", "response.reasoning_summary_text.delta"):
                set_phase("thinking")
            elif kind == "response.output_item.added":
                if data.item.type == "reasoning":
                    set_phase("thinking")
                elif data.item.type == "function_call":
                    set_phase("preparing")
                elif data.item.type == "message":
                    # 消息项可早于正文首字到达。切到工具时仍保留当前过程组。
                    set_phase("writing")
            elif kind == "response.output_text.delta" and data.delta:
                key = (data.output_index, data.content_index)
                written[key] = written.get(key, 0) + len(data.delta)
                write(data.delta)
            elif kind == "response.output_text.done":
                complete((data.output_index, data.content_index), data.text)
            elif kind == "response.output_item.done" and data.item.type == "message":
                for i, part in enumerate(data.item.content):
                    if part.type == "output_text":
                        complete((data.output_index, i), part.text)
        if not written and not result.interruptions and result.final_output:
            write(str(result.final_output))
    finally:
        if not result.is_complete:
            result.cancel()
