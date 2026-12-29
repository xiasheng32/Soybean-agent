// Little Sprout. Work on a 48 × 48 pixel grid with room above for jumps.
// Each part has its own poses. Keep the pixel edges, even when moving.
const ink = {
  k: '#3e1e0d', e: '#321609', c: '#9c5624', o: '#ed9026', g: '#ffb635', y: '#ffda81',
  h: '#fff1bb', w: '#fffcf5', b: '#ff815c', r: '#a62f40', p: '#fa535f', f: '#ffabb0',
  v: '#367422', l: '#5d9414', a: '#7caf1e', i: '#c4dd3a', n: '#355471', u: '#65bfd4', z: '#c9edf2',
  d: '#26344d', s: '#8298b5', m: '#bbcadc', t: '#25888d', j: '#78eaaa', q: '#e3a45b',
  shadow: '#60462a42', halo: '#60462a1a', plum: '#6d4075', dusk: '#434585', lilac: '#d4baff',
};

const boards = [
  { id: 'bolt', name: '薄荷闪电', grip: 'n', rim: 'p', base: 't', wheel: 'g', mark: 'j' },
  { id: 'bean', name: '青芽', grip: 'v', rim: 'i', base: 'l', wheel: 'j', mark: 'y' },
  { id: 'sakura', name: '樱花', grip: 'r', rim: 'f', base: 'p', wheel: 'f', mark: 'w' },
  { id: 'night', name: '星夜', grip: 'dusk', rim: 'lilac', base: 'plum', wheel: 'u', mark: 'h' },
];

const leftLeaf = [
  '.....kkkkkkk.......',
  '..kkkaaaaaaakk.....',
  '.kaaaaiiaaaaalkk...',
  'kaaaaaaiaaaialaak..',
  'kaliiiiiiaaailalk..',
  '.kallllliiiiilallk.',
  '.kalllllliiliiillk.',
  '.kllllliiilllliilk.',
  '..klliiillllvlliiik',
  '...kliilllllvvkklii',
  '....kllllllvvk..kll',
  '.....kkvvvvkk....kk',
  '.......kkkk........',
];
const rightLeaf = [
  '.....kkkkk...',
  '...kklaiaakk.',
  '..klaaiiaaalk',
  '.klliiiiiiilk',
  'kliililllllk.',
  'iilllliillk..',
  'llkkllvvkk...',
  'kk..kkkk.....',
];
const shoe = ['kkkkkkkk', 'kcccccck', 'kcccccck', 'kcccccck', '.kkkkkk.'];
const arm = ['...kkkkk', '..kyyyyk', '.khhyyyk', 'khhyyygk', 'kyyyggk.', 'kggggk..', '.kkkk...'];
const raised = ['.kkkk...', 'khhyyk..', 'khyyygk.', 'kyyyggkk', '.kgggyyk', '..kkgggk', '....kkkk'];
const paw = ['..kkkk.', '.khyyyk', 'khhyyyk', 'kyyyygk', 'kyyggk.', '.kkkk..'];
const heart = [
  '..rrr...rrr..', '.rffpr.rpppr.', 'rfwwpprpppppr', 'rfwpppppppppr',
  'rpppppppppppr', '.rpppppppppr.', '..rpppppppr..', '...rpppppr...',
  '....rpppr....', '.....rpr.....', '......r......',
];
const blossom = [
  '....rrr....', '...rfffr...', '.rrrfffrrr.', 'rffpppppffr',
  'rffphggpffr', '.rppgggppr.', '..rpppppr..', '.rfffpfffr.',
  '.rfffrfffr.', '..rrr.rrr..',
];
const bulb = [
  '...kkk...', '.kkhhhkk.', '.khwhhgk.', 'khwhhhhgk', 'khwhhyggk',
  'khygygygk', '.kgggggk.', '..kgygk..', '..kkkkk..', '..kzzzk..', '...kkk...',
];
const pencil = [
  '........kkk.', '......kkwfpk', '....kkhggwpk', '..kkhgggkkk.',
  '.khhggkk....', 'kkhhkk......', 'kkkk........',
];
const brush = [
  '........kkk', '.......kggk', '.....kkgkk.', '...kkggk...',
  '..kzukk....', '.kppk......', '.kbbk......', 'krrk.......', 'kkk........',
];

// [cycle length in tenths of a second, representative still for reduced motion]
const trickClips = {
  ollie: [15, 5], kickflip: [17, 9], shoveIt: [17, 7], manual: [22, 10], indy: [18, 8],
};
const ridingClips = {
  ...trickClips, treFlip: [22, 10], flowerJump: [24, 11], glance: [16, 9], wobble: [18, 7],
};
const clips = {
  emerge: [15, 13], dna: [32, 8], bug: [30, 12], book: [18, 8], nod: [9, 4],
  peek: [42, 6], umbrella: [32, 8], frost: [28, 7], festival: [28, 12],
  perch: [38, 18], yawn: [18, 8], waveBack: [12, 5],
  idle: [57, 0], wave: [72, 5], listen: [34, 9], photo: [38, 8],
  think: [36, 14], wait: [24, 10], write: [16, 5], draw: [28, 20],
  inspect: [32, 11], sleep: [32, 16], cheer: [17, 4], oops: [22, 8],
  wink: [9, 3], heart: [18, 9], dance: [22, 6], bloom: [22, 12],
  plant: [38, 12], water: [36, 22], pull: [36, 24], pick: [36, 13], cook: [32, 11],
  computer: [32, 19], browse: [32, 7], skate: [36, 4], skip: [36, 6],
  sit: [40, 8], nap: [40, 12], ...ridingClips,
};
const headroom = 31;

function paint(ctx, pose, t, direction = 1, turn = null, motion = {}) {
  const skating = pose === 'skate' || !!ridingClips[pose] || !!turn;
  const rect = (color, x, y, w = 1, h = 1) => {
    ctx.fillStyle = ink[color];
    ctx.fillRect(x, y, w, h);
  };
  function stamp(rows, x, y, flip = false) {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) {
        if (row[i] !== '.') rect(row[i], x + (flip ? row.length - i - 1 : i), y + j);
      }
    });
  }
  function line(color, x1, y1, x2, y2, width = 1) {
    const steps = Math.max(1, Math.abs(x2 - x1), Math.abs(y2 - y1));
    const pad = Math.floor(width / 2);
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x1 + (x2 - x1) * i / steps);
      const y = Math.round(y1 + (y2 - y1) * i / steps);
      rect(color, x - pad, y - pad, width, width);
    }
  }
  function move(x, y, draw) {
    ctx.save();
    ctx.translate(x, y);
    draw();
    ctx.restore();
  }
  function star(x, y, size = 2) {
    rect('o', x, y - size, 1, 1 + size * 2);
    rect('o', x - size, y, 1 + size * 2);
    if (size > 1) rect('g', x - 1, y - 1, 3, 3);
    rect('h', x, y);
  }

  // The outline, sunny edge, cream reflection and curved seed scar stay registered.
  function bean() {
    for (const [color, rows] of [
      ['k', [[18, 16, 27], [15, 17, 25], [13, 19, 22], [12, 21, 18], [11, 23, 14], [10, 26, 9]]],
      ['g', [[18, 17, 25], [16, 18, 23], [14, 20, 20], [13, 22, 16], [12, 24, 12], [11, 27, 6]]],
      ['y', [[18, 18, 20], [16, 19, 18], [15, 20, 16], [14, 22, 13], [13, 24, 9], [12, 27, 4]]],
    ]) {
      for (const [x, y, height] of rows) rect(color, x, y, 48 - 2 * x, height);
    }
    rect('y', 23, 36, 8, 3);
    rect('y', 32, 32, 2, 4);
    rect('h', 18, 19, 4, 2);
    rect('h', 16, 20, 4, 2);
    rect('h', 15, 21, 3, 2);
    stamp(['....cc', '...ccc', '..ccc.', '.ccc..', 'cc....'], 27, 35);
  }

  function leaves(tilt, sway = 0, droop = 0) {
    rect('k', 22, 11, 5, 8);
    rect('k', 20, 13, 9, 3);
    rect('l', 23, 13, 3, 5);
    // The stalk stays anchored while the tips bend in the wind and rebound on landing.
    const root = Math.round(sway / 2);
    if (root || droop) {
      line('k', 24, 15, 24 + root, 11 + droop, 5);
      line('l', 24, 15, 24 + root, 11 + droop, 3);
    }
    stamp(leftLeaf, 5 + sway, 3 + tilt + droop);
    stamp(rightLeaf, 26 + sway, 8 - tilt + droop);
    stamp(['..kk.', '.kik.', 'kiilk', 'kllvk', '.kkk.'], 22 + root, 8 + droop);
    rect('l', 23, 14, 4, 2);
  }

  function face(eyes, mouth, x, y, facing = 0) {
    // Turn the face towards the nose of the board and foreshorten the far cheek.
    const center = 24 + Math.round(4 * facing) + x;
    for (const side of [-1, 1]) {
      const cx = center + (5 - Math.round(Math.abs(facing))) * side;
      const cheek = cx + side * 3;
      const inset = Math.round(2 * Math.max(0, side * facing));
      rect('b', cheek - 2 + (side < 0 ? inset : 0), 28 + y, 4 - inset, 2);
      if (pose === 'heart') rect('p', cheek - 1, 29 + y, 2, 2);
      if (eyes === 'happy' || (eyes === 'wink' && side === 1)) {
        stamp(['..ee..', '.eeee.', 'ee..ee', 'e....e'], cx - 3, 23 + y);
      } else if (eyes === 'closed') {
        stamp(['e....e', 'eeeeee', '.eeee.'], cx - 3, 25 + y);
      } else if (eyes === 'blink') {
        rect('e', cx - 2, 25 + y, 4, 1);
      } else if (eyes === 'squeeze') {
        stamp(['ee...', '..ee.', '...ee', '..ee.', 'ee...'], cx - 2, 23 + y, side === 1);
      } else {
        stamp(['.ee.', 'eewe', 'eewe', 'eeee', 'eeee', '.ee.'], cx - 2, 22 + y);
      }
    }
    const mouths = {
      smile: ['e....e', '.eeee.'], happy: ['eeeeee', 'eppppe', 'effffe', '.eeee.'],
      round: ['.ee.', 'eppe', '.ee.'], flat: ['eeee'], sad: ['.eeee.', 'e....e'],
    };
    const lips = mouths[mouth];
    stamp(lips, center - lips[0].length / 2, (lips.length < 3 ? 29 : 28) + y);
  }

  function arms(left, right) {
    for (const flip of [false, true]) {
      const angle = flip ? right : left;
      if (angle === 'front') continue;
      const x = angle === 'up' ? 5 : angle === 'out' ? 4 : 6;
      stamp(angle === 'up' ? raised : arm, flip ? 40 - x : x, angle === 'up' ? 24 : angle === 'out' ? 28 : 32, flip);
    }
  }

  function hold(x, y) {
    stamp(paw, x, y);
    stamp(paw, 41 - x, y, true);
  }

  function sketch(isChart) {
    const phase = isChart ? Math.min(2, Math.floor(t / 8)) : Math.floor(t / 8);
    const stroke = t % 8;
    rect('k', 11, 33, 26, 11);
    rect('c', 12, 34, 24, 9);
    rect('w', 13, 34, 22, 8);
    if (isChart) {
      for (let i = 0; i <= phase; i++) {
        const height = i < phase || t >= 24 ? 3 + i * 2 : 1 + Math.floor(stroke * (2 + i * 2) / 7);
        rect(['u', 'a', 'p'][i], 16 + i * 6, 41 - height, 4, height);
      }
    } else {
      rect('z', 15, 36, 17);
      rect('z', 15, 39, 17);
      rect('n', 15, 36 + phase * 3, stroke * 2 + 1);
      if (phase) rect('n', 15, 36, 16);
    }
    stamp(paw, 9, 35);
    const x = isChart ? 17 + phase * 6 : 16 + stroke * 2;
    const y = isChart ? 40 - (t >= 24 ? 6 : Math.floor(stroke * (2 + phase * 2) / 7)) : 36 + phase * 3 + t % 2;
    const pen = isChart ? brush : pencil;
    stamp(pen, x, y - pen.length + 1);
    stamp(paw, x + 4, y - 3, true);
  }

  function photo() {
    const y = t % 19 < 3 ? 31 : 32;
    rect('k', 13, y, 22, 13);
    rect('w', 14, y + 1, 20, 11);
    rect('u', 15, y + 2, 18, 8);
    rect('h', 27, y + 3, 3, 3);
    for (let i = 0; i < 5; i++) {
      rect('l', 15 + i, y + 9 - i, 11 - i * 2);
      if (i < 3) rect('a', 23 + i, y + 9 - i, 10 - i * 2);
    }
    hold(10, y + 3);
    if (t >= 5 && t <= 11) star(36, y - 3, t === 8 ? 3 : 2);
  }

  function hourglass() {
    const sand = Math.floor(t / 6);
    rect('k', 17, 31, 14, 2);
    rect('k', 17, 42, 14, 2);
    for (let i = 0; i < 5; i++) {
      const inset = Math.min(i, 3);
      for (const y of [33 + i, 41 - i]) {
        rect('n', 18 + inset, y, 12 - inset * 2);
        rect('z', 19 + inset, y, 10 - inset * 2);
      }
      if (i >= sand && i < 4) rect('o', 20 + i, 33 + i, 8 - 2 * i);
      if (i <= sand) rect('o', 20 + i, 41 - i, 8 - 2 * i);
    }
    rect('o', 23, 37 + t % 4, 2);
    hold(12, 35);
  }

  function thinking() {
    stamp([
      '..kkkk......', '.khyyyk.....', 'khhyyyykkk..', 'kyyyyyyyyyk.', 'kyygggyyyygk',
      '.kkkkggggggk', '.....kkkkkk.',
    ], 23, t % 12 < 6 ? 30 : 31);
    if (t < 21) {
      for (let i = 0; i <= Math.min(2, Math.floor(t / 6)); i++) {
        const x = 37 + 4 * i, y = 20 - i * 4;
        rect('k', x, y, 3, 3);
        rect('h', x + 1, y + 1);
      }
    } else {
      stamp(bulb, 39, t < 24 ? 7 : 5);
      if (t >= 24 && t < 32) {
        rect('o', 43, 1, 1, 2);
        rect('o', 37, 3, 2, 2);
        rect('o', 48, 3, 2, 2);
      }
    }
  }

  function inspect() {
    const x = 30 + [0, 1, 2, 1, 0, -1, -2, -1][Math.floor(t / 4)];
    const y = t % 16 < 8 ? 24 : 25;
    for (let i = 4; i <= 11; i++) {
      rect('k', x + i - 2, y + i, 5, 2);
      rect('c', x + i - 1, y + i, 3, 1);
    }
    for (const [width, height] of [[15, 7], [13, 11], [11, 13], [7, 15]]) {
      rect('n', x - (width - 1) / 2, y - (height - 1) / 2, width, height);
    }
    rect('z', x - 5, y - 3, 11, 7);
    rect('z', x - 3, y - 5, 7, 11);
    stamp(['.eeee.', 'eeewwe', 'eeewwe', 'eeeeee', 'eeeeee', 'eeeeee', '.eeee.'], x - 3, y - 3);
    rect('w', x - 4, y - 3, 2, 2);
    stamp(paw, x + 3, y + 6, true);
    if (t >= 8 && t < 14) star(x + 6, y - 6, 2);
  }

  function effects() {
    if (pose === 'think') thinking();
    if (pose === 'wait') hourglass();
    if (pose === 'write' || pose === 'draw') sketch(pose === 'draw');
    if (pose === 'photo') photo();
    if (pose === 'inspect') inspect();
    if (pose === 'wink') star(38, 22, t < 6 ? 3 : 1);
    if (pose === 'listen' && t < 13) {
      rect('o', 41, 19, 2, 4);
      if (t > 3) rect('o', 45, 21, 2, 3);
    }
    if (pose === 'sleep') {
      const z = ['nnnnn', '...n.', '..n..', '.n...', 'nnnnn'];
      stamp(z, 37 + Math.floor(t / 8), 22 - Math.floor(t / 4));
      if (t >= 8 && t < 28) stamp(z, 43, 15 - Math.floor(t / 4));
    }
    if (pose === 'heart') {
      const y = t < 3 || t > 14 ? 33 : 31;
      stamp(heart, 18, y);
      hold(13, y + 3);
      const tiny = ['.pp.pp.', 'ppppppp', 'ppppppp', '.ppppp.', '..ppp..', '...p...'];
      if (t > 2) stamp(tiny, 38, 23 - t);
      if (t > 6) stamp(tiny, 2, 28 - t);
    }
    if (pose === 'dance') {
      const note = ['..nnnn', '..n..n', '..n...', '..n...', 'nnn...', 'nnn...'];
      stamp(note, 1, 25 - t % 11);
      stamp(note, 41, 21 - (t + 5) % 11);
    }
    if (pose === 'bloom') {
      const rise = Math.min(11, t * 2, (22 - t) * 2);
      rect('v', 23, 10 - rise, 3, rise + 2);
      rect('a', 24, 10 - rise, 1, rise + 2);
      stamp(blossom, 19, 6 - rise);
      if (t > 5 && t < 18) {
        star(15, 0, 1 + t % 2);
        star(34, 2, 2 - t % 2);
      }
    }
    if (pose === 'cheer' && t >= 2) {
      for (const side of [-1, 1]) {
        star(24 + side * 19, 18 + t % 4, 1 + (t + side + 1) % 3);
        rect('p', 24 + side * 15, t - 2, 2, 3);
        rect('a', 24 + side * 22, 9 + t, 2, 2);
      }
    }
    if (pose === 'oops') {
      stamp(['..n..', '.nzn.', '.nun.', 'nwzun', 'nuuun', '.nnn.'], 35, 20 + Math.floor(t / 4));
    }
  }

  // Keep hands, props and scenery on separate layers from the moving body.
  function actor(x, y, { eyes = t === 18 ? 'blink' : 'open', mouth = 'smile',
    look = 0, tilt = 0, left = 'front', right = 'front', feet = 41,
    facing = skating ? direction : 0, lookY = 0, sway = 0, droop = 0 } = {}) {
    move(x, y, () => {
      if (feet !== null) {
        stamp(shoe, 15, feet - y);
        stamp(shoe, 25, feet - y, true);
      }
      arms(left, right);
      bean();
      leaves(tilt, sway, droop);
      face(motion.tap ? 'wink' : eyes, motion.tap ? 'happy' : mouth, look, lookY, facing);
    });
  }

  ctx.clearRect(-4, -headroom, 56, 49 + headroom);
  const pen = { rect, stamp, star, line, actor, motion, board: motion.board || boards[0] };
  if (pose === 'emerge') {
    const rise = [42, 39, 34, 27, 18, 8, 0, -4, -2, 1, 0, 0, 0, 0, 0][t];
    ctx.save();
    ctx.beginPath();
    ctx.rect(-4, -headroom, 56, headroom + 46);
    ctx.clip();
    actor(0, rise, { feet: 41 + Math.min(0, rise), tilt: t < 11 ? Math.round(Math.sin(t * 2) * 2) : 0,
      eyes: t < 5 ? 'closed' : t < 10 ? 'happy' : 'open', mouth: t < 6 ? 'round' : 'happy',
      left: t < 9 ? 'out' : 'down', right: t < 6 || t === 11 || t === 12 ? 'out' : 'up' });
    ctx.restore();
    if (t < 8) soil(pen, 24);
    if (t >= 4 && t <= 10) {
      for (const sign of [-1, 1]) {
        rect('c', 23 + sign * (10 + t), 35 + Math.round((t - 7) ** 2), 3, 2);
        rect('q', 23 + sign * (13 + t), 30 + Math.round((t - 7) ** 2), 2, 2);
      }
    }
    return;
  }
  if (homeScenes[pose]) return homeScenes[pose](pen, t);
  if (pose === 'sit' || pose === 'nap') return rest(pen, t, pose === 'nap');
  if (skating) {
    if (turn) drawTurn(pen, turn);
    else skate(pen, t, pose, direction);
    if (motion.tap) star(24 - 20 * direction, 6 - motion.tap, motion.tap < 3 ? 2 : 1);
    return;
  }
  if (scenes[pose]) return scenes[pose](pen, t);

  let eyes = 'open', mouth = 'smile', left = 'down', right = 'down';
  let dx = 0, dy = 0, lookX = 0, lookY = 0, tilt = 0, lift = 0;
  if (t === 18 || t === 43) eyes = 'blink';
  if (t % 32 >= 28) tilt = 1;
  switch (pose) {
    case 'peek':
      dy = 1;
      lookY = 2;
      lookX = 1;
      tilt = 1;
      break;
    case 'nod':
      dy = [0, 1, 3, 2, 0, -1, 0, 1, 0][t];
      lookY = Math.max(0, dy - 1);
      eyes = t < 6 ? 'happy' : 'open';
      mouth = 'happy';
      tilt = Math.sign(dy);
      break;
    case 'frost':
      tilt = t % 6 < 3 ? -1 : 1;
      left = right = 'front';
      eyes = t % 12 < 3 ? 'closed' : 'open';
      mouth = 'round';
      break;
    case 'waveBack':
    case 'wave':
      if (t < 14) {
        right = t % 6 < 3 ? 'out' : 'up';
        mouth = 'happy';
        if (t >= 3 && t < 8) eyes = 'happy';
        dy = right === 'up' ? -1 : 0;
        tilt = -dy;
      }
      break;
    case 'wink':
      right = 'up';
      eyes = 'wink';
      mouth = 'happy';
      tilt = -1;
      dx = 1;
      break;
    case 'listen':
      lookX = t < 12 ? -1 : t < 24 ? 1 : 0;
      lookY = 1;
      right = 'up';
      tilt = t < 13 ? 1 : -1;
      break;
    case 'think':
      right = 'front';
      lookX = t < 10 ? -1 : 1;
      lookY = -1;
      mouth = t < 22 ? 'flat' : 'round';
      if (t >= 22) left = 'up';
      tilt = lookX;
      break;
    case 'inspect':
      right = 'front';
      lookX = -1;
      tilt = t < 16 ? 1 : -1;
      break;
    case 'photo':
    case 'wait':
    case 'write':
    case 'draw':
      left = right = 'front';
      if (pose === 'wait') lookY = -1;
      lookX = pose === 'write' ? Math.sign(t % 8 - 3) : pose === 'draw' ? Math.sign(t - 11) : 0;
      if (pose === 'photo' && t < 8) eyes = 'happy';
      if (pose === 'wait') mouth = 'round';
      tilt = t % 8 < 4 ? 0 : 1;
      break;
    case 'sleep':
      eyes = 'closed';
      mouth = t < 16 ? 'round' : 'smile';
      dy = t < 16 ? 0 : 1;
      lookY = 1;
      tilt = 1;
      break;
    case 'heart':
      left = right = 'front';
      eyes = 'happy';
      mouth = 'happy';
      dy = t > 2 && t < 12 ? -1 : 0;
      break;
    case 'dance':
      lift = t % 8 < 4 ? 1 : -1;
      dx = tilt = lift;
      dy = t % 4 < 2 ? -1 : 0;
      eyes = 'happy';
      mouth = 'round';
      left = lift === 1 ? 'out' : 'up';
      right = lift === 1 ? 'up' : 'out';
      break;
    case 'festival':
    case 'bloom':
      eyes = t < 6 ? 'closed' : 'happy';
      mouth = t < 6 ? 'round' : 'happy';
      left = right = t < 6 ? 'down' : 'out';
      break;
    case 'cheer':
      dy = [1, 2, -1, -4, -6, -6, -4, -1, 1, 0, -2, -3, -2, 0, 1, 0, 0][t];
      eyes = 'happy';
      mouth = 'happy';
      left = right = dy < 0 ? 'up' : 'out';
      tilt = Math.sign(-dy);
      break;
    case 'oops':
      eyes = t < 5 ? 'closed' : 'open';
      mouth = 'sad';
      dy = lookY = 1;
      tilt = -1;
      break;
  }
  if (pose === 'wave' || pose === 'idle') {
    lookX = motion.lookX || 0;
    lookY = motion.lookY || 0;
  }

  ctx.save();
  ctx.translate(dx, dy);
  const feet = 41 - (pose === 'cheer' && dy < 0 ? 0 : dy);
  stamp(shoe, lift === -1 ? 13 : 15, feet - (lift === -1 ? 2 : 0));
  stamp(shoe, lift === 1 ? 27 : 25, feet - (lift === 1 ? 2 : 0), true);
  arms(left, right);
  bean();
  leaves(tilt);
  face(eyes, mouth, lookX, lookY);
  effects();
  if (pose === 'frost') {
    stamp(['..zzzzzz..', 'zzwwwwzzzz', 'z..z.....z'], 8, 3 + tilt);
    stamp(['..zzzz.', 'zzwwwzz'], 31, 8 - tilt);
    hold(14, 33);
    if (t % 12 < 8) star(43, 13, 2);
  }
  if (pose === 'festival') {
    const height = Math.max(0, Math.min(12, t * 2, (28 - t) * 2));
    rect('v', 23, 10 - height, 3, height + 1);
    stamp(blossom, 19, 3 - height);
    for (let i = 0; i < 10; ++i) {
      const age = t - i;
      if (age < 0 || age > 17) continue;
      const x = 23 + (i % 2 ? -1 : 1) * Math.round(4 + 19 * Math.sin(Math.PI * age / 23));
      const y = -6 + Math.round(age * age / 6);
      if (i % 3 === 0) star(x, y, 1);
      else stamp(['.f.', 'fpp', '.p.'], x, y);
    }
  }
  ctx.restore();
}

// The welcome screen has room for larger props. Keep these out of the random click rotation.
const homeScenes = {
  dna({actor, rect, line, stamp}, t) {
    actor(-7, 0, {look: 1, left: 'down', tilt: Math.sign(Math.sin(t / 4))});
    for (const x of [8, 19]) {
      rect('d', x, 21, 9);
      rect('d', x, 22, 1, 6);
      rect('d', x + 8, 22, 1, 6);
      rect('d', x + 1, 28, 7);
      rect('w', x + 1, 22, 2);
    }
    rect('d', 16, 24, 4);
    const coil = y => Math.round(6 * Math.cos((y - t / 2) * Math.PI / 12));
    for (let y = 0; y < 31; y += 3) {
      const dx = coil(y);
      line('lilac', 40 - dx, 8 + y, 40 + dx, 8 + y, 2);
    }
    for (let y = 0; y < 31; y++) {
      for (const sign of [-1, 1]) {
        line(sign < 0 ? 'dusk' : 't', 40 + sign * coil(y), 8 + y, 40 + sign * coil(y + 1), 9 + y, 2);
      }
    }
    stamp(paw, 27, 32, true);
  },
  bug({actor, rect, stamp, line, star}, t) {
    const x = 37 + Math.round(2 * Math.sin(t / 4));
    actor(-8, 0, {look: 2, lookY: 1, tilt: -1, left: 'down'});
    stamp(leftLeaf, 30, 31);
    line('d', x - 4, 30, x - 13, 39, 5);
    line('q', x - 4, 30, x - 13, 39, 2);
    stamp(paw, x - 16, 35);
    for (let y = -10; y <= 10; y++) {
      const w = Math.round(Math.sqrt(100 - y * y));
      rect('n', x - w, 24 + y, w * 2 + 1);
      if (Math.abs(y) <= 8) rect('z', x - w + 2, 24 + y, w * 2 - 3);
    }
    stamp(['...dd...', '..dddd..', '.dppppd.', 'dprpdrpd', 'dpppdppd',
      'dprpdrpd', '.dppppd.', '..dddd..'], x - 4, 20 + Math.round(Math.sin(t / 3)));
    rect('w', x - 5, 18, 3, 2);
    if (t > 9 && t < 16) star(x + 7, 17, 2);
  },
  book({actor, rect, line, stamp}, t) {
    actor(0, -2, {lookY: 2, look: t < 9 ? -1 : 1, tilt: t < 9 ? -1 : 1});
    for (const x of [9, 24]) {
      rect('c', x, 32, 16, 12);
      rect('h', x + 1, 31, 14, 11);
      for (let j = 0; j < 3; j++) rect('q', x + 3, 34 + 2 * j, j < 2 ? 9 : 6);
    }
    const angle = Math.PI * Math.min(1, Math.max(0, (t - 2) / 12));
    const edge = 24 + Math.round(13 * Math.cos(angle));
    const lift = Math.round(5 * Math.sin(angle));
    for (let y = 31; y <= 41; y++) line('w', 24, y, edge, y - lift);
    line('q', 24, 31, edge, 31 - lift);
    rect('r', 24, 32, 1, 12);
    stamp(paw, 5, 36);
    stamp(paw, 36, 36, true);
  },
  umbrella({actor, line, rect, stamp}, t) {
    const dy = Math.round(Math.sin(t / 4));
    actor(-3, 0, { left: 'down', look: 1, tilt: dy });
    rect('n', 39, -6 + dy, 2, 44);
    line('n', 39, 38, 35, 38, 2);
    stamp(paw, 35, 31, true);
    for (let x = -21; x <= 21; x++) {
      const y = dy - Math.round(Math.sqrt(441 - x * x) / 2);
      const h = 2 + dy - y + Math.round(2 * Math.cos(x * Math.PI / 7));
      rect('n', 28 + x, y, 1, h);
      if (h > 2) rect(Math.abs(x) < 8 ? 'j' : 't', 28 + x, y + 1, 1, h - 2);
    }
    rect('n', 27, dy - 13, 3, 4);
    for (const x of [2, 46]) rect('u', x, (t * 4 + x) % 40, 1, 4);
  },
  perch(pen, t) { seated(pen, t, false); },
  yawn(pen, t) { seated(pen, t, true); },
};

function seated({actor, stamp}, t, yawn) {
  const stretch = yawn && t >= 3 && t < 14;
  actor(0, 2, {feet: null, left: stretch ? 'up' : 'down', right: stretch ? 'up' : 'down',
    tilt: Math.round(Math.sin(t / 4)), eyes: stretch || t % 16 >= 13 ? 'closed' : 'open',
    mouth: stretch ? 'round' : 'smile', lookY: stretch ? -1 : 1});
  stamp(shoe, 12, 41);
  stamp(shoe, 28, 41);
  if (stretch) stamp(paw, 21, 32);
}

// Columns of the little globe wrap at the date line. Compress them at the limb.
const land = [
  '...#######.###....############..',
  '..########.##....##############.',
  '....######......####.##########.',
  '.....###.........#############..',
  '......##........#####..##..##...',
  '.......#####....######..#...#...',
  '........#####....####.......##..',
  '........####......###.......###.',
  '........###.......##.......####.',
  '........##....................#.',
  '.........#......................',
];
function browse({ actor, rect, stamp, star }, t) {
  const center = 32 + Math.round(Math.sin(t * Math.PI / 8));
  actor(-7, -1, { left: 'down', look: 2, tilt: center - 32, mouth: t < 5 ? 'round' : 'smile' });
  for (let y = -11; y <= 11; y++) {
    const radius = Math.sqrt(121 - y * y);
    const row = land[5 + Math.round(10 * Math.asin(y / 11) / Math.PI)];
    for (let x = -Math.floor(radius); x <= radius; x++) {
      const column = (t + 32 + Math.round(16 * Math.asin(x / (radius || 1)) / Math.PI)) % 32;
      const shadow = x + y > 6;
      const color = row[column] === '#' ? (shadow ? 'v' : 'a') : (shadow ? 't' : 'u');
      rect(x * x + y * y > 95 ? 'd' : color, 37 + x, center + y);
    }
  }
  stamp(['..ww', '.wz.', 'wz..'], 30, center - 7);
  stamp(paw, 25, center + 3);
  if (t % 16 < 8) star(43, center - 14, t % 16 === 4 ? 3 : 2);
}

function computer({ actor, rect, stamp }, t) {
  const key = t % 4;
  const reading = t >= 26;
  actor(-7, reading ? -2 : key % 2 - 2, {
    look: reading ? 2 : 1, tilt: key < 2 ? 0 : 1, mouth: reading ? 'smile' : 'flat',
  });

  // A CRT on a little stand. The cursor advances in time with the keystrokes.
  rect('d', 35, 35, 8, 8);
  rect('s', 36, 36, 6, 6);
  rect('d', 30, 41, 18, 4);
  rect('m', 31, 42, 16, 2);
  rect('d', 27, 16, 23, 22);
  rect('d', 26, 17, 25, 20);
  rect('m', 27, 17, 23, 20);
  rect('w', 28, 17, 20);
  rect('s', 48, 18, 2, 18);
  rect('n', 28, 19, 19, 15);
  rect('d', 29, 20, 17, 13);
  rect('v', 44, 35, 3);
  rect('w', 29, 35, 5);
  const row = Math.min(3, Math.floor(t / 7));
  for (let i = 0; i <= row; i++) {
    const x = i % 2 ? 33 : 30;
    const width = i < row ? 41 - x : Math.min(11, (t - 7 * i) * 2);
    rect(i % 2 ? 'z' : 'j', x, 22 + 3 * i, width);
    if (i === row && (!reading || t < 29)) rect('j', Math.min(44, x + width + 1), 21 + 3 * i, 1, 2);
  }

  rect('d', 2, 38, 29, 8);
  rect('d', 1, 41, 31, 4);
  rect('m', 3, 39, 27, 4);
  rect('s', 2, 43, 29, 2);
  for (let x = 4; x < 30; x += 3) {
    rect('n', x, 40, 2);
    rect('w', x, 42, 2);
  }
  rect('w', 11, 42, 11);
  for (const side of [0, 1]) {
    const down = !reading && key === side * 2;
    const x = (side ? 18 : 7) + (t % 12 < 6 ? 0 : 2);
    stamp(paw, x, down ? 35 : 32, !!side);
    if (down) {
      rect('t', x + 1, 41, 5);
      rect('o', side ? x + 7 : x - 2, 35, 2, 2);
    }
  }
}

// Project the deck, trucks and wheels together. Local x follows the nose,
// z runs across the grip tape and h points down through the trucks.
function skateboard({ line, stamp, rect, board, motion }, y, pitch, roll, yaw, t) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  function point(x, z, h) {
    const side = z * cr - h * sr;
    const down = z * sr + h * cr;
    const along = x * cp + down * sp;
    const depth = along * sy + side * cy;
    return [
      24 + Math.round(along * cy - side * sy),
      y + Math.round(down * cp - x * sp + depth * 0.16),
    ];
  }
  const near = cr * cy + sr * sp * sy < 0 ? -1 : 1;
  const underside = cr * sp * sy - sr * cy > 0.16 * cr * cp;
  if (y === null) {
    // Keep the lower pair of wheels on the rim as the board turns towards us.
    y = 0;
    y = 43 - Math.max(point(-14, near * 3, 4.4)[1], point(14, near * 3, 4.4)[1]);
  }
  const clearance = Math.max(0, 43 - Math.max(point(-14, near * 3, 4.4)[1], point(14, near * 3, 4.4)[1]));
  const shadow = Math.round((8 + 12 * Math.abs(cy)) * (1 - Math.min(0.6, clearance / 25)));
  rect('halo', 23 - shadow, 45, 2 * shadow + 2);
  if (clearance < 4) rect('shadow', 26 - shadow, 45, 2 * shadow - 4);
  const wheel = Math.floor(motion.wheel ?? t) & 3;
  function trucks() {
    for (const axle of [-14, 14]) {
      line('d', ...point(axle, 0, 1), ...point(axle, 0, 4), 3);
      line('s', ...point(axle, -3, 4), ...point(axle, 3, 4), 2);
      for (const side of [-near, near]) {
        const [x, wy] = point(axle, 3 * side, 4.4);
        stamp(['.ddd.', 'ddddd', 'ddddd', 'ddddd', '.ddd.'], x - 2, wy - 2);
        rect(board.wheel, x - 1, wy - 1, 3, 3);
        rect('d', x, wy);
        rect('w', x + [1, 1, -1, -1][wheel], wy + [-1, 1, 1, -1][wheel]);
      }
    }
  }
  function strip(color, z, h, width) {
    const tail = point(-16, z, h), nose = point(16, z, h);
    line(color, ...point(-22, z / 2, h - 3), ...tail, width);
    line(color, ...tail, ...nose, width);
    line(color, ...nose, ...point(22, z / 2, h - 3), width);
  }

  if (!underside) trucks();
  for (let z = -5; z <= 5; z++) strip('d', z, 0.5, 3);
  for (let z = -4; z <= 4; z++) strip(underside ? board.base : board.grip, z, underside ? 1 : 0, 2);
  strip(board.rim, near * 5, 1, 1);
  if (underside) {
    // Draw the motif in deck coordinates so it rotates with the underside.
    function stroke(x, z, x2, z2, width = 2) {
      line(board.mark, ...point(x, z, 1), ...point(x2, z2, 1), width);
    }
    if (board.id === 'bean') {
      stroke(-7, -2, -2, 1, 3);
      stroke(2, 1, 7, -2, 3);
      stroke(0, 0, 0, 3);
    } else if (board.id === 'sakura') {
      for (const x of [-6, 5]) {
        stroke(x - 3, 0, x + 3, 0);
        stroke(x, -3, x, 3);
        rect('g', ...point(x, 0, 1), 2, 2);
      }
    } else if (board.id === 'night') {
      for (const x of [-8, 0, 8]) {
        stroke(x - 2, 0, x + 2, 0, 1);
        stroke(x, -3, x, 3, 1);
      }
    } else {
      stroke(-8, 3, 1, -1);
      stroke(1, -1, -1, 2);
      stroke(-1, 2, 8, -3);
    }
    trucks();
  } else {
    for (const x of [10, 13]) line(board.mark, ...point(x, -4, 0), ...point(x - 2, 3, 0));
  }
  return point;
}

const sneaker = ['.kkkkk...', 'kccccckk.', 'kccqqccck', 'kwwwwwwwk', '.kkkkkkk.'];
const sneakerFront = ['.kkkkk.', 'kccqcck', 'kcqqqck', 'kwwwwwk', '.kkkkk.'];
// Each 50 ms pose gives rear foot x, toe height, heel lift, weight shift and knee bend.
// As the board accelerates, the planted foot moves back 2, 3, 3, then 4 grid units.
const stride = [
  [16, 38, 0, 0, 0], [17, 37, 0, 1, 0], [19, 37, 0, 2, 1], [21, 39, 0, 3, 1],
  [21, 42, 0, 4, 2], [21, 45, 0, 4, 2], [21, 46, 0, 4, 2], [19, 46, 0, 4, 2],
  [16, 46, 0, 3, 2], [13, 46, 2, 2, 2], [9, 46, 4, 1, 1], [9, 43, 5, 0, 1],
  [10, 40, 5, 0, 0], [11, 38, 4, 0, 0], [12, 36, 2, 0, 0], [14, 36, 1, 0, 0],
  [15, 37, 0, 0, 0], [16, 38, 0, 0, 0],
];

const pushStart = 10;
const pushPose = (t) => stride[Math.floor((t - pushStart) * 2)];

function skateShoe(rect, x, sole, slope, facing) {
  // Align the sole with the tilted deck, or roll onto the toe when pushing off.
  const rows = Math.abs(facing) < 0.65 ? sneakerFront : sneaker;
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] === '.') continue;
      const u = (i - (row.length - 1) / 2) * (facing < 0 ? -1 : 1);
      rect(row[i], x + u, sole + j - rows.length + Math.round(u * slope));
    }
  });
}

function rest(pen, t, sleeping) {
  const { actor, stamp, rect, line } = pen;
  const breath = Math.round(Math.sin(t * Math.PI / 10));
  skateboard(pen, 38, 0, 0, 0, 0);
  if (sleeping) {
    // The chin stays on the paws while the back rises with each breath.
    stamp(sneaker, 34, 27 + breath);
    stamp(sneaker, 35, 32);
    for (const [inset, color] of ['k', 'g', 'y'].entries()) {
      for (const [x, y, w, h] of [[16, 16, 14, 22], [13, 17, 20, 20], [11, 19, 24, 17],
        [9, 21, 28, 14], [8, 24, 30, 9]]) {
        rect(color, x + inset, y + inset + breath, w - 2 * inset, h - 2 * inset - breath);
      }
    }
    stamp(['...cc', '..cc.', '.cc..', 'cc...'], 30, 27);
    rect('h', 20, 19 + breath, 6, 2);
    line('k', 15, 18 + breath, 13, 12 + breath, 5);
    line('l', 15, 18 + breath, 13, 12 + breath, 3);
    stamp(leftLeaf, -3, 4 + 2 * breath);
    stamp(rightLeaf, 14, 6 + breath);
    for (const x of [12, 22]) stamp(['e....e', 'eeeeee', '.eeee.'], x, 26);
    for (const x of [10, 26]) rect('b', x, 29, 4, 2);
    stamp(['.ee.', 'eppe', '.ee.'], 18, 29);
    for (const x of [10, 21]) stamp(paw, x, 32, x === 21);
    for (const delay of [0, 10]) {
      const phase = (Math.floor(t) + delay) % 20;
      if (phase < 16) stamp(['nnnnn', '...n.', '..n..', '.n...', 'nnnnn'],
        35 + Math.floor(phase / 3), 16 - phase);
    }
  } else {
    actor(0, -5, { feet: null, eyes: t === 16 ? 'blink' : 'open',
      tilt: breath, facing: -0.45, look: t < 14 ? -1 : 1, lookY: t < 14 ? 2 : 0 });
    for (const side of [-1, 1]) {
      stamp(paw, side < 0 ? 5 : 36, 32, side > 0);
      const swing = Math.round(2 * Math.sin(t * Math.PI / 5)) * side;
      const x = 24 + side * 6;
      line('k', x, 35, x + swing, 40, 5);
      line('g', x, 35, x + swing, 40, 3);
      skateShoe(rect, x + swing, 44 - Math.max(0, swing), 0, side);
    }
  }
}

function skate(pen, t, pose, direction) {
  const { actor, rect, line, stamp, star } = pen;
  const screenX = (x) => 24 + direction * (x - 24);
  const cruising = pose === 'skate', manual = pose === 'manual';
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const end = clips[pose][0];
  const glance = pose === 'glance' ? Math.min(1, t / 3, (end - t) / 3)
    : cruising && !pushPose(t) ? pen.motion.hello || 0 : 0;
  const wobble = pose === 'wobble' ? Math.sin(t * Math.PI / 4) * Math.sin(t * Math.PI / end) : 0;
  const tre = pose === 'treFlip', flower = pose === 'flowerJump';
  // Coast on both feet first, including immediately after landing.
  const push = cruising && pushPose(t);
  const [foot, toe, heel, lean, crouch] = push || [16, 38, 0, 0, 0];
  const balance = manual ? Math.min(clamp((t - 2) / 4), clamp((end - 2 - t) / 4)) : 0;

  // Crouch, snap the tail, level out and catch the board before landing.
  const jumping = !cruising && !manual && pose !== 'glance' && pose !== 'wobble';
  const flight = jumping ? clamp((t - 3) / (end - 7)) : 0;
  const arc = 4 * flight * (1 - flight);
  const pop = jumping ? clamp(t - 2) * (1 - clamp(flight / 0.48)) : 0;
  const spin = clamp((flight - 0.1) / 0.78);
  const flip = pose === 'kickflip' || tre, shove = pose === 'shoveIt' || tre;
  const grab = pose === 'indy' ? Math.sin(Math.PI * flight) : 0;
  const roll = flip ? 2 * Math.PI * spin : 0.17 * wobble;
  const yaw = shove ? Math.PI * spin * (tre ? 2 : 1) : 0.12 * wobble;
  // Feet absorb the landing before the body springs back. The leaves lag by a frame.
  const impact = jumping ? Math.round((t - end + 4) * 2) : -1;
  const rebound = [0, 2, 4, 3, 1, -1, -1, 0][impact] ?? 0;
  const bounce = [-1, 0, 2, 3, 2, 0, -2, -1][impact] ?? 0;
  const pitch = 0.45 * pop + 0.27 * grab + balance * (0.33 + 0.04 * Math.sin(t))
    + ([0, -0.055, 0.045, 0.02][impact] ?? 0);
  // A manual pivots around the rear axle. During a flip the rider's feet
  // follow a higher arc, leaving enough clearance for the wheels.
  const rise = (flip || shove ? 10 : 15) * arc + 14 * Math.sin(pitch) * (1 - arc);
  const deckY = manual || impact >= 0
    ? 43 - Math.round(14 * Math.abs(Math.sin(pitch)) + 4.4 * Math.cos(pitch) + 3 * 0.16)
    : 38 - Math.round(rise);
  const gap = flip || shove ? Math.round(10 * Math.sin(Math.PI * spin)) : 0;
  const bend = jumping ? Math.max(0, 1 - Math.abs(t - 2) / 2) : 0;
  const dx = Math.round(lean - 7 * balance + 2 * grab - 2 * pop + 6 * wobble);
  const dy = deckY - 46 - gap + crouch + rebound + Math.round(4 * bend + 3 * grab + 2 * balance)
    + (cruising && !push && t % 12 > 6 ? 1 : 0);
  const rearX = foot - Math.round(5 * balance);
  const frontX = 32 - Math.round(5 * balance) + (flip ? Math.round(gap * 0.6) : 0);
  const slope = -Math.tan(pitch);
  const soleY = (x) => deckY + Math.round((x - 24) * slope) - gap;
  const rearY = push ? toe - Math.round(heel / 2) : soleY(rearX);
  const frontY = soleY(frontX);

  skateboard(pen, deckY, pitch, roll, direction > 0 ? yaw : Math.PI - yaw, t);
  // Bend the knee forward as the heel folds back under the body.
  const kneeX = screenX(Math.round((17 + dx + rearX) / 2) + 2);
  const kneeY = Math.round((37 + dy + rearY - 3) / 2) + crouch;
  for (const [color, width] of [['k', 5], ['g', 3]]) {
    line(color, screenX(30 + dx), 37 + dy, screenX(frontX), frontY - 3, width);
    line(color, screenX(17 + dx), 37 + dy, kneeX, kneeY, width);
    line(color, kneeX, kneeY, screenX(rearX), rearY - 3, width);
  }
  const grabbing = grab > 0.45;
  // Swing the near arm out from the cruising stance, then tuck it back in on landing.
  const tuck = cruising ? 1 : Math.max(0, 1 - Math.min(t, end - t) / 2);
  const trailing = grabbing || tuck > 0 ? 'front' : arc > 0.5 || wobble > 0.2 ? 'up' : 'out';
  const leading = balance || grabbing || pop || lean > 2 || wobble < -0.2 || glance > 0.8 && t > 6
    ? 'up' : bend || rebound > 1 ? 'down' : 'out';
  const drift = Math.round((pen.motion.wind ?? -2 * direction) - direction * (wobble * 2 + lean / 4));
  const sway = Math.max(-9 - dx * direction, drift);
  const surprised = Math.abs(wobble) > 0.35;
  const proud = impact >= 5 && (flip || shove || flower);
  actor(dx * direction, dy, {
    feet: null, facing: direction * (1 - glance),
    look: arc > 0 || glance > 0.5 ? 0 : direction, lookY: pose === 'glance' && t < 6 ? 2 : 0,
    tilt: Math.round(-sway / 2), sway, droop: bounce + Math.round(bend - arc),
    left: direction > 0 ? trailing : leading,
    right: direction > 0 ? leading : trailing,
    eyes: surprised ? 'squeeze' : (pose === 'glance' && t >= 8 && t < 11) || pen.motion.hello === 1 ? 'wink'
      : bend > 0.6 || rebound > 2 ? 'closed' : proud || arc > 0.8 || t === 22 ? 'happy' : 'open',
    mouth: surprised || balance ? 'round' : proud || arc > 0.5 ? 'happy' : 'smile',
  });
  if (tuck > 0) {
    const wrist = screenX(8 + Math.round(8 * tuck) + dx - lean);
    stamp(arm, wrist - 4, 28 + Math.round(2 * tuck) + dy - crouch, direction < 0);
  }
  skateShoe(rect, screenX(rearX), rearY, direction * (push ? heel / 6 : slope), direction);
  skateShoe(rect, screenX(frontX), frontY, direction * slope, direction);
  if (grabbing) {
    // Indy: reach the trailing hand between the shoes to the toe edge.
    line('k', screenX(12 + dx), 30 + dy, 24, deckY, 6);
    line('g', screenX(12 + dx), 30 + dy, 24, deckY, 4);
    stamp(paw, 21, deckY - 3, direction < 0);
  }
  if (lean > 0) {
    rect('s', screenX(4 - Math.floor(t) % 4) - 3, 21, 6);
    rect('u', screenX(6 - Math.floor(t) % 4) - 2, 25, 4);
  }
  if (arc > 0.7 || balance === 1) star(screenX(45), 15 + dy, 1 + Math.floor(t * 2) % 2);
  if (surprised) stamp(['..n.', '.nun', 'nzzn', '.nn.'], screenX(5) - 2, 10);
  if (tre && arc > 0.35) {
    for (const side of [-1, 1]) {
      const angle = spin * Math.PI * 2;
      star(24 + side * Math.round(Math.cos(angle) * 18), deckY + side * Math.round(Math.sin(angle) * 6), 1);
    }
  }
  if (flower && arc > 0) {
    const top = dy + 4 - Math.round(10 * arc);
    rect('v', 23, top + 4, 3, dy + 10 - top);
    stamp(blossom, 19, top);
    for (let i = 0; i < 8; i++) {
      const x = (i % 2 ? 1 : -1) * Math.round((14 + i) * Math.sin(Math.PI * flight));
      const y = Math.round(33 - (34 + i * 4) * arc + 9 * flight);
      if (Math.abs(x) >= 13) stamp(['.f.', 'fpp', '.r.'], 23 + x, y);
    }
  }
  if (jumping && t >= end - 4 && t < end - 2) {
    const dust = Math.round((t - end + 4) * 2);
    for (const side of [-1, 1]) rect('q', 23 + side * (19 + dust), 44 - dust, 3, 1);
  }
}

// CSS pixels/ms. The foot is planted from stride frame 6 through frame 10.
const skateSpeed = 0.07, slowSpeed = 0.046, fastSpeed = 0.094;
const contactStart = pushStart * 100 + 6 * 50, contactMs = 4 * 50;
const drag = (fastSpeed - slowSpeed) / (clips.skate[0] * 100 - contactMs);
const brakeMs = 240, pivotMs = 560, turnMs = brakeMs * 2 + pivotMs;
const brakeDistance = skateSpeed * brakeMs / 2;
const spriteScale = 56 / 48;
const turnSpace = 2 * brakeDistance + 28 * spriteScale;

// Brake, pivot around the rear truck, then roll out.
function kickTurn(ms, direction) {
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const ease = (v) => v * v * (3 - 2 * v);
  const approach = clamp(1 - ms / brakeMs);
  const exit = clamp(1 - (turnMs - ms) / brakeMs);
  const pivot = clamp((ms - brakeMs) / pivotMs);
  const angle = Math.PI * ease(pivot);
  const yaw = direction > 0 ? angle : Math.PI - angle;
  const lift = Math.sin(Math.PI * pivot) ** 2;
  const pitch = 0.36 * lift;
  // The deck centre sweeps around the grounded axle. Its radius shortens as the nose lifts.
  const radius = 14 * Math.cos(pitch) - 4.4 * Math.sin(pitch);
  const offset = (14 - radius * Math.cos(angle)) * spriteScale
    + brakeDistance * (approach ** 2 + exit ** 2);
  const gaze = direction * Math.cos(Math.PI * ease(clamp((ms - brakeMs + 180) / pivotMs)));
  return { ms, offset, yaw, pitch, lift, gaze, weight: 1 - ease(approach + exit) };
}

function drawTurn(pen, { ms, yaw, pitch, lift, gaze, weight }) {
  const { actor, line, stamp, rect } = pen;
  const heading = Math.cos(yaw), depth = Math.sin(yaw);
  const contact = skateboard(pen, null, pitch, 0, yaw, ms / 100);
  // Project both shoes from the deck so they follow the trucks through the head-on view.
  const rear = contact(-8 - 5 * weight, 2.5 * depth, 0);
  const front = contact(8 - 3 * weight, -2.5 * depth, 0);
  const dx = Math.round(-7 * heading * weight);
  const release = Math.max(0, 1 - (turnMs - ms) / brakeMs);
  const bend = Math.round(4 * weight - 3 * lift - 2 * Math.sin(release * Math.PI));
  const dy = Math.round((rear[1] + front[1]) / 2) - 46 + bend;
  for (const [color, width] of [['k', 5], ['g', 3]]) {
    for (const [i, foot] of [rear, front].entries()) {
      const hip = 24 + dx + Math.round((i ? 6 : -7) * heading);
      line(color, hip, 37 + dy, foot[0], foot[1] - 3, width);
    }
  }
  actor(dx, dy, {
    feet: null, facing: gaze, look: Math.round(gaze), tilt: -Math.round(heading * weight),
    sway: Math.round(pen.motion.wind ?? -2 * heading), droop: Math.round(weight - 2 * lift),
    eyes: lift > 0.85 ? 'happy' : 'open',
    left: heading > 0 && weight < 1 ? 'front' : 'out',
    right: heading < 0 && weight < 1 ? 'front' : 'out',
  });
  if (weight < 1) {
    const wrist = 24 + dx - Math.round(heading * (8 + 8 * weight));
    stamp(arm, wrist - 4, 30 + dy - Math.round(2 * weight), heading < 0);
  }
  const slope = (0.16 * depth - Math.tan(pitch)) * heading;
  skateShoe(rect, ...rear, slope, heading);
  skateShoe(rect, ...front, slope, heading);
  if (ms < brakeMs && ms > 40) {
    const side = Math.sign(heading);
    for (const gap of [0, 4]) rect('q', 23 - side * (17 + gap + Math.floor(ms / 70)), 44 - gap / 2, 2);
  }
}

function skip({ actor, line, stamp, rect }, t) {
  const phase = t % 12;
  const lift = [0, 0, 1, 1, -1, -4, -6, -5, -2, 1, 0, 0][phase];
  const grip = 30 + lift;
  const arc = [-34, -30, -18, 1, 8, 17, 21, 17, 9, -2, -17, -29][phase];
  function rope() {
    let x = 2, y = grip;
    for (let i = 1; i <= 36; i++) {
      const angle = Math.PI * i / 36;
      const xx = 24 - Math.round(22 * Math.cos(angle));
      const yy = grip + Math.round(arc * Math.sin(angle));
      line('p', x, y, xx, yy, 2);
      x = xx;
      y = yy;
    }
  }
  // On the downswing the rope crosses the foreground, then passes under both feet.
  if (phase >= 8) rope();
  actor(0, lift, {
    feet: 41 + Math.min(0, lift), eyes: lift < -2 ? 'happy' : 'open',
    left: 'out', right: 'out', tilt: Math.sign(-lift), mouth: lift < -2 ? 'happy' : 'round',
  });
  if (phase < 8) rope();
  for (const flip of [false, true]) {
    rect('d', flip ? 40 : 1, grip - 1, 7, 3);
    stamp(paw, flip ? 37 : 4, grip - 2, flip);
  }
  if (lift < -2) rect('m', 18, 46, 12);
}

function soil({ rect, stamp }, x) {
  rect('k', x - 10, 44, 21, 2);
  rect('c', x - 9, 43, 19, 2);
  rect('c', x - 6, 42, 12, 2);
  stamp(['..qq..qq.', 'qq..c...q'], x - 6, 42);
}

function sprout({ rect, stamp }, x, height) {
  if (height < 1) return;
  const y = 43 - height;
  rect('v', x, y, 2, height);
  stamp(['vvv...', 'viavv.', '.valvv', '..vvlv'], x - 5, y - 3);
  if (height >= 3) stamp(['.vvv.', 'viaav', 'vallv', 'vvv..'], x + 1, y - 3, true);
}

function water(pen, t) {
  const { actor, rect, line, stamp, star } = pen;
  const pouring = t >= 4 && t < 27;
  actor(-7, pouring ? -2 : -1, { look: 1, tilt: pouring ? 1 : 0, eyes: t > 28 ? 'happy' : 'open' });
  const y = pouring ? 32 : 33;
  const lip = pouring ? 26 : 23;
  // Loop handle, spout, perforated nozzle and enamel body.
  rect('d', 7, y + 1, 11, 10);
  rect('u', 8, y + 2, 9, 8);
  rect('g', 10, y + 4, 5, 4);
  line('d', 26, y + 9, 37, lip, 5);
  line('u', 26, y + 9, 37, lip, 3);
  line('n', 35, lip - 3, 40, lip + 1, 3);
  line('z', 36, lip - 3, 41, lip + 1);
  rect('d', 13, y, 17, 13);
  rect('t', 14, y + 1, 15, 11);
  rect('u', 15, y + 2, 13, 8);
  rect('z', 14, y + 1, 15);
  stamp(['..ww..', '.wwww.', 'wwggww', 'wwggww', '.wwww.', '..ww..'], 18, y + 3);
  stamp(paw, 5, y + 3);
  stamp(paw, 24, y, true);
  soil(pen, 41);
  sprout(pen, 42, Math.min(7, Math.floor((t - 9) / 3)));
  for (let i = 0; i < 3; i++) {
    const age = (t - 4 + i * 2) % 7;
    if (age < 0 || t < 4 || t - age > 26) continue;
    const x = 37 + 3 * i + Math.floor(age / 2), drop = 29 + 2 * age;
    rect('t', x, drop, 1, 3);
    rect('u', x + 1, drop + 1, 1, 2);
  }
  if (t >= 28) star(46, 30, t < 32 ? 2 : 1);
}

function plant(pen, t) {
  const { actor, rect, line, stamp, star } = pen;
  const swing = t % 9;
  const digging = t < 18;
  actor(-6, digging && swing > 3 ? 1 : -2, {
    left: digging ? 'front' : 'down', look: 1, tilt: Math.sign(4 - swing),
    eyes: t > 31 ? 'happy' : 'open',
  });
  soil(pen, 37);
  if (digging) {
    const y = [26, 27, 29, 32, 36, 37, 35, 32, 28][swing];
    line('k', 8, 38, 39, y, 4);
    line('q', 8, 38, 39, y, 2);
    stamp(['nnnnnnn', '.nzzzn.', '.nzzzn.', '.nzzzn.', 'nmmmmmn', 'ndddddn'], 34, y);
    stamp(paw, 8, 34);
    stamp(paw, 23, 35 + Math.round((y - 38) * 0.57), true);
    if (swing >= 5) {
      const rise = swing - 5;
      rect('c', 41 + rise, 40 - 2 * rise, 3, 2);
      rect('q', 45 + rise, 41 - rise, 2, 2);
    }
  } else {
    stamp(paw, 27, t < 23 ? 29 : 32, true);
    if (t < 24) stamp(['.cc.', 'chgc', '.cc.'], 33 + Math.floor((t - 18) / 2), 30 + (t - 18) * 2);
    sprout(pen, 37, Math.min(8, t - 24));
    if (t > 30) star(44, 30, t % 2 + 1);
  }
}

function pull(pen, t) {
  const { actor, rect, stamp, star } = pen;
  const tug = t < 14;
  const heave = [0, 1, 2, 2, 1, 0, 0][t % 7];
  const rise = tug ? heave : [4, 8, 13, 16, 16, 15, 14, 13][t - 14] ?? 13;
  const hop = t >= 14 && t < 21 ? [-1, -4, -6, -6, -4, -2, 0][t - 14] : 0;
  const x = tug ? 36 - heave : 38;
  const y = 38 - rise;
  actor(-6, tug ? 2 - heave : hop, {
    look: 1, tilt: tug ? heave - 1 : 1, feet: 41 + hop,
    eyes: tug ? 'squeeze' : 'happy', mouth: tug ? 'flat' : 'happy',
  });
  if (tug) stamp(['..n.', '.nun', 'nzun', '.nn.'], 3, 23 + heave);
  // Reveal the tapered root as it clears the soil.
  const carrot = [
    '....ccccc....', '..ccbbbbocc..', '.cbhyggggooc.', 'cbhygggggoooc', 'cbyyggggooooc',
    'cooogggooccoc', '.cgggggooooc.', '.cgggggooooc.', '..cccggoooc..', '..cgggooooc..',
    '...cgggooc...', '...cggoocc...', '....cggoc....', '....cgoc.....', '.....coc.....',
    '.....cc......', '......c......',
  ];
  stamp(carrot.slice(0, 44 - y), x - 6, y);
  stamp([
    '....vvv....', 'vvv.viav...', 'viavviav.vv', 'vlaavlavvav', '.vllvlvvalv',
    '..vvvlvallv', '....vlvvv..', '....vlv....',
  ], x - 5, y - 7);
  soil(pen, 37);
  stamp(paw, x - 12, y - 3);
  stamp(paw, x - 5, y - 2, true);
  if (t >= 14 && t < 22) {
    const dt = t - 14;
    rect('c', 40 + dt, 38 - dt, 3, 2);
    rect('q', 30 - dt, 37 - dt, 2, 2);
  }
  if (t >= 20) star(46, 15 + t % 3, 2);
}

function pick({ actor, rect, line, stamp, star }, t) {
  const apple = [
    '....k.vvv', '....kvav.', '.rrrkrrr.', 'rfwpppppr', 'rwppppppr',
    'rpppppppr', '.rpppppr.', '.rrppprr.', '..rrrrr..',
  ];
  const hop = [0, 1, 2, 1, -2, -5, -6, -6, -5, -3, -1, 1, 0][t - 5] ?? 0;
  // The fruit detaches at the top of the leap, then follows the hand to the basket.
  const reach = [0, 1, 2, 4, 6, 7, 8, 8, 8, 8, 8, 6, 4, 2, 1][t - 3] ?? 0;
  const drop = Math.min(1, Math.max(0, (t - 14) / 10));
  const x = 34 - Math.round(drop * drop * 15);
  const y = 18 + Math.round(drop * 16);
  rect('k', 42, 16, 5, 30);
  rect('c', 43, 17, 3, 28);
  line('c', 36, 18, 44, 28, 3);
  rect('v', 38, 44, 12, 2);
  for (const [cx, cy] of [[35, 12], [44, 14], [40, 7]]) {
    rect('v', cx - 7, cy - 3, 15, 7);
    rect('v', cx - 5, cy - 5, 11, 11);
    rect('l', cx - 4, cy - 4, 9, 9);
    rect('a', cx - 5, cy - 2, 11, 5);
    rect('i', cx - 3, cy - 3, 4, 2);
  }
  stamp(apple, 39, 6);
  stamp(apple, 42, 16);
  actor(-8, hop, {
    feet: 41 + Math.min(hop, 0), look: 1, tilt: Math.sign(-hop),
    eyes: t > 24 ? 'happy' : 'open', mouth: t > 24 ? 'happy' : 'smile',
  });
  const hand = t < 14 ? 32 - reach + hop : Math.min(34, y + 3);
  const grip = t < 14 ? 27 : Math.max(25, x - 4);
  line('k', 26, 32 + hop, grip + 3, hand + 2, 5);
  line('g', 26, 32 + hop, grip + 3, hand + 2, 3);
  stamp(paw, grip, hand, true);
  stamp(apple, x - 4, y - 3);
  if (t >= 13 && t < 20) star(35, 13, 2);
  // The front weave hides the bottom of the apple once it's inside.
  const rim = 37 + Math.min(hop, 0);
  rect('k', 6, rim, 21, 3);
  rect('q', 7, rim + 1, 19);
  rect('k', 8, rim + 3, 17, 5);
  for (let i = 0; i < 5; i++) {
    rect('q', 9 + i * 3, rim + 3, 2, 4);
    rect('c', 9 + i * 3, rim + 4 + i % 2, 3, 2);
  }
  stamp(paw, 4, rim - 2);
}

function cook({ actor, rect, line, stamp, star }, t) {
  const phase = t % 16;
  const toss = [0, 0, 0, 0, 0, 0, 0, 2, 6, 10, 13, 14, 13, 10, 6, 2][phase];
  const up = [0, 0, 0, 0, 0, 0, 1, 3, 4, 3, 2, 1][phase] ?? 0;
  const rim = 35 - up;
  actor(-6, -1 - Math.ceil(up / 2), {
    look: 1, tilt: up ? 1 : 0, mouth: toss > 8 ? 'round' : 'smile', eyes: t > 28 ? 'happy' : 'open',
  });
  rect('d', 16, 43, 26, 3);
  for (let i = 0; i < 6; i++) {
    const top = 38 + (i + t) % 3;
    rect('p', 18 + 4 * i, top, 3, 44 - top);
    rect('g', 19 + 4 * i, top + 1, 1, 43 - top);
  }
  // A wooden spatula sweeps through the wok, then the vegetables fly in an arc.
  const stir = phase < 7 ? [0, 2, 4, 7, 8, 6, 3][phase] : 0;
  line('k', 4, 27, 21 + stir, rim + 1, 3);
  line('q', 4, 27, 21 + stir, rim + 1);
  stamp(paw, 7 + Math.floor(stir / 2), 28);
  line('k', 29, 34, 41, rim - 1, 5);
  line('g', 29, 34, 41, rim - 1, 3);
  line('k', 36, rim + 2, 49, rim - 4, 4);
  line('c', 36, rim + 2, 49, rim - 4, 2);
  stamp(paw, 38, rim - 4, true);
  for (const [i, color] of ['p', 'i', 'g', 'a', 'p'].entries()) {
    const x = 18 + 4 * i + Math.round(toss * [0.65, 0.65, 0.45, 0.55, 0.6][i]);
    const y = rim - 2 - Math.round(toss * [0.45, 0.92, 0.61, 1.18, 0.78][i]);
    rect(color === 'i' || color === 'a' ? 'v' : 'r', x, y, 4, 4);
    rect(color, x, y, 3, 3);
    rect('h', x, y);
  }
  rect('d', 13, rim, 29, 2);
  rect('d', 15, rim + 2, 25, 2);
  rect('d', 18, rim + 4, 19, 2);
  rect('d', 22, rim + 6, 11, 1);
  rect('s', 16, rim + 1, 23);
  rect('m', 18, rim + 2, 5);
  if (toss > 10) star(47, 15, 2);
  if (phase < 7) stamp(['.ss', 'ss.', '.ss', '..s'], 35, 25 - phase);
}

const scenes = { plant, water, pull, pick, cook, computer, browse, skip };

// Keep the skateboard rotation independent of the other click reactions.
function surpriseBag() {
  let bag = [], tricks = [], lastTrick;
  let rareIn = 5 + Math.floor(Math.random() * 4);
  function shuffle(items) {
    const result = items.slice();
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }
  return (current) => {
    if (current === 'skate') {
      if (--rareIn === 0) {
        rareIn = 5 + Math.floor(Math.random() * 4);
        return 'treFlip';
      }
      if (!tricks.length) {
        tricks = shuffle(Object.keys(trickClips));
        if (tricks.at(-1) === lastTrick) tricks.reverse();
      }
      lastTrick = tricks.pop();
      return lastTrick;
    }
    if (bag[0] === current) bag.shift();
    if (!bag.length) {
      const old = shuffle(['heart', 'dance', 'bloom', 'think', 'cheer']);
      const fresh = shuffle(Object.keys(scenes).filter((name) => name !== current));
      while (fresh.length) {
        bag.push(...fresh.splice(0, 2));
        if (old.length) bag.push(old.pop());
      }
      bag.push(...old);
    }
    return bag.shift();
  };
}

// Keep horizontal travel independent of the clip being painted, including in mid-air.
function skateTrack(button, dock, fromLeft) {
  const longestTrick = Math.max(...Object.values(ridingClips).map(([length]) => length)) * 100;
  const initialDirection = fromLeft ? 1 : -1;
  let span = 0, x = 0, direction = initialDirection, turn = null;
  let speed = skateSpeed, home = null;
  // Keep a straight section between turns, even in a very narrow window.
  const scale = () => Math.min(1, span / (2 * turnSpace));
  const straight = () => span - turnSpace * scale();
  const ahead = () => Math.max(0, (direction < 0 ? span + x : -x) - brakeDistance * scale());

  function position() {
    if (turn) x = (direction < 0 ? -span : 0) - direction * turn.offset * scale();
    const offset = fromLeft ? span + x : x;
    button.style.transform = 'translateX(' + Math.round(offset * devicePixelRatio) / devicePixelRatio + 'px)';
  }
  new ResizeObserver(([entry]) => {
    const width = Math.max(0, entry.contentRect.width - 56);
    x = span ? x * width / span : (fromLeft ? -width : 0);
    span = width;
    if (button.hasAttribute('data-skating')) position();
  }).observe(dock);

  return {
    get x() { return x; },
    get direction() { return direction; },
    get turn() { return home?.pivot ?? turn; },
    get returning() { return !!home; },
    // Once both feet are back on the board, turn towards the right and glide to rest.
    // Store the start as a fraction so resizing the composer doesn't move the target.
    park(dt) {
      if (!span || x === 0) return true;
      if (!home) {
        home = { start: x / span, ms: 0, pivot: null, duration: 320 + Math.sqrt(-x) * 55 };
      }
      home.ms += dt;
      if (direction < 0) {
        const progress = Math.min(1, home.ms / 420);
        home.pivot = kickTurn(progress * turnMs, direction);
        const shift = (home.pivot.offset - brakeDistance) * scale();
        x = Math.max(-span, Math.min(0, home.start * span + shift));
        if (progress === 1) {
          direction = 1;
          home.pivot = null;
          home.ms = 0;
          home.start = x / span;
        }
      } else {
        const progress = Math.min(1, home.ms / home.duration);
        // Preserve the incoming pace and ease to a stop without overshooting a nearby edge.
        const start = home.start * span;
        const travel = Math.min(speed * home.duration, -2 * start);
        x = (start * (1 + 2 * progress) + travel * progress) * (1 - progress) ** 2;
      }
      position();
      return x === 0;
    },
    cancelPark() {
      home = null;
    },
    canFinishPush(t) {
      // On narrow tracks, allow for the slower approach before the shoe touches down.
      const approach = Math.max(0, contactStart - t * 100);
      const timeLeft = (pushStart - t) * 100 + stride.length * 50;
      return ahead() >= speed * approach + fastSpeed * (timeLeft - approach + 50);
    },
    ready(automatic) {
      const runway = speed * (automatic ? longestTrick + 150 : 600);
      return span > 0 && ahead() >= Math.min(straight() * 0.8, runway);
    },
    advance(dt, remaining, coast) {
      if (!span) return false;
      if (turn) {
        turn = kickTurn(Math.min(turn.ms + dt, turnMs), direction);
      } else {
        // Integrate only the part of this frame spent pushing. The rest is free rolling.
        const elapsed = coast * 100 - contactStart;
        const contact = Math.max(0, Math.min(elapsed, contactMs) - Math.max(0, elapsed - dt));
        const before = speed;
        speed = Math.max(slowSpeed, Math.min(fastSpeed,
          speed + contact * (fastSpeed - slowSpeed) / contactMs - (dt - contact) * drag));
        const pace = (before + speed) / 2;
        const room = ahead();
        if (remaining <= 0 && room <= pace * dt) {
          // Carry the fractional frame into braking instead of snapping to the edge.
          turn = kickTurn(dt - room / pace, direction);
        } else {
          const limit = remaining > 0 ? room / (remaining + dt + 150) : pace;
          x += direction * Math.min(pace, limit) * dt;
        }
      }
      position();
      if (turn && turn.ms >= turnMs) {
        direction = -direction;
        speed = skateSpeed;
        turn = null;
        return true;
      }
      return false;
    },
    reset() {
      x = fromLeft ? -span : 0;
      direction = initialDirection;
      speed = skateSpeed;
      turn = home = null;
      button.style.removeProperty('transform');
    },
  };
}

// Wheel rotation follows distance, while a damped spring lets the leaves trail the
// board under acceleration and swing forward under braking. Keep physics off the pixel grid.
function riderMotion() {
  let wind = 0, rate = 0, velocity = 0;
  return {
    wheel: 0, wind: 0,
    move(dx, dt, direction) {
      if (!dt) return;
      const next = Math.max(-1.4, Math.min(1.4, dx / dt / skateSpeed));
      this.wheel += dx * direction / 4;
      rate -= (next - velocity) * 26;
      velocity = next;
      for (let left = dt; left > 0; left -= 10) {
        const step = Math.min(10, left) / 1000;
        rate += ((-1.8 * velocity - wind) * 180 - 15 * rate) * step;
        wind += rate * step;
      }
      this.wind = Math.round(Math.min(3, Math.max(-3, wind)));
    },
  };
}

function animator(button, reduced, dock, {
  fromLeft = false, firstDelay, nextDelay = () => 12_000 + Math.random() * 12_000,
} = {}) {
  const track = skateTrack(button, dock, fromLeft);
  const canvas = document.createElement('canvas');
  // The 48-unit sprite can occupy up to 72 CSS pixels on the welcome screen.
  const scale = Math.max(3, Math.min(6, Math.ceil(1.5 * (window.devicePixelRatio || 1))));
  canvas.width = 56 * scale;
  canvas.height = (49 + headroom) * scale;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(4, headroom);
  button.replaceChildren(canvas);
  button.disabled = false;

  const surprise = surpriseBag();
  const storageKey = 'soyagent02.skateboard';
  let board = boards[0];
  try {
    const saved = localStorage.getItem(storageKey);
    board = boards.find(item => item.id === saved) || board;
  } catch { /* Private browsing can disable persistent storage. */ }
  let motion = riderMotion(), tapAt = -Infinity, hoverAt = -Infinity, pressTimer, held = false;
  let taps = [], special = null, nextAntic = 'glance', anticIn;
  let base, started, reaction, tapped, timer, raf, lastTick, lastFrame;
  let visible = true, queued = 0, autoIn = 0, destination = null;

  function describe() {
    const riding = ['skate', 'sit', 'nap'].includes(base);
    button.dataset.board = board.id;
    button.title = riding ? board.name + ' · 点一下表演，长按或按 S 换滑板' : '点点小豆芽，看看它的反应';
    button.setAttribute('aria-label', riding ? '让小豆芽表演滑板招式' : '逗逗小豆芽');
    button.setAttribute('aria-description', button.title);
    if (riding) button.setAttribute('aria-keyshortcuts', 'S');
    else button.removeAttribute('aria-keyshortcuts');
  }

  function render() {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    if (!visible || document.hidden || !base) {
      lastTick = null;
      return;
    }
    const now = performance.now();
    const rolling = base === 'skate' && !reduced;
    const dt = lastTick == null ? 0 : Math.min(now - lastTick, 100);
    lastTick = rolling ? now : null;
    if (reaction && now - tapped >= clips[reaction][0] * 100) {
      if (base === 'skate') {
        started = now;
        if (reaction !== 'glance' && reaction !== 'wobble') autoIn = nextDelay();
      }
      reaction = null;
    }
    if (rolling) {
      const previousX = track.x;
      const remaining = reaction ? clips[reaction][0] * 100 - (now - tapped) : 0;
      let coast = reaction ? 0 : (now - started) / 100 % clips.skate[0];
      if (destination && (track.returning || (!reaction && !track.turn && !pushPose(coast)))) {
        if (track.park(dt)) return applyPose(destination);
      } else if (track.advance(dt, remaining, coast)) {
        started = now;
        coast = 0;
      }
      if (!destination && !reaction && !track.turn) {
        autoIn -= dt;
        anticIn -= dt;
        // Keep both shoes on the deck for the turn.
        const pushing = pushPose(coast) && track.canFinishPush(coast);
        if (pushPose(coast) && !pushing) started = now;
        // Finish the push first. A tap takes priority over spontaneous tricks.
        if (!pushing && (queued || autoIn <= 0 || anticIn <= 0) && track.ready(!queued)) {
          if (queued || autoIn <= 0) {
            if (queued) queued--;
            reaction = special || surprise(base);
            special = null;
          } else {
            reaction = nextAntic;
            nextAntic = nextAntic === 'glance' ? 'wobble' : 'glance';
            anticIn = 9000 + Math.random() * 5000;
          }
          tapped = now;
        }
      }
      motion.move(track.x - previousX, dt, track.direction);
      const hover = (now - hoverAt) / 200;
      motion.hello = !reaction && !destination ? Math.max(0, Math.min(1, hover, 3 - hover)) : 0;
    }

    const turn = rolling ? track.turn : null;
    const pose = reaction || base;
    const [length, still] = clips[pose];
    const elapsed = now - (reaction ? tapped : started);
    // During a pivot, draw at the same instant as the deck translation so the axle stays planted.
    const tick = pose === 'skate' || ridingClips[pose] ? 50 : 100;
    const cycle = track.returning ? pushStart : length;
    const frame = turn ? turn.ms / 100
      : reduced ? still : Math.floor(elapsed / tick) * tick / 100 % cycle;
    const action = turn ? 'turn' : pose;
    const changed = button.dataset.pose !== action;
    if (changed) button.dataset.pose = action;
    const tap = rolling && now - tapAt < 300 ? 1 + Math.floor((now - tapAt) / 50) : 0;
    if (changed || lastFrame !== frame || motion.tap !== tap || motion.board !== board) {
      motion.tap = tap;
      motion.board = board;
      paint(ctx, pose, frame, track.direction, turn, motion);
      lastFrame = frame;
    }
    if (rolling) {
      raf = requestAnimationFrame(render);
      return;
    }
    if (reduced) {
      if (reaction) timer = setTimeout(render, length * 100 - elapsed);
      return;
    }
    // Skip the holds between blinks instead of redrawing two still faces.
    let step = 1;
    if (pose === 'idle' || (pose === 'wave' && frame >= 14)) {
      const next = [18, 19, 28, 32, 43, 44, 60, 64, length].find((n) => n > frame);
      step = Math.min(next, length) - frame;
    }
    timer = setTimeout(render, step * tick - elapsed % tick);
  }
  function set(pose) {
    if (base === 'skate' && !reduced && ['listen', 'photo', 'sit'].includes(pose)) {
      clearTimeout(pressTimer);
      destination = pose;
      queued = 0;
      special = null;
      taps = [];
      return;
    }
    if (destination && pose === 'skate') {
      destination = null;
      if (track.returning) {
        track.cancelPark();
        started = performance.now();
      }
    }
    if (base === pose) return;
    applyPose(pose);
  }
  function applyPose(pose) {
    destination = null;
    if (base === 'skate') track.reset();
    base = pose;
    clearTimeout(pressTimer);
    taps = [];
    tapAt = hoverAt = -Infinity;
    special = null;
    motion = riderMotion();
    button.toggleAttribute('data-skating', pose === 'skate');
    describe();
    started = performance.now();
    lastTick = reaction = null;
    queued = 0;
    if (pose === 'skate') {
      autoIn = firstDelay ?? nextDelay();
      anticIn = 5500 + Math.random() * 2500;
    }
    render();
  }
  function play(pose) {
    reaction = pose;
    queued = 0;
    tapped = performance.now();
    render();
  }
  function look(x, y) {
    if (reduced || base !== 'wave' || (motion.lookX === x && motion.lookY === y)) return;
    motion.lookX = x;
    motion.lookY = y;
    if (!reaction) {
      lastFrame = null;
      render();
    }
  }
  function changeBoard() {
    board = boards[(boards.indexOf(board) + 1) % boards.length];
    try { localStorage.setItem(storageKey, board.id); } catch { /* Keep the session choice. */ }
    describe();
    taps = [];
    tapAt = performance.now();
    // A flip shows the new underside. Reduced motion keeps the new deck still.
    if (!reduced && !destination) {
      special = 'kickflip';
      queued = 1;
    }
    render();
  }

  // Keep the draft's insertion point when petting the sprout with a mouse.
  button.onmousedown = (event) => event.preventDefault();
  button.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    held = false;
    if (base !== 'skate' || destination) return;
    button.setPointerCapture(event.pointerId);
    tapAt = performance.now();
    render();
    pressTimer = setTimeout(() => {
      held = true;
      changeBoard();
    }, 550);
  };
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = () => clearTimeout(pressTimer);
  button.oncontextmenu = event => {
    if (base === 'skate' && event.pointerType !== 'mouse') event.preventDefault();
  };
  button.onkeydown = event => {
    if (base !== 'skate' || destination || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key.toLowerCase() === 's' && !event.repeat) {
      event.preventDefault();
      changeBoard();
    }
  };
  button.onclick = (event) => {
    if (held && event.detail) {
      held = false;
      return;
    }
    if (destination) applyPose(destination);
    if (base === 'skate') {
      tapAt = performance.now();
      taps = taps.filter(time => tapAt - time < 1000);
      taps.push(tapAt);
      if (taps.length === 3) {
        taps = [];
        if (reduced) return play('flowerJump');
        special = 'flowerJump';
        queued = 0;
      }
      if (reduced) return play(surprise(base));
      // Acknowledge now, even when a push, turn or jump must finish first.
      queued = Math.min(queued + 1, reaction ? 1 : 2);
      render();
    } else if (button.closest('.welcome')) {
      const now = performance.now();
      taps = taps.filter(time => now - time < 1200);
      taps.push(now);
      if (taps.length === 3) {
        taps = [];
        play('festival');
      } else play(surprise(base));
    } else play(surprise(base));
  };
  button.onpointerenter = (event) => {
    if (event.pointerType !== 'mouse' || reaction) return;
    if (base === 'wave' || base === 'idle' || base === 'peek') play('wink');
    else if (base === 'skate' && !reduced && !track.turn) hoverAt = performance.now();
  };
  function motionChanged(value, resetTrack = true) {
    if (reduced === value) return;
    reduced = value;
    if (reduced && destination) return applyPose(destination);
    if (resetTrack && reduced && base === 'skate') track.reset();
    queued = 0;
    taps = [];
    special = null;
    tapAt = hoverAt = -Infinity;
    motion = riderMotion();
    lastTick = null;
    autoIn = firstDelay ?? nextDelay();
    render();
  }
  new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    render();
  }).observe(button);
  document.addEventListener('visibilitychange', render);
  return { set, play, motionChanged, look };
}

export function setupPet(button, dock) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const main = animator(button, reduced.matches, dock);
  reduced.addEventListener('change', event => main.motionChanged(event.matches));
  let pose, restTimer, napTimer, yawnTimer;
  function wake() {
    clearTimeout(restTimer);
    clearTimeout(napTimer);
    clearTimeout(yawnTimer);
    if (pose === 'skate') {
      main.set(pose);
      restTimer = setTimeout(() => main.set('sit'), 25000);
      napTimer = setTimeout(() => main.set('nap'), 45000);
      return;
    }
    if (!['idle', 'wave', 'peek', 'listen', 'photo', 'inspect'].includes(pose)) return;
    main.set(pose);
    if (pose === 'wave' || pose === 'peek') {
      restTimer = setTimeout(() => main.set('perch'), 25000);
      yawnTimer = setTimeout(() => main.set('yawn'), 43200);
    }
    napTimer = setTimeout(() => main.set('sleep'), 45000);
  }
  let gazeFrame;
  document.addEventListener('pointermove', event => {
    if (pose !== 'wave' || reduced.matches || event.pointerType !== 'mouse' || gazeFrame) return;
    gazeFrame = requestAnimationFrame(() => {
      gazeFrame = null;
      if (pose !== 'wave') return;
      const box = button.getBoundingClientRect();
      const gaze = distance => Math.round(Math.max(-2, Math.min(2, distance / 88)));
      main.look(gaze(event.clientX - box.left - box.width / 2), gaze(event.clientY - box.top - box.height / 2));
    });
  }, {passive: true});
  document.addEventListener('pointerleave', () => main.look(0, 0));
  for (const event of ['pointerdown', 'keydown', 'input', 'scroll']) {
    document.addEventListener(event, wake, { passive: true, capture: true });
  }
  // Assistive technology can dispatch a click with no preceding key or pointer event.
  button.addEventListener('click', wake, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wake();
  });
  return {
    set(next) {
      if (next === pose) return;
      pose = next;
      main.set(pose);
      wake();
    },
    play: main.play,
    reset() {
      pose = null;
      clearTimeout(restTimer);
      clearTimeout(napTimer);
      clearTimeout(yawnTimer);
      main.set(null);
    },
  };
}

// 官网页脚与聊天输入框共用蹬地、转向、随机招式和点击队列。
export function setupFooterSkater(button, dock, paused) {
  const rider = animator(button, paused, dock, {
    fromLeft: true, firstDelay: 700, nextDelay: () => 2200 + Math.random() * 1800,
  });
  rider.set('skate');
  return value => rider.motionChanged(value, false);
}

// 官网和聊天窗口使用同一个像素绘制器。
export { paint, clips };
