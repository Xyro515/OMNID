// Ignore repeated state updates and resize events for an already painted preview.
const painted = new WeakMap();
function drawLandscape(canvas, scene = canvas.dataset.scene) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(2, devicePixelRatio);
  const key = [scene, w, h, scale].join('/');
  if (painted.get(canvas) === key) return;
  painted.set(canvas, key);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  if (scene === 'solid') return;
  let seed = 1781;
  function random() {
    seed = seed * 16807 % 2147483647;
    return seed / 2147483647;
  }

  function gradient(top, bottom, stops) {
    const paint = ctx.createLinearGradient(0, top, 0, bottom);
    for (const [offset, color] of stops) paint.addColorStop(offset, color);
    return paint;
  }
  if (scene === 'aurora') return aurora();
  if (scene === 'orbit') return orbit();
  const horizon = h * .82;
  const sun = w * (h < 490 ? .90 : .78);
  const radius = Math.min(w * .093, h * .137);
  ctx.fillStyle = gradient(0, horizon, [
    [0, '#0c0d1c'], [.38, '#191533'], [.66, '#372059'], [.85, '#803472'], [1, '#f46484'],
  ]);
  ctx.fillRect(0, 0, w, h);
  const glow = ctx.createRadialGradient(sun, horizon, 0, sun, horizon, radius * 4.5);
  glow.addColorStop(0, '#ff8765');
  glow.addColorStop(.3, '#ed426d8c');
  glow.addColorStop(1, '#98267400');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  stars();
  const center = horizon - radius * .54;
  ctx.save();
  ctx.beginPath();
  ctx.arc(sun, center, radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = gradient(center - radius, center + radius, [
    [0, '#fff0bd'], [.36, '#ff9b87'], [.72, '#ff426b'], [1, '#d43972'],
  ]);
  ctx.fillRect(sun - radius, center - radius, radius * 2, radius * .85);
  for (let i = 0; i < 12; i++) {
    ctx.fillRect(sun - radius, center + radius * (i * .1 - .15), radius * 2, radius * (.093 - i * .006));
  }
  ctx.restore();

  // Paint a distant northern sky and its reflection in the fjord.
  function aurora() {
    const shore = h * .83;
    ctx.fillStyle = gradient(0, shore, [[0,'#050b1f'], [.52,'#102748'], [.86,'#13586a'], [1,'#7697a0']]);
    ctx.fillRect(0, 0, w, h);
    stars();
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let band = 0; band < 3; band++) {
      const color = ['#2effbc', '#53e3fd', '#8969fc'][band];
      const step = Math.max(1, w / 1600);
      for (let x = 0; x < w; x += step) {
        const t = x / w;
        const ripple = Math.sin(12 * t + .6 * band) + .2 * Math.sin(25 * t + band);
        const bottom = h * (.57 + .19 * t - band * .055 + ripple * .073 + .006 * Math.sin(85 * t));
        const length = h * (.23 + .22 * Math.cos(t * 7 + band) + .18 * random());
        const paint = gradient(bottom - length, bottom + .08 * h, [[0, color + '00'],
          [.6, color + '45'], [.76, color + '80'], [1, color + '00']]);
        ctx.globalAlpha = (.35 + .62 * random()) * (.7 + .3 * Math.cos(8 * t));
        ctx.fillStyle = paint;
        ctx.fillRect(x, bottom - length, step, length + .08 * h);
      }
    }
    ctx.restore();
    ridge([.52,.71,.64,.72,.75,.81,.78,.71,.61,.71,.59,.51], '#56798b', '#193b58', '#8ed5d4');
    ridge([.67,.62,.78,.74,.83,.79,.82,.74,.7,.57,.69], '#18334e', '#10233d', '#385272');
    ctx.fillStyle = gradient(shore, h, [[0,'#234358'],[1,'#080f28']]);
    ctx.fillRect(0, shore, w, h - shore);
    ctx.save();
    for (let y = shore; y < h; y += 2) {
      ctx.globalAlpha = .23 + random() * .28;
      ctx.drawImage(canvas, 0, (shore - (y - shore) * 1.9) * scale, w * scale, 3 * scale,
        (random() - .5) * w * .024, y, w, 2);
    }
    ctx.restore();
    ridge([.71,.79,.86,.9,.93,.99,1,1,1,.99,.95,.91,.84,.68], '#081324', '#080e1a', '#142940');
  }

  function stars() {
    ctx.fillStyle = 'white';
    for (let i = 0; i < w * h / 1400; i++) {
      const x = random() * w;
      const y = random() * h * .77;
      ctx.globalAlpha = random() * .65;
      ctx.beginPath();
      ctx.arc(x, y, .26 + random() * .8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function orbit() {
    ctx.fillStyle = gradient(0, h, [[0,'#060819'], [.52,'#1a1a42'], [1,'#342469']]);
    ctx.fillRect(0, 0, w, h);
    const x = w * .83, y = h * .69, r = Math.min(w * .14, h * .24);
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 2.75);
    glow.addColorStop(0, '#81a0ff');
    glow.addColorStop(.44, '#664de1aa');
    glow.addColorStop(1, '#23164800');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    stars();
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-.38);
    function rings(front) {
      for (let i = 0; i < 45; i++) {
        const radius = r * (1.24 + i * .017);
        if (i > 27 && i < 31) continue;
        ctx.beginPath();
        ctx.ellipse(0, 0, radius, radius * .17, 0, front ? 0 : Math.PI, front ? Math.PI : 2 * Math.PI);
        ctx.strokeStyle = i < 20 ? '#b1a1ff' : '#ffe2fa';
        ctx.globalAlpha = (front ? .68 : .38) * (.2 + random() * .8);
        ctx.lineWidth = Math.max(.35, r * .005);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    rings(false);
    const planet = ctx.createRadialGradient(r * .19, r * .44, r * .2, 0, 0, r);
    planet.addColorStop(0, '#090a20');
    planet.addColorStop(.7, '#1f164c');
    planet.addColorStop(.9, '#6556ab');
    planet.addColorStop(.98, '#a79df4');
    planet.addColorStop(1, '#f3e7ff');
    ctx.fillStyle = planet;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    rings(true);
    ctx.restore();
    ridge([.86,.81,.86,.84,.93,.92,.94,.95,.9,.94,.82,.73], '#453679', '#1c1c44', '#8176bf');
    ridge([.74,.87,.9,.95,.99,.96,1,.99,.96,.84,.79], '#161731', '#090b1d', '#383357');
  }

  // Offset the layers and break up the silhouettes at progressively finer scales.
  function ridge(heights, top, bottom, edge) {
    const points = [];
    function segment(x, y, x2, y2, variation) {
      if (x2 - x < 3) {
        points.push([x, y]);
        return;
      }
      const midX = (x + x2) / 2;
      const midY = (y + y2) / 2 + (random() - .5) * variation;
      segment(x, y, midX, midY, variation * .64);
      segment(midX, midY, x2, y2, variation * .64);
    }
    for (let i = 1; i < heights.length; i++) {
      const gap = w / (heights.length - 1);
      segment((i - 1) * gap, heights[i - 1] * h, i * gap, heights[i] * h, h * .05);
    }
    points.push([w, h * heights.at(-1)]);
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.strokeStyle = edge;
    ctx.stroke();
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.fillStyle = gradient(h * Math.min(...heights), h * Math.max(...heights), [[0, top], [1, bottom]]);
    ctx.fill();
  }
  ridge([.52,.60,.68,.62,.72,.77,.73,.79,.80,.76,.78,.71,.54], '#43235d', '#a94e86', '#c05992');
  ridge([.58,.66,.60,.74,.77,.81,.77,.82,.84,.81,.79,.73,.68,.6], '#2b1b53', '#713875', '#b75d96');
  ridge([.66,.60,.72,.75,.84,.82,.86,.89,.86,.81,.78,.72], '#19132f', '#452460', '#98538e');
  ridge([.68,.74,.78,.84,.86,.94,.95,.89,.86,.75,.67], '#120f29', '#231438', '#582966');
  ridge([.76,.81,.86,.94,.95,.995,.98,.94,.91,.84,.76], '#0c0b19', '#100d20', '#2a1d46');
}

const landscape = document.getElementById('landscape');
let redraw;
function refreshLandscape() {
  cancelAnimationFrame(redraw);
  redraw = requestAnimationFrame(() => drawLandscape(landscape));
}
new ResizeObserver(refreshLandscape).observe(landscape);
