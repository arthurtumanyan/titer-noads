/* SPDX-License-Identifier: AGPL-3.0-only
 * Copyright (c) 2026 Arthur Tumanyan
 */
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {createContext, runInContext} from "node:vm";

const SOURCE = readFileSync(new URL("../src/noise.js", import.meta.url), "utf8");
const picture = (width, height, colour) => Uint8ClampedArray.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 255 : colour(Math.floor(i / 4), i % 4));

/* A page of a browser that knows just enough of canvas and sound. `seed` stands for one load of the page. */
function page(seed) {
  const scope = createContext({crypto: {getRandomValues: array => array.fill(seed)}});
  runInContext(`
    class ImageData { constructor(data, width, height) { Object.assign(this, {data, width, height}); } }
    class HTMLCanvasElement {
      getContext() { return this.brush ??= Object.assign(new CanvasRenderingContext2D(), {canvas: this}); }
      toDataURL() { return (this.pixels ?? []).join(); }
    }
    class CanvasRenderingContext2D {
      getImageData(left, top, across, down, settings) {
        if (this.canvas.tainted)
          throw new Error("tainted");
        const [x, y, width, height] = [left | 0, top | 0, across | 0, down | 0];
        if (settings?.pixelFormat === "rgba-float16")
          return new ImageData(Float32Array.from(area(this.canvas, x, y, width, height, new Uint8ClampedArray(Math.abs(width * height * 4))), v => v / 255), Math.abs(width), Math.abs(height));
        return new ImageData(area(this.canvas, x, y, width, height, new Uint8ClampedArray(Math.abs(width * height * 4))), Math.abs(width), Math.abs(height));
      }
      putImageData(image) { this.canvas.pixels = image.data; }
      drawImage(from) { this.canvas.pixels = from.pixels.slice(); this.canvas.tainted = from.tainted; }
    }
    function area(from, x, y, width, height, into) {
      const left = Math.min(x, x + width), top = Math.min(y, y + height), across = Math.abs(width);
      for (let i = 0; i < into.length; i++) {
        const column = left + (i >> 2) % across, row = top + Math.floor((i >> 2) / across);
        if (column >= 0 && column < from.width && row >= 0 && row < from.height)
          into[i] = from.pixels[(row * from.width + column) * 4 + i % 4];
      }
      return into;
    }
    class WebGLRenderingContext {
      get drawingBufferWidth() { return this.canvas.width; }
      get drawingBufferHeight() { return this.canvas.height; }
      layout = {0x0d05: 4, 0x0d02: 0, 0x0d03: 0, 0x0d04: 0};
      getParameter(name) { return {0x1f00: "Mozilla", 0x1f01: "Fast Card 9", 0x9246: "Fast Card 9", 0x8ca6: this.target ?? null, 0x8caa: this.target ?? null, ...this.layout}[name >>> 0]; }
      pixelStorei(name, value) { this.layout[name] = value; }
      readPixels(left, below, width, height, format, type, into, from = 0) {
        if (width < 0 || height < 0)
          return void (this.error = 0x501);
        const {canvas, layout} = this, x = left | 0, y = below | 0, unit = layout[0x0d05], stride = Math.ceil((layout[0x0d02] || width) * 4 / unit) * unit, start = from + layout[0x0d03] * stride + layout[0x0d04] * 4;
        if (start + (height - 1) * stride + width * 4 > into.length)
          return void (this.error = 0x502);
        for (let row = 0; row < height; row++)
          area(canvas, x, canvas.height - 1 - y - row, width, 1, into.subarray(start + row * stride, start + row * stride + width * 4));
      }
      getExtension(name) { return {name}; } getSupportedExtensions() { return ["WEBGL_debug_renderer_info", "EXT_a"]; } }
    class WebGL2RenderingContext extends WebGLRenderingContext {}
    for (const name of ["readPixels", "getParameter", "pixelStorei", "getExtension", "getSupportedExtensions"])
      Object.defineProperty(WebGL2RenderingContext.prototype, name, Object.getOwnPropertyDescriptor(WebGLRenderingContext.prototype, name));
    class AudioBuffer { constructor(samples) { this.samples = samples; this.length = samples.length; this.numberOfChannels = 1; } getChannelData() { return this.samples; } }
    class OfflineAudioContext { startRendering() { return Promise.resolve(this.buffer); } }
    class OfflineAudioCompletionEvent { constructor(buffer) { this.made = buffer; } get renderedBuffer() { return this.made; } }
    class Navigator { get hardwareConcurrency() { return cores; } }
    var cores = 24;
    Object.assign(globalThis, {ImageData, HTMLCanvasElement, CanvasRenderingContext2D, WebGLRenderingContext, WebGL2RenderingContext, AudioBuffer, OfflineAudioContext, OfflineAudioCompletionEvent, Navigator});
    var document = {createElement: () => new HTMLCanvasElement()}`, scope);
  /* The arrays of the page are its own, as in a browser. */
  scope.canvas = (width, height, pixels) => runInContext("(w, h, p) => Object.assign(new HTMLCanvasElement(), {width: w, height: h, pixels: Uint8ClampedArray.from(p)})", scope)(width, height, pixels);
  runInContext(SOURCE, scope);
  return scope;
}

const varied = picture(60, 40, (at, part) => (at * 7 + part * 31) % 251);
const read = (canvas, x = 0, y = 0, width = canvas.width, height = canvas.height) => [...canvas.getContext().getImageData(x, y, width, height).data];

test("a picture reads the same twice on one load of a page and otherwise on the next", () => {
  const one = page(1), canvas = one.canvas(60, 40, varied), first = read(canvas);
  assert.deepEqual(read(canvas), first);
  assert.equal(canvas.toDataURL(), canvas.toDataURL());
  assert.ok(canvas.toDataURL() !== [...varied].join());
  const two = page(2);
  assert.notDeepEqual(read(two.canvas(60, 40, varied)), first);
  assert.deepEqual([...canvas.pixels], [...varied], "what the page drew stays as it is");
});

test("the change is the last digit of a few colours, never of an area of one colour or of what is seen through", () => {
  const scope = page(3), changed = read(scope.canvas(60, 40, varied)).map((value, at) => Math.abs(value - varied[at]));
  assert.equal(Math.max(...changed), 1);
  const count = changed.filter(Boolean).length;
  assert.ok(count > 10 && count < 200, `${count} of 2400`);
  assert.ok(changed.every((by, at) => at % 4 !== 3 || !by));
  const plain = picture(60, 40, () => 90);
  assert.deepEqual(read(scope.canvas(60, 40, plain)), [...plain]);
});

test("a pixel reads the same in whatever area a page asks for it", () => {
  const scope = page(7), canvas = scope.canvas(60, 40, varied), whole = read(canvas);
  assert.notDeepEqual(whole, [...varied]);
  for (const [x, y, width, height] of [[0, 0, 60, 1], [1, 1, 59, 39], [13, 7, 20, 20], [30, 20, 1, 1], [40, 30, -20, -10], [0, 39, 60, 1]]) {
    const part = read(canvas, x, y, width, height), left = Math.min(x, x + width), top = Math.min(y, y + height), across = Math.abs(width);
    part.forEach((value, i) => assert.equal(value, whole[((top + Math.floor((i >> 2) / across)) * 60 + left + (i >> 2) % across) * 4 + i % 4]));
  }
  const rows = Array.from({length: 40}, (_, y) => read(canvas, 0, y, 60, 1)).flat();
  assert.deepEqual(rows, whole, "row by row there is no way to the true picture");
  assert.deepEqual(Array.from({length: 2400}, (_, at) => read(canvas, at % 60, Math.floor(at / 60), 1, 1)).flat(), whole, "nor pixel by pixel");
  const drawing = runInContext("canvas => Object.assign(new WebGLRenderingContext(), {canvas})", scope)(canvas), pixels = runInContext("new Uint8Array(9600)", scope);
  drawing.readPixels(0, 0, 60, 40, 0x1908, 0x1401, pixels);
  assert.deepEqual(Array.from({length: 40}, (_, y) => [...pixels.subarray((39 - y) * 240, (40 - y) * 240)]).flat(), whole, "a drawing too, from below");
});

test("no way of asking gives the true picture, an error or another change", () => {
  const scope = page(8), canvas = scope.canvas(60, 40, varied), whole = read(canvas), bytes = size => runInContext(`new Uint8Array(${size})`, scope);
  for (const odd of [NaN, undefined, "x", Infinity, 2 ** 32, 0.7, "0"]) {
    assert.deepEqual(read(canvas, odd, 0), whole, `x ${odd}`);
    assert.deepEqual(read(canvas, 0, odd), whole, `y ${odd}`);
  }
  const fine = canvas.getContext().getImageData(0, 0, 60, 40, {pixelFormat: "rgba-float16"}).data;
  assert.deepEqual([...fine].map(value => Math.round(value * 255)), whole, "colours as fractions");
  const upright = (pixels, start, stride) => Array.from({length: 40}, (_, y) => [...pixels.subarray(start + (39 - y) * stride, start + (39 - y) * stride + 240)]).flat();
  const drawing = runInContext("canvas => Object.assign(new WebGL2RenderingContext(), {canvas})", scope)(canvas), shot = (pixels, x = 0, from = undefined) => drawing.readPixels(x, 0, 60, 40, 0x1908, 0x1401, pixels, from);
  const plain = bytes(9600), later = bytes(9700), wide = bytes(400 * 45);
  shot(plain, NaN);
  assert.deepEqual(upright(plain, 0, 240), whole);
  shot(later, 0, 100);
  assert.deepEqual(upright(later, 100, 240), whole);
  Object.assign(drawing.layout, {0x0d05: 8, 0x0d02: 99, 0x0d03: 2, 0x0d04: 3});
  shot(wide);
  assert.deepEqual(upright(wide, 2 * 400 + 12, 400), whole, "rows laid out by the page");
  assert.deepEqual([{...drawing.layout}, drawing.error], [{0x0d05: 8, 0x0d02: 99, 0x0d03: 2, 0x0d04: 3}, undefined], "and the layout is as before");
  for (const [width, height] of [[1, -1], [-1, 1], [-1, -1], [4, -2], [0, 0]])
    assert.doesNotThrow(() => drawing.readPixels(0, 0, width, height, 0x1908, 0x1401, plain));
  Object.assign(drawing, {target: {}, layout: {0x0d05: 4, 0x0d02: 0, 0x0d03: 0, 0x0d04: 0}});
  shot(plain);
  assert.deepEqual(upright(plain, 0, 240), [...varied], "a page's own calculation in memory stays exact");
});

test("a large picture is a person's work and stays exact", () => {
  const scope = page(4), large = picture(1000, 501, at => at % 256);
  assert.deepEqual(Buffer.compare(Buffer.from(read(scope.canvas(1000, 501, large))), Buffer.from(large)), 0);
});

test("where something goes wrong the page gets the browser's own answer", () => {
  const scope = page(5), canvas = scope.canvas(60, 40, varied);
  canvas.tainted = true;
  assert.equal(canvas.toDataURL(), [...varied].join());
  assert.throws(() => read(canvas), /tainted/);
  assert.doesNotThrow(() => runInContext(SOURCE, createContext({crypto: {getRandomValues: array => array}})), "a page without canvas and sound");
});

test("sound, the graphics card and the size of the computer", async () => {
  const scope = page(6), run = code => runInContext(code, scope);
  const samples = run("tone = Object.assign(new OfflineAudioContext(), {buffer: new AudioBuffer(Float32Array.from({length: 500}, (_, i) => Math.sin(i)))}); tone.buffer.samples.slice()");
  const after = (await run("tone.startRendering()")).getChannelData();
  const by = after.map((value, at) => Math.abs(value - samples[at]));
  assert.ok(Math.max(...by) > 0 && Math.max(...by) < 1e-6);
  const once = [...after];
  assert.deepEqual([...run("new OfflineAudioCompletionEvent(tone.buffer).renderedBuffer.getChannelData()")], once, "changed once only");
  assert.equal(run('new WebGLRenderingContext().getExtension("webgl_debug_renderer_info")'), null);
  assert.equal(run('new WebGLRenderingContext().getExtension("EXT_a").name'), "EXT_a");
  assert.deepEqual([...run("new WebGLRenderingContext().getSupportedExtensions()")], ["EXT_a"]);
  assert.deepEqual([0x1f00, 0x1f01, 0x9246].map(name => run(`new WebGLRenderingContext().getParameter(${name})`)), ["Mozilla", "WebKit WebGL", null]);
  assert.deepEqual(['"7937"', "7937.5", '"37446"'].map(name => run(`new WebGLRenderingContext().getParameter(${name})`)), ["WebKit WebGL", "WebKit WebGL", null], "a number written in another way");
  assert.deepEqual([run("new Navigator().hardwareConcurrency")], [8]);
  assert.equal(run("cores = 6; new Navigator().hardwareConcurrency"), 4);
  assert.equal(run("cores = 2; new Navigator().hardwareConcurrency"), 2);
  assert.match(run("HTMLCanvasElement.prototype.toDataURL.toString()"), /native code/);
});
