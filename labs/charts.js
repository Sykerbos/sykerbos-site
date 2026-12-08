import { GAP, stamp } from './research.js';

const axis = '#516456';
const grid = '#dfe8de';
const colors = {w: '#216c56', temp: '#79529a', irrigation: '#317a9b', disturbance: '#a25723'};
const frame = (w, h) => ({left: 51, right: w - 16, top: 18, bottom: h - 26});

function prepare(canvas) {
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.font = '11px system-ui';
  return {context, width, height};
}

function bounds(values) {
  const min = Math.min(...values), max = Math.max(...values);
  const padding = Math.max(.25, (max - min) * .1);
  return [min - padding, max + padding];
}

function yAxis(ctx, box, low, high) {
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 3; i++) {
    const y = box.top + (box.bottom - box.top) * i / 3;
    ctx.strokeStyle = grid;
    ctx.beginPath();
    ctx.moveTo(box.left, y);
    ctx.lineTo(box.right, y);
    ctx.stroke();
    ctx.fillStyle = axis;
    ctx.fillText((high - (high - low) * i / 3).toLocaleString('en-CA', {maximumFractionDigits: high - low < 25 ? 1 : 0}), box.left - 7, y);
  }
}

function empty(ctx, width, height, message) {
  ctx.fillStyle = axis;
  ctx.textAlign = 'center';
  ctx.fillText(message, width / 2, height / 2);
}

export function chart(canvas, range, model, key, showFlagged, selected) {
  const surface = prepare(canvas);
  if (!surface) return;
  const {context: ctx, width, height} = surface;
  const box = frame(width, height);
  const values = model.points.filter(p => p[key] !== null && (key !== 'w' || showFlagged || !p.flag));
  if (!values.length) {
    empty(ctx, width, height, 'No ' + (key === 'w' ? 'weight' : 'temperature') + ' readings in this range');
    return;
  }
  const [low, high] = bounds(values.map(p => p[key]));
  const x = t => box.left + (box.right - box.left) * (t - range.start) / (range.end - range.start);
  const y = value => box.bottom - (box.bottom - box.top) * (value - low) / (high - low);
  yAxis(ctx, box, low, high);
  ctx.fillStyle = axis;
  ctx.textBaseline = 'top';
  const ticks = width > 550 ? 5 : 3;
  const options = range.end - range.start <= 26 * 3600000 ? {hour: '2-digit', minute: '2-digit'} : {month: 'short', day: 'numeric'};
  for (let i = 0; i < ticks; i++) {
    const t = range.start + (range.end - range.start) * i / (ticks - 1);
    ctx.textAlign = i === 0 ? 'left' : i === ticks - 1 ? 'right' : 'center';
    ctx.fillText(stamp(t, options), x(t), box.bottom + 7);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.left, box.top - 8, box.right - box.left + 1, box.bottom - box.top + 9);
  ctx.clip();
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 4]);
  for (const {kind, point} of model.events) {
    if (key !== 'w') break;
    ctx.strokeStyle = colors[kind] + '8d';
    ctx.beginPath();
    ctx.moveTo(x(point.t), box.top);
    ctx.lineTo(x(point.t), box.bottom);
    ctx.stroke();
    ctx.fillStyle = colors[kind];
    ctx.fillRect(x(point.t) - 2, box.top - 5, 5, 5);
  }
  ctx.setLineDash([]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = colors[key];
  ctx.beginPath();
  let prev = null;
  for (const p of model.points) {
    if (p[key] === null || (key === 'w' && p.flag)) {
      prev = null;
      continue;
    }
    const px = x(p.t), py = y(p[key]);
    if (!prev || p.breakBefore || p.t - prev.t > GAP) {
      ctx.moveTo(px, py);
      ctx.lineTo(px + .1, py);
    } else {
      ctx.lineTo(px, py);
    }
    prev = p;
  }
  ctx.stroke();
  if (key === 'w' && showFlagged) {
    ctx.fillStyle = colors.disturbance;
    for (const point of values.filter(p => p.flag)) {
      ctx.beginPath();
      ctx.arc(x(point.t), y(point.w), 3, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  if (selected) {
    const px = x(selected.t);
    ctx.strokeStyle = axis;
    ctx.beginPath();
    ctx.moveTo(px, box.top);
    ctx.lineTo(px, box.bottom);
    ctx.stroke();
    if (selected[key] !== null && (key !== 'w' || showFlagged || !selected.flag)) {
      ctx.fillStyle = colors[key];
      ctx.beginPath();
      ctx.arc(px, y(selected[key]), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function timeAtPointer(canvas, event, range) {
  const rect = canvas.getBoundingClientRect();
  const box = frame(rect.width, rect.height);
  const proportion = Math.max(0, Math.min(1, (event.clientX - rect.left - box.left) / (box.right - box.left)));
  return range.start + (range.end - range.start) * proportion;
}

export function scatter(canvas, pairs) {
  const surface = prepare(canvas);
  if (!surface || !pairs.length) return;
  const {context: ctx, width, height} = surface;
  const box = frame(width, height);
  const [left, right] = bounds(pairs.map(p => p.temp));
  const [low, high] = bounds(pairs.map(p => p.rate));
  yAxis(ctx, box, low, high);
  ctx.fillStyle = axis;
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 3; i++) {
    const x = box.left + (box.right - box.left) * i / 3;
    ctx.textAlign = i === 0 ? 'left' : i === 3 ? 'right' : 'center';
    ctx.fillText((left + (right - left) * i / 3).toFixed(1) + ' °C', x, box.bottom + 7);
  }
  ctx.fillStyle = colors.temp + 'b5';
  for (const point of pairs) {
    const x = box.left + (box.right - box.left) * (point.temp - left) / (right - left);
    const y = box.bottom - (box.bottom - box.top) * (point.rate - low) / (high - low);
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, 2 * Math.PI);
    ctx.fill();
  }
}
