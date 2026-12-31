/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 * Runs among a page's own scripts, before them, and only while the switch is on. Scripts tell one computer
 * from another by how it draws a small picture or renders a tone. Here the last digit of a few of these
 * numbers is another one on every page load, so that the picture no longer names the computer. Asked twice,
 * a page gets the same answer twice. Whatever goes wrong here, the page gets the browser's own answer.
 */
(() => {
  "use strict";

  /* Pictures larger than what such scripts draw are a person's own work and stay as they are. */
  const MAX_PIXELS = 500000, MAX_SAMPLES = 1000000;
  const GPU_EXTENSION = "WEBGL_debug_renderer_info", RENDERER = 0x1f01, GPU_NAMES = [0x9245, 0x9246];
  const RGBA = 0x1908, BYTES = 0x1401, TARGET = 0x8ca6, READ_TARGET = 0x8caa;
  const ALIGNMENT = 0x0d05, ROW_LENGTH = 0x0d02, SKIP_ROWS = 0x0d03, SKIP_PIXELS = 0x0d04;
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];

  /* One in 32, by the place, the value and this load of the page. */
  function chosen(place, value) {
    let h = Math.imul(seed ^ place, 0x9e3779b1) ^ Math.imul(value + 1, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    return ((h ^ (h >>> 13)) & 31) === 0;
  }

  /*
   * Changes the pixels of an area of a canvas. What happens to a pixel hangs on its place in the canvas, its colour
   * and the pixel left of it, so that it reads the same in whatever area a page asks for it. `before` is the
   * column left of the area. Areas of one colour are left alone: there a change could be seen, and scripts look
   * there for one. `line` is the row of the canvas that a row of the area belongs to; the first row is at `start`
   * in `data`, the next one `stride` further.
   */
  function blurPixels(data, {x, width, height, line, start = 0, stride = width * 4}, before) {
    for (let row = 0; row < height; row++) {
      let r = before[row * 4], g = before[row * 4 + 1], b = before[row * 4 + 2], a = before[row * 4 + 3];
      for (let column = 0, i = start + row * stride; column < width; column++, i += 4) {
        const red = data[i], green = data[i + 1], blue = data[i + 2], alpha = data[i + 3], place = line(row) << 16 | (x + column);
        if (a && alpha === 255 && (red !== r || green !== g || blue !== b) && chosen(place, red << 16 | green << 8 | blue))
          data[i + (column + x) % 3] ^= 1;
        r = red;
        g = green;
        b = blue;
        a = alpha;
      }
    }
  }

  /* `around` gets the browser's function, the object and the arguments. The function looks as before from outside. */
  function wrap(owner, name, around) {
    const found = owner && Object.getOwnPropertyDescriptor(owner, name), part = found?.get ? "get" : "value";
    if (typeof found?.[part] !== "function" || !found.configurable)
      return;
    Object.defineProperty(owner, name, {...found, [part]: new Proxy(found[part], {
      apply: (native, self, args) => around((...own) => Reflect.apply(native, self, own.length ? own : args), self, args)
    })});
  }

  const small = ({width, height}) => width * height > 0 && width * height <= MAX_PIXELS;

  /* The two kinds of canvas, and what each turns a picture into. */
  const KINDS = [["HTMLCanvasElement", "CanvasRenderingContext2D", ["toDataURL", "toBlob"]], ["OffscreenCanvas", "OffscreenCanvasRenderingContext2D", ["convertToBlob"]]];

  for (const [kind, brushKind, exits] of KINDS) {
    const canvases = globalThis[kind]?.prototype, brushes = globalThis[brushKind]?.prototype;
    if (!canvases || !brushes)
      continue;
    const {getContext} = canvases, {getImageData, putImageData, drawImage} = brushes;

    /* The settings of a read (its colours) hold for the column beside it too. */
    function blurImage(brush, image, x, y, settings) {
      const {data, width, height} = image, exact = settings?.colorSpace ? {colorSpace: settings.colorSpace} : undefined;
      const readBytes = (left, across) => Reflect.apply(getImageData, brush, [left, y, across, height, exact]).data;
      const area = {x, width, height, line: row => y + row}, before = readBytes(x - 1, 1);
      if (data instanceof Uint8ClampedArray) {
        blurPixels(data, area, before);
        return image;
      }
      /* Colours as fractions get the change of the same colours as bytes. */
      const bytes = readBytes(x, width), changed = bytes.slice();
      blurPixels(changed, area, before);
      changed.forEach((value, i) => {
        if (value !== bytes[i])
          data[i] += (value - bytes[i]) / 255;
      });
      return image;
    }

    /* A copy of the picture with the change in it, or null: the page's own picture is never touched. */
    function blurredCopy(canvas) {
      try {
        if (!small(canvas))
          return null;
        const {width, height} = canvas;
        const copy = kind === "OffscreenCanvas" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), {width, height});
        const brush = Reflect.apply(getContext, copy, ["2d", {willReadFrequently: true}]);
        Reflect.apply(drawImage, brush, [canvas, 0, 0]);
        const image = blurImage(brush, Reflect.apply(getImageData, brush, [0, 0, width, height]), 0, 0);
        Reflect.apply(putImageData, brush, [image, 0, 0]);
        return copy;
      } catch {
        return null;
      }
    }

    for (const name of exits) {
      const native = canvases[name];
      wrap(canvases, name, (answer, canvas, args) => {
        const copy = blurredCopy(canvas);
        return copy ? Reflect.apply(native, copy, args) : answer();
      });
    }

    wrap(brushes, "getImageData", (answer, brush, [x, y, width, height, settings]) => {
      const image = answer();
      /* Whole numbers as the browser makes them, and a size below zero goes to the left or up. */
      return small(brush.canvas) ? blurImage(brush, image, (x | 0) + Math.min(width | 0, 0), (y | 0) + Math.min(height | 0, 0), settings) : image;
    });
  }

  for (const kind of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
    const contexts = globalThis[kind]?.prototype, {readPixels, getParameter, pixelStorei} = contexts || {};
    /* A browser may lack this extension, so pages know how to go on without the name of the graphics card. */
    wrap(contexts, "getExtension", (answer, _, [name]) => String(name).toLowerCase() === GPU_EXTENSION.toLowerCase() ? null : answer());
    wrap(contexts, "getSupportedExtensions", answer => answer()?.filter(name => name !== GPU_EXTENSION) ?? null);
    /* Firefox tells the name without the extension too. Chrome says this to everyone. */
    wrap(contexts, "getParameter", (answer, _, [name]) => GPU_NAMES.includes(name >>> 0) ? null : name >>> 0 === RENDERER && answer() ? "WebKit WebGL" : answer());
    /*
     * What is drawn into memory, not onto the canvas, is mostly a page's own calculation and stays exact. A page can
     * have the rows laid out in its own way, which is put back after the read of the column beside.
     */
    wrap(contexts, "readPixels", (answer, context, [left, below, across, up, format, type, pixels, from]) => {
      answer();
      const ask = name => Reflect.apply(getParameter, context, [name]), second = kind === "WebGL2RenderingContext";
      const x = left | 0, y = below | 0, width = across | 0, height = up | 0;
      if (width <= 0 || height <= 0 || format >>> 0 !== RGBA || type >>> 0 !== BYTES || !(pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) ||
          !small({width: context.drawingBufferWidth, height: context.drawingBufferHeight}) || ask(second ? READ_TARGET : TARGET))
        return;
      const layout = second ? [ALIGNMENT, ROW_LENGTH, SKIP_ROWS, SKIP_PIXELS] : [ALIGNMENT], [unit, long = 0, rows = 0, columns = 0] = layout.map(ask);
      const stride = Math.ceil((long || width) * 4 / unit) * unit, start = (from >>> 0) + rows * stride + columns * 4;
      if (start + (height - 1) * stride + width * 4 > pixels.length)
        return;
      const before = new Uint8Array(height * 4), store = values => layout.forEach((name, at) => Reflect.apply(pixelStorei, context, [name, values[at]]));
      store([4, 0, 0, 0]);
      Reflect.apply(readPixels, context, [x - 1, y, 1, height, RGBA, BYTES, before]);
      store([unit, long, rows, columns]);
      /* The rows of a drawing are counted from below. */
      blurPixels(pixels, {x, width, height, line: row => context.drawingBufferHeight - 1 - y - row, start, stride}, before);
    });
  }
  for (const name of ["vendor", "architecture", "device", "description"])
    wrap(globalThis.GPUAdapterInfo?.prototype, name, () => "");

  /* A tone that was rendered into memory, not one that is heard: every sample moves by less than a millionth. */
  const done = new WeakSet(), factor = 1 + (seed % 1000 - 500) * 1e-9;
  const channel = globalThis.AudioBuffer?.prototype.getChannelData;
  function blurSound(buffer) {
    if (done.has(buffer) || buffer.length * buffer.numberOfChannels > MAX_SAMPLES)
      return buffer;
    done.add(buffer);
    for (let number = 0; number < buffer.numberOfChannels; number++) {
      const samples = Reflect.apply(channel, buffer, [number]);
      for (let i = 0; i < samples.length; i++)
        samples[i] = samples[i] * factor + (samples[i] && chosen(i, number) ? 1e-7 : 0);
    }
    return buffer;
  }
  wrap(globalThis.OfflineAudioContext?.prototype, "startRendering", answer => answer()?.then(blurSound));
  wrap(globalThis.OfflineAudioCompletionEvent?.prototype, "renderedBuffer", answer => blurSound(answer()));

  /* Two of the most common sizes of a computer stand for all others. */
  wrap(globalThis.Navigator?.prototype, "hardwareConcurrency", answer => {
    const cores = answer();
    return cores >= 8 ? 8 : cores >= 4 ? 4 : cores;
  });
})();
