/* 浏览器端 xlsx 读写：不依赖服务器，保留原表样式（从 xlsx_tool.py 移植） */
(function (global) {
  'use strict';

  var NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var RNS = 'http://schemas.openxmlformats.org/package/2006/relationships';
  var REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var COLS = 'ABCDEFGH'.split('');
  var FIELDS = ['date', 'nick', 'uid', 'code', 'account', 'product', 'video', 'note'];
  var HEADER_ALIASES = {
    date: ['日期', '时间', '下单日期', '合作日期', '录入日期', '订单日期'],
    nick: ['达人昵称', '昵称', '达人名称', '达人名', '账号名称', '达人'],
    uid: ['达人uid', 'uid', '用户uid', '抖音uid', '达人uid号'],
    code: ['合作码', '合作编号', '合作id'],
    account: ['达人账号', '抖音号', '达人抖音号', '抖音账号', '抖音账户', '达人号', '账号', '帐号'],
    product: ['商品名称', '商品', '产品名称', '产品'],
    video: ['是否出视频', '出视频', '是否视频', '视频'],
    note: ['备注', '备注说明', '说明']
  };

  function kids(el, name) {
    var out = [];
    if (!el) return out;
    for (var i = 0; i < el.children.length; i++) {
      if (el.children[i].localName === name) out.push(el.children[i]);
    }
    return out;
  }
  function firstChild(el, name) { return kids(el, name)[0] || null; }
  function children(el) { return Array.prototype.slice.call(el.children || []); }

  function colIdx(col) {
    var n = 0;
    for (var i = 0; i < col.length; i++) n = n * 26 + (col.charCodeAt(i) - 64);
    return n;
  }
  function colLetter(idx) {
    var s = '';
    while (idx > 0) { var rem = (idx - 1) % 26; s = String.fromCharCode(65 + rem) + s; idx = Math.floor((idx - 1) / 26); }
    return s;
  }
  function normHeader(v) {
    v = (v || '').trim().toLowerCase().replace(/[（(].*?[）)]/g, '');
    return v.replace(/[\s_\-:：/]+/g, '');
  }

  function parseXml(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    var err = doc.getElementsByTagName('parsererror');
    if (err && err.length) throw new Error('XML 解析失败');
    return doc.documentElement;
  }
  function serializeXml(root) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + new XMLSerializer().serializeToString(root);
  }
  function decoder() { return new TextDecoder('utf-8'); }

  // ---------- 定位工作表与共享字符串 ----------
  async function resolveSheetPath(files) {
    var wbText = await textOf(files, 'xl/workbook.xml');
    var relText = await textOf(files, 'xl/_rels/workbook.xml.rels');
    if (wbText && relText) {
      try {
        var wb = parseXml(wbText), rels = parseXml(relText);
        var sheet = firstChild(firstChild(wb, 'sheets'), 'sheet');
        var rid = sheet && (sheet.getAttributeNS(REL_NS, 'id') || sheet.getAttribute('r:id'));
        var map = {};
        children(rels).forEach(function (r) { if (r.localName === 'Relationship') map[r.getAttribute('Id')] = r.getAttribute('Target'); });
        var target = (map[rid] || 'worksheets/sheet1.xml').replace(/^\//, '');
        if (target.indexOf('xl/') !== 0) target = 'xl/' + target;
        if (files[target]) return target;
      } catch (e) {}
    }
    if (files['xl/worksheets/sheet1.xml']) return 'xl/worksheets/sheet1.xml';
    for (var k in files) if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) return k;
    throw new Error('找不到工作表（不是有效的 xlsx）');
  }

  function sharedStringsFromText(txt) {
    if (!txt) return [];
    var root = parseXml(txt), out = [];
    kids(root, 'si').forEach(function (si) {
      var parts = [];
      (function walk(n) { children(n).forEach(function (c) { if (c.localName === 't') parts.push(c.textContent || ''); else walk(c); }); })(si);
      out.push(parts.join(''));
    });
    return out;
  }

  function cellText(c, strings) {
    var t = c.getAttribute('t');
    if (t === 'inlineStr') {
      var is = firstChild(c, 'is');
      if (!is) return '';
      var parts = [];
      (function walk(n) { children(n).forEach(function (ch) { if (ch.localName === 't') parts.push(ch.textContent || ''); else walk(ch); }); })(is);
      return parts.join('');
    }
    var v = firstChild(c, 'v');
    if (!v || v.textContent == null) return '';
    if (t === 's') {
      var idx = parseInt(v.textContent, 10);
      return strings[idx] == null ? '' : strings[idx];
    }
    return v.textContent;
  }

  function rowNo(row, fallback) {
    var r = parseInt(row.getAttribute('r'), 10);
    return isNaN(r) ? fallback : r;
  }
  function sheetRows(root) {
    var sd = firstChild(root, 'sheetData');
    if (!sd) return [];
    var out = [];
    kids(sd, 'row').forEach(function (row, i) { out.push({ no: rowNo(row, i + 1), el: row }); });
    out.sort(function (a, b) { return a.no - b.no; });
    return out;
  }
  function cellCol(c) {
    var m = /^([A-Z]+)/.exec(c.getAttribute('r') || '');
    return m ? m[1] : '';
  }
  function rowValues(row, strings) {
    var vals = {};
    kids(row, 'c').forEach(function (c) { var col = cellCol(c); if (col) vals[col] = cellText(c, strings); });
    return vals;
  }
  function rowStyles(row) {
    var out = {};
    kids(row, 'c').forEach(function (c) { var col = cellCol(c); if (col) out[col] = c.getAttribute('s'); });
    return out;
  }

  function headerMap(headerVals) {
    var found = {}, used = {};
    Object.keys(headerVals).forEach(function (col) {
      var n = normHeader(headerVals[col]);
      if (!n) return;
      for (var f in HEADER_ALIASES) {
        if (!(f in found) && HEADER_ALIASES[f].indexOf(n) >= 0) { found[f] = col; used[col] = 1; break; }
      }
    });
    if (Object.keys(found).length < FIELDS.length) {
      var pairs = [];
      FIELDS.forEach(function (f) {
        if (f in found) return;
        Object.keys(headerVals).forEach(function (col) {
          if (used[col]) return;
          var n = normHeader(headerVals[col]);
          HEADER_ALIASES[f].forEach(function (a) { if (a && n.indexOf(a) >= 0) pairs.push([a.length, f, col]); });
        });
      });
      pairs.sort(function (a, b) { return b[0] - a[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
      pairs.forEach(function (p) {
        if (!(p[1] in found) && !used[p[2]]) { found[p[1]] = p[2]; used[p[2]] = 1; }
      });
    }
    FIELDS.forEach(function (f, i) {
      if (!(f in found) && !used[COLS[i]]) { found[f] = COLS[i]; used[COLS[i]] = 1; }
    });
    return found;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function asDate(s) {
    if (!s) return null;
    var m = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(String(s));
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }
  function serialToIso(v) {
    if (!/^\d+(\.\d+)?$/.test(String(v).trim())) return null;
    var f = parseFloat(v);
    if (!(f >= 1 && f <= 2958465)) return null;
    var dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(f) * 86400000);
    return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
  }
  function isoToSerial(iso) {
    var p = iso.split('-').map(Number);
    return Math.round((Date.UTC(p[0], p[1] - 1, p[2]) - Date.UTC(1899, 11, 30)) / 86400000);
  }

  // ---------- 读文件 ----------
  async function loadBook(buf) {
    var zip = await JSZip.loadAsync(buf);
    var files = {};
    var names = [];
    zip.forEach(function (path, file) { if (!file.dir) { files[path] = file; names.push(path); } });
    return { zip: zip, files: files, names: names };
  }
  async function textOf(files, path) {
    var f = files[path];
    return f ? await f.async('string') : null;
  }

  async function readTable(buf) {
    var book = await loadBook(buf);
    var sheetPath = await resolveSheetPath(book.files);
    var sharedTxt = await textOf(book.files, 'xl/sharedStrings.xml');
    var strings = [];
    if (sharedTxt) {
      var sroot = parseXml(sharedTxt);
      var tmp = {};
      kids(sroot, 'si').forEach(function (si, i) {
        var parts = [];
        (function walk(n) { children(n).forEach(function (c) { if (c.localName === 't') parts.push(c.textContent || ''); else walk(c); }); })(si);
        strings.push(parts.join(''));
      });
    }
    var sheetTxt = await textOf(book.files, sheetPath);
    if (!sheetTxt) throw new Error('找不到工作表 XML');
    var root = parseXml(sheetTxt);
    var all = sheetRows(root);
    var headerVals = {};
    for (var i = 0; i < all.length; i++) if (all[i].no === 1) { headerVals = rowValues(all[i].el, strings); break; }
    var colMap = headerMap(headerVals);
    var rows = [];
    all.forEach(function (r) {
      if (r.no < 2) return;
      var vals = rowValues(r.el, strings), d = {}, any = false;
      FIELDS.forEach(function (f) {
        var v = (vals[colMap[f]] || '').trim();
        if (f === 'date' && v) {
          var iso = asDate(v) || serialToIso(v);
          if (iso) v = iso;
        }
        if (v) any = true;
        d[f] = v;
      });
      if (any) rows.push(d);
    });
    return { rows: rows, total: rows.length, colMap: colMap };
  }

  // ---------- 样式辅助 ----------
  function elKey(el) {
    if (!el) return null;
    var attrs = [];
    for (var i = 0; i < el.attributes.length; i++) attrs.push([el.attributes[i].name, el.attributes[i].value]);
    attrs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
    var k = [el.localName || el.nodeName, attrs];
    children(el).forEach(function (c) { k.push(elKey(c)); });
    return JSON.stringify(k);
  }

  function loadStyleCtx(files, styleDocText) {
    if (!styleDocText) return null;
    var root;
    try { root = parseXml(styleDocText); } catch (e) { return null; }
    var xfsEl = firstChild(root, 'cellXfs');
    var bordersEl = firstChild(root, 'borders');
    if (!xfsEl || !bordersEl) return null;
    var numfmts = {};
    var nf = firstChild(root, 'numFmts');
    if (nf) kids(nf, 'numFmt').forEach(function (n) { numfmts[parseInt(n.getAttribute('numFmtId'), 10)] = n.getAttribute('formatCode') || ''; });
    return { root: root, xfsEl: xfsEl, bordersEl: bordersEl, xfs: kids(xfsEl, 'xf'), borders: kids(bordersEl, 'border'), numfmts: numfmts };
  }
  function borderOf(ctx, s) {
    var xf = ctx.xfs[parseInt(s, 10)];
    if (!xf) return null;
    var bid = parseInt(xf.getAttribute('borderId') || '0', 10);
    return ctx.borders[bid] || null;
  }
  function bottomSig(ctx, s) {
    if (!ctx || s == null) return null;
    var b = borderOf(ctx, s);
    if (!b) return null;
    var bottom = firstChild(b, 'bottom');
    if (!bottom) return null;
    var st = bottom.getAttribute('style');
    if (!st || st === 'none') return null;
    return elKey(bottom);
  }
  function styleIsDate(ctx, s) {
    if (!ctx || s == null) return true;
    var xf = ctx.xfs[parseInt(s, 10)];
    if (!xf) return false;
    var nid = parseInt(xf.getAttribute('numFmtId') || '0', 10);
    if ([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47].indexOf(nid) >= 0) return true;
    var code = ctx.numfmts[nid] || '';
    return !!code && /[yd]/i.test(code) && /m/i.test(code);
  }
  function borderWithBottom(baseBorder, bottomSrc) {
    var order = ['left', 'right', 'top', 'bottom', 'diagonal'];
    var map = {};
    children(baseBorder).forEach(function (ch) { map[ch.localName] = ch; });
    map.bottom = bottomSrc.cloneNode(true);
    var ne = document.createElementNS(NS, 'border');
    for (var i = 0; i < baseBorder.attributes.length; i++) ne.setAttribute(baseBorder.attributes[i].name, baseBorder.attributes[i].value);
    order.forEach(function (side) { if (map[side]) ne.appendChild(map[side].cloneNode(true)); });
    return ne;
  }
  function ensureXfWithOuterBottom(ctx, baseS, outerBottom) {
    var baseXf = ctx.xfs[parseInt(baseS, 10)];
    var baseBorder = borderOf(ctx, baseS);
    if (!baseBorder) return baseS;
    var newBorder = borderWithBottom(baseBorder, outerBottom);
    var nk = elKey(newBorder), newBid = -1;
    for (var i = 0; i < ctx.borders.length; i++) if (elKey(ctx.borders[i]) === nk) { newBid = i; break; }
    if (newBid < 0) {
      newBid = ctx.borders.length;
      ctx.bordersEl.appendChild(newBorder);
      ctx.bordersEl.setAttribute('count', String(ctx.borders.length + 1));
      ctx.borders.push(newBorder);
    }
    var newXf = baseXf.cloneNode(true);
    newXf.setAttribute('borderId', String(newBid));
    if (newXf.hasAttribute('applyBorder')) newXf.setAttribute('applyBorder', '1');
    var xk = elKey(newXf);
    for (var j = 0; j < ctx.xfs.length; j++) if (elKey(ctx.xfs[j]) === xk) return String(j);
    var idx = ctx.xfs.length;
    ctx.xfsEl.appendChild(newXf);
    ctx.xfsEl.setAttribute('count', String(ctx.xfs.length + 1));
    ctx.xfs.push(newXf);
    return String(idx);
  }

  function cleanText(v) {
    return String(v == null ? '' : v).replace(/[\t\r\n]/g, ' ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
  }

  // ---------- 追加并生成新文件 ----------
  async function appendRows(buf, rows) {
    if (!rows || !rows.length) throw new Error('没有要追加的行');
    var book = await loadBook(buf);
    var sheetPath = await resolveSheetPath(book.files);
    var sheetTxt = await textOf(book.files, sheetPath);
    var stringsTxt = await textOf(book.files, 'xl/sharedStrings.xml');
    var strings = [];
    if (stringsTxt) {
      var sroot = parseXml(stringsTxt);
      kids(sroot, 'si').forEach(function (si) {
        var parts = [];
        (function walk(n) { children(n).forEach(function (c) { if (c.localName === 't') parts.push(c.textContent || ''); else walk(c); }); })(si);
        strings.push(parts.join(''));
      });
    }
    var sheetRoot = parseXml(sheetTxt);
    var sheetData = firstChild(sheetRoot, 'sheetData');
    if (!sheetData) throw new Error('表格结构异常：找不到 sheetData');
    var all = sheetRows(sheetRoot);
    if (!all.length) throw new Error('表格是空的，找不到表头和数据行');
    var rowMap = {};
    all.forEach(function (r) { rowMap[r.no] = r.el; });
    var headerVals = rowMap[1] ? rowValues(rowMap[1], strings) : {};
    var colMap = headerMap(headerVals);

    // 最后有内容的行
    var lastR = 1, oldCount = 0, dataRows = [];
    var mappedCols = {};
    Object.keys(colMap).forEach(function (f) { mappedCols[colMap[f]] = 1; });
    all.forEach(function (r) {
      if (r.no < 2) return;
      var vals = rowValues(r.el, strings);
      var has = false;
      FIELDS.forEach(function (f) { if ((vals[colMap[f]] || '').trim()) has = true; });
      if (!has) Object.keys(vals).forEach(function (c) { if (!mappedCols[c] && (vals[c] || '').trim()) has = true; });
      if (has) { lastR = r.no; oldCount++; dataRows.push(r.no); }
    });
    if (!dataRows.length) throw new Error('表格里只有表头，还没有数据行，无法套用现有行样式');

    // 删掉尾部空行
    all.forEach(function (r) { if (r.no > lastR && r.el.parentNode === sheetData) sheetData.removeChild(r.el); });
    dataRows = dataRows.filter(function (n) { return n <= lastR; });

    var styleTxt = await textOf(book.files, 'xl/styles.xml');
    var styleCtx = loadStyleCtx(book.files, styleTxt);
    var stylesByRow = {};
    dataRows.forEach(function (rn) { stylesByRow[rn] = rowStyles(rowMap[rn]); });

    var allColsSet = {};
    Object.keys(colMap).forEach(function (f) { allColsSet[colMap[f]] = 1; });
    dataRows.forEach(function (rn) { Object.keys(stylesByRow[rn]).forEach(function (c) { allColsSet[c] = 1; }); });
    var allCols = Object.keys(allColsSet).sort(function (a, b) { return colIdx(a) - colIdx(b); });
    var colToField = {};
    Object.keys(colMap).forEach(function (f) { if (!(colMap[f] in colToField)) colToField[colMap[f]] = f; });

    var interiorRows = dataRows.filter(function (rn) { return rn < lastR; });
    var interiorStyles = {}, interiorAttrib = {};
    [0, 1].forEach(function (parity) {
      var cands = interiorRows.slice().reverse().filter(function (rn) { return rn % 2 === parity; });
      if (!cands.length) cands = interiorRows.slice().reverse();
      if (cands.length) {
        var base = rowMap[cands[0]];
        var at = {};
        for (var i = 0; i < base.attributes.length; i++) at[base.attributes[i].name] = base.attributes[i].value;
        interiorAttrib[parity] = at;
        interiorStyles[parity] = Object.assign({}, stylesByRow[cands[0]]);
      }
    });
    function interiorStyle(parity, col) {
      if (!Object.keys(interiorStyles).length) return stylesByRow[lastR][col];
      var a = interiorStyles[parity] || {}, b = interiorStyles[1 - parity] || {};
      return a[col] != null ? a[col] : b[col];
    }

    // 外框底边检测
    var outerBottoms = {}, hasOuter = false;
    var lastParity = lastR % 2;
    if (styleCtx && Object.keys(interiorStyles).length) {
      allCols.forEach(function (col) {
        var finS = stylesByRow[lastR][col];
        var baseS = interiorStyle(lastParity, col);
        if (finS == null || baseS == null) return;
        var finBottom = bottomSig(styleCtx, finS);
        if (finBottom != null && finBottom !== bottomSig(styleCtx, baseS)) {
          var fb = borderOf(styleCtx, finS);
          var bottomEl = fb ? firstChild(fb, 'bottom') : null;
          if (bottomEl) { outerBottoms[col] = bottomEl; hasOuter = true; }
        }
      });
    }

    var finalStyles = {};
    if (hasOuter) {
      kids(rowMap[lastR], 'c').forEach(function (c) {
        var col = cellCol(c);
        if (!col) return;
        var baseS = interiorStyle(lastParity, col);
        if (baseS != null) c.setAttribute('s', String(baseS));
      });
      [0, 1].forEach(function (parity) {
        finalStyles[parity] = {};
        allCols.forEach(function (col) {
          var baseS = interiorStyle(parity, col);
          if (baseS == null) return;
          finalStyles[parity][col] = outerBottoms[col] != null
            ? ensureXfWithOuterBottom(styleCtx, baseS, outerBottoms[col])
            : baseS;
        });
      });
    }
    function styleFor(parity, col, isFinal) {
      if (isFinal && hasOuter && finalStyles[parity] && finalStyles[parity][col] != null) return finalStyles[parity][col];
      return interiorStyle(parity, col);
    }

    // 生成新行
    var newR = lastR;
    rows.forEach(function (row, i) {
      newR = lastR + 1 + i;
      var parity = newR % 2;
      var isFinal = i === rows.length - 1;
      var attrib = Object.assign({}, interiorAttrib[parity] || interiorAttrib[1 - parity] || (function () {
        var at = {}; var base = rowMap[lastR];
        for (var k = 0; k < base.attributes.length; k++) at[base.attributes[k].name] = base.attributes[k].value;
        return at;
      })());
      attrib.r = String(newR);
      var rowEl = document.createElementNS(NS, 'row');
      Object.keys(attrib).forEach(function (k) { rowEl.setAttribute(k, attrib[k]); });
      allCols.forEach(function (col) {
        var field = colToField[col];
        var val = field ? cleanText(row[field]) : '';
        var s = styleFor(parity, col, isFinal);
        var cEl = document.createElementNS(NS, 'c');
        cEl.setAttribute('r', col + newR);
        if (s != null) cEl.setAttribute('s', String(s));
        if (!val) { rowEl.appendChild(cEl); return; }
        if (field === 'date') {
          var iso = asDate(val);
          if (iso && styleIsDate(styleCtx, s)) {
            var vEl = document.createElementNS(NS, 'v');
            vEl.textContent = String(isoToSerial(iso));
            cEl.appendChild(vEl);
            rowEl.appendChild(cEl);
            return;
          }
        }
        cEl.setAttribute('t', 'inlineStr');
        var isEl = document.createElementNS(NS, 'is');
        var tEl = document.createElementNS(NS, 't');
        tEl.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        tEl.textContent = val;
        isEl.appendChild(tEl);
        cEl.appendChild(isEl);
        rowEl.appendChild(cEl);
      });
      sheetData.appendChild(rowEl);
    });

    // dimension / autoFilter
    var endCol = allCols.length ? allCols[allCols.length - 1] : 'H';
    var dim = firstChild(sheetRoot, 'dimension');
    var oldDim = (dim && dim.getAttribute('ref')) || '';
    var dm = /^([A-Z]+)\d+(?::([A-Z]+)\d+)?$/.exec(oldDim);
    if (dm) {
      var dc = dm[2] || dm[1];
      if (colIdx(dc) > colIdx(endCol)) endCol = dc;
    }
    var af = firstChild(sheetRoot, 'autoFilter');
    if (af) {
      var ref = af.getAttribute('ref') || '';
      var am = /^([A-Z]+\d+):([A-Z]+)(\d+)$/.exec(ref);
      if (am) {
        if (colIdx(am[2]) > colIdx(endCol)) endCol = am[2];
        af.setAttribute('ref', am[1] + ':' + am[2] + newR);
      } else {
        var am1 = /^([A-Z]+\d+)$/.exec(ref);
        if (am1) af.setAttribute('ref', am1[1] + ':' + endCol + newR);
      }
    }
    var dimRef = 'A1:' + endCol + newR;
    if (dim) dim.setAttribute('ref', dimRef);
    else {
      dim = document.createElementNS(NS, 'dimension');
      dim.setAttribute('ref', dimRef);
      var insertAt = 0;
      children(sheetRoot).forEach(function (ch, idx) {
        if (['sheetPr', 'sheetViews', 'sheetFormatPr', 'cols'].indexOf(ch.localName) >= 0) insertAt = idx + 1;
      });
      sheetRoot.insertBefore(dim, sheetRoot.children[insertAt] || null);
    }

    book.zip.file(sheetPath, serializeXml(sheetRoot));
    if (styleCtx && hasOuter) book.zip.file('xl/styles.xml', serializeXml(styleCtx.root));
    var out = await book.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    return { data: out, appended: rows.length, total: oldCount + rows.length };
  }

  global.XlsxLite = { readTable: readTable, appendRows: appendRows };
})(window);
