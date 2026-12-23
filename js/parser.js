/* 订单文字解析（从 parser.py 逐条移植到浏览器端；另含收货信息：地址 / 电话 / 收件人） */
(function (global) {
  'use strict';

  var TS_RE = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/;
  var BRACKET_MAP = { '〔': '【', '〕': '】', '［': '【', '］': '】', '（': '(', '）': ')', '「': '【', '」': '】', '(': '(', ')': ')' };
  var FW_DIGITS = '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ：';
  var FW_ASCII = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:';
  var FW_MAP = {};
  for (var fi = 0; fi < FW_DIGITS.length; fi++) FW_MAP[FW_DIGITS[fi]] = FW_ASCII[fi];

  var ALIASES = {
    nick: ['抖音昵称', '达人昵称', '账号昵称', '抖音名字', '抖音名称', '抖音名', '抖音', '昵称', '达人', '账号名称'],
    account: ['抖音账号', '抖音账户', '抖音号', '达人号', '抖音ID', '抖音id', '账号', '帐号'],
    uid: ['抖音UID', '抖音uid', '用户uid', '用户UID', 'UserId', 'uid', 'UID', 'Uid'],
    code: ['合作码', '合作编号', '合作ID', '合作id']
  };
  var ALL_ALIASES = [];
  Object.keys(ALIASES).forEach(function (k) { ALIASES[k].forEach(function (a) { ALL_ALIASES.push(a); }); });
  ALL_ALIASES.sort(function (a, b) { return b.length - a.length; });

  var UID_FALLBACK_RE = /(?:uid|用户uid|userid)\s*[:：]?\s*(\d{8,30})/i;
  var CODE_FALLBACK_RE = /(?:合作码|合作id|合作编号)\s*[:：]?\s*([A-Za-z0-9_-]{4,64})/i;
  var LABEL_SPLIT_RE = /(?=(?:抖音昵称|抖音名称|抖音名字|抖音UID|抖音uid|抖音账号|抖音账户|抖音id|抖音ID|抖音号|达人昵称|账号昵称|合作码|合作编号|合作ID|合作id|账号名称|昵称|账号|帐号|uid)[:：])/i;

  function mapChars(t, map) {
    var out = '';
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      out += (map[c] !== undefined ? map[c] : c);
    }
    return out;
  }

  function norm(t) {
    t = (t || '').replace(/[\u200b\u200c\u200d\u2060\ufeff\u00ad]/g, '').replace(/\u00a0/g, ' ').replace(/\u3000/g, ' ');
    t = mapChars(t, FW_MAP);
    return t.replace(/[ \t]+/g, ' ').trim();
  }

  function hasCJKOrLetter(s) { return /[\u4e00-\u9fa5A-Za-z]/.test(s); }

  function productOf(line) {
    var t = mapChars(norm(line), BRACKET_MAP);
    var m = t.match(/^[【\[(]\s*([^】\])]{1,32}?)\s*[】\])]\s*(\d{1,3})?\s*(?:袋|盒|瓶|份|箱|包|个|支|件|罐|桶|提|组|套|斤|克|千克|kg|g)?\s*$/i);
    if (!m) return null;
    var inner = m[1];
    var bad = ['收件', '地址', '电话', '手机', '驿站', '联系', '备注', '姓名', '签名'];
    for (var i = 0; i < bad.length; i++) if (inner.indexOf(bad[i]) >= 0) return null;
    // OCR 常把加号认成汉字“十”
    inner = inner.replace(/([\u4e00-\u9fa5])十(?=[0-9\u4e00-\u9fa5])/g, '$1+');
    var parts = inner.split(/[+＋]/);
    var out = [];
    for (var j = 0; j < parts.length; j++) {
      var p = parts[j].replace(/^[0-9０-９\s]+/, '').trim();
      if (p) out.push(p);
    }
    if (!out.length) return null;
    if (!hasCJKOrLetter(out.join(''))) return null;
    return { name: out.join('+'), qty: m[2] || '' };
  }

  function classify(label) {
    var l = (label || '').replace(/ /g, '').toLowerCase();
    if (!l) return null;
    var n = l.replace(/1/g, 'i').replace(/l/g, 'i');
    if (n.indexOf('uid') >= 0 || n === 'ui' || n === 'ud' || n === 'userid') return 'uid';
    for (var kind in ALIASES) {
      var names = ALIASES[kind];
      for (var i = 0; i < names.length; i++) {
        if (l === names[i].replace(/ /g, '').toLowerCase()) return kind;
      }
    }
    if (l.indexOf('码') >= 0 && !/号码|电话|手机|联系|收件/.test(l)) return 'code';
    if ((l.indexOf('合作') >= 0 || l.indexOf('编号') >= 0) && l.indexOf('码') < 0) return 'code';
    if (/昵称|名称|抖音名/.test(l)) return 'nick';
    if (/音号/.test(l) || /音id/.test(l) || l.indexOf('抖音号') >= 0 || (l.indexOf('抖音') >= 0 && l.indexOf('名') < 0)) return 'account';
    if (l === '账号' || l === '帐号' || /账号$/.test(l) || /账户$/.test(l)) return 'account';
    return null;
  }

  function splitLv(t) {
    t = norm(t);
    var ci = t.indexOf(':');
    if (ci >= 0) return [t.slice(0, ci).trim(), t.slice(ci + 1).trim()];
    var low = t.toLowerCase();
    for (var i = 0; i < ALL_ALIASES.length; i++) {
      var p = ALL_ALIASES[i];
      if (low.indexOf(p.toLowerCase()) === 0) return [p, t.slice(p.length).trim()];
    }
    var extra = ['粉丝账号', '抖音昵称', '账号名称'];
    for (var k = 0; k < extra.length; k++) {
      if (t.indexOf(extra[k]) === 0) return [extra[k], t.slice(extra[k].length).trim()];
    }
    var m = t.match(/^u(?:id|ld|1d)\s*(.+)$/i);
    if (m) return ['UID', m[1].trim()];
    return ['', t];
  }

  function fixDigits(v) {
    return (v || '').replace(/[Oo]/g, '0').replace(/[Il丨|]/g, '1');
  }
  function digits(v) {
    v = fixDigits(v);
    var m = v.match(/\d{8,30}/) || v.match(/\d{5,30}/);
    return m ? m[0] : '';
  }
  function codeOf(v) {
    v = (v || '').trim();
    var d = digits(v);
    var stripped = fixDigits(v).replace(/[\s\-_]/g, '');
    if (d && /^\d+$/.test(stripped)) return d;
    var m = v.replace(/ /g, '').match(/[A-Za-z0-9_-]{4,64}/);
    return m ? m[0] : '';
  }
  function accountOf(v) {
    v = (v || '').replace(/ /g, '');
    var m = v.match(/^[A-Za-z0-9_.\-]{3,40}/);
    return m ? m[0] : '';
  }

  function expandLine(t) {
    var colons = 0;
    for (var i = 0; i < t.length; i++) if (t[i] === ':' || t[i] === '：') colons++;
    if (colons <= 1) return [t];
    var parts = t.split(LABEL_SPLIT_RE).map(function (x) { return x.trim(); }).filter(function (x) { return !!x; });
    return parts.length ? parts : [t];
  }

  function stripSender(t) {
    var m = t.match(/^([^:：]{1,24})\s*[:：]\s*(.+)$/);
    if (!m) return t;
    var pre = m[1].trim(), rest = m[2].trim();
    if (!rest || !pre) return t;
    if (classify(splitLv(pre + ':x')[0])) return t;
    if (TS_RE.test(rest) || productOf(rest)) return rest;
    var label = splitLv(rest)[0];
    if (classify(label)) return rest;
    return t;
  }

  var SKIP_KEYS = ['地址', '收件', '收货', '收样', '电话', '手机', '联系', '所在地区', '详细地址', '售价', '运费', '备注', '签名', '姓名'];

  // ---- 收货信息（地址 / 电话 / 收件人）：只用于小窗口核对和识别反馈，不写进目标表格 ----
  var PHONE_RE = /(?:\+?86[-\s]?)?(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4})/;
  var PHONE_CUT_RE = /(?:\+?86[-\s]?)?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/;
  var ADDR_RE = /省|自治区|特别行政区|市|区|县|镇|乡|街道|路|街|巷|号|栋|单元|楼|层|室|小区|大厦|广场|花园|村|大学|学院|学校|校区|公司|门牌|北门|南门|东门|西门|驿站|代收点|自提点/;
  var RECIP_LABEL_RE = /(?:收货信息|收件信息|收件人|收货人|联系人|收件姓名|姓名)\s*[:：]?\s*/;
  var ADDR_LABEL_RE = /(?:收货地址|收件地址|详细地址|所在地区|地址)\s*[:：]?\s*/;
  var PHONE_LABEL_RE = /(?:联系电话|手机号码|手机号|联系方式|电话|手机)\s*[:：]?\s*/;
  var RECIP_BAD_RE = /电话|手机|地址|收件|收货|联系人|备注|抖音|UID|合作|驿站|快递|已交付|未交付|已发|未发|视频/;

  function trimPunct(s) {
    return (s || '').replace(/^[\s,，。；;:：、\-]+|[\s,，。；;:：、\-]+$/g, '').trim();
  }
  function validRecipient(s) {
    s = trimPunct(s);
    if (!s || s.length > 20) return '';
    if (!hasCJKOrLetter(s)) return '';
    if (/\d/.test(s)) return '';
    if (ADDR_RE.test(s)) return '';
    if (RECIP_BAD_RE.test(s)) return '';
    return s;
  }
  function phoneOf(t) {
    var m = t.match(PHONE_RE);
    if (m) return fixDigits(m[1]).replace(/[-\s]/g, '');
    var lab = t.match(PHONE_LABEL_RE);
    var src = lab ? t.slice(lab.index + lab[0].length) : t;
    var l = src.match(/(?:^|\D)(0\d{2,3}[-\s]?\d{7,8})(?:\D|$)/);
    if (l) return fixDigits(l[1]).replace(/[-\s]/g, '');
    if (lab) {
      var num = src.match(/\d[\d-\s]{6,15}\d/);
      if (num) return fixDigits(num[0]).replace(/[-\s]/g, '');
    }
    return '';
  }
  function recipOf(t, phone) {
    var m = t.match(RECIP_LABEL_RE);
    if (m) {
      var v = t.slice(m.index + m[0].length);
      v = v.split(PHONE_CUT_RE)[0];
      v = v.replace(/\s*(?:地址|收货地址|收件地址|电话|手机|联系电话|抖音号|UID|合作码)\s*[:：].*$/i, '');
      v = trimPunct(v);
      var one = v.split(/[\s,，、;；]+/)[0] || '';
      var ok = validRecipient(one);
      if (ok) return ok;
    }
    if (phone) {
      var s = trimPunct(t.replace(PHONE_CUT_RE, ' '));
      s = trimPunct(s.replace(/^(?:收件人|收货人|联系人|收件姓名|姓名)\s*[:：]?\s*/, ''));
      if (s && !ADDR_RE.test(s)) {
        var first = s.split(/[\s,，、;；]+/)[0] || '';
        var ok2 = validRecipient(first);
        if (ok2) return ok2;
      }
    }
    return '';
  }
  function cleanAddr(v) {
    return trimPunct((v || '').replace(PHONE_CUT_RE, ' ').replace(/\s+/g, ' '));
  }
  function addrOf(t, phone, rc) {
    var m = t.match(ADDR_LABEL_RE);
    if (m) {
      var v = t.slice(m.index + m[0].length);
      v = v.replace(/\s*(?:收件人|收货人|联系人|姓名|电话|手机|联系电话)\s*[:：].*$/, '');
      if (rc) v = v.replace(new RegExp('\\s*' + rc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$'), '');
      return cleanAddr(v);
    }
    var lv = splitLv(t);
    if (lv[0] && !/收件|收货|联系人|姓名|电话|手机|联系/.test(lv[0])) return '';
    var s = t.replace(RECIP_LABEL_RE, '').replace(PHONE_LABEL_RE, '');
    s = cleanAddr(s);
    if (rc && s.indexOf(rc) === 0) s = trimPunct(s.slice(rc.length));
    if (s.length >= 6 && ADDR_RE.test(s)) return s;
    return '';
  }

  // 没写“抖音昵称：”时，从没有标签的短行里猜昵称：
  // 例如微信里常见的写法是「产品行」下一行直接写名字（权Sir），再下面是 抖音号 / UID / 名字+手机号 / 地址
  var NICK_ADDR_RE = /省|市|区|县|镇|乡|街道|路|号|栋|单元|楼|层|室|小区|大厦|广场|花园|村|大学|学院|学校|校区|公司|门牌|北门|南门|东门|西门/;
  var NICK_BAD_RE = /已交付|未交付|已出|未出|已发|未发|视频|补发|重发|寄出|签收|收件|收货|电话|手机|联系|地址|备注|姓名|签名|驿站|快递|淘宝|拼多多|抖音|快手|小红书|截图|谢谢|收到|微信|主页|链接|http|www\.|\.com|\.cn/;
  function guessNick(lines) {
    var cands = [];
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i];
      var lv = splitLv(t);
      if (lv[0]) continue;                      // 带标签的行（含不认识的标签）不参与
      var s = t
        .replace(new RegExp(TS_RE.source, 'g'), ' ')
        .replace(/(?:\+?86[-\s]?)?1[3-9]\d{9}/g, ' ')   // 去掉手机号（如“权sir 17791269591”）
        .replace(/^[，,。；;、\s]+|[，,。；;、!！?？\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!s || s.length > 24) continue;
      if (/\d/.test(s)) continue;               // 还带数字的不要
      if (!hasCJKOrLetter(s)) continue;
      if (s.indexOf('【') >= 0 || s.indexOf('[') >= 0) continue;
      if (NICK_BAD_RE.test(s)) continue;
      if (NICK_ADDR_RE.test(s) && s.length >= 5) continue;  // 地址类（6 字以上且带省市区路号等）
      cands.push(s);
    }
    return cands.length ? cands[0] : '';
  }

  function parseBlock(lines) {
    var out = { nick: '', uid: '', code: '', account: '', addr: '', phone: '', recipient: '' };
    var kept = [];
    for (var i = 0; i < lines.length; i++) {
      var t = norm(lines[i]);
      if (!t) continue;
      // 收货信息：电话 / 收件人 / 地址（每单各取一条，地址可分多行拼接）
      var ph = phoneOf(t);
      if (ph && !out.phone) out.phone = ph;
      var rc = recipOf(t, ph);
      if (rc && !out.recipient) out.recipient = rc;
      var ad = addrOf(t, ph, rc);
      if (ad) {
        if (!out.addr) out.addr = ad;
        else if (out.addr.indexOf(ad) < 0 && ad.indexOf(out.addr) < 0) out.addr += ' ' + ad;
      }
      var subs = expandLine(t);
      for (var s = 0; s < subs.length; s++) {
        var sub = subs[s];
        var skip = false;
        for (var k = 0; k < SKIP_KEYS.length; k++) if (sub.indexOf(SKIP_KEYS[k]) >= 0) { skip = true; break; }
        if (skip) continue;
        kept.push(sub);
        var lv = splitLv(sub);
        var kind = classify(lv[0]);
        if (kind === 'uid') {
          var d = digits(lv[1]);
          if (d) out.uid = d;
        } else if (kind === 'code') {
          var c = codeOf(lv[1]);
          if (c) out.code = c;
        } else if (kind === 'account') {
          var a = accountOf(lv[1]);
          if (a) out.account = a;
          else if (/[\u4e00-\u9fa5]/.test(lv[1]) && !out.nick) out.nick = lv[1].trim();
        } else if (kind === 'nick') {
          var v = lv[1].trim().replace(/^[，,]+|[，,]+$/g, '');
          if (v) out.nick = v;
        }
      }
    }
    if (!out.nick) out.nick = guessNick(kept);
    if (!out.uid || !out.code) {
      var joined = kept.join('\n');
      if (!out.uid) {
        var mu = joined.match(UID_FALLBACK_RE);
        if (mu) out.uid = mu[1];
      }
      if (!out.code) {
        var mc = joined.match(CODE_FALLBACK_RE);
        if (mc) out.code = mc[1];
      }
    }
    return out;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function validYMD(y, m, d) {
    if (!(y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return '';
    return y + '-' + pad2(m) + '-' + pad2(d);
  }
  function normDate(s) {
    if (!s) return '';
    var m = String(s).match(TS_RE);
    if (!m) return '';
    return validYMD(+m[1], +m[2], +m[3]);
  }

  function parseLines(lines, defaultDate) {
    defaultDate = defaultDate || '';
    var items = [];
    for (var i = 0; i < lines.length; i++) {
      var txt = String((lines[i] && lines[i].text) || '').trim();
      if (!txt) continue;
      txt = stripSender(norm(txt));
      if (!txt) continue;
      items.push({ text: txt, x: +(lines[i].x || 0), y: (lines[i].y === undefined ? i * 20 : +lines[i].y) });
    }
    items.sort(function (a, b) { return a.y - b.y || a.x - b.x; });

    var timestamps = [], blocks = [], orphan = [];
    for (var j = 0; j < items.length; j++) {
      var l = items[j];
      var tm = l.text.match(TS_RE);
      if (tm) {
        var year = +tm[1];
        if (year >= 2000 && year <= 2100) {
          var iso = validYMD(year, +tm[2], +tm[3]);
          if (iso) { timestamps.push({ y: l.y, date: iso }); continue; }
        }
      }
      var p = productOf(l.text);
      if (p) { blocks.push({ product: p.name, qty: p.qty, y: l.y, lines: [] }); continue; }
      if (blocks.length) blocks[blocks.length - 1].lines.push(l.text);
      else orphan.push(l.text);
    }
    // 只有抖音主页分享卡片（没有【商品】行）时：也生成一行，商品留空由人补
    if (!blocks.length) {
      if (orphan.length) blocks.push({ product: '', qty: '', y: 0, lines: orphan, synthetic: true });
    } else if (blocks.length === 1 && !blocks[0].lines.length && orphan.length) {
      // 商品行写在资料后面（资料在前、商品在最后）也能归到同一单
      blocks[0].lines = orphan;
    }

    var def = normDate(defaultDate) || defaultDate || '';
    var rows = [];
    for (var b = 0; b < blocks.length; b++) {
      var blk = blocks[b];
      var date = def;
      if (timestamps.length) {
        var above = timestamps.filter(function (t) { return t.y <= blk.y + 12; });
        date = above.length ? above[above.length - 1].date : def;
      }
      var f = parseBlock(blk.lines);
      if (blk.synthetic && !f.nick && !f.uid && !f.code && !f.account) continue;
      rows.push({
        date: date, nick: f.nick, uid: f.uid, code: f.code,
        account: f.account, product: blk.product,
        addr: f.addr, phone: f.phone, recipient: f.recipient,
        video: '', note: ''
      });
    }
    return rows;
  }

  // ---- 无标签整段信息：前面没有任何“抖音号：/UID：/地址：”之类的名称，自己分辨 9 项 ----
  var LOOSE_ACC_STOP = { uid: 1, id: 1, ok: 1, http: 1, https: 1, www: 1, com: 1, cn: 1, net: 1, html: 1, jpg: 1, png: 1 };
  var LOOSE_PROD_BAD_RE = /收件|地址|电话|手机|驿站|联系|备注|姓名|签名|收货|快递|省|市|区|县|路|街|号|栋|室|小区|门牌|花园|大厦|广场/;
  function looseProduct(t) {
    var p = productOf(t);
    if (p) return { name: p.name, rest: '' };
    var m = t.match(/[【\[(]\s*([^】\])]{1,32}?)\s*[】\])]\s*(\d{1,3})?\s*(?:袋|盒|瓶|份|箱|包|个|支|件|罐|桶|提|组|套)?/);
    if (m) {
      var inner = m[1];
      if (!LOOSE_PROD_BAD_RE.test(inner) && hasCJKOrLetter(inner)) {
        var pr = productOf('【' + inner + '】');
        if (pr) return { name: pr.name, rest: t.replace(m[0], ' ') };
      }
    }
    var m2 = t.match(/^\s*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9+＋]{1,28})\s+(\d{1,3})\s*(?:袋|盒|瓶|份|箱|包|个|支|件|罐|桶|提|组|套)\s*$/);
    if (m2 && !LOOSE_PROD_BAD_RE.test(m2[1])) return { name: m2[1].replace(/＋/g, '+'), rest: '' };
    return null;
  }

  function parseLoose(text, defaultDate) {
    var out = { date: '', nick: '', uid: '', code: '', account: '', product: '', addr: '', phone: '', recipient: '' };
    var s = String(text || '');
    // 1) 日期：先找带年份的，再找 “12月24日”（年份取今年）
    var dm = s.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
    if (dm) {
      var iso = validYMD(+dm[1], +dm[2], +dm[3]);
      if (iso) { out.date = iso; s = s.replace(dm[0], ' '); }
    }
    if (!out.date) {
      var dm2 = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (dm2) {
        var iso2 = validYMD(new Date().getFullYear(), +dm2[1], +dm2[2]);
        if (iso2) { out.date = iso2; s = s.replace(dm2[0], ' '); }
      }
    }
    var nums = [], accs = [], names = [], addrs = [], phone = '';
    var lines = s.split(/\r\n|\n|\r/);
    for (var i = 0; i < lines.length; i++) {
      var t = norm(lines[i]);
      if (!t) continue;
      // 2) 商品：【...】6 / 名称 6件
      var lp = looseProduct(t);
      if (lp) {
        if (lp.name && !out.product) out.product = lp.name;
        t = lp.rest;
        if (!t || !t.trim()) continue;
      }
      // 3) 手机号
      var mm = t.match(/(?:\+?86[-\s]?)?(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4})/);
      if (mm) {
        if (!phone) phone = fixDigits(mm[1]).replace(/[-\s]/g, '');
        t = t.replace(mm[0], ' ');
      }
      // 4) 纯数字长串（UID / 合作码候选）、字母数字短串（账号候选）
      t = t.replace(/\d{8,30}/g, function (d) { nums.push(d); return ' '; });
      t = t.replace(/(^|[\s，,;；、:：])[A-Za-z][A-Za-z0-9_.\-]{2,39}(?=$|[\s，,;；、])/g, function (m, pre) {
        var w = m.slice(pre.length);
        if (!LOOSE_ACC_STOP[w.toLowerCase()]) accs.push(w);
        return pre + ' ';
      });
      t = trimPunct(t.replace(/[，,。;；:：、\s]+/g, ' '));
      if (!t) continue;
      var toks = t.split(' ');
      for (var k = 0; k < toks.length; k++) {
        var tk = trimPunct(toks[k]);
        if (!tk) continue;
        if (ADDR_RE.test(tk) && tk.length >= 5) { addrs.push(tk); continue; }
        if (/^[A-Za-z][A-Za-z0-9_.\-]{2,39}$/.test(tk)) { if (!LOOSE_ACC_STOP[tk.toLowerCase()]) accs.push(tk); continue; }
        var nm = validRecipient(tk);
        if (nm) { names.push(nm); continue; }
        // 含数字的其余片段忽略（多半是数量/编号残片）
      }
    }
    out.phone = phone;
    out.addr = addrs.join(' ');
    if (accs.length) {
      var best = accs[0];
      for (var a = 0; a < accs.length; a++) if (accs[a].length >= 4) { best = accs[a]; break; }
      out.account = best;
    }
    if (nums.length === 1) {
      out.uid = nums[0];
    } else if (nums.length >= 2) {
      var longUid = '';
      for (var n = 0; n < nums.length; n++) if (nums[n].length >= 15) { longUid = nums[n]; break; }
      if (longUid) {
        out.uid = longUid;
        for (n = 0; n < nums.length; n++) if (nums[n] !== longUid) { out.code = nums[n]; break; }
      } else {
        out.uid = nums[0];
        out.code = nums[1];
      }
    }
    var uniq = [];
    for (var q = 0; q < names.length; q++) if (uniq.indexOf(names[q]) < 0) uniq.push(names[q]);
    if (uniq.length === 1) {
      if (out.account || out.uid || out.code) out.nick = uniq[0];
      else out.recipient = uniq[0];
    } else if (uniq.length >= 2) {
      out.nick = uniq[0];
      out.recipient = uniq[1];
    }
    if (!out.date) out.date = normDate(defaultDate) || '';
    return out;
  }

  function textToLines(text) {
    var out = [], y = 0;
    var arr = String(text || '').split(/\r\n|\n|\r/);
    for (var i = 0; i < arr.length; i++) {
      var raw = arr[i].trim();
      if (!raw) { y += 14; continue; }
      out.push({ text: raw, x: 0, y: y });
      y += 20;
    }
    return out;
  }

  global.OrderParser = {
    parseLines: parseLines,
    textToLines: textToLines,
    parseText: function (text, defaultDate) { return parseLines(textToLines(text), defaultDate); },
    parseLoose: parseLoose,
    _internal: { norm: norm, productOf: productOf, splitLv: splitLv, classify: classify, phoneOf: phoneOf, recipOf: recipOf, addrOf: addrOf }
  };
})(window);
