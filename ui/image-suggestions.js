// Only detect intent locally. The model supplies the entire replacement prompt.
export function isImageRequest(value, uploads, local) {
  const text = value.trim();
  if (!text || text.length > 4000) return false;
  const references = uploads || (local && /(?:^|\s)@(?:"[^"]+"|[^\s"]+)/.test(text));
  // A question about a model, instructions for drawing, and a request for a
  // prompt are all ordinary chat, even when they quote an image request.
  if (/^[/\$]|如何|怎么|教程|提示词|提示语|原样照用|逐字照用|不(?:要|用)润色|只(?:需|要)?(?:分析|描述|解释|识别|翻译)/.test(text)
      || /^(?:请|帮我|给我)*(?:翻译|解释|介绍|分析|识别|列出|描述|比较|对比|查一下|什么是)|(?:生图|图片生成|生成图片|绘图).{0,6}(?:模型|原理|工具|收费|价格|接口|API)/i.test(text)
      || /(?:不|别|无需|禁止)(?:要|用|再|需要)?(?:帮我)?(?:生成|画|生图|出图|改图)|(?:写|画|生成|修改).{0,12}(?:代码|脚本|程序|表格|统计表|数据表)|\b(?:how to|prompt|do not|don't)\b/i.test(text)) return false;
  if (/转绘|重绘|扩图|换背景|换底色|(?:画|绘制)(?:一?[张幅个只朵棵条片座]|出|成)|(?:^|请|再|帮我|给我|麻烦你|能否|直接)(?:生图|出图|作图|修图|绘图|画(?!面|质|幅|风|家|作|册))/.test(text)) return true;
  if (/(?:生成|创作|做|设计|制作|绘制|来张|来一|想要|出一).{0,40}(?:一[张幅只朵棵]|图片|图像|插画|海报|壁纸|头像|照片|封面|图标|配图|图解|示意图|漫画|图(?:[，。！\s]|$)|logo)/i.test(text)) return true;
  if (/\b(?:draw|paint|illustrate|redraw)\b|\b(?:create|generate|design|make)\b.{0,50}\b(?:image|photo|poster|illustration|logo|portrait|wallpaper|picture)\b/i.test(text)) return true;
  if (!references) return false;
  return /改成|改为|换成|换为|变成|变为|转成|转为|替换|加上|去掉|移除|抠图|合成|拼接|修复|调成|改图|改一下|添加|去除|放到|放在|换一?个/.test(text)
    || /(?:生成|绘制|画|做).{0,24}(?:一版|版本|风格|效果)|\b(?:replace|remove|edit|combine|change)\b/i.test(text);
}
