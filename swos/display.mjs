export function fitFrame(width, height, aspect) {
  return [Math.max(1, Math.min(width, Math.round(height * aspect))),
          Math.max(1, Math.min(height, Math.round(width / aspect)))];
}

export function openDisplay(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
  if (!gl) {
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Could not open the playfield display.');
    const sourceCanvas = new OffscreenCanvas(1, 1);
    const sourceContext = sourceCanvas.getContext('2d');
    let frame;
    return (pixels, width, height, palette, outputWidth = width, outputHeight = height) => {
      if (!frame || frame.width !== width || frame.height !== height) {
        sourceCanvas.width = width;
        sourceCanvas.height = height;
        frame = sourceContext.createImageData(width, height);
      }
      const source = palette ?? pixels;
      for (let i = 0; i < frame.data.length; i += 4) {
        const at = palette ? pixels[i / 4] * 4 : i;
        frame.data[i] = source[at + 2];
        frame.data[i + 1] = source[at + 1];
        frame.data[i + 2] = source[at];
        frame.data[i + 3] = source[at + 3];
      }
      if (canvas.width !== outputWidth || canvas.height !== outputHeight) {
        canvas.width = outputWidth;
        canvas.height = outputHeight;
      }
      if (width === outputWidth && height === outputHeight) {
        context.putImageData(frame, 0, 0);
      } else {
        sourceContext.putImageData(frame, 0, 0);
        context.imageSmoothingEnabled = outputWidth % width !== 0 || outputHeight % height !== 0;
        context.drawImage(sourceCanvas, 0, 0, outputWidth, outputHeight);
      }
    };
  }

  const program = gl.createProgram();
  function attach(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(gl.VERTEX_SHADER, `#version 300 es
    void main() {
      vec2 corner = vec2((gl_VertexID & 1), (gl_VertexID >> 1));
      gl_Position = vec4(2.0 * corner - 1.0, 0.0, 1.0);
    }`);
  attach(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    precision highp int;
    uniform sampler2D frame;
    uniform sampler2D palette;
    uniform bool indexed;
    uniform ivec2 sourceSize;
    uniform ivec2 outputSize;
    out vec4 colour;

    vec4 sourcePixel(ivec2 at) {
      vec4 pixel = texelFetch(frame, at, 0);
      if (indexed) pixel = texelFetch(palette, ivec2(int(round(pixel.r * 255.0)), 0), 0);
      return pixel.bgra;
    }

    void main() {
      ivec2 devicePixel = ivec2(gl_FragCoord.xy);
      devicePixel.y = outputSize.y - 1 - devicePixel.y;
      // Measure the output pixel's footprint in source texels. Using integer
      // boundaries keeps exact pixel edges sharp, including at integer zoom.
      ivec2 low = devicePixel * sourceSize;
      ivec2 high = low + sourceSize;
      ivec2 first = low / outputSize;
      ivec2 last = (high - 1) / outputSize;
      if (all(equal(first, last))) {
        colour = sourcePixel(first);
        return;
      }
      vec4 total = vec4(0.0);
      for (int y = first.y; y <= last.y; ++y) {
        int dy = min(high.y, (y + 1) * outputSize.y) - max(low.y, y * outputSize.y);
        for (int x = first.x; x <= last.x; ++x) {
          int dx = min(high.x, (x + 1) * outputSize.x) - max(low.x, x * outputSize.x);
          total += sourcePixel(ivec2(x, y)) * (float(dx) * float(dy));
        }
      }
      colour = total / (float(sourceSize.x) * float(sourceSize.y));
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);

  function openTexture(unit) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
  }
  openTexture(0);
  openTexture(1);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 16, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.uniform1i(gl.getUniformLocation(program, 'palette'), 1);
  const indexedUniform = gl.getUniformLocation(program, 'indexed');
  const sourceSize = gl.getUniformLocation(program, 'sourceSize');
  const outputSize = gl.getUniformLocation(program, 'outputSize');
  let width = 0;
  let height = 0;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let indexed = false;
  const draw = (pixels, columns, rows, palette, outputWidth = columns, outputHeight = rows) => {
    const nextIndexed = !!palette;
    const format = nextIndexed ? gl.RED : gl.RGBA;
    gl.activeTexture(gl.TEXTURE0);
    if (columns !== width || rows !== height || nextIndexed !== indexed) {
      width = columns;
      height = rows;
      indexed = nextIndexed;
      gl.uniform2i(sourceSize, width, height);
      gl.uniform1i(indexedUniform, indexed);
      gl.texImage2D(gl.TEXTURE_2D, 0, indexed ? gl.R8 : gl.RGBA8, width, height, 0,
                    format, gl.UNSIGNED_BYTE, null);
    }
    if (viewportWidth !== outputWidth || viewportHeight !== outputHeight) {
      if (canvas.width !== outputWidth) canvas.width = outputWidth;
      if (canvas.height !== outputHeight) canvas.height = outputHeight;
      viewportWidth = outputWidth;
      viewportHeight = outputHeight;
      gl.viewport(0, 0, outputWidth, outputHeight);
      gl.uniform2i(outputSize, outputWidth, outputHeight);
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, gl.UNSIGNED_BYTE, pixels);
    if (palette) {
      gl.activeTexture(gl.TEXTURE1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, palette);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  draw.waitForFrame = () => {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return;
    gl.flush();
    return new Promise((resolve, reject) => {
      function poll() {
        const state = gl.clientWaitSync(fence, 0, 0);
        if (state === gl.TIMEOUT_EXPIRED) {
          setTimeout(poll, 2);
          return;
        }
        gl.deleteSync(fence);
        if (state === gl.WAIT_FAILED && !gl.isContextLost()) reject(new Error('The graphics draw did not complete.'));
        else resolve();
      }
      poll();
    });
  };
  return draw;
}
