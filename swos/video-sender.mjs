// The consumer owns at most one frame. Keep only the newest pending
// field, so a slow display cannot accumulate a queue of stale frames.
export function videoSender(port) {
  let busy = false;
  let spare;
  let pending;

  function send(frame) {
    busy = true;
    port.postMessage(frame, [frame.buffer]);
  }

  port.onmessage = ({ data }) => {
    spare = data.buffer;
    if (pending) {
      const latest = pending;
      pending = undefined;
      send(latest);
    } else {
      busy = false;
    }
  };
  return {
    offer(heap, start, palette, frame, motionStart = 0) {
      const bytes = frame.width * frame.height * (palette ? 1 : 4);
      const pixelsAndPalette = bytes + (palette ? 64 : 0);
      const motionBytes = frame.motion?.bytes ?? 0;
      const size = pixelsAndPalette + motionBytes;
      let buffer = pending?.buffer;
      if (!buffer || buffer.byteLength < size) {
        if (spare?.byteLength >= size) {
          buffer = spare;
          spare = undefined;
        } else {
          buffer = new ArrayBuffer(size);
        }
      }
      const out = new Uint8Array(buffer);
      out.set(heap.subarray(start, start + bytes));
      if (palette) out.set(heap.subarray(palette, palette + 64), bytes);
      if (motionBytes) out.set(heap.subarray(motionStart, motionStart + motionBytes), pixelsAndPalette);
      const packet = { ...frame, buffer, bytes, indexed: !!palette };
      if (busy) {
        pending = packet;
        return false;
      }
      send(packet);
      return true;
    },
    close() { port.close(); },
  };
}

// Keep the stream's normal detail unless the host repeatedly misses its
// field budget. Lower only the outgoing resolution, not the game cadence
// or the local backing size. Require a quiet stretch before restoring it.
export function captureScaleForHost() {
  let previousStart;
  let fields = 0;
  let late = 0;
  let quietWindows = 0;
  let reduced = false;
  return (started, elapsed, interval, scale) => {
    if (elapsed > interval || started - previousStart > interval * 1.5) ++late;
    previousStart = started;
    if (++fields === 20) {
      if (late >= 4) {
        reduced = true;
        quietWindows = 0;
      } else if (reduced) {
        if (late > 1) quietWindows = 0;
        else if (++quietWindows === 10) reduced = false;
      }
      fields = late = 0;
    }
    return reduced ? scale / 2 : scale;
  };
}
