import { el, icon } from './ui.js';

// 每类固定展示四个问题，最后一条优先选用已启用的生成工具。
const topics = [
  {
    shape: 'dna', label: '遗传育种',
    questions: [
      '想育出高蛋白又高产的大豆，亲本怎么选？',
      '两个大豆品种杂交后，从哪一代开始选单株？',
      '有一批大豆种质材料，怎么比较它们的抗倒伏能力？',
      { online: '帮我查查近三年大豆耐盐育种有哪些新进展', offline: '筛选耐盐大豆材料，苗期和成株期分别看什么？' },
    ],
    media: {
      image: '画一张大豆从亲本选配到育成新品种的流程图',
      video: '生成一段大豆开花到结荚的延时视频',
      '3d': '生成一个展示花瓣和花蕊的大豆花 3D 模型',
    },
    fallback: '两个亲本花期差一周，怎么安排播种时间？',
  },
  {
    shape: 'seedling', label: '耕作栽培',
    questions: [
      { online: '刚下过雨，帮我看看天气，哪天能下地播大豆？', offline: '春播大豆，怎么根据地温和墒情判断能不能播？' },
      '知道百粒重和发芽率，怎么算一亩地要播几斤大豆？',
      '大豆开花结荚了，怎么判断要不要追肥和浇水？',
      '豆叶落了大半，什么时候机收能少掉些豆粒？',
    ],
    media: {
      video: '生成一段播种机在大豆田开沟、下种、覆土的近景视频',
      image: '画一张大豆从播种到收获的农事日历',
      '3d': '生成一个展示大豆播深和行距的土壤剖面 3D 模型',
    },
    fallback: '一垄里隔几步就缺一截豆苗，还用补种吗？',
  },
  {
    shape: 'bug', label: '植物保护',
    questions: [
      '豆叶上有褐斑，拍哪些部位更容易判断病因？',
      { online: '帮我查查，本地大豆每株有多少蚜虫才要治？', offline: '豆叶背面有蚜虫，怎么数才知道要不要治？' },
      '草快盖过豆苗了，现在怎么除草才不伤苗？',
      '雨后豆苗成片发黄，怎么区分涝害和根部病害？',
    ],
    media: {
      image: '画一张豆田查虫路线图，标出在哪儿数虫',
      video: '生成一段翻看大豆叶背、用放大镜查蚜虫的视频',
      '3d': '生成一个可观察口器和触角的蚜虫 3D 放大模型',
    },
    fallback: '豆荚上有小孔，剥开有虫粪，接下来怎么排查？',
  },
  {
    shape: 'tofu', label: '食品加工',
    questions: [
      '做豆腐和做豆浆，挑黄豆的标准有什么不同？',
      '同样一斤黄豆，为什么做出来的豆腐有多有少？',
      '自己磨的豆浆豆腥味重，哪个环节可以改进？',
      '做豆腐剩下的豆渣，能做成哪些食品？',
    ],
    media: {
      video: '生成一段黄豆磨浆、点卤、压制成豆腐的工艺短视频',
      image: '画一张从干黄豆到成品豆腐的加工流程图',
      '3d': '生成一个装着白豆腐的木制压榨模具 3D 模型',
    },
    fallback: '豆腐切开有很多小孔，可能是哪个步骤出了问题？',
  },
  {
    shape: 'robot', label: '智慧农业',
    questions: [
      '用无人机拍了豆田，怎么看出哪里缺苗断垄？',
      '怎么用卫星遥感图比较不同地块的大豆长势？',
      '一块豆田有坡有洼，土壤墒情传感器怎么布点？',
      '怎样结合天气和巡田记录，给大豆病虫害做预警？',
    ],
    media: {
      '3d': '生成一个带太阳能板和传感器的农田监测站 3D 模型',
      image: '画一张大豆田气象站和墒情传感器的布点示意图',
      video: '生成一段无人机沿大豆田垄低空巡田的视频',
    },
    fallback: '给小块豆田配监测设备，预算有限先买什么？',
  },
];

const mediaIcons = { image: 'image', video: 'video', '3d': 'cube' };
const mediaLabels = { image: '绘图', video: '视频', '3d': '3D' };

export function setupStarters(input, updateForm, config) {
  const tools = new Set(config.custom_tools);
  const root = document.getElementById('starters');
  const buttons = document.getElementById('starter-topics');
  const panel = document.getElementById('starter-panel');
  const title = document.getElementById('starter-title');
  const questions = document.getElementById('starter-questions');
  const prompts = new Set();
  let active;

  function close(restoreFocus = false) {
    if (!active) return;
    panel.hidden = true;
    buttons.inert = false;
    active.setAttribute('aria-expanded', 'false');
    if (restoreFocus) active.focus({ preventScroll: true });
    active = null;
  }
  function choose(question) {
    close();
    const draft = input.value.trimEnd();
    input.value = !draft || prompts.has(draft) ? question : draft + '\n' + question;
    updateForm();
    input.focus();
  }
  function suggestion(text, media) {
    prompts.add(text);
    const button = el('button');
    button.type = 'button';
    if (media) {
      const badge = el('span', 'starter-media', mediaLabels[media]);
      badge.prepend(icon(mediaIcons[media]));
      button.append(badge);
    }
    button.append(el('span', 'starter-prompt', text));
    button.onclick = () => choose(text);
    return button;
  }
  for (const { shape, label, questions: items, media, fallback } of topics) {
    const button = el('button', '', label);
    button.type = 'button';
    button.prepend(icon(shape));
    button.setAttribute('aria-controls', panel.id);
    button.setAttribute('aria-expanded', 'false');
    const type = Object.keys(media).find(key => tools.has('generate_' + key));
    button.onclick = () => {
      active = button;
      button.setAttribute('aria-expanded', 'true');
      title.replaceChildren(icon(shape), label);
      const mode = config.web?.available && navigator.onLine ? 'online' : 'offline';
      questions.replaceChildren(
        ...items.map(item => suggestion(typeof item === 'string' ? item : item[mode])),
        suggestion(type ? media[type] : fallback, type),
      );
      buttons.inert = true;
      panel.hidden = false;
      panel.scrollIntoView({ block: 'nearest' });
      questions.firstElementChild.focus({ preventScroll: true });
    };
    buttons.append(button);
  }
  document.getElementById('starter-close').onclick = () => close(true);
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  });
  function dismissOutside(event) {
    if (active && !root.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  return close;
}
