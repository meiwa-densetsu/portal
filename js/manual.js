/*
 * アプリの中の「使い方」（計画 docs/plans/in-app-manual-plan.md）
 *
 * ここにあるのは、開く・探す・再生する仕組みだけ。説明の中身は、ログイン中の権限に合わせてサーバー（manual.get）が返す（公開のファイルには置かない）。
 * 画面のまねは、スクリプトの動かない iframe（sandbox に allow-scripts を付けない）の中に、許した要素・属性だけを作り直して入れる。
 *
 *   MP.manual.open(page) … page（例 'report.html'）の説明を開く。省くと一覧から
 *   MP.manual.button()   … 上の帯の「使い方」
 *   MP.manual.mark()     … 各画面の見出しに「？ 使い方」を付ける
 */
(function () {
  'use strict';
  var MP = window.MP = window.MP || {};
  var PAGE_BUTTONS = true; // 各画面の見出しの「？ 使い方」。false で全部消える（上の帯は残る）
  var SIZE = { sp: [390, 700], pc: [1100, 700] };
  var LABEL = { sp: 'スマホの画面', pc: 'パソコンの画面' };
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var TAGS = /^(div|aside|article|header|main|section|nav|form|fieldset|legend|span|button|a|input|textarea|label|table|caption|thead|tbody|tfoot|tr|td|th|b|br|hr|p|h1|h2|h3|h4|small|details|summary|i|em|strong|ul|ol|li|dl|dt|dd|select|option|dialog|output|progress|time|svg|path|rect|circle|line|polyline|polygon|g|text)$/;
  var ATTRS = /^(class|id|open|disabled|colspan|rowspan|placeholder|type|value|checked|aria-pressed|aria-invalid|viewBox|d|fill|stroke|stroke-width|width|height|x|y|x1|x2|y1|y2|cx|cy|r|points|transform|text-anchor|font-size)$/;
  var cache = null; // { key, book }。その画面のメモリだけ（端末に残さない）
  var view = null;  // 開いている窓 { close, key }

  /** だれの使い方か。ログインの目印 ＋ 見ている相手。違う人の中身を使い回さないための鍵 */
  function ownerKey() {
    var v = MP.store.viewAs();
    return MP.store.tokenMark() + '|' + (v ? v.employeeId : '');
  }

  /* ---------- 縮めた写しを元に戻す（tools/manual/build.js の pack の逆） ---------- */
  var D64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', V = {};
  for (var z = 0; z < 64; z++) V[D64[z]] = z;
  function unpack(s) {
    var out = '', i = 0, buf = [];
    function flush() { if (buf.length) { out += buf.join(''); buf = []; } }
    while (i < s.length) {
      var len = { '~': 2, '^': 3, '`': 4 }[s[i]];
      if (!len) { buf.push(s[i++]); continue; }
      flush(); i++;
      var d = 0, n = 0, k;
      for (k = 0; k < len; k++) d = d * 64 + V[s[i++]];
      for (k = 0; k < 2; k++) n = n * 64 + V[s[i++]];
      out += out.substr(out.length - d, n);
    }
    flush();
    return out.replace(/⟪/g, '<').replace(/⟫/g, '>').replace(/⟦/g, '"');
  }

  /* ---------- 中身の本（部分をつないで、探せるようにする） ---------- */
  function norm(s) {
    return String(s).normalize('NFKC').toLowerCase().replace(/[\u3041-\u3096]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0x60); }).replace(/[「」『』()・、。,.!?]/g, ' ');
  }
  /** 「写真を消したい」のような文も、言葉に分けて探す */
  function words(q) {
    return norm(q).replace(/(シタイ|タイ|スル|シテ|デキナイ|方法|ヤリ方)(?=\s|$)/g, function (m) { return m === 'デキナイ' ? ' デキナイ' : ' '; })
      .split(/\s+|[ヲガニノデハヘモト](?=[^ァ-ヶー]|$)/).filter(function (w) { return w; });
  }
  function makeBook(parts) {
    var book = { chapters: [], procs: [], by: Object.create(null), syn: Object.create(null) };
    var seen = Object.create(null);
    parts.forEach(function (m) {
      (m.chapters || []).forEach(function (c) { if (!seen[c[0]]) { seen[c[0]] = true; book.chapters.push(c); } });
      Object.keys(m.synonyms || {}).forEach(function (k) { book.syn[norm(k)] = m.synonyms[k]; });
      var at = { sp: 0, pc: 0 }, text = {};
      m.procs.forEach(function (p) {
        Object.keys(p.frames || {}).forEach(function (v) {
          p.frames[v] = p.frames[v].map(function (f) {
            var o = { n: f[0], act: f[1], y: f[2], css: f[4] || '', body: f[5] || '', text: f[6] || '', from: at[v], len: f[3], v: v };
            at[v] += f[3];
            o.html = function () { if (text[v] === undefined) text[v] = unpack(m.data[v]); return text[v].substr(o.from, o.len); };
            return o;
          });
        });
        var bodyText = (p.body || []).map(function (b) { return [].concat(b[1]).join(' '); }).join(' ');
        p.idx = [[norm(p.title), 8], [norm((p.keywords || []).join(' ')), 6], [norm(p.when), 3],
          [norm((p.steps || []).concat(p.steps_pc || []).map(function (s) { return s[0] + ' ' + s[1]; }).join(' ')), 2],
          [norm([bodyText].concat(p.notes || [], p.cautions || []).join(' ')), 1]];
        book.procs.push(p); book.by[p.id] = p;
      });
    });
    return book;
  }
  function hit(p, w) {
    var best = 0;
    p.idx.forEach(function (x) { if (x[0].indexOf(w) >= 0) best = Math.max(best, x[1]); });
    return best;
  }
  function find(book, q) {
    var ws = words(q);
    if (!ws.length) return book.procs.slice();
    var stem = function (w) { return w.length > 2 ? w.replace(/[ァ-ヶ]$/, '') : w; }; // 「消シ」「消ス」のような終わりの違いをならす
    return book.procs.map(function (p, i) {
      var sum = 0, miss = 0;
      ws.forEach(function (w) {
        var s = Math.max(hit(p, w), hit(p, stem(w)) * 0.8);
        (book.syn[w] || []).forEach(function (x) { s = Math.max(s, hit(p, norm(x)) * 0.7); });
        if (!s && w.length >= 4) { // 続けて書いた言葉は 2 文字ずつで見る
          var n = 0, t = w.length - 1;
          for (var k = 0; k < t; k++) if (hit(p, w.substr(k, 2)) > 1) n++;
          if (n / t >= 0.6) s = n / t;
        }
        if (s) sum += s; else miss++;
      });
      return { p: p, s: miss ? 0 : sum, i: i };
    }).filter(function (x) { return x.s > 0; }).sort(function (a, b) { return b.s - a.s || a.i - b.i; }).map(function (x) { return x.p; });
  }

  /* ---------- 画面のまね（iframe の中に作る） ---------- */
  function Stage(frame) {
    var doc = null, page = '', shown = null;
    function ready() {
      if (doc) return;
      doc = frame.contentDocument;
      doc.documentElement.className = 'manual-copy';
      doc.documentElement.lang = 'ja';
      sheet('style'); sheet('manual');
    }
    function sheet(name) {
      var l = doc.createElement('link');
      l.rel = 'stylesheet';
      l.href = new URL('css/' + name + '.css?v=' + MP.config.APP_VERSION, window.location.href).href;
      if (name !== 'style' && name !== 'manual') l.setAttribute('data-page', '');
      doc.head.appendChild(l);
      return l;
    }
    /** 画面ごとの CSS は、その画面の写しのときだけ読む（ほかの画面の写しの見た目を変えない） */
    function pageCss(names) {
      if (names === page) return;
      page = names;
      Array.prototype.slice.call(doc.head.querySelectorAll('[data-page]')).forEach(function (l) { doc.head.removeChild(l); });
      names.split(' ').filter(Boolean).forEach(sheet);
    }
    function build(from, to) {
      Array.prototype.forEach.call(from.childNodes, function (c) {
        if (c.nodeType === 3) { to.appendChild(doc.createTextNode(c.nodeValue)); return; }
        if (c.nodeType !== 1) return;
        var svg = c.namespaceURI === SVG_NS, tag = svg ? c.tagName : c.tagName.toLowerCase();
        if (!TAGS.test(tag)) return;
        var e = svg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
        Array.prototype.forEach.call(c.attributes, function (a) {
          if (ATTRS.test(a.name)) e.setAttribute(a.name, a.value);
          else if (a.name === 'data-s') e.style.cssText = a.value; // style 属性は CSP で止まるので、CSSOM から入れる
          else if (/^data-(c|sl|st|modal)$/.test(a.name)) e.setAttribute(a.name, a.value);
        });
        if (/^(a|button|input|select|textarea|summary)$/.test(tag)) e.setAttribute('tabindex', '-1');
        build(c, e);
        to.appendChild(e);
      });
    }
    this.show = function (f) {
      ready();
      if (shown !== f) {
        pageCss(f.css);
        var parsed = new DOMParser().parseFromString(f.html(), 'text/html');
        while (doc.body.firstChild) doc.body.removeChild(doc.body.firstChild);
        doc.body.className = f.body;
        doc.body.style.minHeight = (f.y + SIZE[f.v][1]) + 'px';
        build(parsed.body, doc.body);
        shown = f;
      }
      this.scroll();
    };
    this.scroll = function () {
      if (!shown) return;
      doc.documentElement.scrollTop = shown.y;
      Array.prototype.forEach.call(doc.querySelectorAll('[data-sl]'), function (e) { e.scrollLeft = Number(e.getAttribute('data-sl')); });
      Array.prototype.forEach.call(doc.querySelectorAll('[data-st]'), function (e) { e.scrollTop = Number(e.getAttribute('data-st')); });
    };
    /** CSS を読み終わったか（iPhone では中の load の知らせが届かないので、読めたかどうかを見に行く） */
    this.styled = function () {
      return !!doc && Array.prototype.every.call(doc.querySelectorAll('link'), function (l) { return !!l.sheet; });
    };
    this.target = function () { return doc ? doc.querySelector('[data-c]') : null; };
    /** 枠の中が、本物の画面と同じ標準の表示になったか（空の枠のままだと古い表示になり、縦の位置も効かない） */
    this.ready = function () { var c = frame.contentDocument; return !!c && c.compatMode === 'CSS1Compat' && !!c.body; };
    this.dirty = function () { shown = null; };
    this.doc = function () { return doc; };
  }

  /* ---------- 開く窓 ---------- */
  function openWindow(pageName) {
    var ui = MP.ui, el = ui.el;
    var STILL = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var key = ownerKey(), book = null, cur = null, frames = null, texts = [], mode = window.innerWidth < 700 ? 'sp' : 'pc';
    var at = 0, stepNo = 0, stepAt = 0, playing = false, run = 0, scale = 1, over = false, polls = 0, ready = false;
    var d = el('dialog', { class: 'manual', 'aria-labelledby': 'manual-name' });
    var q = el('input', { type: 'text', id: 'manual-q', placeholder: '例：日報を直したい', autocomplete: 'off', on: { input: list } });
    var hint = el('p', { class: 'sub', role: 'status' }), toc = el('div', { class: 'manual-toc' });
    var side = el('nav', { class: 'manual-side', 'aria-label': '使い方の一覧' }, [el('label', { for: 'manual-q', text: '使い方を探す' }), q, hint, toc,
      el('p', { class: 'sub', text: '見本の画面に出てくる社員・現場・会社は架空です。' })]);
    var frame = el('iframe', { class: 'manual-screen', sandbox: 'allow-same-origin', tabindex: '-1', 'aria-hidden': 'true', title: '画面の見本' });
    frame.setAttribute('inert', '');
    frame.setAttribute('srcdoc', '<!DOCTYPE html><html><head></head><body></body></html>');
    var cursor = el('div', { class: 'manual-cursor now', hidden: true });
    var stageBox = el('div', { class: 'manual-stage' }, [frame, el('div', { class: 'manual-cover' }), cursor]);
    var big = el('button', { type: 'button', class: 'btn primary manual-big', text: '再生', on: { click: play } });
    var frameBox = el('div', { class: 'manual-frame' }, [stageBox, big]);
    var cap = el('p', { class: 'manual-cap' });
    var playBtn = el('button', { type: 'button', class: 'btn primary', on: { click: function () { if (playing) { stop(); label(); } else play(); } } });
    var prev = el('button', { type: 'button', class: 'btn', text: '前の手順', on: { click: function () { jump(Math.max(1, stepNo - 1)); } } });
    var next = el('button', { type: 'button', class: 'btn', text: '次の手順', on: { click: function () { jump(Math.min(texts.length, stepNo + 1)); } } });
    var tabs = el('div', { class: 'manual-tabs', role: 'group', 'aria-label': '見本の画面' });
    var steps = el('ol', { class: 'manual-steps' });
    var player = el('div', { class: 'manual-player' }, [el('div', { class: 'manual-left' }, [tabs, frameBox, cap, el('div', { class: 'manual-ctl' }, [prev, playBtn, next])]), steps]);
    var name = el('h2', { id: 'manual-title', tabindex: '-1' }), when = el('p', { class: 'sub' }), extra = el('div');
    var back = el('button', { type: 'button', class: 'btn manual-back', text: '一覧へ戻る', on: { click: function () { stop(); if (cur) label(); body.classList.remove('open'); body.scrollTop = 0; } } });
    var main = el('div', { class: 'manual-main' }, [back, name, when, player, extra]);
    var body = el('div', { class: 'manual-body' }, [side, main]);
    var note = el('div', { class: 'manual-note' });
    d.appendChild(el('div', { class: 'manual-head' }, [el('strong', { id: 'manual-name', text: '使い方' }), el('button', { type: 'button', class: 'btn', text: '閉じる', id: 'manual-close', on: { click: close } })]));
    d.appendChild(note); d.appendChild(body);
    body.hidden = true;
    var stage = new Stage(frame);

    function close() { if (d.open) d.close(); else gone(); }
    function gone() {
      if (over) return;
      over = true; stop();
      window.removeEventListener('resize', fit);
      document.removeEventListener('visibilitychange', hidden);
      if (d.parentNode) d.parentNode.removeChild(d);
      if (view && view.key === key) view = null;
    }
    function hidden() { if (document.hidden && playing) { stop(); label(); } }

    /* 読み込み */
    function load() {
      ui.clear(note);
      if (cache && cache.key === key) { book = cache.book; start(); return; }
      cache = null;
      note.appendChild(el('p', { class: 'loading-note', role: 'status' }, [ui.loadingLogo('使い方を読み込み中…')]));
      MP.api.call('manual.get', {}, { raw: true, leaveOnUnauthorized: true }).then(function (res) {
        if (over) return;
        if (ownerKey() !== key) { close(); return; } // 待つ間に、ログインか見ている相手が変わった
        ui.clear(note);
        try {
          if (!res.ok) throw new Error('manual');
          book = makeBook(res.data.parts);
        } catch (e) {
          book = null;
          note.appendChild(el('p', { class: 'msg error', role: 'alert', text: '使い方を読み込めませんでした。電波のよい所で、もう一度試してください' }));
          note.appendChild(el('button', { type: 'button', class: 'btn', text: 'もう一度', on: { click: load } }));
          return;
        }
        cache = { key: key, book: book };
        start();
      });
    }
    function start(tries) {
      if (over) return;
      if (!stage.ready() && (tries || 0) < 200) { window.setTimeout(function () { start((tries || 0) + 1); }, 20); return; }
      ready = true;
      body.hidden = false;
      var mine = pageName ? book.procs.filter(function (p) { return (p.pages || []).indexOf(pageName) >= 0; }) : [];
      list();
      if (mine.length) open(mine[0].id);
      else if (window.innerWidth >= 960) open(book.procs[0].id, true); // 広い画面で右側を空にしない
      else q.focus({ preventScroll: true });
    }

    /* 一覧 */
    function list() {
      if (!book || !ready) return;
      var text = q.value.trim(), found = find(book, text);
      ui.clear(toc);
      hint.textContent = !text ? '' : found.length ? found.length + '件見つかりました' : '見つかりませんでした。別の言葉で試してください';
      var group = function (title, procs) {
        if (!procs.length) return;
        if (title) toc.appendChild(el('h3', { text: title }));
        toc.appendChild(el('ul', {}, procs.map(function (p) {
          return el('li', {}, [el('button', { type: 'button', text: p.title, 'data-proc': p.id, 'aria-current': cur === p ? 'true' : null, on: { click: function () { open(p.id); } } })]);
        })));
      };
      if (text) { group('', found); return; }
      if (pageName) group('今の画面', book.procs.filter(function (p) { return (p.pages || []).indexOf(pageName) >= 0; }));
      book.chapters.forEach(function (c) { group(c[1], book.procs.filter(function (p) { return p.ch === c[0]; })); });
    }

    /* 1 つの説明 */
    function box(title, items, cls) {
      return el('section', { class: 'manual-box ' + (cls || '') }, [el('h3', { text: title }), el('ul', {}, items.map(function (x) { return el('li', { text: x }); }))]);
    }
    function open(id, quiet) {
      var p = book.by[id];
      if (!p) return;
      stop(); cur = p; frames = null; at = 0; stepNo = 0;
      body.classList.add('open');
      name.textContent = p.title; when.textContent = p.when;
      ui.clear(extra); ui.clear(tabs);
      var has = Object.keys(p.frames || {});
      player.hidden = !has.length;
      if (p.body) {
        extra.appendChild(el('section', { class: 'manual-box' }, p.body.map(function (b) {
          if (b[0] === 'h') return el('h3', { text: b[1] });
          if (b[0] === 'ul' || b[0] === 'ol') return el(b[0], {}, b[1].map(function (t) { return el('li', { text: t }); }));
          return el('p', { text: b[1] });
        })));
      }
      if (p.cautions) extra.appendChild(box('気をつけること', p.cautions, 'warn'));
      if (p.notes) extra.appendChild(box('知っておくと便利', p.notes));
      var rel = (p.related || []).filter(function (i) { return book.by[i]; });
      if (rel.length) {
        extra.appendChild(el('section', { class: 'manual-box' }, [el('h3', { text: '関連する使い方' })].concat(rel.map(function (i) {
          return el('button', { type: 'button', class: 'manual-link', text: book.by[i].title, on: { click: function () { open(i); } } });
        }))));
      }
      list();
      body.scrollTop = 0; main.scrollTop = 0;
      if (has.length) {
        if (has.indexOf(mode) < 0) { use(has[0], quiet); } else use(mode, quiet);
      }
      if (!quiet) name.focus({ preventScroll: true });
    }
    /** スマホ／パソコンの見本を選ぶ（選んだ方を、次の説明でも使う） */
    function use(v, quiet) {
      stop();
      frames = cur.frames[v]; at = 0; stepNo = 0;
      texts = v === 'pc' && cur.steps_pc ? cur.steps_pc : cur.steps; // 操作が違う画面は、手順の文も幅ごとに持つ
      ui.clear(steps);
      texts.forEach(function (s, i) {
        steps.appendChild(el('li', {}, [el('button', { type: 'button', on: { click: function () { jump(i + 1); player.scrollIntoView({ block: 'nearest' }); } } },
          [el('b', { text: String(i + 1) }), el('span', { text: s[1] })])]));
      });
      var has = Object.keys(cur.frames);
      ui.clear(tabs);
      if (has.length > 1) {
        ['sp', 'pc'].forEach(function (x) {
          tabs.appendChild(el('button', { type: 'button', class: 'btn', text: LABEL[x], 'data-view': x, 'aria-pressed': x === v ? 'true' : 'false', on: { click: function () { mode = x; use(x); } } }));
        });
      } else tabs.appendChild(el('p', { class: 'sub', text: LABEL[v] }));
      player.classList.toggle('narrow', v === 'sp');
      fit(); still(1); settle();
      if (!STILL && !quiet) play();
    }

    /* 大きさ・矢印 */
    function fit() {
      if (!frames) return;
      var size = SIZE[frames[0].v];
      var w = frameBox.parentNode.clientWidth, h = Math.max(280, window.innerHeight - 280);
      scale = Math.max(0.5, Math.min(1, w / size[0], h / size[1])); // 小さすぎて読めないときは 0.5 で止め、操作の場所を追いかけて見せる
      frameBox.style.width = Math.min(w, size[0] * scale) + 'px';
      frameBox.style.height = size[1] * scale + 'px';
      stageBox.style.width = frame.style.width = size[0] + 'px';
      stageBox.style.height = frame.style.height = size[1] + 'px';
      pan(null);
      stage.scroll && stage.doc() && again();
    }
    function pan(x) {
      var size = SIZE[frames[0].v], rest = size[0] * scale - frameBox.clientWidth, dx = 0;
      if (rest > 1 && x !== null) dx = Math.max(0, Math.min(rest, x * scale - frameBox.clientWidth / 2));
      stageBox.style.transform = 'translateX(' + -dx + 'px) scale(' + scale + ')';
    }
    function center(e) { var r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + Math.min(r.height / 2, 200)]; }
    function point(e, now) {
      var c = center(e), size = SIZE[frames[0].v];
      pan(c[0]);
      cursor.classList.toggle('now', !!now || STILL || cursor.hidden);
      cursor.hidden = false;
      cursor.style.transform = 'translate(' + Math.max(8, Math.min(size[0] - 8, c[0])) + 'px,' + Math.max(8, Math.min(size[1] - 8, c[1])) + 'px)';
    }
    function press() { cursor.classList.remove('press'); void cursor.offsetWidth; cursor.classList.add('press'); }
    /** 止めているとき、見た目（CSS）が後から効いたら、縦の位置と矢印を合わせ直す */
    function again() {
      stage.scroll();
      var t = stage.target();
      if (t && !playing) point(t, true);
    }
    function settle() {
      if (over || polls) return;
      polls = 1;
      (function look() {
        if (over) return;
        if (stage.styled() || polls++ > 100) { polls = 0; again(); return; }
        window.setTimeout(look, 50);
      })();
    }

    /* 再生 */
    function setStep(n) {
      if (stepNo === n) return;
      stepNo = n; stepAt = Date.now();
      ui.clear(cap);
      cap.appendChild(el('b', { text: String(n) }));
      cap.appendChild(document.createTextNode(texts[n - 1][0]));
      Array.prototype.forEach.call(steps.querySelectorAll('button'), function (b, i) {
        if (i === n - 1) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
      });
      prev.disabled = n <= 1; next.disabled = n >= texts.length;
    }
    function label() {
      var end = !frames || at >= frames.length;
      playBtn.textContent = playing ? '止める' : end ? 'もう一度' : '再生';
      big.hidden = playing || (at > 0 && !end);
      big.textContent = end ? 'もう一度見る' : '再生';
    }
    function first(n) { for (var i = 0; i < frames.length; i++) if (frames[i].n === n) return i; return 0; }
    function stop() { run++; playing = false; }
    function play() {
      if (at >= frames.length) { at = 0; stepNo = 0; }
      run++; playing = true; stepAt = Date.now(); label(); tick(run);
    }
    /** 止めたまま、その手順の画面を見せる */
    function still(n) {
      stop(); at = first(n); setStep(n);
      stage.show(frames[at]);
      var t = stage.target();
      if (t) point(t, true); else cursor.hidden = true;
      label();
    }
    function jump(n) { still(n); play(); }
    function tick(my) {
      if (my !== run || over) return;
      if (at >= frames.length) { playing = false; label(); return; }
      var f = frames[at], wait = 900;
      if (stepNo && f.n !== stepNo) { // 次の手順へ移る前に、文を読む時間をとる
        var left = 1300 + texts[stepNo - 1][0].length * 75 - (Date.now() - stepAt);
        if (left > 0) { window.setTimeout(function () { tick(my); }, left); return; }
      }
      setStep(f.n);
      stage.show(f);
      if (!stage.styled()) { window.setTimeout(function () { tick(my); }, 60); if (polls++ < 100) return; } // 見た目が効くまで待つ（待ちすぎない）
      polls = 0;
      stage.scroll();
      var t = stage.target();
      if (f.act && t) {
        point(t);
        wait = f.act === 'click' ? 1000 : 900;
        if (f.act !== 'move') window.setTimeout(function () { if (my === run) press(); }, 560);
        if (f.act === 'type') {
          var i = 0, gap = Math.min(70, 1500 / Math.max(1, f.text.length));
          var go = function () { if (my !== run || i > f.text.length) return; var now = f.text.slice(0, i++); if (/^(INPUT|TEXTAREA)$/.test(t.tagName)) t.value = now; else t.textContent = now; window.setTimeout(go, gap); };
          stage.dirty(); // 文字を足した画面は使い回さない
          window.setTimeout(go, 700);
          wait = 700 + gap * f.text.length + 500;
        }
      }
      window.setTimeout(function () { if (my === run) { at++; tick(my); } }, wait);
    }

    d.addEventListener('close', gone);
    // 日本語の変換を取り消す Esc では閉じない
    d.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && (ev.isComposing || ev.keyCode === 229)) { ev.preventDefault(); return; }
      if (ev.key !== 'Tab') return;
      var f = Array.prototype.filter.call(d.querySelectorAll('button, input'), function (x) { return !x.disabled && x.offsetParent !== null; });
      if (!f.length) return;
      if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
      else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
    });
    window.addEventListener('resize', fit);
    document.addEventListener('visibilitychange', hidden);
    document.body.appendChild(d);
    d.showModal();
    load();
    return {
      key: key, close: close,
      /** 試験用（tests/browser/test_manual.py・tools/manual/check.py） */
      test: {
        book: function () { return ready ? book : null; }, find: function (t) { return find(book, t).map(function (p) { return p.id; }); }, open: open, use: use, still: still,
        frame: function (i) { stop(); at = i; stage.show(frames[i]); var t = stage.target(); return t ? center(t) : null; },
        state: function () { return { id: cur && cur.id, step: stepNo, at: at, n: frames ? frames.length : 0, playing: playing, view: frames ? frames[0].v : '', styled: stage.styled() }; },
        doc: function () { return stage.doc(); },
      },
    };
  }

  function currentPage() { return window.location.pathname.split('/').pop() || 'index.html'; }

  MP.manual = {
    open: function (page) {
      if (MP.ui.stopped && MP.ui.stopped()) return;
      if (view) { if (view.key === ownerKey()) return; view.close(); }
      view = openWindow(page || '');
    },
    button: function () {
      return MP.ui.el('button', { type: 'button', class: 'btn', id: 'manual-open', text: '使い方', on: { click: function () { MP.manual.open(''); } } });
    },
    mark: function () {
      if (!PAGE_BUTTONS) return;
      Array.prototype.forEach.call(document.querySelectorAll('main h1:not(.home-sr)'), function (h) {
        if (h.previousElementSibling && h.previousElementSibling.classList.contains('manual-btn')) return;
        h.parentNode.insertBefore(MP.ui.el('button', { type: 'button', class: 'manual-btn', text: '？ 使い方', on: { click: function () { MP.manual.open(currentPage()); } } }), h);
      });
    },
    close: function () { if (view) view.close(); cache = null; },
    current: function () { return view; },
  };
  if (MP.boot && MP.boot.onClose) MP.boot.onClose(MP.manual.close); // ログアウト・ログインの切り替えで、窓も控えも捨てる
})();
