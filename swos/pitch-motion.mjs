// Reposition the real masked sprites of a completed full-pitch drawing.
// No frame blending, camera reconstruction or mutable game state.
const wordsPerSprite = 11;

function decode(bytes) {
  if (bytes.byteLength < 4) return [];
  const count = new DataView(bytes.buffer).getUint32(0, true);
  if (!count || count > 64 || (1 + count * wordsPerSprite) * 4 > bytes.byteLength) return [];
  const header = new Int32Array(bytes.buffer, 4, count * wordsPerSprite);
  const sprites = [];
  for (let i = 0; i < header.length; i += wordsPerSprite) {
    const [id, x, y, ax, ay, w, h, stride, shared, offset, hud] = header.subarray(i, i+wordsPerSprite);
    const imageBytes = 4 * h * stride;
    const maskBytes = shared ? h * stride : imageBytes;
    if (w <= 0 || h <= 0 || stride <= 0 || w > stride * 8 ||
        offset < 4 + header.byteLength || offset + imageBytes + maskBytes > bytes.byteLength) return [];
    sprites.push({ id, x, y, ax, ay, w, h, stride, shared, offset, mask: offset+imageBytes, hud });
  }
  return sprites;
}

function uniqueActors(sprites) {
  const positions = new Map();
  for (const s of sprites) {
    if (s.id) positions.set(s.id, positions.has(s.id) ? null : s);
  }
  return positions;
}

function pixel(bytes, row, stride, bit) {
  return (bytes[row] & bit ? 1 : 0) |
         (bytes[row + stride] & bit ? 2 : 0) |
         (bytes[row + stride * 2] & bit ? 4 : 0) |
         (bytes[row + stride * 3] & bit ? 8 : 0);
}

function compose(indices, width, height, bytes, sprite, dx, dy) {
  const { w, h, stride, shared, offset, mask, hud } = sprite;
  const x = sprite.x + dx, y = sprite.y + dy;
  const left = hud ? (width - 320) / 2 : 0;
  const top = hud ? (height - 272) / 2 : 0;
  const right = Math.min(hud ? left + 320 : width, x + w);
  const bottom = Math.min(hud ? top + 272 : height, y + h);
  for (let py = Math.max(top, y); py < bottom; ++py) {
    const row = (py - y) * stride;
    const maskRow = mask + (shared ? row : 4 * row);
    const dst = py * width;
    for (let px = Math.max(left, x); px < right; ++px) {
      const column = px - x, byte = column >> 3, bit = 0x80 >> (column & 7);
      const cover = shared ? (bytes[maskRow + byte] & bit ? 15 : 0)
                           : pixel(bytes, maskRow + byte, stride, bit);
      if (cover) {
        const colour = pixel(bytes, offset + 4 * row + byte, stride, bit);
        indices[dst + px] = (indices[dst + px] & (15 ^ cover)) | (colour & cover);
      }
    }
  }
}

export function pitchMotion() {
  let terrain;
  let generation;
  let indices;
  let current;
  let previousActors;
  let arrived = 0;
  let duration = 0;
  let lastPacket = 0;

  const clear = () => {
    current = previousActors = undefined;
    arrived = duration = lastPacket = 0;
  };
  return {
    clear,
    setTerrain(data, version) {
      clear();
      generation = version;
      terrain = data;
      if (indices?.length !== terrain.length) indices = new Uint8Array(terrain.length);
    },
    // True when this drawing has a previous sample to interpolate from.
    accept(frame, now) {
      if (!frame.indexed || !frame.motion || generation !== frame.motion.generation ||
          terrain?.length !== frame.width * frame.height) {
        clear();
        return false;
      }
      const { bytes, serial, phase, interval } = frame.motion;
      const data = new Uint8Array(frame.buffer, frame.bytes + 64, bytes).slice();
      const sprites = decode(data);
      if (!sprites.length) {
        clear();
        return false;
      }
      const { field, width, height, aspect } = frame;
      const repeat = current && serial === current.serial && phase === current.phase;
      if (!repeat) {
        const ticks = current ? field - current.field : 0;
        const continuous = phase === current?.phase && serial === current.serial + 1 &&
                           ticks > 0 && ticks <= 4 && now - lastPacket <= 5 * interval;
        previousActors = continuous ? current.actors : undefined;
        arrived = now;
        duration = ticks * interval;
      }
      lastPacket = now;
      current = {
        serial, phase, width, height, aspect, field: repeat ? current.field : field,
        data, sprites, actors: uniqueActors(sprites),
        palette: new Uint8Array(frame.buffer, frame.bytes, 64).slice(),
      };
      return !!previousActors;
    },
    sample(now) {
      if (!previousActors) return;
      const { width, height, aspect, data, sprites, palette } = current;
      const alpha = Math.min(1, Math.max(0, (now - arrived) / duration));
      const positions = alpha < 1 ? current.actors : null;
      indices.set(terrain);
      for (const sprite of sprites) {
        const previous = positions?.get(sprite.id) && previousActors.get(sprite.id);
        let dx = 0, dy = 0;
        if (previous) {
          const x = previous.ax - sprite.ax, y = previous.ay - sprite.ay;
          // A discontinuous actor (kickoff, teleport or reused slot) snaps.
          if (Math.abs(x) < 64 && Math.abs(y) < 64) {
            dx = Math.round(x * (1 - alpha));
            dy = Math.round(y * (1 - alpha));
          }
        }
        compose(indices, width, height, data, sprite, dx, dy);
      }
      return { width, height, aspect, pixels: indices, palette, more: alpha < 1 };
    },
  };
}
