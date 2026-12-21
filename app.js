const media = {
  flower: { type: 'Видео', title: 'Цветок', ratio: 16 / 9 },
  butterfly: { type: 'Видео', title: 'Бабочка', ratio: 16 / 9 },
  bunny: { type: 'Видео', title: 'Big Buck Bunny', ratio: 16 / 9 },
  sintel: { type: 'Видео', title: 'Sintel', ratio: 16 / 9 },
  ocean: { type: 'Видео', title: 'Волны', ratio: 16 / 9 },
  'portrait-cat': { type: 'Видео', title: 'Рыжий кот', ratio: 9 / 16 },
  'typing-cat': { type: 'GIF', title: 'Кот печатает', ratio: 1 },
  'loop-cat': { type: 'GIF', title: 'Кот в движении', ratio: 400 / 332 },
  'peek-cat': { type: 'GIF', title: 'Любопытный кот', ratio: 1 },
  'wave-cat': { type: 'GIF', title: 'Кот машет лапой', ratio: 330 / 328 },
  'sleepy-cat': { type: 'GIF', title: 'Сонный кот', ratio: 7 / 6 },
};

const examples = {
  2: ['flower', 'typing-cat'],
  4: ['portrait-cat', 'butterfly', 'peek-cat', 'ocean'],
  10: ['bunny', 'wave-cat', 'portrait-cat', 'typing-cat', 'sintel', 'loop-cat', 'flower', 'peek-cat', 'ocean', 'sleepy-cat'],
};

const START_VISIBILITY = 0.60;
const FOCUS_EDGE_DISTANCE = 20;
const FOCUS_LINE_FRACTION = 0.4;
const DRAG_DECAY_MS = 220;
const MIN_DRAG_SPEED = 0.035;
const MAX_DRAG_SPEED = 2.4;
const RELEASE_WINDOW_MS = 80;

const feed = document.querySelector('#feed');
const screen = document.querySelector('.screen');
const autoplay = document.querySelector('#autoplay');
const guides = document.querySelector('#guides');
const horizontalGuide = document.querySelector('.horizontal-guide');
const position = document.querySelector('#position');
const previous = document.querySelector('#previous');
const next = document.querySelector('#next');
const last = document.querySelector('#last');
const caseButtons = [...document.querySelectorAll('[data-jump]')];
const player = document.querySelector('#media-player');
const playerTitle = document.querySelector('#player-title');
const playerVideo = document.querySelector('#player-video');
const playerClose = document.querySelector('#player-close');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionBehavior = () => reduceMotion.matches ? 'instant' : 'smooth';

const actions = document.querySelector('#comment-actions');
for (const bar of document.querySelectorAll('.actions')) {
  bar.append(actions.content.cloneNode(true));
}

const template = document.querySelector('#media-tile');
const groups = [...document.querySelectorAll('.media-case')].map(comment => {
  const count = Number(comment.dataset.case);
  const gallery = comment.querySelector('.gallery');
  const group = { count, gallery, tiles: [] };
  group.tiles = examples[count].map((key, index) => {
    const element = template.content.firstElementChild.cloneNode(true);
    const video = element.querySelector('video');
    const asset = media[key];
    const poster = `assets/media/${key}.jpg`;
    const icon = element.querySelector('.media-overlay img');
    const errorHint = element.querySelector('.media-error');
    const label = `${index + 1} из ${count}. ${asset.type}. ${asset.title}`;

    element.dataset.index = index + 1;
    element.style.setProperty('--media-ratio', asset.ratio);
    icon.src = asset.type === 'GIF' ? 'assets/icons/gif.svg' : 'assets/icons/play.svg';
    element.setAttribute('aria-label', `Открыть в плеере. ${label}`);
    element.querySelector('.media-poster').src = poster;
    video.muted = true;
    video.defaultMuted = true;
    gallery.append(element);
    return { element, video, index, asset, errorHint, poster, source: `assets/media/${key}.mp4`, group };
  });
  return group;
});

let playing = null;
let playGeneration = 0;
let cancelFrameWait = null;
let playerOrigin = null;
let controlGroup = groups[0];
let controlTile = controlGroup.tiles[0];
let frame = 0;

function visibleFraction(start, end, clipStart, clipEnd) {
  return Math.max(0, Math.min(end, clipEnd) - Math.max(start, clipStart)) / Math.max(1, end - start);
}

function galleryLimit(gallery) {
  return Math.max(0, gallery.scrollWidth - gallery.clientWidth);
}

function focusLineX(gallery, rect) {
  const max = galleryLimit(gallery);
  const offset = gallery.scrollLeft;
  const edgeDistance = Math.min(FOCUS_EDGE_DISTANCE, max / 2);
  if (!max || offset <= edgeDistance) return rect.left;
  if (offset >= max - edgeDistance) {
    const padding = parseFloat(getComputedStyle(gallery).paddingRight) || 0;
    return Math.max(rect.left, rect.right - padding - 1);
  }
  return rect.left + rect.width * FOCUS_LINE_FRACTION;
}

function horizontalFocus(group) {
  const { gallery, tiles } = group;
  const row = gallery.getBoundingClientRect();
  const line = focusLineX(gallery, row);
  let previousTile;
  for (const tile of tiles) {
    const rect = tile.element.getBoundingClientRect();
    if (rect.right <= row.left) continue;
    if (line < rect.left) {
      return { line, row, tile: previousTile ?? null, nearest: previousTile ?? tile };
    }
    if (line < rect.right) return { line, row, tile, nearest: tile };
    previousTile = tile;
  }
  return { line, row, tile: null, nearest: previousTile };
}

function verticalFocusY(viewport) {
  const extent = feed.scrollHeight - feed.clientHeight;
  return extent > 0 && feed.scrollTop >= extent - 1
    ? viewport.bottom
    : (viewport.top + viewport.bottom) / 2;
}

function focusedGroup(viewport, minimumVisibility) {
  const center = verticalFocusY(viewport);
  let nearest;
  let bestDistance = Infinity;
  for (const group of groups) {
    const rect = group.gallery.getBoundingClientRect();
    const visible = visibleFraction(rect.top, rect.bottom, viewport.top, viewport.bottom);
    const distance = Math.abs((rect.top + rect.bottom) / 2 - center);
    if (visible >= minimumVisibility && distance < bestDistance) {
      nearest = group;
      bestDistance = distance;
    }
  }
  return nearest;
}

function stop() {
  if (!playing) return;
  const tile = playing;
  playing = null;
  cancelFrameWait?.();
  cancelFrameWait = null;
  tile.video.pause();
  tile.element.dataset.playback = 'paused';
}

function play(tile) {
  if (playing === tile) return;
  stop();
  if (!tile || document.hidden) return;

  playing = tile;
  const generation = ++playGeneration;
  tile.element.dataset.playback = 'loading';
  tile.errorHint.hidden = true;
  tile.video.muted = true;
  if (!tile.video.hasAttribute('src')) tile.video.src = tile.source;

  tile.video.play().then(() => {
    if (playing !== tile || generation !== playGeneration) return;
    let frameId;
    const cancel = () => {
      clearTimeout(fallback);
      if (frameId !== undefined) tile.video.cancelVideoFrameCallback?.(frameId);
      tile.video.removeEventListener('canplay', reveal);
    };
    const reveal = () => {
      if (playing !== tile || generation !== playGeneration || tile.video.paused) return;
      if (tile.video.readyState < 2) {
        tile.video.addEventListener('canplay', reveal, { once: true });
        return;
      }
      cancel();
      cancelFrameWait = null;
      tile.element.dataset.playback = 'playing';
    };
    const fallback = setTimeout(reveal, 140);
    cancelFrameWait = cancel;
    if (typeof tile.video.requestVideoFrameCallback === 'function') {
      frameId = tile.video.requestVideoFrameCallback(reveal);
    } else {
      requestAnimationFrame(() => requestAnimationFrame(reveal));
    }
  }).catch(error => {
    if (playing !== tile || generation !== playGeneration) return;
    playing = null;
    tile.element.dataset.playback = 'error';
    tile.errorHint.hidden = error.name === 'NotAllowedError' || error.name === 'AbortError';
  });
}

function openPlayer(tile) {
  if (player.open) return;
  groups.forEach(group => group.stopInertia());
  stop();
  playerOrigin = tile.element;
  playerTitle.textContent = tile.asset.title;
  playerVideo.poster = tile.poster;
  playerVideo.loop = tile.asset.type === 'GIF';
  playerVideo.src = tile.source;
  playerVideo.currentTime = tile.video.currentTime;
  player.showModal();
  playerVideo.play().catch(() => {});
}

function renderFocus() {
  frame = 0;
  const viewport = feed.getBoundingClientRect();
  const group = focusedGroup(viewport, START_VISIBILITY);
  const focus = group && horizontalFocus(group);
  play(autoplay.checked && !playerOrigin ? focus?.tile ?? null : null);

  controlGroup = group ?? focusedGroup(viewport, 0.01) ?? controlGroup;
  const controlFocus = controlGroup === group ? focus : horizontalFocus(controlGroup);
  controlTile = controlFocus.nearest ?? controlGroup.tiles[0];
  const index = controlTile.index;
  position.textContent = `Вложение ${index + 1} из ${controlGroup.count} · ${controlTile.asset.type}`;
  previous.disabled = index === 0;
  next.disabled = last.disabled = index === controlGroup.count - 1;
  for (const button of caseButtons) {
    if (Number(button.dataset.jump) === controlGroup.count) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }

  screen.classList.toggle('show-guides', guides.checked);
  horizontalGuide.hidden = !guides.checked || !group;
  if (guides.checked) {
    const bounds = screen.getBoundingClientRect();
    screen.style.setProperty('--focus-y', `${verticalFocusY(viewport) - bounds.top}px`);
    if (focus) {
      const { line, row } = focus;
      horizontalGuide.style.left = `${line - bounds.left}px`;
      horizontalGuide.style.top = `${Math.max(row.top, viewport.top) - bounds.top}px`;
      horizontalGuide.style.height = `${Math.min(row.bottom, viewport.bottom) - Math.max(row.top, viewport.top)}px`;
    }
  }
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(renderFocus);
}

function scrollToTile(tile) {
  if (!tile) return;
  const { gallery, tiles } = tile.group;
  tile.group.stopInertia();
  const row = gallery.getBoundingClientRect();
  const rect = tile.element.getBoundingClientRect();
  const max = galleryLimit(gallery);
  const tileCenter = gallery.scrollLeft + (rect.left + rect.right) / 2 - row.left;
  let left = tileCenter - row.width * FOCUS_LINE_FRACTION;
  if (tile.index === 0) left = 0;
  else if (tile.index === tiles.length - 1) left = max;
  gallery.scrollTo({ left, behavior: motionBehavior() });
  schedule();
}

function connectGallery(group) {
  const { gallery } = group;
  let drag = null;
  let inertiaFrame = 0;
  let suppressClickUntil = 0;

  function stopInertia() {
    if (inertiaFrame) cancelAnimationFrame(inertiaFrame);
    inertiaFrame = 0;
  }

  function startInertia(velocity) {
    if (reduceMotion.matches || Math.abs(velocity) < MIN_DRAG_SPEED) return;
    let speed = velocity;
    let offset = gallery.scrollLeft;
    let previousTime = performance.now();

    function coast(time) {
      const elapsed = Math.min(32, time - previousTime);
      previousTime = time;
      const decay = Math.exp(-elapsed / DRAG_DECAY_MS);
      const max = galleryLimit(gallery);
      offset = Math.max(0, Math.min(max, offset + speed * DRAG_DECAY_MS * (1 - decay)));
      gallery.scrollLeft = offset;
      speed *= decay;
      inertiaFrame = offset > 0 && offset < max && Math.abs(speed) >= MIN_DRAG_SPEED
        ? requestAnimationFrame(coast)
        : 0;
    }

    inertiaFrame = requestAnimationFrame(coast);
  }

  group.stopInertia = stopInertia;
  gallery.addEventListener('scroll', schedule, { passive: true });
  gallery.addEventListener('wheel', stopInertia, { passive: true });
  gallery.addEventListener('pointerdown', event => {
    stopInertia();
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startOffset: gallery.scrollLeft,
      lastX: event.clientX,
      lastTime: event.timeStamp,
      velocity: 0,
    };
  });
  gallery.addEventListener('pointermove', event => {
    if (!drag || drag.id !== event.pointerId || !event.buttons) return;
    const distance = event.clientX - drag.startX;
    if (!gallery.hasPointerCapture(drag.id) && Math.abs(distance) < 6) return;
    if (!gallery.hasPointerCapture(drag.id)) {
      gallery.setPointerCapture(drag.id);
      gallery.classList.add('is-dragging');
    }
    gallery.scrollLeft = drag.startOffset - distance;
    const elapsed = Math.max(8, event.timeStamp - drag.lastTime);
    const speed = (drag.lastX - event.clientX) / elapsed;
    drag.velocity = Math.max(-MAX_DRAG_SPEED, Math.min(MAX_DRAG_SPEED, speed));
    drag.lastTime = event.timeStamp;
    drag.lastX = event.clientX;
  });
  const endDrag = event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (gallery.classList.contains('is-dragging')) {
      suppressClickUntil = performance.now() + 150;
      gallery.classList.remove('is-dragging');
      if (event.type === 'pointerup' && event.timeStamp - drag.lastTime <= RELEASE_WINDOW_MS) {
        startInertia(drag.velocity);
      }
    }
    drag = null;
  };
  gallery.addEventListener('pointerup', endDrag);
  gallery.addEventListener('pointercancel', endDrag);
  gallery.addEventListener('lostpointercapture', endDrag);

  for (const tile of group.tiles) {
    tile.element.addEventListener('click', () => {
      if (performance.now() < suppressClickUntil) return;
      openPlayer(tile);
    });
  }

  gallery.addEventListener('keydown', event => {
    const steps = { ArrowLeft: -1, ArrowRight: 1, Home: -group.count, End: group.count };
    const step = steps[event.key];
    if (!step) return;
    const index = (horizontalFocus(group).nearest ?? group.tiles[0]).index;
    event.preventDefault();
    const target = group.tiles[Math.max(0, Math.min(group.count - 1, index + step))];
    scrollToTile(target);
  });
}

for (const group of groups) connectGallery(group);
for (const button of caseButtons) {
  button.addEventListener('click', () => {
    const group = groups.find(item => item.count === Number(button.dataset.jump));
    const viewport = feed.getBoundingClientRect();
    const row = group.gallery.getBoundingClientRect();
    const top = feed.scrollTop + (row.top + row.bottom - viewport.top - viewport.bottom) / 2;
    feed.scrollTo({ top, behavior: motionBehavior() });
    schedule();
  });
}

previous.addEventListener('click', () => scrollToTile(controlGroup.tiles[controlTile.index - 1]));
next.addEventListener('click', () => scrollToTile(controlGroup.tiles[controlTile.index + 1]));
last.addEventListener('click', () => scrollToTile(controlGroup.tiles.at(-1)));
playerClose.addEventListener('click', () => player.close());
player.addEventListener('close', () => {
  playerVideo.pause();
  playerVideo.removeAttribute('src');
  playerVideo.load();
  playerOrigin?.focus({ preventScroll: true });
  playerOrigin = null;
  schedule();
});
autoplay.checked = !reduceMotion.matches;
autoplay.addEventListener('change', () => {
  if (!autoplay.checked) stop();
  schedule();
});
reduceMotion.addEventListener('change', event => {
  autoplay.checked = !event.matches;
  if (event.matches) groups.forEach(group => group.stopInertia());
  if (!autoplay.checked) stop();
  schedule();
});
guides.addEventListener('change', schedule);
feed.addEventListener('scroll', schedule, { passive: true });
window.addEventListener('resize', schedule);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    groups.forEach(group => group.stopInertia());
    stop();
    if (player.open) playerVideo.pause();
  } else {
    schedule();
  }
});
schedule();
