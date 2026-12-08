import { Netplay, newRoom, validRoom } from './netplay.mjs';

const launcher = document.querySelector('#launcher');
const form = launcher.querySelector('form');
const launchStatus = document.querySelector('#launch-status');
const crashPanel = document.querySelector('#crash-panel');
const crashDetails = document.querySelector('#crash-details');
const crashReport = document.querySelector('#crash-report');
const copyCrashStatus = document.querySelector('#copy-crash-status');
const startWholePitch = document.querySelector('#start-whole-pitch');
const startSmoothMotion = document.querySelector('#start-smooth-motion');
const game = document.querySelector('#game');
const stage = game.querySelector('.display');
const toolbar = document.querySelector('.toolbar');
const toolbarToggle = document.querySelector('#toolbar-toggle');
const toolbarStrip = document.querySelector('#toolbar-strip');
const controls = document.querySelector('.controls');
const directionPad = controls.querySelector('.directions');
const directionButtons = [...directionPad.querySelectorAll('button')];
const touchFirst = matchMedia('(hover: none) and (pointer: coarse)');
const portraitPad = matchMedia('(orientation: portrait) and (hover: none) and (pointer: coarse)');
const touchEditor = document.querySelector('#touch-editor');
const gameText = touchEditor.querySelector('input');
const status = document.querySelector('#status');
const wholePitch = document.querySelector('#whole-pitch');
const smoothMotion = document.querySelector('#smooth-motion');
const volume = document.querySelector('#game-volume');
const fullscreen = document.querySelector('#fullscreen');
const video = document.querySelector('#remote-video');
const remoteAudio = document.querySelector('#remote-audio');
const options = document.querySelector('#options');
const multiplayer = document.querySelector('#multiplayer');
const multiplayerTip = document.querySelector('#multiplayer-tip');
const networkPanel = document.querySelector('#network-panel');
const toolbarPanels = [[options, document.querySelector('#options-panel')], [multiplayer, networkPanel]];
const networkStatus = document.querySelector('#network-status');
const inviteRow = document.querySelector('#invite-row');
const inviteLink = document.querySelector('#invite-link');
const copyInvite = document.querySelector('#copy-invite');
const hostMatch = document.querySelector('#host-match');
const leaveMatch = document.querySelector('#leave-match');
const joinMatch = document.querySelector('#join-match');
const parameters = new URLSearchParams(location.search);
const guestRoom = parameters.get('room');
const guestMode = parameters.get('join') === '1';
const signalBase = document.querySelector('meta[name="swos-signaling"]').content;
const wasmHash = document.querySelector('meta[name="swos-wasm-sha256"]')?.content;
const launcherRevision = new URL(import.meta.url).searchParams.get('v');
const volumeKey = 'swos-volume';
const smoothMotionKey = 'swos-smooth-motion';
let canvas = document.querySelector('canvas');
let worker;
let renderer;
let context;
let audioNode;
let localGain;
let network;
let active = false;
let pictureAspect = 0;
let editingFilename = false;
let editor;
let saveStatus = '';
let tipTimer;
let tipAnchor;

fullscreen.hidden = !document.fullscreenEnabled || typeof game.requestFullscreen !== 'function';

function updateTouchEditor() {
  const panelOpen = toolbarPanels.some(([, panel]) => !panel.hidden);
  touchEditor.hidden = !active || !touchFirst.matches || !editingFilename || !editor || panelOpen;
}
touchFirst.addEventListener('change', updateTouchEditor);
gameText.oninput = () => gameText.setCustomValidity('');
touchEditor.onsubmit = event => {
  event.preventDefault();
  if (touchEditor.hidden) return;
  const text = gameText.value.toUpperCase();
  if (text.length > editor.limit || !/^[A-Z0-9 .\/-]*$/.test(text)) {
    gameText.setCustomValidity('Use letters, digits, spaces, periods, slashes or hyphens.');
    gameText.reportValidity();
    return;
  }
  input('editor-text', { text });
  focusGame();
};

function positionMultiplayerTip() {
  if (multiplayerTip.hidden) return;
  const collapsed = toolbar.hasAttribute('data-compact') && !toolbar.hasAttribute('data-expanded');
  const anchor = collapsed ? toolbarToggle : multiplayer;
  if (anchor !== tipAnchor) {
    tipAnchor?.removeAttribute('aria-describedby');
    tipAnchor = anchor;
    anchor.setAttribute('aria-describedby', multiplayerTip.id);
    multiplayerTip.textContent = collapsed
      ? 'Open the toolbar, then choose Multiplayer to invite a friend.'
      : 'Choose Multiplayer to invite a friend.';
  }
  const dock = toolbar.getBoundingClientRect();
  const button = anchor.getBoundingClientRect();
  multiplayerTip.style.setProperty('--tip-top', `${button.bottom - dock.top + 9}px`);
  multiplayerTip.style.setProperty('--tip-arrow-end', `${dock.right - button.left - button.width / 2}px`);
}

function hideMultiplayerTip() {
  if (multiplayerTip.hidden) return;
  clearTimeout(tipTimer);
  multiplayerTip.hidden = true;
  tipAnchor?.removeAttribute('aria-describedby');
  tipAnchor = undefined;
}

function expandToolbar(open) {
  toolbar.toggleAttribute('data-expanded', open);
  toolbarToggle.setAttribute('aria-expanded', String(open));
  positionMultiplayerTip();
}

function updateToolbarLayout() {
  if (toolbar.hidden || !pictureAspect) return;
  const displayBounds = stage.getBoundingClientRect();
  const stripBounds = toolbarStrip.getBoundingClientRect();
  const dockBounds = toolbar.getBoundingClientRect();
  if (!displayBounds.width || !displayBounds.height || !stripBounds.width) return;
  // Find the actual picture within object-fit: contain. This only changes
  // the overlay, never the dimensions the renderer uses to fit the game.
  const width = Math.min(displayBounds.width, displayBounds.height * pictureAspect);
  const height = Math.min(displayBounds.height, displayBounds.width / pictureAspect);
  const pictureRight = displayBounds.left + (displayBounds.width + width) / 2;
  const pictureTop = displayBounds.top + (displayBounds.height - height) / 2;
  const compact = dockBounds.right - stripBounds.width < pictureRight + 1 &&
                  dockBounds.top + stripBounds.height > pictureTop - 1;
  if (compact === toolbar.hasAttribute('data-compact')) {
    positionMultiplayerTip();
    return;
  }
  toolbar.toggleAttribute('data-compact', compact);
  const openPanel = toolbarPanels.some(([, panel]) => !panel.hidden);
  expandToolbar(openPanel || (compact && toolbar.contains(document.activeElement)));
  if (!compact && document.activeElement === toolbarToggle) options.focus({ preventScroll: true });
}

function setPictureAspect(aspect) {
  if (!(aspect > 0) || aspect === pictureAspect) return;
  pictureAspect = aspect;
  updateToolbarLayout();
}

new ResizeObserver(updateToolbarLayout).observe(toolbarStrip);
video.addEventListener('resize', () => setPictureAspect(video.videoWidth / video.videoHeight));

function showToolbarPanel(openButton = null) {
  if (openButton) hideMultiplayerTip();
  for (const [button, panel] of toolbarPanels) {
    const open = button === openButton;
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }
  expandToolbar(openButton !== null);
  updateTouchEditor();
}

toolbarToggle.onclick = () => {
  if (toolbar.hasAttribute('data-expanded')) showToolbarPanel();
  else expandToolbar(true);
};

function focusGame() {
  (guestMode ? video : canvas).focus({ preventScroll: true });
}

for (const [button, panel] of toolbarPanels) {
  button.onclick = () => {
    if (panel.hidden) {
      showToolbarPanel(button);
      panel.focus({ preventScroll: true });
    } else {
      showToolbarPanel();
      focusGame();
    }
  };
}

game.addEventListener('keydown', event => {
  if (event.code !== 'Escape') return;
  hideMultiplayerTip();
  if (!toolbar.hasAttribute('data-expanded')) return;
  event.preventDefault();
  event.stopPropagation();
  showToolbarPanel();
  focusGame();
});

game.addEventListener('pointerdown', event => {
  if (toolbar.contains(event.target)) return;
  hideMultiplayerTip();
  if (toolbar.hasAttribute('data-expanded')) showToolbarPanel();
});

const resize = new ResizeObserver(([{ devicePixelContentBoxSize, contentRect }]) => {
  const device = devicePixelContentBoxSize?.[0];
  const width = device?.inlineSize ?? Math.round(contentRect.width * devicePixelRatio);
  const height = device?.blockSize ?? Math.round(contentRect.height * devicePixelRatio);
  if (width && height) renderer?.postMessage({ type: 'resize', width, height });
  updateToolbarLayout();
});

function startRendering(target, native, onError, onGraphics = () => {}) {
  const render = new Worker('./render-worker.mjs?v=8', { type: 'module' });
  const video = new MessageChannel();
  try {
    const surface = target.transferControlToOffscreen();
    render.onerror = event => onError(event.message);
    render.onmessage = ({ data }) => {
      if (data.type === 'error') onError(data.error);
      else onGraphics(data.type);
    };
    render.postMessage({ type: 'start', canvas: surface, video: video.port1, native },
                       [surface, video.port1]);
    return { render, video: video.port2 };
  } catch (error) {
    render.terminate();
    video.port2.close();
    throw error;
  }
}

function clearCrashReport() {
  crashPanel.hidden = true;
  crashDetails.open = false;
  crashReport.value = copyCrashStatus.textContent = '';
}

function showCrashReport(error, role, report = {}) {
  const lines = [
    'SWOS browser crash report (v1)',
    `Error: ${error}`,
  ];
  if (report.crashContext) lines.push('', report.crashContext, '');
  lines.push(
    `Launcher build: ${launcherRevision ?? 'unversioned'}`,
    `Staged Wasm SHA-256: ${wasmHash || 'unavailable'}`,
    `Browser: ${navigator.userAgent}`,
    `Viewport: ${innerWidth} x ${innerHeight} at ${devicePixelRatio}x`,
    `Session: ${role}`,
  );
  if (report.field !== undefined) {
    lines.push(`Last completed field: ${report.field} (${report.phase})`,
               `Full playfield requested: ${report.fullPlayfield ? 'yes' : 'no'}`,
               `Display: ${report.showingPitch ? 'full pitch' : 'original view or menu'}`);
  }
  if (report.recentInputs?.length) {
    lines.push('', 'Recent applied controls (field, oldest first):');
    const controlsByBit = ['Up', 'Down', 'Left', 'Right', 'Fire'];
    for (const [field, name, value, down] of report.recentInputs) {
      const detail = name === 'View' ? (value ? 'Full playfield' : 'Original view')
        : name === 'Amiga key' ? `0x${value.toString(16)} ${down ? 'down' : 'up'}`
          : controlsByBit.filter((_, bit) => value & (1 << bit)).join('+') || 'release';
      lines.push(`  ${field}  ${name}: ${detail}`);
    }
  }
  clearCrashReport();
  crashReport.value = lines.join('\n');
  crashDetails.open = true;
  crashPanel.hidden = false;
}

document.querySelector('#copy-crash').onclick = async () => {
  try {
    await navigator.clipboard.writeText(crashReport.value);
    copyCrashStatus.textContent = 'Copied';
  } catch {
    crashDetails.open = true;
    crashReport.focus();
    crashReport.select();
    copyCrashStatus.textContent = 'Report selected. Copy it to share.';
  }
};

function failed(error, report) {
  hideMultiplayerTip();
  showCrashReport(error, network ? 'multiplayer host' : 'solo', report);
  if (network) stopHosting();
  active = false;
  editor = undefined;
  editingFilename = false;
  resize.disconnect();
  worker?.terminate();
  worker = undefined;
  renderer?.terminate();
  renderer = undefined;
  context?.close().catch(() => {});
  context = undefined;
  audioNode = undefined;
  localGain = undefined;
  clearControlState();
  const replacement = canvas.cloneNode();
  canvas.replaceWith(replacement);
  canvas = replacement;
  status.textContent = '';
  game.hidden = true;
  toolbar.hidden = controls.hidden = true;
  showToolbarPanel();
  launcher.hidden = false;
  launchStatus.textContent = error;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (worker) return;
  const disks = ['#disk1', '#disk2'].map(id => document.querySelector(id).files[0]);
  if (disks.some(file => !file)) return;
  wholePitch.checked = startWholePitch.checked;
  smoothMotion.checked = startSmoothMotion.checked;
  smoothMotion.disabled = !wholePitch.checked;
  clearCrashReport();
  launchStatus.textContent = '';
  launcher.hidden = true;
  game.hidden = false;
  status.textContent = 'Loading disks…';
  try {
    worker = new Worker('./session-worker.mjs?v=26', { type: 'module' });
    const screen = startRendering(canvas, false, failed, type => {
      if (type === 'graphics-lost') status.textContent = 'Restoring graphics…';
      else if (type === 'graphics-restored') status.textContent = '';
    });
    renderer = screen.render;
    if ('devicePixelContentBoxSize' in ResizeObserverEntry.prototype)
      resize.observe(stage, { box: 'device-pixel-content-box' });
    else
      resize.observe(stage);
    worker.addEventListener('error', event => failed(event.message));
    worker.addEventListener('message', ({ data }) => {
      if (data.type === 'error') {
        failed(data.error, data.report);
      } else if (data.type === 'save-status') {
        saveStatus = data.message;
        if (active) status.textContent = saveStatus;
      } else if (data.type === 'starting') {
        status.textContent = 'Starting SWOS…';
      } else if (data.type === 'ready') {
        active = true;
        status.textContent = saveStatus;
        toolbar.hidden = controls.hidden = false;
        updateToolbarLayout();
        focusGame();
        multiplayerTip.hidden = false;
        positionMultiplayerTip();
        tipTimer = setTimeout(hideMultiplayerTip, 10000);
      } else if (data.type === 'frame') {
        if (editingFilename !== data.editingFilename || data.editor) {
          editingFilename = data.editingFilename;
          editor = data.editor;
          if (editor) {
            gameText.maxLength = editor.limit;
            gameText.value = editor.text;
            gameText.setCustomValidity('');
          }
          updateTouchEditor();
        }
        setPictureAspect(data.aspect);
        window.dispatchEvent(new CustomEvent('swosframe', { detail: data }));
      }
    });
    context = new AudioContext();
    await context.resume();
    await context.audioWorklet.addModule('./runtime/web/pcm-worklet.js?v=2');
    const stream = new MessageChannel();
    // A high-latency output can pull several game fields of PCM at once.
    // Keep extra reserve for that output only, without adding start-up lead.
    const reserve = context.baseLatency >= .060 ? { reserveFloorMs: 15, maxReserveMs: 145 } : {};
    audioNode = new AudioWorkletNode(context, 'amiga-pcm', {
      numberOfInputs: 0, outputChannelCount: [2],
      processorOptions: { leadMs: 25, reservePaddingMs: 8, ...reserve },
    });
    audioNode.port.postMessage(stream.port1, [stream.port1]);
    openLocalGain();
    audioNode.connect(localGain);
    worker.postMessage({ type: 'start', disks, video: screen.video, audio: stream.port2,
      sampleRate: context.sampleRate, wholePitch: wholePitch.checked,
      smoothMotion: smoothMotion.checked }, [screen.video, stream.port2]);
  } catch (error) {
    if (!game.hidden) failed(error.message);
  }
});

wholePitch.onchange = () => {
  startWholePitch.checked = wholePitch.checked;
  startSmoothMotion.disabled = smoothMotion.disabled = !wholePitch.checked;
  worker?.postMessage({ type: 'view', wholePitch: wholePitch.checked });
  showToolbarPanel();
  focusGame();
};
startWholePitch.onchange = () => {
  startSmoothMotion.disabled = !startWholePitch.checked;
};
function saveSmoothMotion(enabled) {
  startSmoothMotion.checked = smoothMotion.checked = enabled;
  try { localStorage.setItem(smoothMotionKey, String(enabled)); } catch { /* Optional preference. */ }
}
startSmoothMotion.onchange = () => saveSmoothMotion(startSmoothMotion.checked);
smoothMotion.onchange = () => {
  saveSmoothMotion(smoothMotion.checked);
  worker?.postMessage({ type: 'smooth-motion', enabled: smoothMotion.checked });
  showToolbarPanel();
  focusGame();
};
try {
  const savedVolume = localStorage.getItem(volumeKey);
  if (savedVolume !== null) volume.value = savedVolume;
  startSmoothMotion.checked = localStorage.getItem(smoothMotionKey) === 'true';
} catch { /* Audio still works if browser storage is disabled. */ }

function openLocalGain() {
  localGain = context.createGain();
  localGain.gain.value = Number(volume.value) / 100;
  localGain.connect(context.destination);
}

function playGuestAudio() {
  const stream = remoteAudio.srcObject;
  if (!stream || !remoteAudio.paused) return;
  remoteAudio.play().then(() => {
    if (remoteAudio.srcObject === stream && status.textContent.startsWith('Cannot start guest audio')) {
      status.textContent = '';
    }
  }, error => {
    if (remoteAudio.srcObject === stream) {
      status.textContent = `Cannot start guest audio (${error.message}). Adjust Volume to retry.`;
    }
  });
}

volume.oninput = () => {
  if (!localGain) return;
  localGain.gain.setTargetAtTime(Number(volume.value) / 100, context.currentTime, .01);
  if (Number(volume.value)) {
    context.resume().catch(error => { status.textContent = error.message; });
    playGuestAudio();
  }
};
volume.onchange = () => {
  try { localStorage.setItem(volumeKey, volume.value); } catch { /* Optional preference. */ }
  focusGame();
};
fullscreen.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await game.requestFullscreen();
    showToolbarPanel();
    focusGame();
  } catch (error) {
    status.textContent = error.message;
  }
};

function captureGame() {
  const captureCanvas = document.createElement('canvas');
  const { render, video } = startRendering(captureCanvas, true, stopHosting);
  let stream;
  const source = audioNode;
  let destination;
  try {
    stream = captureCanvas.captureStream(50);
    destination = context.createMediaStreamDestination();
    source.connect(destination);
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    worker.postMessage({ type: 'stream', video }, [video]);
    return {
      stream,
      stop() {
        worker?.postMessage({ type: 'stream' });
        render.terminate();
        for (const track of stream.getTracks()) track.stop();
        source.disconnect(destination);
      },
    };
  } catch (error) {
    render.terminate();
    video.close();
    stream?.getTracks().forEach(track => track.stop());
    if (destination) {
      destination.stream.getTracks().forEach(track => track.stop());
      source.disconnect(destination);
    }
    throw error;
  }
}

function stopHosting(message = 'Share your pitch and let a friend play as Player 2.') {
  network?.close();
  network = undefined;
  networkStatus.textContent = message;
  inviteRow.hidden = leaveMatch.hidden = true;
  hostMatch.hidden = false;
}

hostMatch.onclick = () => {
  if (!active || network) return;
  const room = newRoom();
  const invite = new URL(location.pathname, location.origin);
  invite.search = new URLSearchParams({ join: '1', room });
  inviteLink.value = invite.href;
  copyInvite.textContent = 'Copy';
  networkStatus.textContent = 'Creating invite…';
  hostMatch.hidden = true;
  leaveMatch.hidden = false;
  network = new Netplay({
    base: signalBase, role: 'host', room, capture: captureGame,
    status: message => { networkStatus.textContent = message; },
    ready: () => {
      inviteRow.hidden = false;
      networkStatus.textContent = 'Waiting for Player 2';
    },
    receive: mask => input('guest-joystick', { mask }),
    release: () => input('guest-release', {}),
    failed: stopHosting,
  });
  network.start();
};
leaveMatch.onclick = () => {
  if (guestMode) location.replace(location.pathname);
  else stopHosting();
};
copyInvite.onclick = async () => {
  try {
    await navigator.clipboard.writeText(inviteLink.value);
    copyInvite.textContent = 'Copied';
  } catch {
    inviteLink.select();
    copyInvite.textContent = 'Select and copy';
  }
};

if (guestMode) {
  form.hidden = document.querySelector('#disk-help').hidden = true;
  document.querySelector('#guest-launcher').hidden = false;
  if (!validRoom(guestRoom)) {
    joinMatch.disabled = true;
    launchStatus.textContent = 'This SWOS invite link is invalid.';
  }
  wholePitch.closest('label').hidden = true;
  smoothMotion.closest('label').hidden = true;
  options.hidden = fullscreen.hidden;
  multiplayer.hidden = hostMatch.hidden = true;
  document.querySelector('[data-key="68"]').hidden = true;
}

function guestFailed(message) {
  showCrashReport(message, 'multiplayer guest (game runs on the host)');
  network?.close();
  network = undefined;
  active = false;
  context?.close().catch(() => {});
  context = localGain = undefined;
  video.srcObject = null;
  remoteAudio.srcObject = null;
  clearControlState();
  launcher.hidden = false;
  game.hidden = controls.hidden = true;
  showToolbarPanel();
  launchStatus.textContent = message;
}

joinMatch.onclick = async () => {
  if (!guestMode || !validRoom(guestRoom) || context) return;
  clearCrashReport();
  launchStatus.textContent = '';
  try {
    context = new AudioContext();
    openLocalGain();
    await context.resume();
    launcher.hidden = canvas.hidden = true;
    game.hidden = video.hidden = toolbar.hidden = multiplayer.hidden = false;
    showToolbarPanel(multiplayer);
    leaveMatch.hidden = false;
    leaveMatch.textContent = 'Leave match';
    networkStatus.textContent = 'Joining match…';
    network = new Netplay({
      base: signalBase, role: 'guest', room: guestRoom,
      status: message => { networkStatus.textContent = message; },
      connected: () => {
        active = true;
        controls.hidden = false;
        showToolbarPanel();
        focusGame();
      },
      track: track => {
        const stream = new MediaStream([track]);
        if (track.kind === 'video') {
          video.srcObject = stream;
          video.play().catch(error => guestFailed(error.message));
        } else {
          // Chromium can receive RTP without feeding a remote track to Web
          // Audio until a media element plays that track. The element stays
          // muted; the existing gain node is the only audible output.
          remoteAudio.srcObject = stream;
          context.createMediaStreamSource(stream).connect(localGain);
          playGuestAudio();
        }
      },
      failed: guestFailed,
    });
    network.start();
  } catch (error) {
    guestFailed(error.message);
  }
};
window.addEventListener('pagehide', () => network?.close());

const directions = { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, Space: 16 };
const rawKeys = { Enter: 0x44, Escape: 0x45 };
const filenameKeys = { Space: 0x40, Backspace: 0x41, Delete: 0x46, ArrowRight: 0x4e, ArrowLeft: 0x4f };
for (const [row, start] of [['QWERTYUIOP', 0x10], ['ASDFGHJKL', 0x20], ['ZXCVBNM', 0x31]])
  for (let i = 0; i < row.length; i++) filenameKeys[`Key${row[i]}`] = start + i;
for (let i = 1; i <= 10; i++) filenameKeys[`Digit${i % 10}`] = i;
const joystick = new Map();
const keys = new Map();
const padTouches = new Map();

function input(type, fields) {
  if (!multiplayerTip.hidden && (type === 'key' || type === 'joystick')) hideMultiplayerTip();
  if (guestMode) {
    if (type === 'joystick' || type === 'release') network?.sendInput(fields.mask ?? 0);
    return;
  }
  worker?.postMessage({ type, time: performance.timeOrigin + performance.now(), ...fields });
}

function handleControl(source, control, key, down) {
  if (!key) return setJoystick(source, down ? control : 0);
  if (keys.has(source) === down) return;
  const alreadyPressed = [...keys.values()].includes(control);
  if (down) keys.set(source, control);
  else keys.delete(source);
  const stillPressed = [...keys.values()].includes(control);
  if (alreadyPressed !== stillPressed) input('key', { code: control, down: stillPressed });
}

function setJoystick(source, mask) {
  if ((joystick.get(source) ?? 0) === mask) return;
  if (mask) joystick.set(source, mask);
  else joystick.delete(source);
  input('joystick', { mask: [...joystick.values()].reduce((combined, value) => combined | value, 0) });
}

function clearControlState() {
  joystick.clear();
  keys.clear();
  padTouches.clear();
  controls.querySelectorAll('[data-held]').forEach(button => button.removeAttribute('data-held'));
}

function keyboard(event) {
  if (!active || event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
  const code = event.code;
  const down = event.type === 'keydown';
  const type = keys.has(code) ? rawKeys : joystick.has(code) ? directions :
    code in rawKeys ? rawKeys : !guestMode && editingFilename && code in filenameKeys ? filenameKeys : directions;
  const key = type !== directions;
  const pressed = key ? keys : joystick;
  const control = pressed.get(code) ?? type[code];
  if (control === undefined || (guestMode && key)) return;
  if (event.target.closest?.('button,input,a,.game-panel') && (down || !pressed.has(code))) return;
  event.preventDefault();
  handleControl(code, control, key, down);
}
window.addEventListener('keydown', keyboard);
window.addEventListener('keyup', keyboard);
window.addEventListener('blur', () => {
  for (const code of new Set(keys.values())) input('key', { code, down: false });
  input('release', {});
  clearControlState();
});

for (const button of controls.querySelectorAll(':scope > button')) {
  const key = button.hasAttribute('data-key');
  const control = Number(key ? button.dataset.key : button.dataset.control);
  button.onpointerdown = event => {
    if (!active) return;
    event.preventDefault();
    button.setPointerCapture(event.pointerId);
    button.dataset.held = '';
    handleControl(event.pointerId, control, key, true);
  };
  function release(event) {
    handleControl(event.pointerId, control, key, false);
    button.removeAttribute('data-held');
  }
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = release;
}

function padMask(event, bounds) {
  const x = (event.clientX - bounds.left) / bounds.width - .5;
  const y = (event.clientY - bounds.top) / bounds.height - .5;
  return (x < -.14 ? 4 : x > .14 ? 8 : 0) |
         (y < -.14 ? 1 : y > .14 ? 2 : 0);
}

function showPad() {
  const mask = [...padTouches.keys()].reduce((combined, id) => combined | (joystick.get(id) ?? 0), 0);
  for (const button of directionButtons)
    button.toggleAttribute('data-held', !!(mask & Number(button.dataset.control)));
}

directionPad.onpointerdown = event => {
  if (!active) return;
  const bounds = portraitPad.matches ? directionPad.getBoundingClientRect() : null;
  const mask = bounds ? padMask(event, bounds) : Number(event.target.closest('button')?.dataset.control ?? 0);
  if (!bounds && !mask) return;
  event.preventDefault();
  directionPad.setPointerCapture(event.pointerId);
  padTouches.set(event.pointerId, bounds);
  setJoystick(event.pointerId, mask);
  showPad();
};
directionPad.onpointermove = event => {
  const bounds = padTouches.get(event.pointerId);
  if (!bounds) return;
  const mask = padMask(event, bounds);
  if (mask === (joystick.get(event.pointerId) ?? 0)) return;
  setJoystick(event.pointerId, mask);
  showPad();
};
directionPad.onpointerup = directionPad.onpointercancel = directionPad.onlostpointercapture = event => {
  if (!padTouches.delete(event.pointerId)) return;
  setJoystick(event.pointerId, 0);
  showPad();
};
