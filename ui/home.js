import { el, icon, toast } from './ui.js';
import { solarTerm } from './solar.js';

const topics = {
  breed: {
    hint: '输入育种目标、亲本材料或试验数据…', pose: 'dna',
    questions: [
      '高产、高蛋白大豆的亲本怎么选？',
      '怎样分析大豆多点区域试验数据？',
      '帮我设计大豆耐盐种质筛选试验。',
      '如何从系谱中判断亲本的亲缘关系？',
      '大豆杂交后代从哪一代开始单株选择？',
      '怎样估算大豆百粒重的广义遗传力？',
      '帮我设计一张大豆品系田间调查表。',
      '如何比较不同品系的产量稳定性？',
      '怎样从多年数据中筛选早熟材料？',
      '高油与高蛋白性状如何兼顾？',
      '如何安排花期不同的亲本同期杂交？',
      '帮我整理抗倒伏性状的评价指标。',
      '如何验证大豆抗病分子标记的可靠性？',
      '种质资源有重复记录，怎样核对？',
      '查找近五年大豆耐旱育种研究并列出来源。',
    ],
  },
  grow: {
    hint: '输入种植地区、品种或田间管理问题…', pose: 'water',
    questions: [
      '怎样根据地温和墒情确定大豆播期？',
      '已知发芽率和目标株数，怎么算播种量？',
      '帮我做一份大豆苗期田间管理清单。',
      '如何判断大豆缺苗是否需要补种？',
      '不同分枝习性的品种怎么确定种植密度？',
      '大豆开花期如何判断是否需要灌水？',
      '如何结合土壤检测结果制定施肥计划？',
      '怎么区分大豆的开花期和结荚期？',
      '帮我设计一个大豆种植密度对比试验。',
      '雨后地块积水，需要记录哪些情况？',
      '如何从播种和出苗记录估算成熟期？',
      '如何比较两种耕作方式的保墒效果？',
      '大豆根瘤数量偏少，应该从哪里查起？',
      '大豆收获前怎样抽样估产？',
      '帮我把本季农事记录整理成时间表。',
    ],
  },
  protect: {
    hint: '描述症状，或上传病虫害照片…', pose: 'bug',
    questions: [
      '大豆叶片发黄，怎样逐步排查原因？',
      '拍哪些部位有助于辨认大豆病害？',
      '如何区分虫咬孔洞和病斑穿孔？',
      '怎样记录大豆蚜虫的田间分布？',
      '帮我设计一张病虫害巡田记录表。',
      '大豆叶片卷曲，先检查哪些线索？',
      '如何区分药害和缺素引起的症状？',
      '根部褐变，怎么采集有代表性的样本？',
      '大豆幼苗成片萎蔫，如何排查？',
      '如何计算发病株率和病情指数？',
      '大豆花荚期要重点观察哪些虫害？',
      '怎样比较两个品种的田间抗病表现？',
      '大豆锈病与褐斑病有哪些识别要点？',
      '连续降雨后，巡田路线怎么安排？',
      '如何制定大豆田杂草综合防控方案？',
    ],
  },
};

function greeting(date) {
  const hour = date.getHours();
  if (hour < 5 || hour >= 23) return '夜深了，还在忙吗？';
  if (hour < 9) return '早上好，去田里看看？';
  if (hour < 12) return '上午好，今天研究什么？';
  if (hour < 14) return '中午好，聊点什么？';
  if (hour < 18) return '下午好，试验顺利吗？';
  return '晚上好，整理数据吗？';
}

// Shuffle a full deck. A batch of three never repeats the preceding batch.
function nextBatch(topic) {
  if (!topic.deck?.length) {
    const deck = topic.questions.slice();
    for (let i = deck.length - 1; i > 0; --i) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    if (topic.last) deck.sort((a, b) => Number(topic.last.includes(a)) - Number(topic.last.includes(b)));
    topic.deck = deck;
  }
  topic.last = topic.deck.splice(0, 3);
  return topic.last;
}

export function setupHome(input, play, update) {
  const section = document.getElementById('topics');
  const tabs = section.querySelectorAll('[data-topic]');
  const panel = document.getElementById('topic-panel');
  const list = document.getElementById('topic-questions');
  const workspace = section.closest('.workspace');
  const field = document.getElementById('season-field');
  const title = document.getElementById('greeting');
  let selected, term, hasImages, introTimer, clockTimer;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  function showQuestions() {
    list.replaceChildren(...nextBatch(topics[selected.dataset.topic]).map(text => {
      const row = el('button');
      row.type = 'button';
      row.append(icon('arrow'), text);
      row.onclick = () => {
        // Append to an existing draft without silently overwriting notes or @ references.
        const prefix = input.value && !/\s$/.test(input.value) ? '\n' : '';
        input.setRangeText(prefix + text, input.value.length, input.value.length, 'end');
        select(null);
        input.focus({preventScroll: true});
        input.dispatchEvent(new Event('input', {bubbles: true}));
        play('nod');
      };
      return row;
    }));
  }
  function select(tab) {
    selected = tab;
    for (const button of tabs) button.setAttribute('aria-expanded', String(button === tab));
    panel.hidden = !tab;
    if (tab) showQuestions();
    else list.replaceChildren();
  }
  for (const button of tabs) {
    button.onclick = () => {
      select(selected === button ? null : button);
      update();
      if (selected) play(topics[button.dataset.topic].pose);
      else play('waveBack');
    };
  }
  document.getElementById('more-questions').onclick = () => {
    showQuestions();
    play('book');
  };
  section.addEventListener('keydown', event => {
    if (event.key === 'Escape' && selected) {
      selected.focus();
      selected.click();
    }
  });

  function season() {
    const weather = !section.hidden && !input.value && !hasImages && !document.hidden ? term?.[1] : undefined;
    if (weather === workspace.dataset.season) return;
    field.replaceChildren();
    field.hidden = !weather;
    if (!weather) {
      delete workspace.dataset.season;
      return;
    }
    field.dataset.weather = workspace.dataset.season = weather;
    for (let i = 0; i < 18; i++) {
      const flake = el('i');
      flake.style.left = (2 + Math.random() * 96) + '%';
      flake.style.animationDuration = (weather === 'rain' ? 1.2 + Math.random() : 7 + Math.random() * 5) + 's';
      flake.style.animationDelay = -Math.random() * 12 + 's';
      flake.style.scale = 0.5 + Math.random() * 0.7;
      field.append(flake);
    }
  }
  function clock() {
    clearTimeout(clockTimer);
    const now = new Date();
    term = solarTerm(now);
    title.textContent = term ? '今日' + term[0] + '，' + ({
      green: '新芽初长', petals: '春意正好', rain: '雨润田间', grain: '田间正忙',
      sun: '夏日正长', leaves: '秋意渐浓', frost: '露凝叶尖', snow: '冬日安好',
    })[term[1]] : greeting(now);
    season();
    if (!document.hidden && !section.hidden) {
      const next = new Date(now);
      next.setMinutes(60, 0, 0);
      clockTimer = setTimeout(clock, next - now + 50);
    }
  }
  document.addEventListener('visibilitychange', clock);
  function cancelIntro() { clearTimeout(introTimer); }
  for (const name of ['pointerdown', 'keydown', 'input']) {
    workspace.addEventListener(name, cancelIntro, {capture: true});
  }
  // A dropped document has a browser filename but no trustworthy local path.
  // Let the user choose the actual reference through the existing @ picker.
  function documentAction(name) {
    if (/\.(xlsx?|xlsm|xlsb|xltx?)$/i.test(name)) return 'draw';
    if (/\.(pdf|docx?|pptx?)$/i.test(name)) return 'book';
  }
  input.form.addEventListener('drop', event => {
    if (section.hidden) return;
    const docs = [...event.dataTransfer.files].filter(file => documentAction(file.name));
    if (!docs.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    input.form.classList.remove('drag-images');
    cancelIntro();
    const local = !document.getElementById('mention').hidden;
    toast(local ? '文档尚未添加。请用 @ 引用本机文件，图片可直接拖入。' : '局域网页面仅支持拖入图片。');
    play(documentAction(docs[0].name));
  }, true);
  function reactToReference() {
    if (section.hidden || document.getElementById('mention').hidden) return;
    const match = input.value.slice(0, input.selectionStart).match(/(?:^|\s)@(?:"([^"\n]+)"|([^\s"]+))\s*$/);
    const action = match && documentAction(match[1] || match[2]);
    if (action) play(action);
  }
  input.form.addEventListener('dragenter', event => {
    if (section.hidden || input.form.contains(event.relatedTarget)) return;
    cancelIntro();
    if ([...event.dataTransfer.items].some(item => item.type.startsWith('image/'))) play('inspect');
  });
  return {
    reactToReference,
    get visible() { return !section.hidden; },
    get placeholder() { return selected && topics[selected.dataset.topic].hint; },
    enter() {
      if (reduced.matches || input.value || hasImages || selected) return;
      play('emerge');
      const action = term && (term[0] === '芒种' ? 'plant' : ({
        rain: 'umbrella', frost: 'frost', snow: 'frost', green: 'bloom',
        petals: 'bloom', grain: 'plant', sun: 'water', leaves: 'pick',
      })[term[1]]);
      if (action) introTimer = setTimeout(() => {
        if (!section.hidden && !reduced.matches && !input.value && !hasImages) play(action);
      }, 1550);
    },
    sync(visible, images) {
      hasImages = images;
      if (section.hidden === visible) {
        section.hidden = !visible;
        if (!visible) {
          cancelIntro();
          select(null);
        }
        clock();
      } else season();
    },
    reset() {
      cancelIntro();
      select(null);
    },
  };
}
