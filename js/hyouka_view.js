/*
 * 人事評価の共有の表示の部品（計画 docs/plans/hyouka-plan.md 2-2・10 章）
 * 5 段階のボタン・状態の札・点数の書き方・推移の折れ線（SVG）。文字はすべて textContent で入れる
 * 5 段階は、全部の項目で「1 が悪い側（不足）・5 が良い側（大きく上回る）」にそろえ、左から 1→5 に並べる（2026-12-24 ユーザー決定）
 */
(function () {
  'use strict';
  var MP = window.MP = window.MP || {};
  var NA = 'NA';
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function el() { return MP.ui.el.apply(null, arguments); }

  /** 5 段階の名前（サーバーの scale が無いときの初めの値。サーバーと同じ） */
  var SCALE = [
    { v: 1, label: '不足' }, { v: 2, label: 'やや不足' }, { v: 3, label: '標準（基準）' }, { v: 4, label: '上回る' }, { v: 5, label: '大きく上回る' },
  ];

  /** サーバーの scale（5→1 の順でも）を 1→5 の順にする。形が違えば初めの値 */
  function scaleOf(list) {
    if (!Array.isArray(list) || list.length !== 5) return SCALE.slice();
    var out = list.filter(function (s) { return s && [1, 2, 3, 4, 5].indexOf(s.v) >= 0 && typeof s.label === 'string'; })
      .sort(function (a, b) { return a.v - b.v; });
    return out.length === 5 ? out : SCALE.slice();
  }

  /** 点数の名前（例「4 上回る」・「対象外」）。値が無ければ '' */
  function scoreLabel(scale, v) {
    if (v === NA) return '対象外';
    var s = scale.filter(function (x) { return x.v === v; })[0];
    return s ? v + ' ' + s.label : '';
  }

  /**
   * 5 段階のボタン（左から 1→5。対象外を選べる項目は最後に「対象外」）。
   * o: { id, scale, value, naOk, disabled, onChange(v) }。返り値: { node, set(v) }
   */
  function scaleButtons(o) {
    var buttons = [];
    var group = el('div', { class: 'hyouka-seg' + (o.naOk ? ' hyouka-seg-na' : ''), role: 'group', 'aria-label': o.label || '点数' });
    var choices = o.scale.map(function (s) { return { v: s.v, text: String(s.v), aria: s.v + ' ' + s.label }; });
    if (o.naOk) choices.push({ v: NA, text: '対象外', aria: '対象外' });
    choices.forEach(function (c) {
      var b = el('button', { type: 'button', class: 'hyouka-seg-btn' + (c.v === NA ? ' hyouka-seg-nabtn' : ''), text: c.text, 'aria-label': c.aria, 'aria-pressed': 'false', disabled: !!o.disabled, 'data-v': String(c.v) });
      b.addEventListener('click', function () { if (o.onChange) o.onChange(c.v); });
      buttons.push({ b: b, v: c.v });
      group.appendChild(b);
    });
    function set(v) { buttons.forEach(function (x) { x.b.setAttribute('aria-pressed', x.v === v ? 'true' : 'false'); }); }
    set(o.value);
    return { node: group, set: set };
  }

  /** 期間の状態の札 */
  function periodTag(state) {
    var kind = { '受付中': 'ok', '締切': 'warn', '確定処理中': 'warn', '準備中': '', '確定': '' }[state];
    return el('span', { class: 'tag' + (kind ? ' ' + kind : ''), text: state || '' });
  }

  /** 回答の状態の札（未入力・入力中・提出済・提出済（直し中）） */
  function answerTag(state) {
    var map = { '未入力': ['', '未入力'], '入力中': ['warn', '入力中'], '提出済': ['ok', '提出済'], '提出済（直し中）': ['warn', '提出済（直し中）'] };
    var m = map[state] || ['', state || ''];
    return el('span', { class: 'tag' + (m[0] ? ' ' + m[0] : ''), text: m[1] });
  }

  /** 判定の札（自己評価が高い・自己評価が低い・ほぼ一致） */
  function judgeTag(judge) {
    if (!judge) return el('span', { class: 'sub', text: '—' });
    var kind = judge === 'ほぼ一致' ? 'ok' : 'warn';
    return el('span', { class: 'tag ' + kind, text: judge });
  }

  /** yyyy-MM-dd → 「M月D日」 */
  function dateLabel(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    return m ? Number(m[2]) + '月' + Number(m[3]) + '日' : '';
  }

  /** 点数（小数第 2 位まで。無ければ「—」） */
  function num(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '—';
    return String(Math.round(v * 100) / 100);
  }

  /** 増減（▲・▼ と字で出す。色だけに頼らない）。無ければ null */
  function delta(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    if (v === 0) return el('span', { class: 'hyouka-flat', text: '±0' });
    return el('span', { class: v > 0 ? 'hyouka-up' : 'hyouka-down', text: (v > 0 ? '▲' : '▼') + num(Math.abs(v)) });
  }

  function svg(tag, attrs, text) {
    var e = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, String(attrs[k])); });
    if (text !== undefined) e.textContent = String(text);
    return e;
  }

  /**
   * 推移の折れ線（二次評価は実線と丸・自己は点線と四角。色だけでなく形でも分ける。一次評価は線にしない）。
   * points: [{ label, self, boss }]（古い順）。点が無ければ null
   */
  function lineChart(points, o) {
    var opt = o || {};
    var vals = [];
    points.forEach(function (p) { [p.self, p.boss].forEach(function (v) { if (typeof v === 'number') vals.push(v); }); });
    if (!vals.length) return null;
    var lo = Math.floor(Math.min.apply(null, vals) / 10) * 10, hi = Math.ceil(Math.max.apply(null, vals) / 10) * 10;
    if (hi === lo) { lo = Math.max(0, lo - 10); hi = Math.min(100, hi + 10); if (hi === lo) hi = lo + 10; }
    var W = 330, H = 170, L = 34, R = 12, T = 12, B = 34;
    var x = function (i) { return points.length === 1 ? (L + W - R) / 2 : L + (W - L - R) * i / (points.length - 1); };
    var y = function (v) { return T + (H - T - B) * (hi - v) / (hi - lo); };
    var root = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': opt.label || '推移のグラフ', class: 'hyouka-chart' });
    var steps = (hi - lo) / 10;
    for (var k = 0; k <= steps; k++) {
      var v = lo + k * 10;
      root.appendChild(svg('line', { x1: L, y1: y(v), x2: W - R, y2: y(v), class: 'hyouka-grid' }));
      root.appendChild(svg('text', { x: 4, y: y(v) + 4, class: 'hyouka-axis' }, v));
    }
    points.forEach(function (p, i) {
      root.appendChild(svg('text', { x: x(i), y: H - 12, 'text-anchor': 'middle', class: 'hyouka-axis' }, p.label));
    });
    var series = [
      { key: 'boss', cls: 'hyouka-line-boss', mark: 'circle' },
      { key: 'self', cls: 'hyouka-line-self', mark: 'rect' },
    ];
    series.forEach(function (s) {
      var pts = [];
      points.forEach(function (p, i) { if (typeof p[s.key] === 'number') pts.push([x(i), y(p[s.key])]); });
      if (!pts.length) return;
      if (pts.length > 1) root.appendChild(svg('polyline', { points: pts.map(function (q) { return q[0] + ',' + q[1]; }).join(' '), class: s.cls }));
      pts.forEach(function (q) {
        root.appendChild(s.mark === 'circle'
          ? svg('circle', { cx: q[0], cy: q[1], r: 4, class: s.cls + '-mark' })
          : svg('rect', { x: q[0] - 4, y: q[1] - 4, width: 8, height: 8, class: s.cls + '-mark' }));
      });
    });
    return root;
  }

  /** 期間の短い名前（グラフの下の字。長ければ 6 字で切る） */
  function shortName(name) {
    var s = String(name || '');
    return s.length > 6 ? s.slice(0, 6) + '…' : s;
  }

  /** 評価のホームへ戻るリンク */
  function backLink(href, text) {
    return el('a', { class: 'btn', href: href || 'hyouka_home.html', text: text || '評価のホームへ' });
  }

  /** 評価そのものが使えなくなった誤り（非表示・準備の前・権限が無い）か。表示していた評価を消すのに使う */
  function gone(code) { return code === 'HYOUKA_HIDDEN' || code === 'HYOUKA_NOT_READY' || code === 'FORBIDDEN'; }

  /**
   * 共有のログインで評価の画面を開いたまま離れたとき、次の人に点数・コメントを見せない（2026-12-24 セキュリティ監査 L-H2・ユーザー決定）。
   * IDLE_MS のあいだ操作（タップ・キー・入力・スクロール）が無ければ、ログアウトして本文を消し、ログインの画面へ移す。
   * 中身を隠すだけにしない（ログインが生きている間は、前の人として開き直せてしまうため）。ふだんのログイン（自分の端末）では何もしない
   */
  var IDLE_MS = 10 * 60000;
  var IDLE_CHECK_MS = 15000;
  var IDLE_LEAVE_MS = 1500; // ログアウトを送り出してから、ログインの画面へ移るまで（答えは待たない。端末のログインは先に消してある）
  // 止められる操作（期限を過ぎた最初の操作は、画面の処理に渡さない）と、止められない操作（スクロールなど。数え直しにだけ使う）
  var IDLE_STOP_EVENTS = ['pointerdown', 'mousedown', 'keydown', 'click'];
  var IDLE_PASSIVE_EVENTS = ['touchstart', 'wheel', 'scroll', 'input'];
  var idle = null;

  function idleMono() { return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : null; }

  /**
   * 操作の無い時間が IDLE_MS を過ぎたか。端末の時計（眠っていた時間も進む）と、時計を変えても戻らない経過時間の、どちらかで過ぎたら過ぎた扱い。
   * 端末の時計が前の操作より前に戻ったときも、過ぎた扱い（安全な側。Codex 5 回目 1 回目 low）
   */
  function idleExpired() {
    var wall = Date.now();
    if (wall < idle.wall || wall - idle.wall >= IDLE_MS) return true;
    var mono = idleMono();
    return mono !== null && idle.mono !== null && mono - idle.mono >= IDLE_MS;
  }

  /**
   * 期限が来たら: ① ログアウトを送り出す（送信はこの場で始まる）→ ② 答えを待たずに、この端末の共有のログイン（見張りを始めたときと同じもの）だけを消し、
   * 本文を消す → ③ 少し待ってからログインの画面へ。答えを待つ間に開き直されても、端末にログインは残らない（Codex 5 回目 1 回目 high）
   */
  /** 消える前に数える: 共有のログインで送れていない安否確認の答え（消えることを知らせる。ほかのログアウトと同じ。Codex 5 回目 4 回目 medium） */
  function idleSafetyLost() {
    try { return MP.store.sharedSafetyPending ? MP.store.sharedSafetyPending() : 0; } catch (e) { return 0; }
  }

  /** ログインの画面に出す一言（送れなかった安否確認の答えがあれば、それも知らせる） */
  function idleFlash(lost) {
    MP.store.setFlash('人事評価の画面を ' + Math.round(IDLE_MS / 60000) + ' 分間操作しなかったので、ログアウトしました' +
      (lost ? '。送れなかった安否確認の答えがありました。ログインした後に、もう一度答えてください' : ''));
  }

  function idleLogout() {
    if (!idle || idle.done) return;
    idle.done = true;
    if (MP.boot.closed && MP.boot.closed()) return;
    try { MP.api.call('auth.logout', { all: false }, { raw: true, keepalive: true }); } catch (e) { /* 端末のログインは下で消す */ }
    var lost = idleSafetyLost();
    MP.store.clearSharedToken(idle.token);
    if (MP.boot.clearForLogout) MP.boot.clearForLogout();
    idleFlash(lost);
    window.setTimeout(function () { MP.go('login.html'); }, IDLE_LEAVE_MS);
  }

  function startIdleWatch() {
    if (idle || !MP.store || !MP.store.tokenShared || !MP.store.tokenShared()) return;
    idle = { token: MP.store.token(), wall: Date.now(), mono: idleMono(), done: false };
    var stop = function (ev) {
      try { if (ev.cancelable) ev.preventDefault(); ev.stopImmediatePropagation(); } catch (e) { /* 続ける */ }
    };
    // 操作を受け取ったら、数え直す前に期限を確かめる（期限を過ぎた最初の操作で、前の人の画面を使い続けられないように。Codex 5 回目 1 回目 high）
    var onAct = function (ev) {
      if (!idle) return;
      if (idle.done || idleExpired()) { stop(ev); idleLogout(); return; }
      idle.wall = Date.now();
      idle.mono = idleMono();
    };
    IDLE_STOP_EVENTS.forEach(function (type) { window.addEventListener(type, onAct, { capture: true, passive: false }); });
    IDLE_PASSIVE_EVENTS.forEach(function (type) { window.addEventListener(type, onAct, { capture: true, passive: true }); });
    var check = function () { if (idle && !idle.done && idleExpired()) idleLogout(); };
    window.setInterval(check, IDLE_CHECK_MS);
    // 隠れている間は時計の呼び出しが遅れるので、戻ったときにも確かめる（眠っていた時間も操作の無い時間に数える）
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    // 画面を離れる瞬間（再読み込み・ほかの画面へ・閉じる）にも確かめる。過ぎていれば、その場で端末の共有のログインを消す
    // （再読み込みのボタンは画面の中の操作として受け取れず、開き直すと数え直しになるため。Codex 5 回目 2 回目 high）
    window.addEventListener('pagehide', function () {
      if (!idle || idle.done || !idleExpired()) return;
      idle.done = true;
      try { MP.api.call('auth.logout', { all: false }, { raw: true, keepalive: true }); } catch (e) { /* 端末のログインは下で消す */ }
      var lost = idleSafetyLost();
      MP.store.clearSharedToken(idle.token);
      idleFlash(lost);
    });
  }
  startIdleWatch();

  MP.hyouka = {
    gone: gone,
    IDLE_MS: IDLE_MS,
    NA: NA, scaleOf: scaleOf, scoreLabel: scoreLabel, scaleButtons: scaleButtons, periodTag: periodTag, answerTag: answerTag, judgeTag: judgeTag,
    dateLabel: dateLabel, num: num, delta: delta, lineChart: lineChart, shortName: shortName, backLink: backLink,
  };
})();
