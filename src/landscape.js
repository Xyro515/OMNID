// Paint a local twilight scene once per viewport size. No requests or animation loop.
function drawLandscape(canvas) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(2, devicePixelRatio);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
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

  ctx.fillStyle = 'white';
  for (let i = 0; i < w * h / 1400; i++) {
    const x = random() * w;
    const y = random() * h * .72;
    ctx.globalAlpha = random() * .6;
    ctx.beginPath();
    ctx.arc(x, y, .26 + random() * .8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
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
new ResizeObserver(() => {
  cancelAnimationFrame(redraw);
  redraw = requestAnimationFrame(() => drawLandscape(landscape));
}).observe(landscape);
