import createSession from './swos-session.mjs?v=21';
import { createRnc1Unpacker } from './runtime/web/rnc1/unpack.mjs';
import { loadSwosImage, checkSwosDisk } from './load-image.mjs';
import { captureScaleForHost, videoSender } from './video-sender.mjs?v=3';
import { blankSaveDisk, openSaveDisk, saveDiskBytes } from './save-disk.mjs?v=1';

let session;
let display;
let displayPort;
let terrainGeneration;
let smoothMotion = false;
let collectingMotion = false;
let holdMotionUntil = 0;
let stream;
let captureScale;
let audio;
let interval;
let deadline;
let active = false;
let booting = true;
let nextBootPublish = 0;
let correction = 0;
let lastReport = 0;
let runtimeError;
let saveDisk;
let saveStorageError;
let crashContext;
let lastField = 0;
let fullPlayfield = true;
let showingPitch = false;
let pendingInput;
let showingEditor = false;
let releasingEditorReturn = false;
let timer;
let joystickMask = 0;
const joystickEdges = [];
let guestMask = 0;
const guestEdges = [];
const recentInputs = [];
const tick = new MessageChannel();
tick.port1.onmessage = runField;

function finish(error) {
  active = false;
  clearTimeout(timer);
  audio?.postMessage(true);
  postMessage({
    type: 'error', error: error?.message ?? String(error),
    report: {
      field: lastField, phase: !session ? 'loading' : booting ? 'boot' : 'running',
      fullPlayfield, showingPitch, crashContext, recentInputs,
    },
  });
}

function recordInput(...input) {
  if (recentInputs.length === 32) recentInputs.shift();
  recentInputs.push([lastField + 1, ...input]);
}

async function runField() {
  if (!active) return;
  const started = performance.now();
  try {
    const collect = smoothMotion && fullPlayfield && !booting && lastField >= holdMotionUntil;
    if (collect !== collectingMotion) {
      collectingMotion = collect;
      session._swos_smooth_motion(collect);
    }
    if (joystickEdges.length) {
      const { mask, time } = joystickEdges.shift();
      session._swos_joystick(mask);
      joystickMask = mask;
      pendingInput = { time, mask };
      recordInput('P1', mask);
    }
    let guestInput;
    if (guestEdges.length) {
      const { mask, time } = guestEdges.shift();
      session._swos_second_joystick(mask);
      guestMask = mask;
      guestInput = { mask, ageMs: performance.timeOrigin + started - time };
      recordInput('P2', mask);
    }
    let step = session._swos_step();
    while (step === 2) {
      let saved = false;
      try {
        if (!saveDisk) throw saveStorageError;
        const start = session._swos_save_disk_data();
        await saveDisk.commit(session.HEAPU8.slice(start, start + saveDiskBytes));
        saved = true;
        postMessage({ type: 'save-status', message: '' });
      } catch (error) {
        postMessage({ type: 'save-status', message: `Not saved. ${error.message}` });
      }
      session._swos_save_disk_result(saved);
      step = session._swos_step();
    }
    if (!step) {
      crashContext = session.UTF8ToString(session._swos_crash_context());
      throw new Error(runtimeError ?? 'The game stopped before producing a frame.');
    }
    if (releasingEditorReturn) {
      session._swos_key(0x44, false);
      releasingEditorReturn = false;
    }
    const rendered = performance.now();
    const field = session._swos_field();
    lastField = field;
    const menuField = session._swos_menu_field();
    if (booting) {
      if (menuField) {
        // Start the real-time clock at the first interactive menu field.
        booting = false;
        deadline = rendered;
        audio?.postMessage(false);
        postMessage({ type: 'ready', interval });
      } else if (rendered < nextBootPublish) {
        tick.port2.postMessage(null);
        return;
      } else {
        nextBootPublish = rendered + interval;
      }
    }
    // The original boot still generates PCM, but do not play it sped up.
    const pcmBytes = booting ? 0 : session._swos_sample_bytes();
    if (pcmBytes && audio) {
      const start = session._swos_samples();
      const samples = session.HEAPU8.slice(start, start + pcmBytes).buffer;
      audio.postMessage(samples, [samples]);
    }
    const width = session._swos_width();
    const height = session._swos_height();
    const wholePitch = !!session._swos_showing_pitch();
    showingPitch = wholePitch;
    // Smoothing is expendable if the extra presentation work competes
    // with the producer. Give audio and fields time to catch up before
    // allowing another run of interpolated drawings.
    if (smoothMotion && wholePitch &&
        (rendered - started > interval / 2 || started - deadline > interval * 0.8)) {
      holdMotionUntil = field + 8;
    }
    const rowsPerLine = session._swos_rows_per_scanline();
    const aspect = width && height ? width * rowsPerLine / (height * (wholePitch ? 1 : 2)) : 0;
    if (aspect) {
      const start = session._swos_pixels();
      const palette = session._swos_palette();
      const frame = { field, width, height, aspect };
      const motionBytes = collectingMotion && wholePitch && field > holdMotionUntil
        ? session._swos_motion_bytes() : 0;
      if (motionBytes) {
        const generation = session._swos_motion_generation();
        if (generation !== terrainGeneration) {
          const terrainStart = session._swos_motion_terrain();
          const terrain = session.HEAPU8.slice(terrainStart, terrainStart + width * height);
          displayPort.postMessage({ terrain, generation }, [terrain.buffer]);
          terrainGeneration = generation;
        }
        const motionStart = session._swos_motion_data();
        const motion = {
          bytes: motionBytes, generation, serial: session._swos_motion_serial(),
          phase: session._swos_match_phase(), interval,
        };
        display.offer(session.HEAPU8, start, palette, { ...frame, motion }, motionStart);
      } else {
        display.offer(session.HEAPU8, start, palette, frame);
      }
      if (stream) {
        // Original-view frames have half-width pixels at 1× capture. At
        // 2× the encoder can see all the source columns. Keep the much larger
        // full-pitch stream at 1× by default. Scale down only under load.
        const scale = captureScale(started, performance.now() - started, interval, wholePitch ? 1 : 2);
        stream.offer(session.HEAPU8, start, palette, { ...frame, captureScale: scale });
      }
    }
    const editingFilename = !!session._swos_editing_filename();
    let editor;
    if (editingFilename && !showingEditor) {
      const limit = session._swos_text_limit();
      if (limit) editor = { limit, text: session.UTF8ToString(session._swos_text_buffer()) };
    }
    showingEditor = editingFilename;
    const now = performance.now();
    postMessage({
      type: 'frame', field,
      startupField: session._swos_startup_field(), menuField,
      aspect,
      wholePitch, editingFilename, editor,
      started, elapsed: now - started, simulationMs: rendered - started,
      deadline, audioFrames: pcmBytes / 4,
      input: pendingInput && { ...pendingInput, ageMs: performance.timeOrigin + started - pendingInput.time },
      guestInput,
    });
    pendingInput = undefined;
    // Between sampled boot frames, advance the original hardware fields
    // as fast as they can complete. Only boot bypasses real-time pacing.
    if (booting) {
      tick.port2.postMessage(null);
      return;
    }
    deadline += interval + (now - lastReport < 500 ? correction : 0);
    // Bound catch-up after suspension or a long host delay.
    if (now > deadline + interval) deadline = now;
    const delay = deadline - now;
    if (delay > 1) timer = setTimeout(runField, delay);
    else tick.port2.postMessage(null);
  } catch (error) {
    finish(error);
  }
}

self.onmessage = async ({ data }) => {
  if (data.type === 'start') {
    try {
      const response = await fetch('./media_inventory.json');
      if (!response.ok) throw new Error('Cannot read the media profile.');
      const inventory = await response.json();
      const storage = openSaveDisk(inventory.media_variant).catch(error => {
        saveStorageError = new Error(`Browser save storage is unavailable (${error.message}).`);
        return null;
      });
      const unpack = await createRnc1Unpacker();
      const disks = await Promise.all(data.disks.map(async file => new Uint8Array(await file.arrayBuffer())));
      await checkSwosDisk(disks[0], inventory, 1);
      await checkSwosDisk(disks[1], inventory, 2);
      const { image } = await loadSwosImage(disks[0], unpack, inventory);
      session = await createSession({
        locateFile: name => new URL(name + '?v=21', import.meta.url).href,
        printErr: text => { runtimeError = text; },
      });
      session.FS.writeFile('/game.bin', image);
      session.FS.writeFile('/disk1.adf', disks[0]);
      session.FS.writeFile('/disk2.adf', disks[1]);
      if (!session._swos_start(data.sampleRate))
        throw new Error('Cannot start the statically translated session.');
      saveDisk = await storage;
      session.HEAPU8.set(saveDisk?.image ?? blankSaveDisk(), session._swos_save_disk_data());
      fullPlayfield = data.wholePitch ?? true;
      session._swos_whole_pitch(fullPlayfield);
      smoothMotion = !!data.smoothMotion;
      displayPort = data.video;
      display = videoSender(displayPort);
      audio = data.audio;
      if (audio) {
        audio.postMessage(true);
        audio.onmessage = ({ data: adjustment }) => {
          correction = adjustment / 1000;
          lastReport = performance.now();
        };
      }
      active = true;
      interval = session._swos_field_interval_ms();
      postMessage({ type: 'starting' });
      if (saveStorageError) postMessage({ type: 'save-status', message: saveStorageError.message });
      runField();
    } catch (error) {
      finish(error);
    }
    return;
  }
  if (!active) return;
  if (data.type === 'stream') {
    stream?.close();
    stream = data.video ? videoSender(data.video) : undefined;
    captureScale = stream && captureScaleForHost();
  } else if (data.type === 'joystick') {
    // Keep a quick tap visible for one guest field even if both edges arrive
    // between two calls to the CPU.
    if (data.mask !== (joystickEdges.at(-1)?.mask ?? joystickMask))
      joystickEdges.push(data);
  } else if (data.type === 'release') {
    joystickEdges.length = 0;
    if (joystickMask) joystickEdges.push({ mask: 0, time: data.time });
  } else if (data.type === 'guest-joystick') {
    if (data.mask !== (guestEdges.at(-1)?.mask ?? guestMask)) {
      // Bound the queue if network delivery bursts after a host suspension.
      if (guestEdges.length === 8) guestEdges.pop();
      guestEdges.push(data);
    }
  } else if (data.type === 'guest-release') {
    guestEdges.length = 0;
    if (guestMask) guestEdges.push({ mask: 0, time: data.time });
  } else if (data.type === 'key') {
    session._swos_key(data.code, data.down);
    pendingInput = { time: data.time, code: data.code, down: data.down };
    recordInput('Amiga key', data.code, data.down);
  } else if (data.type === 'editor-text') {
    const text = data.text;
    const limit = session._swos_text_limit();
    if (!limit || typeof text !== 'string' || text.length > limit ||
        !/^[A-Z0-9 .\/-]*$/.test(text)) return;
    const bytes = new TextEncoder().encode(text);
    session.HEAPU8.set(bytes, session._swos_text_buffer());
    if (session._swos_queue_text(bytes.length)) {
      session._swos_key(0x44, true);
      releasingEditorReturn = true;
      recordInput('Amiga key', 0x44, true);
    }
  } else if (data.type === 'view') {
    fullPlayfield = data.wholePitch;
    session._swos_whole_pitch(fullPlayfield);
    recordInput('View', fullPlayfield);
  } else if (data.type === 'smooth-motion') {
    smoothMotion = !!data.enabled;
    holdMotionUntil = 0;
  }
};
