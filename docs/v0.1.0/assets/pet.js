// Little Sprout. Work on a 48 × 48 pixel grid with room above for jumps.
// Each part has its own poses. Keep the pixel edges, even when moving.
const ink = {
  k: '#3e1e0d', e: '#321609', c: '#9c5624', o: '#ed9026', g: '#ffb635', y: '#ffda81',
  h: '#fff1bb', w: '#fffcf5', b: '#ff815c', r: '#a62f40', p: '#fa535f', f: '#ffabb0',
  v: '#367422', l: '#5d9414', a: '#7caf1e', i: '#c4dd3a', n: '#355471', u: '#65bfd4', z: '#c9edf2',
  d: '#26344d', s: '#8298b5', m: '#bbcadc', t: '#25888d', j: '#78eaaa', q: '#e3a45b',
};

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
const clips = {
  idle: [57, 0], wave: [72, 5], listen: [34, 9], photo: [38, 8],
  think: [36, 14], wait: [24, 10], write: [16, 5], draw: [28, 20],
  inspect: [32, 11], sleep: [32, 16], cheer: [17, 4], oops: [22, 8],
  wink: [9, 3], heart: [18, 9], dance: [22, 6], bloom: [22, 12],
  plant: [38, 12], water: [36, 22], pull: [36, 24], pick: [36, 13], cook: [32, 11],
  computer: [32, 19], browse: [32, 7], skate: [36, 4], skip: [36, 6],
  ...trickClips,
};
const headroom = 31;

function paint(ctx, pose, t, direction = 1, turn = null) {
  const skating = pose === 'skate' || !!trickClips[pose] || !!turn;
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

  function leaves(tilt) {
    rect('k', 22, 11, 5, 8);
    rect('k', 20, 13, 9, 3);
    rect('l', 23, 13, 3, 5);
    stamp(leftLeaf, 5, 3 + tilt);
    stamp(rightLeaf, 26, 8 - tilt);
    stamp(['..kk.', '.kik.', 'kiilk', 'kllvk', '.kkk.'], 22, 8);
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
    facing = skating ? direction : 0 } = {}) {
    move(x, y, () => {
      if (feet !== null) {
        stamp(shoe, 15, feet - y);
        stamp(shoe, 25, feet - y, true);
      }
      arms(left, right);
      bean();
      if (skating) move(Math.round(-2 * facing), 0, () => leaves(tilt));
      else leaves(tilt);
      face(eyes, mouth, look, 0, facing);
    });
  }

  ctx.clearRect(-4, -headroom, 56, 49 + headroom);
  const pen = { rect, stamp, star, line, actor };
  if (turn) return drawTurn(pen, turn);
  if (skating) return skate(pen, t, pose, direction);
  if (scenes[pose]) return scenes[pose](pen, t);

  let eyes = 'open', mouth = 'smile', left = 'down', right = 'down';
  let dx = 0, dy = 0, lookX = 0, lookY = 0, tilt = 0, lift = 0;
  if (t === 18 || t === 43) eyes = 'blink';
  if (t % 32 >= 28) tilt = 1;
  switch (pose) {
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
  ctx.restore();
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
function skateboard({ line, stamp, rect }, y, pitch, roll, yaw, t) {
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
  function trucks() {
    for (const axle of [-14, 14]) {
      line('d', ...point(axle, 0, 1), ...point(axle, 0, 4), 3);
      line('s', ...point(axle, -3, 4), ...point(axle, 3, 4), 2);
      for (const side of [-near, near]) {
        const [x, wy] = point(axle, 3 * side, 4.4);
        stamp(['.ddd.', 'dgggd', 'dgdgd', 'dyyyd', '.ddd.'], x - 2, wy - 2);
        rect('w', x + (Math.floor(t) % 2 ? 1 : -1), wy - 1);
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
  for (let z = -4; z <= 4; z++) strip(underside ? 't' : 'n', z, underside ? 1 : 0, 2);
  strip('p', near * 5, 1, 1);
  if (underside) {
    // A mint lightning bolt makes the rotating underside easy to spot.
    line('j', ...point(-8, 3, 1), ...point(1, -1, 1), 2);
    line('j', ...point(1, -1, 1), ...point(-1, 2, 1), 2);
    line('j', ...point(-1, 2, 1), ...point(8, -3, 1), 2);
    trucks();
  } else {
    for (const x of [10, 13]) line('z', ...point(x, -4, 0), ...point(x - 2, 3, 0));
  }
  return point;
}

const sneaker = ['.kkkkk...', 'kccccckk.', 'kccqqccck', 'kwwwwwwwk', '.kkkkkkk.'];
const sneakerFront = ['.kkkkk.', 'kccqcck', 'kcqqqck', 'kwwwwwk', '.kkkkk.'];
// Each 50 ms pose gives rear foot x, toe height, heel lift, weight shift and knee bend.
// Ground contact moves back three grid units per frame, matching the board's speed.
const stride = [
  [16, 38, 0, 0, 0], [17, 37, 0, 1, 0], [19, 37, 0, 2, 1], [21, 39, 0, 3, 1],
  [21, 42, 0, 4, 2], [21, 45, 0, 4, 2], [21, 46, 0, 4, 2], [18, 46, 0, 4, 2],
  [15, 46, 0, 3, 2], [12, 46, 2, 2, 2], [9, 46, 4, 1, 1], [9, 43, 5, 0, 1],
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

function skate(pen, t, pose, direction) {
  const { actor, rect, line, stamp, star } = pen;
  const screenX = (x) => 24 + direction * (x - 24);
  const cruising = pose === 'skate', manual = pose === 'manual';
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const end = clips[pose][0];
  // Coast on both feet first, including immediately after landing.
  const push = cruising && pushPose(t);
  const [foot, toe, heel, lean, crouch] = push || [16, 38, 0, 0, 0];
  const balance = manual ? Math.min(clamp((t - 2) / 4), clamp((end - 2 - t) / 4)) : 0;

  // Crouch, snap the tail, level out and catch the board before landing.
  const jumping = !cruising && !manual;
  const flight = jumping ? clamp((t - 3) / (end - 7)) : 0;
  const arc = 4 * flight * (1 - flight);
  const pop = jumping ? clamp(t - 2) * (1 - clamp(flight / 0.48)) : 0;
  const spin = clamp((flight - 0.1) / 0.78);
  const flip = pose === 'kickflip', shove = pose === 'shoveIt';
  const grab = pose === 'indy' ? Math.sin(Math.PI * flight) : 0;
  const roll = flip ? 2 * Math.PI * spin : 0;
  const yaw = shove ? Math.PI * spin : 0;
  const pitch = 0.45 * pop + 0.27 * grab + balance * (0.33 + 0.04 * Math.sin(t));
  // A manual pivots around the rear axle. During a flip the rider's feet
  // follow a higher arc, leaving enough clearance for the wheels.
  const rise = (flip || shove ? 10 : 15) * arc + 14 * Math.sin(pitch) * (1 - arc);
  const deckY = manual
    ? 43 - Math.round(14 * Math.sin(pitch) + 4.4 * Math.cos(pitch) + 3 * 0.16)
    : 38 - Math.round(rise);
  const gap = flip || shove ? Math.round(10 * Math.sin(Math.PI * spin)) : 0;
  const bend = jumping ? Math.max(0, 1 - Math.abs(t - 2) / 2, 1 - Math.abs(t - end + 3) / 1.5) : 0;
  const dx = Math.round(lean - 7 * balance + 2 * grab - 2 * pop);
  const dy = deckY - 46 - gap + crouch + Math.round(3 * bend + 3 * grab + 2 * balance)
    + (cruising && !push && t % 12 > 6 ? 1 : 0);
  const rearX = foot - Math.round(5 * balance);
  const frontX = 32 - Math.round(5 * balance) + (flip ? Math.round(gap * 0.6) : 0);
  const slope = -Math.tan(pitch);
  const soleY = (x) => deckY + Math.round((x - 24) * slope) - gap;
  const rearY = push ? toe - Math.round(heel / 2) : soleY(rearX);
  const frontY = soleY(frontX);

  if (arc > 0) {
    const half = Math.round(15 - 6 * arc);
    rect('m', 24 - half, 45, 2 * half);
  }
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
  const trailing = grabbing || tuck > 0 ? 'front' : arc > 0.5 ? 'up' : 'out';
  const leading = balance || grabbing || pop || lean > 2 ? 'up' : bend ? 'down' : 'out';
  actor(dx * direction, dy, {
    feet: null, look: arc > 0 ? 0 : direction, tilt: Math.sign(dx * direction || Math.sin(t / 3)),
    left: direction > 0 ? trailing : leading,
    right: direction > 0 ? leading : trailing,
    eyes: bend > 0.6 ? 'closed' : arc > 0.8 || t === 22 ? 'happy' : 'open',
    mouth: arc > 0.5 ? 'happy' : balance ? 'round' : 'smile',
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
  if (jumping && t >= end - 4 && t < end - 2) {
    const dust = Math.round((t - end + 4) * 2);
    for (const side of [-1, 1]) rect('q', 23 + side * (19 + dust), 44 - dust, 3, 1);
  }
}

// Brake, pivot around the rear truck, then roll out at the original speed.
const skateSpeed = 0.07; // CSS pixels per ms, matching the foot's ground contact.
const brakeMs = 240, pivotMs = 560, turnMs = brakeMs * 2 + pivotMs;
const brakeDistance = skateSpeed * brakeMs / 2;
const spriteScale = 56 / 48;
const turnSpace = 2 * brakeDistance + 28 * spriteScale;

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
  const gaze = direction * Math.cos(Math.PI * ease(clamp((ms - brakeMs + 90) / pivotMs)));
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
  const bend = Math.round(3 * weight - 2 * lift);
  const dy = Math.round((rear[1] + front[1]) / 2) - 46 + bend;
  for (const [color, width] of [['k', 5], ['g', 3]]) {
    for (const [i, foot] of [rear, front].entries()) {
      const hip = 24 + dx + Math.round((i ? 6 : -7) * heading);
      line(color, hip, 37 + dy, foot[0], foot[1] - 3, width);
    }
  }
  actor(dx, dy, {
    feet: null, facing: gaze, look: Math.round(gaze), tilt: -Math.round(heading * weight),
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
  const longestTrick = Math.max(...Object.values(trickClips).map(([length]) => length)) * 100;
  const initialDirection = fromLeft ? 1 : -1;
  let span = 0, x = 0, direction = initialDirection, turn = null;
  // Keep a straight section between turns, even in a very narrow window.
  const scale = () => Math.min(1, span / (2 * turnSpace));
  const straight = () => span - turnSpace * scale();
  const ahead = () => Math.max(0, (direction < 0 ? span + x : -x) - brakeDistance * scale());

  function position() {
    if (turn) x = (direction < 0 ? -span : 0) - direction * turn.offset * scale();
    button.style.transform = 'translateX(' + (fromLeft ? span + x : x) + 'px)';
  }
  new ResizeObserver(([entry]) => {
    const width = Math.max(0, entry.contentRect.width - 56);
    x = span ? x * width / span : (fromLeft ? -width : 0);
    span = width;
    if (button.hasAttribute('data-skating')) position();
  }).observe(dock);

  return {
    get direction() { return direction; },
    get turn() { return turn; },
    canFinishPush(t) {
      const timeLeft = (pushStart - t) * 100 + stride.length * 50;
      return ahead() >= skateSpeed * (timeLeft + 100);
    },
    ready(automatic) {
      const runway = skateSpeed * (automatic ? longestTrick + 150 : 600);
      return span > 0 && ahead() >= Math.min(straight() * 0.8, runway);
    },
    advance(dt, remaining) {
      if (!span) return false;
      if (turn) {
        turn = kickTurn(Math.min(turn.ms + dt, turnMs), direction);
      } else {
        const room = ahead();
        if (remaining <= 0 && room <= skateSpeed * dt) {
          // Carry the fractional frame into braking instead of snapping to the edge.
          turn = kickTurn(dt - room / skateSpeed, direction);
        } else {
          const pace = remaining > 0 ? Math.min(skateSpeed, room / (remaining + dt + 150)) : skateSpeed;
          x += direction * pace * dt;
        }
      }
      position();
      if (turn && turn.ms >= turnMs) {
        direction = -direction;
        turn = null;
        return true;
      }
      return false;
    },
    reset() {
      x = fromLeft ? -span : 0;
      direction = initialDirection;
      turn = null;
      button.style.removeProperty('transform');
    },
  };
}

function animator(button, reduced, dock, {
  fromLeft = false, firstDelay, nextDelay = () => 12_000 + Math.random() * 12_000,
} = {}) {
  const track = skateTrack(button, dock, fromLeft);
  const canvas = document.createElement('canvas');
  canvas.width = 56 * 3;
  canvas.height = (49 + headroom) * 3;
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  ctx.scale(3, 3);
  ctx.translate(4, headroom);
  button.replaceChildren(canvas);
  button.disabled = false;

  const surprise = surpriseBag();
  let base, started, reaction, tapped, timer, raf, lastTick, lastFrame;
  let visible = true, queued = 0, autoIn = 0;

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
      reaction = null;
      if (base === 'skate') {
        started = now;
        autoIn = nextDelay();
      }
    }
    if (rolling) {
      const remaining = reaction ? clips[reaction][0] * 100 - (now - tapped) : 0;
      if (track.advance(dt, remaining)) started = now;
      if (!reaction && !track.turn) {
        autoIn -= dt;
        // Keep both shoes on the deck for the turn.
        const coast = (now - started) / 100 % clips.skate[0];
        const pushing = pushPose(coast) && track.canFinishPush(coast);
        if (pushPose(coast) && !pushing) started = now;
        // Finish the push first. A tap takes priority over spontaneous tricks.
        if (!pushing && (queued || autoIn <= 0) && track.ready(queued === 0)) {
          if (queued) queued--;
          reaction = surprise(base);
          tapped = now;
        }
      }
    }

    const turn = rolling ? track.turn : null;
    const pose = reaction || base;
    const [length, still] = clips[pose];
    const elapsed = now - (reaction ? tapped : started);
    // During a pivot, draw at the same instant as the deck translation so the axle stays planted.
    const tick = pose === 'skate' || trickClips[pose] ? 50 : 100;
    const frame = turn ? turn.ms / 100
      : reduced ? still : Math.floor(elapsed / tick) * tick / 100 % length;
    const action = turn ? 'turn' : pose;
    const changed = button.dataset.pose !== action;
    if (changed) button.dataset.pose = action;
    if (changed || lastFrame !== frame) {
      paint(ctx, pose, frame, track.direction, turn);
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
    if (base === pose) return;
    if (base === 'skate') track.reset();
    base = pose;
    button.toggleAttribute('data-skating', pose === 'skate');
    if (pose === 'skate') button.removeAttribute('title');
    else button.title = '点点小豆芽，看看它的反应';
    button.setAttribute('aria-label', pose === 'skate' ? '让小豆芽表演滑板招式' : '逗逗小豆芽');
    started = performance.now();
    lastTick = reaction = null;
    queued = 0;
    if (pose === 'skate') autoIn = firstDelay ?? nextDelay();
    render();
  }
  function play(pose) {
    reaction = pose;
    queued = 0;
    tapped = performance.now();
    render();
  }
  // Keep the draft's insertion point when petting the sprout with a mouse.
  button.onmousedown = (event) => event.preventDefault();
  button.onpointerdown = (event) => {
    if (base === 'skate' && event.isPrimary && event.button === 0) button.setPointerCapture(event.pointerId);
  };
  button.onclick = () => {
    if (base === 'skate' && !reduced) {
      // Keep both taps if the first one arrived during a push or a turn.
      queued = Math.min(queued + 1, reaction ? 1 : 2);
      render();
    } else play(surprise(base));
  };
  button.onpointerenter = (event) => {
    if (event.pointerType === 'mouse' && !reaction && (base === 'wave' || base === 'idle')) play('wink');
  };
  function motionChanged(value, resetTrack = true) {
    if (reduced === value) return;
    reduced = value;
    if (resetTrack && reduced && base === 'skate') track.reset();
    queued = 0;
    lastTick = null;
    autoIn = firstDelay ?? nextDelay();
    render();
  }
  new IntersectionObserver((entries) => {
    visible = entries.at(-1).isIntersecting;
    render();
  }).observe(button);
  document.addEventListener('visibilitychange', render);
  return { set, play, motionChanged };
}

export function setupPet(button, dock) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const main = animator(button, reduced.matches, dock);
  reduced.addEventListener('change', event => main.motionChanged(event.matches));
  let pose, napTimer;
  function wake() {
    clearTimeout(napTimer);
    if (!['idle', 'wave', 'listen', 'photo', 'inspect'].includes(pose)) return;
    main.set(pose);
    napTimer = setTimeout(() => main.set('sleep'), 45000);
  }
  for (const event of ['pointerdown', 'keydown', 'input', 'scroll']) {
    document.addEventListener(event, wake, { passive: true });
  }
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
      clearTimeout(napTimer);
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
