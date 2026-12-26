/*
 * タスクリストの入力のダイアログ（計画 docs/plans/stage2-tasklist-v2-plan.md 2-2・2-5・2-7・2-9）。
 * どれも MP.ui.dialog で出し、入力の形を確かめてから値を返す（やめたら null）。送るのは呼んだ側（page_tasks.js）
 *
 *   MP.taskDialogs.add(o)      … タスクを足す・依頼する・くり返しを足す（計画 docs/plans/ui-redesign-2-tasks-plan.md 1-5）。
 *                                o: { people, departments, meId, ownerId, date, today, rules } → { action, args, label, done }（送る中身）か { go: 移る先 }
 *   MP.taskDialogs.pickDay(o) / dept(o) … 日を選ぶ・見る部署を選ぶ
 *   MP.taskDialogs.deferCheck(it, to)   … 締め切りを過ぎる先送りの確かめ
 *   MP.taskDialogs.defer(o)    … 先送り先の日。o: { it, today, rules } → 'yyyy-MM-dd'（締め切りを過ぎるときは確かめる）
 *   MP.taskDialogs.due(o)      … 締め切り。o: { it, rules, today } → { due, dueTime }
 *   MP.taskDialogs.text(o)     … 1行の文字（一言・相談）。o: { title, label, value, max, hint, okLabel } → 文字（空もあり）
 *   MP.taskDialogs.remind(o)   … リマインダー（v3 計画 3-5）。o: { it, rules } → { remindTime, remindEarly }
 *   MP.taskDialogs.handover(o) … 申し送り。o: { h?, departments, myDeptId, canAnyDept, date, rules } → { deptId, from, to, content } / { remove: true }
 */
(function () {
  'use strict';
  var CT = window.CalcTask;
  var seq = 0;

  function field(ui, label, input) {
    return ui.el('div', { class: 'field' }, [ui.el('label', { for: input.id, text: label }), input]);
  }
  function md(d) { return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); }

  /**
   * ダイアログを出し、「決める」を押したら read() で値を作る。read が文字を返したら、その文字を誤りとして出して開いたままにする
   * （ui.dialog は押すと閉じるので、誤りのときはもう一度開く）
   */
  function ask(ui, o, read) {
    var err = ui.el('p', { class: 'field-error', role: 'alert', hidden: true });
    var body = ui.el('div', {}, [o.body, err]);
    var loop = function () {
      var buttons = [{ label: o.okLabel || '決める', value: 'ok', kind: 'primary' }];
      (o.extra || []).forEach(function (b) { buttons.push(b); });
      buttons.push({ label: 'やめる', value: null });
      return ui.dialog({ title: o.title, body: body, buttons: buttons }).then(function (v) {
        if (v === null) return null;
        if (v !== 'ok') return { extra: v };
        var r = read();
        if (typeof r === 'string') { err.textContent = r; err.hidden = false; return loop(); }
        return { value: r };
      });
    };
    return loop();
  }

  function trim(s) { return String(s || '').replace(/^[\s　]+|[\s　]+$/g, ''); }

  /** 時刻は、日報の画面と同じく「時」と「分」を選ぶ形（分は 5 分きざみ。今の値が 5 分きざみでなければ、その値も選べるようにする） */
  function timeSelects(ui, id, time, label, none) {
    var h = ui.el('select', { id: id + '-h', 'aria-label': label + 'の時' });
    var m = ui.el('select', { id: id + '-m', 'aria-label': label + 'の分' });
    h.appendChild(ui.el('option', { value: '', text: none }));
    for (var i = 0; i < 24; i++) h.appendChild(ui.el('option', { value: ('0' + i).slice(-2), text: i + ' 時' }));
    var mins = [];
    for (var k = 0; k < 60; k += 5) mins.push(('0' + k).slice(-2));
    var curM = time ? time.slice(3, 5) : '00';
    if (mins.indexOf(curM) < 0) { mins.push(curM); mins.sort(); }
    mins.forEach(function (x) { m.appendChild(ui.el('option', { value: x, text: x + ' 分' })); });
    h.value = time ? time.slice(0, 2) : '';
    m.value = curM;
    return {
      box: ui.el('div', { class: 'field' }, [ui.el('label', { for: h.id, text: label + 'の時刻（無ければ「' + none + '」）' }), ui.el('div', { class: 'time-row' }, [h, m])]),
      read: function () { return h.value === '' ? '' : h.value + ':' + m.value; },
    };
  }

  /** 締め切りの欄（日付と時刻）。返す値: { box, read() → { due, dueTime } か 誤りの文字 } */
  function dueFields(ui, id, due, dueTime) {
    var d = ui.el('input', { type: 'date', id: id + '-due', value: due || '' });
    var tm = timeSelects(ui, id + '-due', dueTime, '締め切り', '時刻なし');
    var box = ui.el('div', {}, [field(ui, '締め切りの日（無ければ空のまま）', d), tm.box]);
    return {
      box: box,
      read: function () {
        var t = tm.read();
        if (d.value !== '' && !CT.isDate(d.value)) return '締め切りの日を選び直してください';
        if (d.value === '' && t !== '') return '時刻だけは入れられません。締め切りの日も選んでください';
        if (t !== '' && !CT.isTime(t)) return '締め切りの時刻を選び直してください';
        return { due: d.value, dueTime: d.value === '' ? '' : t };
      },
    };
  }

  /**
   * リマインダーの欄（知らせる時刻と、早めの知らせ。v3 計画 3-5）。時刻は締め切りと同じ「時」「分」（5 分きざみ）。
   * 返す値: { box, read() → { remindTime, remindEarly（無ければ null） } }
   */
  function remindFields(ui, id, time, early, earlyList) {
    var h = ui.el('select', { id: id + '-rem-h', 'aria-label': '知らせる時' });
    var m = ui.el('select', { id: id + '-rem-m', 'aria-label': '知らせる分' });
    var e = ui.el('select', { id: id + '-rem-early' });
    h.appendChild(ui.el('option', { value: '', text: '知らせない' }));
    for (var i = 0; i < 24; i++) h.appendChild(ui.el('option', { value: ('0' + i).slice(-2), text: i + ' 時' }));
    var mins = [];
    for (var k = 0; k < 60; k += 5) mins.push(('0' + k).slice(-2));
    var curM = time ? time.slice(3, 5) : '00';
    if (mins.indexOf(curM) < 0) { mins.push(curM); mins.sort(); }
    mins.forEach(function (x) { m.appendChild(ui.el('option', { value: x, text: x + ' 分' })); });
    e.appendChild(ui.el('option', { value: '', text: '早めには知らせない' }));
    (earlyList || []).forEach(function (n) { e.appendChild(ui.el('option', { value: String(n), text: MP.taskView.earlyText(n) + '前にも知らせる' })); });
    h.value = time ? time.slice(0, 2) : '';
    m.value = curM;
    e.value = time && early ? String(early) : '';
    // 朝の切り替わり（6:00）より前の時刻は、次の日の朝として知らせる（タスクの「◯日」は 6:00 から次の日の 6:00 まで。仕上げの計画 第4章）
    var next = ui.el('p', { id: id + '-rem-next', class: 'hint', text: '朝 ' + Math.floor(MP.config.TASK_DAY_START_MIN / 60) + ':00 より前の時刻は、次の日の朝として知らせます' });
    var sync = function () {
      m.disabled = h.value === ''; e.disabled = h.value === '';
      next.hidden = h.value === '' || !CT.remindNextDay(h.value + ':' + m.value, MP.config.TASK_DAY_START_MIN);
    };
    h.addEventListener('change', sync);
    m.addEventListener('change', sync);
    sync();
    var box = ui.el('div', {}, [
      ui.el('div', { class: 'field' }, [ui.el('label', { for: h.id, text: 'リマインダー（やる日のこの時刻に知らせる）' }), ui.el('div', { class: 'time-row' }, [h, m]), next]),
      field(ui, '早めの知らせ', e),
    ]);
    return {
      box: box,
      read: function () {
        var t = h.value === '' ? '' : h.value + ':' + m.value;
        if (t !== '' && !CT.isTime(t)) return '知らせる時刻を選び直してください';
        return { remindTime: t, remindEarly: t === '' || e.value === '' ? null : Number(e.value) };
      },
    };
  }

  /**
   * 足す・依頼する・くり返しを足す（計画 docs/plans/ui-redesign-2-tasks-plan.md 1-5・第3章）。
   * 値 → 送る中身は MP.taskSheet.addRequest（Node でも試験する）。誤りは窓の中に出し、窓は閉じない。［足す］は 1 回だけ効く
   */
  function add(o) {
    var ui = MP.ui, TS = MP.taskSheet;
    var id = 'tdlg' + (++seq);
    var err = ui.el('p', { id: id + '-err', class: 'field-error', role: 'alert', hidden: true });
    var content = ui.el('input', { type: 'text', id: id + '-content', autocomplete: 'off', maxlength: String(o.rules.contentMax * 2) });
    // だれのタスク: 自分か、ほかの人（部署ごと）への依頼
    var names = {}, known = {};
    var owner = ui.el('select', { id: id + '-owner' }, [ui.el('option', { value: o.meId, text: '自分' })]);
    (o.departments || []).forEach(function (d) { known[d.deptId] = true; });
    (o.departments || []).map(function (d) { return { label: d.name, deptId: d.deptId }; }).concat([{ label: '部署なし', deptId: '' }]).forEach(function (g) {
      var list = o.people.filter(function (p) { return p.active && p.employeeId !== o.meId && (g.deptId ? p.deptId === g.deptId : !known[p.deptId]); });
      if (!list.length) return;
      var box = (o.departments || []).length ? ui.el('optgroup', { label: g.label }) : owner;
      list.forEach(function (p) { names[p.employeeId] = p.name; box.appendChild(ui.el('option', { value: p.employeeId, text: p.name + ' に依頼する' })); });
      if (box !== owner) owner.appendChild(box);
    });
    owner.value = o.ownerId || o.meId;
    // 締め切り: 見ている日を 0 日目として、見本の 6 つと「日を選ぶ」
    var due = ui.el('select', { id: id + '-due-sel' }, [ui.el('option', { value: '', text: 'なし' })].concat([0, 1, 2, 5, 6, 7].map(function (n) {
      var d = CT.addDays(o.date, n);
      return ui.el('option', { value: d, text: TS.mdw(d) + ' まで' });
    }), [ui.el('option', { value: 'pick', text: '日を選ぶ' })]));
    var dueDate = ui.el('input', { type: 'date', id: id + '-due' });
    var dueT = timeSelects(ui, id + '-due', '', '締め切り', '時刻なし');
    var urgent = ui.el('input', { type: 'checkbox', id: id + '-urgent' });
    // くり返し
    var repeat = ui.el('select', { id: id + '-repeat' }, [['', 'くり返さない'], ['毎日', '毎日'], ['曜日', '毎週'], ['毎月', '毎月'], ['毎年', '毎年']]
      .map(function (x) { return ui.el('option', { value: x[0], text: x[1] }); }));
    var week = [];
    var wdBox = ui.el('div', { class: 'wd-row', role: 'group', 'aria-label': '曜日' }, ['日', '月', '火', '水', '木', '金', '土'].map(function (t, w) {
      week[w] = w === CT.dowOf(o.date);
      var b = ui.el('button', { type: 'button', class: 'btn wd', text: t, 'aria-label': t + '曜', 'aria-pressed': week[w] ? 'true' : 'false' });
      b.addEventListener('click', function () { week[w] = !week[w]; b.setAttribute('aria-pressed', week[w] ? 'true' : 'false'); });
      return b;
    }));
    var monthDay = ui.el('select', { id: id + '-mday' });
    for (var k = 1; k <= 31; k++) monthDay.appendChild(ui.el('option', { value: String(k), text: k + ' 日' }));
    monthDay.appendChild(ui.el('option', { value: 'last', text: '月の最後の日' }));
    monthDay.value = String(Number(o.date.slice(8, 10)));
    var H = CT.HOLIDAY;
    var holiday = ui.el('select', { id: id + '-holiday' }, [[H.PREV, '前の営業日に入れる'], [H.NEXT, '次の営業日に入れる'], [H.SKIP, '入れない'], [H.KEEP, 'そのまま入れる']]
      .map(function (x) { return ui.el('option', { value: x[0], text: x[1] }); }));
    var hint = ui.el('p', { id: id + '-repeat-hint', class: 'hint' });
    var noDue = ui.el('p', { id: id + '-no-due', class: 'hint', text: 'くり返しには締め切りを付けられません' });
    var toRecur = ui.el('button', { type: 'button', class: 'btn link-btn', text: '細かい決め方は「くり返しタスク」で' });
    // くわしく
    var date = ui.el('input', { type: 'date', id: id + '-date', value: o.date });
    var very = ui.el('input', { type: 'checkbox', id: id + '-very' });
    var remF = remindFields(ui, id, '', null, o.rules.remindEarly);
    var hidden = ui.el('input', { type: 'checkbox', id: id + '-hidden' });
    var check = function (input, text) { return ui.el('label', { class: 'check' }, [input, document.createTextNode(text)]); };

    var dueBox = field(ui, '締め切り', due), dueDateBox = field(ui, '締め切りの日', dueDate);
    var monthBox = field(ui, '毎月の日', monthDay), holBox = field(ui, '休みに当たるとき', holiday);
    var repBox = field(ui, 'くり返す', repeat);
    var repMore = ui.el('div', {}, [wdBox, monthBox, holBox, hint, noDue, toRecur]);
    var detail = ui.el('div', { id: id + '-detail', class: 'sheet-detail', hidden: true },
      [field(ui, 'やる日', date), dueT.box, check(very, '至急（急ぎより先に出ます）'), remF.box, check(hidden, 'ほかの人に隠す 🔒')]);
    var fold = ui.el('button', { type: 'button', id: id + '-fold', class: 'btn block', text: 'くわしく ▼', 'aria-expanded': 'false', 'aria-controls': id + '-detail' });
    fold.addEventListener('click', function () {
      detail.hidden = !detail.hidden;
      fold.textContent = detail.hidden ? 'くわしく ▼' : 'くわしく ▲';
      fold.setAttribute('aria-expanded', detail.hidden ? 'false' : 'true');
    });
    var read = function () {
      return {
        ownerId: owner.value, date: date.value, content: content.value, urgent: urgent.checked, veryUrgent: very.checked,
        due: due.value === 'pick' ? dueDate.value || '?' : due.value, dueTime: dueT.read(), hidden: hidden.checked,
        repeat: owner.value === o.meId ? repeat.value : '', weekdays: [0, 1, 2, 3, 4, 5, 6].filter(function (w) { return week[w]; }),
        day: monthDay.value === 'last' ? 'last' : Number(monthDay.value), holiday: holiday.value,
      };
    };
    // 相手を選ぶとくり返しの欄が消える。くり返しを選ぶと締め切りの欄が消える（選んであった締め切りは、戻したらまた出る）
    var sync = function () {
      var v = read(), rep = v.repeat;
      repBox.hidden = owner.value !== o.meId;
      repMore.hidden = !rep;
      wdBox.hidden = rep !== '曜日';
      monthBox.hidden = rep !== '毎月';
      dueBox.hidden = !!rep;
      dueDateBox.hidden = !!rep || due.value !== 'pick';
      dueT.box.hidden = !!rep || due.value === '';
      hint.textContent = CT.isDate(v.date) ? TS.repeatHint(v, o.today) : '';
      hint.hidden = hint.textContent === '';
      err.hidden = true;
    };
    [owner, due, repeat, monthDay, date].forEach(function (x) { x.addEventListener('change', sync); });
    sync();
    var fired = false, win = null;
    var ok = function () {
      if (fired) return;
      var v = read();
      if (due.value === '') v.dueTime = ''; // 締め切り無しに戻したら、隠れた時刻は送らない
      var rm = remF.read();
      var r = typeof rm === 'string' ? { error: rm } : TS.addRequest(Object.assign(v, rm), { meId: o.meId, today: o.today, rules: o.rules, ownerName: names[v.ownerId] });
      if (r.error) {
        err.textContent = r.error;
        err.hidden = false;
        if (err.scrollIntoView) err.scrollIntoView({ block: 'nearest' });
        if (!trim(content.value)) content.focus();
        return;
      }
      fired = true;
      win.pick(r);
    };
    content.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229) return; // 変換の途中の Enter では足さない
      ev.preventDefault();
      ok();
    });
    var body = ui.el('div', {}, [field(ui, 'やること（' + o.rules.contentMax + ' 字まで）', content), field(ui, 'だれのタスク', owner), dueBox, dueDateBox,
      check(urgent, '急ぎ'), repBox, repMore, fold, detail, err,
      ui.el('div', { class: 'sheet-ops' }, [ui.el('button', { type: 'button', id: id + '-ok', class: 'btn primary block', text: '足す', on: { click: ok } })])]);
    var dirty = function () { return trim(content.value) !== ''; };
    win = TS.open({ title: TS.mdw(o.date) + ' にタスクを足す', body: body, cls: 'tk-add', buttons: [{ label: 'やめる', value: null }], keep: dirty });
    toRecur.addEventListener('click', function () {
      var go = function (yes) { if (yes) win.pick({ go: 'task_recurring.html' }); };
      if (!dirty()) go(true); else ui.confirm('くり返しタスクの画面へ', '書きかけの内容は消えます。移りますか？', '移る').then(go);
    });
    return win.done;
  }

  function defer(o) {
    var ui = MP.ui;
    var it = o.it;
    var input = ui.el('input', { type: 'date', id: 'defer-date', min: o.today, max: CT.addDays(o.today, o.rules.deferMaxDays), value: CT.nextBusinessDay(it.date < o.today ? o.today : it.date, null) });
    var body = ui.el('div', {}, [field(ui, '先送り先の日', input)]);
    if (it.due) body.appendChild(ui.el('p', { class: 'sub', text: '締め切りは ' + md(it.due) + ' です（先送りしても締め切りは変わりません）' }));
    return ask(ui, { title: '先送り', body: body, okLabel: '先送りする' }, function () {
      if (!CT.isDate(input.value)) return '日付を選んでください';
      if (input.value === it.date) return '同じ日へは先送りできません';
      return { to: input.value }; // 文字をそのまま返すと「誤りの文」と見なされるので、包んで返す
    }).then(function (r) {
      if (!r || !r.value) return null;
      return deferCheck(it, r.value.to);
    });
  }

  /** 移る先が締め切りを過ぎるときの確かめ（「次の平日」と「日を選んで」の両方が通る。計画 4-2）。やめたら null */
  function deferCheck(it, to) {
    if (!it.due || to <= it.due) return Promise.resolve(to);
    return MP.ui.confirm('締め切りを過ぎます', '締め切り（' + md(it.due) + '）より後の ' + md(to) + ' へ先送りします。よろしいですか？', '先送りする')
      .then(function (ok) { return ok ? to : null; });
  }

  /** 日を選ぶ（スマホの日の行）。o: { day, today } → 'yyyy-MM-dd'（やめたら null） */
  function pickDay(o) {
    var ui = MP.ui, win = null;
    var input = ui.el('input', { type: 'date', id: 'pick-date', value: o.day });
    var err = ui.el('p', { class: 'field-error', role: 'alert', hidden: true });
    var ok = function () {
      if (!CT.isDate(input.value)) { err.textContent = '日付を選んでください'; err.hidden = false; return; }
      win.pick(input.value);
    };
    var btns = [ui.el('button', { type: 'button', id: 'pick-ok', class: 'btn primary block', text: 'この日を見る', on: { click: ok } })];
    if (o.today) btns.push(ui.el('button', { type: 'button', id: 'pick-today', class: 'btn block', text: '今日へ', on: { click: function () { win.pick(o.today); } } }));
    win = MP.taskSheet.open({ title: '日を選ぶ', body: ui.el('div', {}, [field(ui, '見る日', input), err, ui.el('div', { class: 'sheet-ops' }, btns)]) });
    return win.done;
  }

  /** 見る部署を選ぶ（見る範囲を絞るだけ。権限ではない）。o: { departments, deptId } → { deptId }（やめたら null） */
  function dept(o) {
    var ui = MP.ui, win = null;
    var item = function (id, name) {
      var on = o.deptId === id;
      return ui.el('button', { type: 'button', class: 'btn block' + (on ? ' primary' : ''), text: name, 'aria-pressed': on ? 'true' : 'false', on: { click: function () { win.pick({ deptId: id }); } } });
    };
    var kids = o.departments.map(function (d) { return item(d.deptId, d.name); }).concat([item('', '全員')]);
    win = MP.taskSheet.open({ title: '見る部署を変える', body: ui.el('div', { id: 'dept-bar', class: 'sheet-ops' }, kids) });
    return win.done;
  }

  function due(o) {
    var ui = MP.ui;
    var id = 'tdlg' + (++seq);
    var f = dueFields(ui, id, o.it.due, o.it.dueTime);
    var body = ui.el('div', {}, [ui.el('p', { class: 'dialog-body', text: '「' + o.it.content + '」' }), f.box]);
    return ask(ui, { title: '締め切り', body: body }, function () { return f.read(); })
      .then(function (r) { return r && r.value ? r.value : null; });
  }

  function remind(o) {
    var ui = MP.ui;
    var id = 'tdlg' + (++seq);
    var f = remindFields(ui, id, o.it.remindTime || '', o.it.remindEarly || null, o.rules.remindEarly);
    var body = ui.el('div', {}, [ui.el('p', { class: 'dialog-body', text: '「' + o.it.content + '」' }), f.box,
      ui.el('p', { class: 'sub', text: 'ポータルを開いている間に、画面の上の帯で知らせます（パソコンは通知も）。先送りすると、新しい日の同じ時刻に知らせます。' })]);
    return ask(ui, { title: 'リマインダー', body: body }, function () { return f.read(); })
      .then(function (r) { return r && r.value ? r.value : null; });
  }

  function text(o) {
    var ui = MP.ui;
    var id = 'tdlg' + (++seq);
    var input = ui.el('input', { type: 'text', id: id + '-text', autocomplete: 'off', value: o.value || '', maxlength: String(o.max * 2) });
    var body = ui.el('div', {}, [field(ui, o.label + '（' + o.max + ' 字まで）', input)]);
    if (o.hint) body.appendChild(ui.el('p', { class: 'sub', text: o.hint }));
    return ask(ui, { title: o.title, body: body, okLabel: o.okLabel }, function () {
      var v = trim(input.value);
      if (/[\r\n]/.test(v)) return '改行は入れられません';
      if (o.required && v === '') return o.label + 'を入れてください';
      return { text: v };
    }).then(function (r) { return r && r.value ? r.value.text : null; });
  }

  function handover(o) {
    var ui = MP.ui;
    var id = 'tdlg' + (++seq);
    var h = o.h || null;
    var dept = ui.el('select', { id: id + '-dept' });
    var opts = [];
    // 社員は自分の部署か全員。部長・管理者はどの部署でも。直すときは、今の部署もそのまま選べる
    o.departments.forEach(function (d) {
      if (o.canAnyDept || d.deptId === o.myDeptId || (h && h.deptId === d.deptId)) opts.push({ value: d.deptId, text: d.name });
    });
    if (h && h.deptId !== '全員' && !opts.some(function (x) { return x.value === h.deptId; })) opts.push({ value: h.deptId, text: h.deptName || h.deptId });
    opts.push({ value: '全員', text: '全員' });
    opts.forEach(function (x) { dept.appendChild(ui.el('option', { value: x.value, text: x.text })); });
    dept.value = h ? h.deptId : (o.deptId && opts.some(function (x) { return x.value === o.deptId; }) ? o.deptId : opts[0].value);
    var from = ui.el('input', { type: 'date', id: id + '-from', value: h ? h.from : o.date });
    var to = ui.el('input', { type: 'date', id: id + '-to', value: h ? h.to : o.date });
    var content = ui.el('textarea', { id: id + '-content', rows: '4' });
    content.value = h ? h.content : '';
    var body = ui.el('div', {}, [
      field(ui, 'だれに（部署）', dept),
      field(ui, '出し始める日', from),
      field(ui, '出し終わる日（' + o.rules.handoverMaxDays + ' 日先まで）', to),
      field(ui, '内容（' + o.rules.memoMax + ' 字まで）', content),
    ]);
    var extra = h ? [{ label: 'この申し送りを消す', value: 'remove', kind: 'danger' }] : [];
    return ask(ui, { title: h ? '申し送りを直す' : '申し送りを書く', body: body, okLabel: h ? '直す' : '書く', extra: extra }, function () {
      var c = trim(content.value);
      if (!CT.isDate(from.value) || !CT.isDate(to.value)) return '日付を選んでください';
      if (to.value < from.value) return '出し終わる日は、出し始める日より後にしてください';
      if (CT.dayNumber(to.value) - CT.dayNumber(from.value) + 1 > o.rules.handoverMaxDays) return '期間は ' + o.rules.handoverMaxDays + ' 日までです';
      if (c === '') return '内容を入れてください';
      return { deptId: dept.value, from: from.value, to: to.value, content: c };
    }).then(function (r) {
      if (!r) return null;
      if (r.extra === 'remove') {
        return ui.confirm('申し送りを消す', 'この申し送りを消しますか？', '消す', 'danger').then(function (ok) { return ok ? { remove: true } : null; });
      }
      return r.value;
    });
  }

  MP.taskDialogs = { add: add, pickDay: pickDay, dept: dept, defer: defer, deferCheck: deferCheck, due: due, remind: remind, remindFields: remindFields, text: text, handover: handover };
})();
