import { fitFrame, openDisplay } from './display.mjs?v=5';
import { pitchMotion } from './pitch-motion.mjs?v=2';

let displayWidth;
let displayHeight;

function report(error) {
  postMessage({ type: 'error', error: error?.message ?? String(error) });
}

self.onmessage = ({ data }) => {
  if (data.type === 'resize') {
    displayWidth = data.width;
    displayHeight = data.height;
    return;
  }
  if (data.type !== 'start') return;
  const { canvas, video, native } = data;
  let draw;
  let submitted;
  let animation = 0;
  let dirty = false;
  const motion = pitchMotion();
  const canAnimate = !native && typeof requestAnimationFrame === 'function';
  function stopAnimation() {
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
    dirty = false;
  }
  function resetMotion() {
    stopAnimation();
    motion.clear();
  }
  function render(pixels, palette, width, height, aspect, captureScale = 1) {
    const scale = native ? captureScale : 1;
    const [outputWidth, outputHeight] = native || !displayWidth || !displayHeight
      ? [Math.max(1, Math.round(height * aspect)) * scale, height * scale]
      : fitFrame(displayWidth, displayHeight, aspect);
    draw(pixels, width, height, palette, outputWidth, outputHeight);
    // Keep at most one submitted draw, including when interpolation is on.
    return draw.waitForFrame?.();
  }
  function scheduleAnimation() {
    if (!animation && !submitted) animation = requestAnimationFrame(animate);
  }
  async function animate() {
    animation = 0;
    if (!draw) return;
    const frame = motion.sample(performance.now());
    if (!frame) return;
    dirty = false;
    try {
      submitted = render(frame.pixels, frame.palette, frame.width, frame.height, frame.aspect);
      await submitted;
    } catch (error) {
      resetMotion();
      report(error);
    } finally {
      submitted = undefined;
    }
    if (dirty || frame.more) scheduleAnimation();
  }
  try {
    draw = openDisplay(canvas);
  } catch (error) {
    report(error);
    return;
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    resetMotion();
    draw = undefined;
    postMessage({ type: 'graphics-lost' });
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      draw = openDisplay(canvas);
      postMessage({ type: 'graphics-restored' });
    } catch (error) {
      report(error);
    }
  });
  video.onmessage = async ({ data: frame }) => {
    if (frame.terrain) {
      stopAnimation();
      if (canAnimate) motion.setTerrain(frame.terrain, frame.generation);
      return;
    }
    const { buffer, bytes, indexed, width, height, aspect, captureScale } = frame;
    try {
      if (draw && canAnimate && motion.accept(frame, performance.now())) {
        // accept copied the sprite data. The producer can reuse its buffer
        // while the worker presents the newest pair at display refresh.
        dirty = true;
        scheduleAnimation();
        return;
      }
      stopAnimation();
      if (submitted) await submitted;
      if (draw) await render(new Uint8Array(buffer, 0, bytes),
                             indexed ? new Uint8Array(buffer, bytes, 64) : undefined,
                             width, height, aspect, captureScale);
    } catch (error) {
      report(error);
    } finally {
      video.postMessage({ buffer }, [buffer]);
    }
  };
};
