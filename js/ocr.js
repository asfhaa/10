/* 浏览器端 OCR：PP-OCRv3（det + rec）用 onnxruntime-web 跑在原机，
   模型与字符表放同目录 models/ 下，不联网也不上传图片。 */
(function (global) {
  'use strict';

  var DET_URL = 'models/det.onnx';
  var REC_URL = 'models/rec.onnx';
  var DICT_URL = 'models/dict.json';
  var LIB_URL = 'lib/';

  // 与 RapidOCR config.yaml 保持一致
  var DET_LIMIT_SIDE_LEN = 736;
  var DET_THRESH = 0.3;
  var DET_BOX_THRESH = 0.5;
  var DET_UNCLIP_RATIO = 1.6;
  var TEXT_SCORE = 0.5;
  var REC_HEIGHT = 48;

  var state = { ready: false, loading: null, det: null, rec: null, dict: null, ort: null };

  function assetUrl(p) {
    return new URL(p, location.href).href;
  }

  async function init(onProgress) {
    if (state.ready) return;
    if (state.loading) return state.loading;
    var report = function (msg) { try { if (onProgress) onProgress(msg); } catch (e) {} };
    state.loading = (async function () {
      var ort = global.ort;
      if (!ort) throw new Error('onnxruntime 没加载成功（lib/ort.min.js）');
      state.ort = ort;
      ort.env.wasm.wasmPaths = assetUrl(LIB_URL);
      ort.env.wasm.numThreads = 1;
      try { ort.env.logLevel = 'error'; } catch (e) {}

      report('正在加载 OCR 组件（首次打开约十几 MB，之后浏览器会缓存）…');
      var fetchBin = async function (url) {
        var r = await fetch(url);
        if (!r.ok) throw new Error('读取失败 ' + url + ' (' + r.status + ')');
        return new Uint8Array(await r.arrayBuffer());
      };
      var dictPromise = fetch(assetUrl(DICT_URL)).then(function (r) { return r.json(); });
      var detBuf = await fetchBin(assetUrl(DET_URL));
      report('检测模型已就绪，正在加载识别模型…');
      state.det = await ort.InferenceSession.create(detBuf, { executionProviders: ['wasm'] });
      var recBuf = await fetchBin(assetUrl(REC_URL));
      report('正在加载文字识别模型…');
      state.rec = await ort.InferenceSession.create(recBuf, { executionProviders: ['wasm'] });
      state.dict = await dictPromise;
      state.ready = true;
      report('');
    })();
    try {
      await state.loading;
    } catch (e) {
      state.loading = null;
      state.ready = false;
      throw e;
    }
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  /* ---------- 检测 ---------- */
  function buildDetInput(img) {
    var srcW = img.width, srcH = img.height;
    var ratio = 1;
    if (Math.min(srcH, srcW) < DET_LIMIT_SIDE_LEN) {
      ratio = DET_LIMIT_SIDE_LEN / Math.min(srcH, srcW);
    }
    var rh = Math.round((srcH * ratio) / 32) * 32;
    var rw = Math.round((srcW * ratio) / 32) * 32;
    if (rh < 32) rh = 32;
    if (rw < 32) rw = 32;
    var canvas = makeCanvas(rw, rh);
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, srcW, srcH, 0, 0, rw, rh);
    var px = ctx.getImageData(0, 0, rw, rh).data;
    var plane = rw * rh;
    var data = new Float32Array(3 * plane);
    var mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (var i = 0, j = 0; i < plane; i++, j += 4) {
      data[i] = (px[j] / 255 - mean[0]) / std[0];
      data[plane + i] = (px[j + 1] / 255 - mean[1]) / std[1];
      data[2 * plane + i] = (px[j + 2] / 255 - mean[2]) / std[2];
    }
    return { data: data, w: rw, h: rh, srcW: srcW, srcH: srcH };
  }

  function postprocessDet(prob, W, H, srcW, srcH) {
    var n = W * H;
    // 二值化 + 2x2 膨胀
    var bin = new Uint8Array(n);
    for (var i = 0; i < n; i++) bin[i] = prob[i] > DET_THRESH ? 1 : 0;
    var dil = new Uint8Array(n);
    for (var y = 0; y < H; y++) {
      for (var x = 0; x < W; x++) {
        var idx = y * W + x;
        dil[idx] = (bin[idx] || (x > 0 && bin[idx - 1]) || (y > 0 && bin[idx - W]) || (y > 0 && x > 0 && bin[idx - W - 1])) ? 1 : 0;
      }
    }
    // 8 连通域
    var seen = new Uint8Array(n);
    var stack = new Int32Array(n);
    var boxes = [];
    for (var start = 0; start < n; start++) {
      if (!dil[start] || seen[start]) continue;
      var sp = 0;
      stack[sp++] = start; seen[start] = 1;
      var x0 = W, x1 = 0, y0 = H, y1 = 0, cnt = 0;
      while (sp > 0) {
        var p = stack[--sp];
        var px = p % W, py = (p - px) / W;
        cnt++;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        for (var dy = -1; dy <= 1; dy++) {
          var ny = py + dy; if (ny < 0 || ny >= H) continue;
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = px + dx; if (nx < 0 || nx >= W) continue;
            var q = ny * W + nx;
            if (dil[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
          }
        }
      }
      if (cnt < 3) continue;
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < 3 || bh < 3) continue;
      // 分数：框内平均概率
      var sum = 0, m = 0;
      for (var yy = y0; yy <= y1; yy++) {
        for (var xx = x0; xx <= x1; xx++) { sum += prob[yy * W + xx]; m++; }
      }
      var score = sum / m;
      if (score < DET_BOX_THRESH) continue;
      // unclip：按面积/周长外扩
      var d = (bw * bh * DET_UNCLIP_RATIO) / (2 * (bw + bh));
      var bx0 = x0 - d, by0 = y0 - d, bx1 = x1 + 1 + d, by1 = y1 + 1 + d;
      // 映射回原图坐标
      var sx = srcW / W, sy = srcH / H;
      var ox0 = Math.max(0, Math.round(bx0 * sx));
      var oy0 = Math.max(0, Math.round(by0 * sy));
      var ox1 = Math.min(srcW, Math.round(bx1 * sx));
      var oy1 = Math.min(srcH, Math.round(by1 * sy));
      if (ox1 - ox0 <= 3 || oy1 - oy0 <= 3) continue;
      boxes.push({ x0: ox0, y0: oy0, x1: ox1, y1: oy1, score: score });
    }
    // 排序：从上到下、从左到右（近似 RapidOCR sorted_boxes）
    boxes.sort(function (a, b) { return (a.y0 - b.y0) || (a.x0 - b.x0); });
    for (var k = 0; k < boxes.length - 1; k++) {
      if (Math.abs(boxes[k + 1].y0 - boxes[k].y0) < 10 && boxes[k + 1].x0 < boxes[k].x0) {
        var t = boxes[k]; boxes[k] = boxes[k + 1]; boxes[k + 1] = t;
      }
    }
    return boxes;
  }

  /* ---------- 识别 ---------- */
  async function recognizeBox(img, box) {
    var w = box.x1 - box.x0, h = box.y1 - box.y0;
    var rw = Math.max(1, Math.floor((REC_HEIGHT * w) / h));
    var canvas = makeCanvas(rw, REC_HEIGHT);
    var ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, box.x0, box.y0, w, h, 0, 0, rw, REC_HEIGHT);
    var px = ctx.getImageData(0, 0, rw, REC_HEIGHT).data;
    var plane = rw * REC_HEIGHT;
    var data = new Float32Array(3 * plane);
    for (var i = 0, j = 0; i < plane; i++, j += 4) {
      data[i] = px[j] / 127.5 - 1;
      data[plane + i] = px[j + 1] / 127.5 - 1;
      data[2 * plane + i] = px[j + 2] / 127.5 - 1;
    }
    var feeds = {};
    feeds[state.rec.inputNames[0]] = new state.ort.Tensor('float32', data, [1, 3, REC_HEIGHT, rw]);
    var out = await state.rec.run(feeds);
    var tensor = out[state.rec.outputNames[0]];
    var dims = tensor.dims; // [1, T, C]
    var T = dims[1], C = dims[2];
    var logits = tensor.data;
    var dict = state.dict;
    var text = '', prev = -1, scoreSum = 0, scoreN = 0;
    for (var t = 0; t < T; t++) {
      var base = t * C;
      var best = 0, bestV = logits[base];
      for (var c = 1; c < C; c++) {
        var v = logits[base + c];
        if (v > bestV) { bestV = v; best = c; }
      }
      if (best !== 0) {
        scoreSum += bestV; scoreN++;
        if (best !== prev) text += dict[best] || '';
      }
      prev = best;
    }
    return { text: text, score: scoreN ? scoreSum / scoreN : 0 };
  }

  async function recognizeFile(file, onProgress) {
    await init(onProgress);
    var report = function (msg) { try { if (onProgress) onProgress(msg); } catch (e) {} };
    var img;
    try {
      img = await createImageBitmap(file);
    } catch (e) {
      img = await loadViaImgTag(file);
    }
    report('正在检测文字区域…');
    var inp = buildDetInput(img);
    var feeds = {};
    feeds[state.det.inputNames[0]] = new state.ort.Tensor('float32', inp.data, [1, 3, inp.h, inp.w]);
    var out = await state.det.run(feeds);
    var detTensor = out[state.det.outputNames[0]];
    var prob = detTensor.data;
    var H = detTensor.dims[2], W = detTensor.dims[3];
    var boxes = postprocessDet(prob, W, H, inp.srcW, inp.srcH);
    report('检测到 ' + boxes.length + ' 处文字，正在逐行识别（约几秒）…');
    var lines = [];
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      var res;
      try { res = await recognizeBox(img, b); } catch (e) { res = { text: '', score: 0 }; }
      if (res.text && res.score >= TEXT_SCORE) {
        lines.push({
          text: res.text,
          x: b.x0, y: b.y0,
          w: b.x1 - b.x0, h: b.y1 - b.y0,
          score: Math.round(res.score * 1000) / 1000
        });
      }
      if (onProgress && boxes.length) {
        report('正在识别文字 ' + (i + 1) + '/' + boxes.length + ' …');
      }
    }
    try { if (img.close) img.close(); } catch (e) {}
    return { lines: lines, line_count: lines.length };
  }

  function loadViaImgTag(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片无法打开')); };
      img.src = url;
    });
  }

  global.LocalOCR = { init: init, recognizeFile: recognizeFile, _state: state };
})(window);
