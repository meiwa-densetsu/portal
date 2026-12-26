/*
 * タスクリストの 1 件への操作（下から出るシートと、パソコンの操作パネル）の中身（計画 docs/plans/ui-redesign-2-tasks-plan.md 1-3・1-4）と、
 * 追加の窓の値 → 送る中身（第3章）・申し送りの「見ました」（1-6）。
 * 前の半分は画面の部品を使わない純粋な JS（Node のテストでも読み込む）。後ろの半分（buttons・infoBox・open）が要素を作る
 *
 *   MP.taskSheet.ops(it, o)        … そのタスクでできることの一覧 [{ id, perm, label, kind, more, quick }]（出す順）。
 *        o: { viewing, today, rules, up, down }（up・down = 並べ替えで動かせるか）。権限は it.can だけで決める（PERMS の 9 つの名前だけ）
 *        more = 「ほかの操作」の中・quick = 送っている間も押せる（完了・未完了に戻す・消す。今までの道具の条件のまま）
 *   MP.taskSheet.nextTo(it, today, rules) … 「次の平日に先送り」の移る先（土日だけを飛ばす。先の限りを超えるなら null）
 *   MP.taskSheet.info(it, data)    … 頭に出す説明の行（日付・依頼した人・締め切り・リマインダーなど）
 *   MP.taskSheet.addRequest(v, o)  … 追加の窓の値 → { action, args, label, done } か { error }
 *   MP.taskSheet.hoUnseen / hoMark / hoClean … 申し送りを「見た」の印（端末だけ。文は入れない）
 */
(function (root) {
  'use strict';
  function ct() { return (root && root.CalcTask) || globalThis.CalcTask; }
  function tv() { return root ? root.MP.taskView : module.require('./task_view.js'); }
  var DOW = ['日', '月', '火', '水', '木', '金', '土'];
  /** 画面が見てよい権限の名前（CalcTask.canAll が返すもの。ここに無い名前は使わない） */
  var PERMS = ['edit', 'complete', 'defer', 'cancel', 'del', 'move', 'consult', 'note', 'remind'];
  var OPEN = '未完了', DONE = '完了', CANCELLED = '取りやめ';

  function md(d) { return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); }
  function mdw(d) { return md(d) + '（' + DOW[ct().dowOf(d)] + '）'; }
  function clock(t) { return Number(t.slice(0, 2)) + ':' + t.slice(3, 5); }

  // ------------------------------------------------------------------ 1 件への操作の一覧

  function nextTo(it, today, rules) {
    var to = ct().nextBusinessDay(it.date < today ? today : it.date, null);
    if (!to || to > ct().addDays(today, rules.deferMaxDays)) return null;
    return to;
  }

  function ops(it, o) {
    if (o.viewing || !it || it.pending || !it.can) return [];
    var can = it.can, open = it.state === OPEN;
    var out = [];
    var add = function (id, perm, label, more) {
      if (can[perm] !== true) return;
      out.push(Object.assign({ id: id, perm: perm, label: label, kind: '', more: false, quick: false }, more || {}));
    };
    if (open) add('complete', 'complete', '完了にする', { kind: 'primary', quick: true });
    if (it.state === DONE) add('reopen', 'complete', '未完了に戻す', { kind: 'primary', quick: true });
    if (open) {
      var to = o.today ? nextTo(it, o.today, o.rules) : null; // 前の日の控え（今日が空）では決められない
      if (to) add('next', 'defer', '次の平日に先送り　' + mdw(to), { to: to });
      add('defer', 'defer', '日を選んで先送り');
    }
    add('hot', 'edit', it.urgency === '通常' ? '急ぎにする' : '急ぎをやめる');
    add('consult', 'consult', it.consult ? '相談を直す' : '依頼した人に相談する');
    add('delete', 'del', '消す', { kind: 'danger', quick: true });
    // ここから「ほかの操作」
    add('content', 'edit', '内容を直す', { more: true });
    add('due', 'edit', '締め切り', { more: true });
    add('remind', 'remind', it.remindTime ? 'リマインダーを直す' : 'リマインダーを付ける', { more: true });
    add('urgency', 'edit', '急ぎの度合い（通常・急ぎ・至急）', { more: true });
    add('hide', 'edit', it.hidden ? 'ほかの人に見せる（🔒 を外す）' : 'ほかの人に隠す（🔒）', { more: true });
    add('note', 'note', it.note ? '完了の一言を直す' : '完了の一言を足す', { more: true });
    if (open) add('cancel', 'cancel', '取りやめ', { more: true });
    if (it.state === CANCELLED) add('uncancel', 'cancel', '取りやめから戻す', { more: true });
    if (o.up) add('up', 'move', '上へ', { more: true });
    if (o.down) add('down', 'move', '下へ', { more: true });
    return out;
  }

  /** 頭に出す説明（あるものだけ） */
  function info(it, data) {
    var TV = tv();
    var out = [];
    var who = (data.people || []).filter(function (p) { return p.employeeId === it.owner; })[0];
    out.push(mdw(it.date) + (who ? '　' + who.name : ''));
    var st = [];
    if (it.pending) st.push('保存中');
    else if (it.state !== OPEN) st.push(it.state);
    if (it.urgency && it.urgency !== '通常') st.push(it.urgency);
    if (it.recurring) st.push('くり返し');
    if (it.hidden) st.push('🔒 ほかの人には見えません');
    if (st.length) out.push(st.join('・'));
    if (it.requester) out.push(it.requesterName + 'から' + (it.fresh ? '（新しい依頼）' : ''));
    if (it.due) {
      var d = TV.due(it, data);
      out.push('締め切り ' + mdw(it.due) + (it.dueTime ? ' ' + clock(it.dueTime) : '') + (d && d.level === 'over' ? '（過ぎています）' : ''));
    }
    if (it.remindTime && it.state === OPEN) out.push(TV.remindText(it));
    if (it.deferCount) out.push('先送り ' + it.deferCount + ' 回');
    if (it.note) out.push('一言: ' + it.note);
    if (it.consult) out.push('相談: ' + it.consult.text);
    return out;
  }

  // ------------------------------------------------------------------ 追加の窓の値 → 送る中身

  function trim(s) { return String(s || '').replace(/^[\s　]+|[\s　]+$/g, ''); }

  /**
   * v: { ownerId, date, content, urgent, veryUrgent, due, dueTime, remindTime, remindEarly, hidden, repeat（'' | 毎日 | 曜日 | 毎月 | 毎年）, weekdays, day（1〜31 か 'last'）, holiday }
   * o: { meId, today, rules, ownerName }
   * くり返しは task.recurring.save だけ（今日の分も、読み直したときにサーバーが作る。task.add を別に送ると 2 つになる。計画 3-4）。
   * 形は、くり返しタスクの画面（page_task_recurring.js の save）が送るものと同じ
   */
  function addRequest(v, o) {
    var CT = ct();
    var c = trim(v.content);
    if (c === '') return { error: 'やることを入れてください' };
    if (/[\r\n]/.test(c)) return { error: '内容に改行は入れられません' };
    if (Array.from(c).length > o.rules.contentMax) return { error: '内容は ' + o.rules.contentMax + ' 字までです' };
    if (!CT.isDate(v.date)) return { error: 'やる日を選んでください' };
    if (!v.ownerId) return { error: '相手を選んでください' };
    var urgency = v.veryUrgent ? '至急' : v.urgent ? '急ぎ' : '通常';
    var mine = v.ownerId === o.meId;
    if (v.repeat && mine) { // 相手がいるときは、くり返しは選べない（欄も隠す）
      if (v.repeat === '曜日' && !(v.weekdays || []).length) return { error: '曜日を選んでください' };
      var K = CT.DAY_KIND, H = CT.HOLIDAY;
      var long = v.repeat === '毎月' || v.repeat === '毎年';
      var last = v.repeat === '毎月' && v.day === 'last';
      var day = v.repeat === '毎年' ? Number(v.date.slice(8, 10)) : Number(v.day);
      var holiday = v.holiday || H.PREV;
      return {
        action: 'task.recurring.save', label: '「' + c + '」のくり返し', done: 'くり返しを足しました（' + repeatText(v) + '）',
        args: {
          baseVersion: 0, ownerId: v.ownerId, content: c, urgency: urgency, hidden: !!v.hidden, repeat: v.repeat, weekdays: v.repeat === '曜日' ? v.weekdays.slice() : [],
          day: long && !last ? day : null, businessOnly: holiday === H.SKIP, month: v.repeat === '毎年' ? Number(v.date.slice(5, 7)) : null,
          dayKind: long ? (last ? K.LAST : K.DAY) : null, nth: null, weekday: null, holiday: holiday,
          remindTime: v.remindTime || '', remindEarly: v.remindTime ? (v.remindEarly || null) : null,
          start: v.date < o.today ? o.today : v.date, end: '', active: true,
        },
      };
    }
    if (v.due && !CT.isDate(v.due)) return { error: '締め切りの日を選んでください' };
    if (!v.due && v.dueTime) return { error: '時刻だけは入れられません。締め切りの日も選んでください' };
    var args = { ownerId: v.ownerId, date: v.date, content: c, urgency: urgency, hidden: !!v.hidden, due: v.due || '', dueTime: v.due ? (v.dueTime || '') : '' };
    if (v.remindTime) { args.remindTime = v.remindTime; args.remindEarly = v.remindEarly || null; } // 付けないときは送らない
    return { action: 'task.add', args: args, label: '「' + c + '」', done: mine ? '足しました' : (o.ownerName || '相手') + 'に依頼しました' };
  }

  /** くり返しの言い方（毎日・毎週 水曜・毎月 20日・毎月 最後の日・毎年 11月11日） */
  function repeatText(v) {
    if (v.repeat === '曜日') return '毎週 ' + v.weekdays.map(function (w) { return DOW[w]; }).join('・') + '曜';
    if (v.repeat === '毎月') return '毎月 ' + (v.day === 'last' ? '最後の日' : Number(v.day) + '日');
    if (v.repeat === '毎年') return '毎年 ' + Number(v.date.slice(5, 7)) + '月' + Number(v.date.slice(8, 10)) + '日';
    return v.repeat;
  }

  /** 選んだくり返しの下に出す一言（無ければ ''。計画 3-5） */
  function repeatHint(v, today) {
    var out = [];
    if (v.repeat === '毎年' && ct().isDate(v.date)) out.push(repeatText(v));
    if (v.repeat === '毎月' && Number(v.day) >= 29) out.push('その日が無い月には入りません。月の最後に入れるなら「月の最後の日」');
    if (v.repeat === '毎年' && v.date.slice(5) === '02-29') out.push('うるう年だけ入ります');
    if (v.repeat && today && v.date && v.date < today) out.push('今日から始まります');
    return out.join('。');
  }

  // ------------------------------------------------------------------ 申し送りの「見ました」（端末だけ）

  var SEEN_MAX = 200;
  /** 覚える印。申し送りは「ID:版|終わりの日」、前のメモは「日付:版|日付」。文は入れない */
  function hoKey(x) {
    var h = x.h;
    return (x.kind === 'memo' ? h.from : h.handoverId) + ':' + (h.recordVersion || 0) + '|' + h.to;
  }
  function hoList(seen, meId) { return seen && Array.isArray(seen[meId]) ? seen[meId] : []; }
  /** まだ見ていない申し送り。終わりの日を過ぎたものは知らせに出さない（読むのは「…」の申し送りで） */
  function hoUnseen(list, seen, meId, today) {
    var mine = hoList(seen, meId);
    return list.filter(function (x) { return !(today && x.h.to < today) && mine.indexOf(hoKey(x)) < 0; });
  }
  /** 終わりの日を過ぎた分と、200 件を超えた古い分を消す */
  function hoClean(seen, today) {
    var out = {};
    Object.keys(seen && typeof seen === 'object' ? seen : {}).forEach(function (id) {
      var l = hoList(seen, id).filter(function (k) { return typeof k === 'string' && k.slice(k.lastIndexOf('|') + 1) >= today; }).slice(-SEEN_MAX);
      if (l.length) out[id] = l;
    });
    return out;
  }
  function hoMark(seen, meId, x, today) {
    var next = {}; // 自分の分だけを残す（同じ端末を前に使った人の社員 ID と番号を残さない。監査 L-U1）
    var k = hoKey(x);
    next[meId] = hoList(seen, meId).filter(function (y) { return y !== k; }).concat([k]);
    return hoClean(next, today);
  }

  // ------------------------------------------------------------------ 要素を作る

  /**
   * 操作のボタンの並び。シートとパネルの両方が使う（2 か所に書かない）。
   * o: { list（ops の答え）, blocked(op) → 押せないか, onPick(op), moreOpen, onMore(開いたか) }
   */
  function buttons(o) {
    var ui = root.MP.ui;
    var box = ui.el('div', { class: 'sheet-ops' });
    var btn = function (p) {
      return ui.el('button', { type: 'button', id: 't-' + p.id, class: 'btn block' + (p.kind ? ' ' + p.kind : ''), text: p.label, disabled: o.blocked(p), on: { click: function () { o.onPick(p); } } });
    };
    var main = o.list.filter(function (p) { return !p.more; }), more = o.list.filter(function (p) { return p.more; });
    main.forEach(function (p) { box.appendChild(btn(p)); });
    if (more.length) {
      var open = !!o.moreOpen || !main.length;
      var inner = ui.el('div', { class: 'sheet-ops sheet-more', id: 't-more-box', hidden: !open }, more.map(btn));
      var label = function () { return open ? 'ほかの操作 ▲' : 'ほかの操作 ▼'; };
      var head = ui.el('button', { type: 'button', id: 't-more', class: 'btn block', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': 't-more-box', text: label() });
      head.addEventListener('click', function () {
        open = !open;
        inner.hidden = !open;
        head.textContent = label();
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (o.onMore) o.onMore(open);
      });
      box.appendChild(head);
      box.appendChild(inner);
    }
    return box;
  }

  /** 頭の説明の行 */
  function infoBox(lines) {
    var ui = root.MP.ui;
    return ui.el('div', { class: 'sheet-info' }, lines.map(function (t) { return ui.el('p', { text: t }); }));
  }

  /**
   * 窓（スマホは下から出るシート、パソコンはまん中）。MP.ui.dialog（Esc・Tab の回し・閉じたら押したボタンへ戻る）に、外を押して閉じる動きを足したもの。
   * o: { title, body, cls, buttons, keep() → 真なら外を押しても閉じない（書きかけがあるとき） }
   * 返す値: { done: Promise（pick した値。閉じただけなら null）, pick(値), el }
   */
  function open(o) {
    var ui = root.MP.ui;
    var picked = null, d = null, down = false;
    var body = ui.el('div', { class: 'sheet-body' }, [o.body]);
    var p = ui.dialog({ title: o.title, body: body, buttons: o.buttons || [{ label: '閉じる', value: null }] }).then(function (v) { return picked !== null ? picked : v; });
    d = body.closest('dialog');
    if (d) {
      d.classList.add('tk-sheet');
      if (o.cls) d.classList.add(o.cls);
      var outside = function (ev) {
        if (ev.target !== d) return false;
        var r = d.getBoundingClientRect();
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      };
      // 中で押し始めて外で離した（文字を選んでいた）ときは閉じない
      d.addEventListener('pointerdown', function (ev) { down = outside(ev); });
      d.addEventListener('click', function (ev) { if (down && outside(ev) && !(o.keep && o.keep())) d.close(); down = false; });
    }
    return { done: p, el: d, pick: function (v) { picked = v; if (d) d.close(); } };
  }

  var api = { PERMS: PERMS, ops: ops, nextTo: nextTo, info: info, mdw: mdw, addRequest: addRequest, repeatText: repeatText, repeatHint: repeatHint,
    SEEN_MAX: SEEN_MAX, hoKey: hoKey, hoUnseen: hoUnseen, hoMark: hoMark, hoClean: hoClean, buttons: buttons, infoBox: infoBox, open: open };
  if (root) { root.MP = root.MP || {}; root.MP.taskSheet = api; }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
