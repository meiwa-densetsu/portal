/*
 * 日報（表形式・Excel 風）。手順7。計画 docs/plans/stage1-step7-plan.md 第2章・3-7
 *
 * 締めの期間1回分を表で直し、「保存」で直した日をまとめて送る（report.saveMany）。正しい日だけ保存され、誤りの日は状態の列に理由が出る。
 * 昼・夜の欄のどちらに入れても、保存のときに共有の計算（CalcReport.toSlots）が時刻から振り分け直す。
 * 夜の勤務の 7 列と「振替・不足」は、ふだん隠す（計画 docs/plans/ui-redesign-1-plan.md 2-3）。夜の中身がどこかの行にあれば必ず出す（隠れた欄に値があるまま保存しない）。
 * 行ごとの requestId: 中身を変えたら作り直す。結果が分からない（NETWORK・INTERNAL・BUSY）ときは同じものを送り直す（3-7）
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui;
    ui.watchBroken(['page_report_grid.js']); // このファイルから出て誰も拾わなかった例外が出たら「読み込み直す」だけにする（保険）
    var CR = window.CalcReport;
    var CW = window.CalcWorktime;
    var GC = MP.gridCore;
    var T = MP.reportText;
    var RD = MP.reportDays;                       // 「入れていない日」の数え方はここだけ（report_days.js）
    var LV = MP.leaveView;
    var DOW = ['日', '月', '火', '水', '木', '金', '土'];
    var COLS = CR.INPUT_COLS;                     // 入力の15列（昼7・夜7・備考。施工内容は勤務ごと: 手順10b）
    var SLOT = { day: '昼_', night: '夜_' };
    var KEYS = { arrive: '出社', start: '開始', end: '終了', leave: '退社', direct: '直行直帰', place: '作業場所', content: '施工内容' };
    var TIME_KEYS = ['arrive', 'start', 'end', 'leave'];
    var CALC = ['実働', '振替・不足', '状態'];
    var VIEW_KEY = 'mp_report_view';
    var HOW_TO = 'セルを選んで打つと入ります（Enter で下へ、矢印で移動）。\n時刻は「9」「930」でも入ります。\nExcel からの貼り付け・コピーができます。右下の小さな四角を下へ引っぱると写せます。\n昼・夜のどちらの欄に入れても、保存のときに時刻から日勤・夜勤を決め直します。\n黄色の行は、まだ保存していません。';

    var me = null, data = null, target = null, grid = null, saving = false;
    var loading = false; // 期間・社員を読み込み直している間（表と保存を止める）
    var broken = false;  // 読み込んだ後の描画が例外で止まった（出ている見出し・表と data の社員が食い違うかもしれない）。描画が終わるまで、直すのも保存もしない
    var stale = false;   // 保存した後、まだ期間を読み直せていない（入れていない日の数を出さない）
    var picking = false; // 「社員を選ぶ」を押した
    var wantNight = false, showNight = false, showBal = false; // 夜の勤務の 7 列（wantNight = 自分で出した）・振替と不足の列を出すか
    var rows = [];   // [{ day, base（サーバーの入力14列）, cur（今の入力）, baseVersion, rid, status, err, server, info }]

    function fmt(min) { return min === null || min === undefined ? '' : CW.formatHm(min); }
    function dateLabel(d) { return Number(d.date.slice(5, 7)) + '/' + Number(d.date.slice(8, 10)) + '（' + DOW[d.dow] + '）'; }
    function emptyInput() { var o = {}; COLS.forEach(function (c) { o[c] = ''; }); return o; }
    function inputOf(row) { var o = emptyInput(); if (row) COLS.forEach(function (c) { o[c] = row[c] === null || row[c] === undefined ? '' : String(row[c]); }); return o; }
    function same(a, b) { return COLS.every(function (c) { return a[c] === b[c]; }); }
    function isDirty(x) { return !same(x.cur, x.base); }
    function anyDirty() { return rows.some(isDirty); }
    function hasInput(inp) { return COLS.some(function (c) { return inp[c] !== ''; }); }
    function remember(v) { try { window.localStorage.setItem(VIEW_KEY, v); } catch (e) { /* 覚えられなくても動く */ } }

    // ------------------------------------------------------------------ 1行の確かめと計算（画面で。最終はサーバー）

    function groupEntry(inp, slot) {
      var e = {};
      Object.keys(KEYS).forEach(function (k) { e[k] = inp[SLOT[slot] + KEYS[k]]; });
      return e;
    }
    function entryEmpty(e) { return Object.keys(KEYS).every(function (k) { return String(e[k]).trim() === ''; }); }

    /** 送る形 { entries, note } と、勤務の番号 → 欄（day・night）の対応 */
    function toSend(inp) {
      var entries = [], from = [];
      ['day', 'night'].forEach(function (s) { var e = groupEntry(inp, s); if (!entryEmpty(e)) { entries.push(e); from.push(s); } });
      return { input: { entries: entries, note: inp['備考'] }, from: from };
    }

    function finalRow(i) {
      if (i < 0) return data.neighbors ? data.neighbors.before.input : null; // 部長が見るだけのときは隣の日は無い
      if (i >= rows.length) return data.neighbors ? data.neighbors.after.input : null;
      var s = CR.toSlots(CR.normalizeDay(toSend(rows[i].cur).input, data.rules), CW, data.rules);
      return s.ok ? s.row : rows[i].base;
    }

    /** その行の誤り（セルごと）・計算・知らせ */
    function analyze(i) {
      var x = rows[i], R = data.rules, out = { cell: {}, first: '', work: null, bal: null, info: '' };
      if (!hasInput(x.cur)) return out;
      var send = toSend(x.cur);
      var put = function (col, msg) { if (!out.cell[col]) out.cell[col] = msg; if (!out.first) out.first = msg; };
      var slots = CR.toSlots(CR.normalizeDay(send.input, R), CW, R);
      if (!slots.ok) {
        slots.errors.forEach(function (e) {
          var msg = T.MESSAGES[e.code] || '入力が正しくありません';
          if (e.entry === null || e.entry === undefined) put('備考', msg);
          else put(SLOT[send.from[Math.min(e.entry, send.from.length - 1)] || 'day'] + KEYS[e.field || 'arrive'], msg);
        });
        return out;
      }
      ['day', 'night'].forEach(function (k) {
        var idx = slots.slotOf[k];
        if (idx === undefined || send.from[idx] === k) return;
        var only = !slots.row['昼_出社'] && !slots.row['夜_出社']; // 時刻の無い施工内容（有給など）は昼の欄に入る（手順10b 2-1）
        out.info = only ? '時刻の無い施工内容は、昼の欄に移ります' : k === 'night' ? '夜勤として保存します（夜の欄に移ります）' : '日勤として保存します（昼の欄に移ります）';
      });
      if (!x.day.canCalc) return out;
      // 勤務の中の休みは実働から引く（休暇 第17章。サーバーと同じ共有の計算）
      var calc = CR.calcDay(slots.row, { date: x.day.date, breakType: x.day.breakType, leaves: MP.leaveView.reportLeavesFor(data, x.day.date) }, CW, R);
      if (!calc.ok) { out.first = T.MESSAGES[calc.errors[0].code] || '計算できません'; return out; }
      var ov = CR.checkOverlap(finalRow(i - 1), slots.row, finalRow(i + 1), CW, R);
      if (ov.errors.length) {
        var o = ov.errors[0];
        var shown = send.from[slots.slotOf[o.slot]] || o.slot;
        put(SLOT[shown] + KEYS[o.field], T.MESSAGES.OVERLAP + '（' + (T.WITH[o.with] || '') + '）');
        return out;
      }
      out.work = calc.work;
      out.bal = CR.balance(calc.work, x.day.companyScheduled, !!calc.slots.night, CW, R);
      return out;
    }

    // ------------------------------------------------------------------ 表

    var columns = [];
    function buildColumns() {
      columns = [];
      (showNight ? ['day', 'night'] : ['day']).forEach(function (s) {
        Object.keys(KEYS).forEach(function (k) {
          var col = { key: SLOT[s] + KEYS[k], label: KEYS[k], group: !showNight ? '' : s === 'day' ? '昼の勤務' : '夜の勤務', kind: TIME_KEYS.indexOf(k) >= 0 ? 'time' : k === 'direct' ? 'select' : 'text' };
          if (k === 'direct') col.options = CR.DIRECT_VALUES.map(function (v) { return { value: v, text: v === '' ? 'なし' : v }; });
          columns.push(col);
        });
      });
      columns.push({ key: '備考', label: '備考', kind: 'text' });
      CALC.forEach(function (k) { if (k !== '振替・不足' || showBal) columns.push({ key: k, label: k, kind: 'calc' }); });
    }

    /** 夜の欄に中身のある行があるか（今の入力か、保存ずみの値） */
    function hasNight() {
      return rows.some(function (x) { return Object.keys(KEYS).some(function (k) { return x.cur[SLOT.night + KEYS[k]] !== '' || x.base[SLOT.night + KEYS[k]] !== ''; }); });
    }

    /** 表を作る（読み込んだとき・列を出し入れしたとき） */
    function createGrid() {
      buildColumns();
      grid = MP.grid.create(ui.$('grid'), {
        fitText: 262, // 文字の列の中身の幅（style.css の .grid-col-text の最大 280px から左右の余白と線を引いた残り）
        columns: columns, rowCount: rows.length, rowHead: rowHead,
        value: function (i, c) { var col = columns[c]; return col.kind === 'calc' ? display(i, c) : rows[i].cur[col.key]; },
        display: display, editable: editable, cellState: cellState, change: ui.drawing(change), // 表を直したときの描き直しも包む
        notify: function (t, k) { ui.pageMessage(t, k === 'ok' ? 'ok' : 'warn'); },
      });
      ui.$('toggle-night').textContent = showNight ? '夜の勤務の欄をしまう' : '夜の勤務の欄を出す';
      ui.$('toggle-bal').textContent = showBal ? '振替・不足の欄をしまう' : '振替・不足の欄を出す';
    }

    /** 列を出し入れした後に、表を作り直す。選んでいた行と列は、列の名前で合わせて選び直す */
    function rebuildGrid() {
      var s = grid.selection();
      var keys = [columns[s.c1].key, columns[s.c2].key];
      createGrid();
      var at = keys.map(function (k) { for (var c = 0; c < columns.length; c++) if (columns[c].key === k) return c; return 0; });
      grid.select(s.r1, at[0]);
      if (s.r2 !== s.r1 || at[1] !== at[0]) { // 何マスも選んでいた: Shift を押しながら押したのと同じ
        var td = ui.$('grid').querySelector('td[data-r="' + s.r2 + '"][data-c="' + at[1] + '"]');
        td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, shiftKey: true }));
      }
      if (saving || loading || broken) grid.setLocked(true);
    }

    function toggleNight() {
      if (showNight && hasNight()) { ui.pageMessage('夜の勤務が入っている日があるので、夜の欄はしまえません', 'warn'); return; }
      showNight = !showNight;
      wantNight = showNight;
      rebuildGrid();
      showTools();
    }

    function toggleBal() {
      showBal = !showBal;
      rebuildGrid();
      showTools();
    }

    /** 選んでいる行に合わせて、「前の日と同じに」の言葉と、「…」の行き先を変える */
    function showTools() {
      if (!grid || !rows.length) return;
      var list = grid.selectedRows();
      var d = rows[list[0]].day;
      ui.$('copy-prev').textContent = list.length > 1 ? '選んだ ' + list.length + ' 日を前の日と同じに' : dateLabel(d) + ' を前の日と同じに';
      var date = encodeURIComponent(d.date <= data.today ? d.date : data.days[0].date);
      ui.$('to-day').href = 'report.html?view=day&date=' + date + (target ? '&employee=' + encodeURIComponent(target) : '');
      ui.$('to-leave').href = 'leave.html?date=' + encodeURIComponent(d.date) + (target ? '&employeeId=' + encodeURIComponent(target) : '');
    }

    function rowHead(i) {
      var d = rows[i].day, out = d.state === 'out'; // 部長の範囲外の日
      // 休暇（段階2）: 行の見出しに「有」「振」「欠」と時刻（色だけに頼らない。古いサーバーの答えで leave が無くても落ちない）
      // 休みを出さない部署の日（plain。計画 第3章）では、休みの印も会社の休みの印も出さない
      var lv = d.plain ? '' : Array.isArray(d.leave) ? d.leave.map(function (l) { return LV.mark(l); }).join(' ') + (d.leaveAuto ? ' 自動' : '')
        : d.leave && d.leave.label ? d.leave.label : ''; // 部長が他の人を見るときは { label, minutes } だけ
      return { text: dateLabel(d) + (out ? '（範囲外）' : '') + (lv ? ' ' + lv : ''), label: dateLabel(d) + (out ? ' 範囲外' : '') + (lv ? ' 休み ' + lv : ''),
        cls: (d.dow === 0 ? 'sun' : d.dow === 6 ? 'sat' : '') + (d.companyType === 'H' && !d.plain ? ' off' : '') + (isDirty(rows[i]) ? ' rp-edit' : '') };
    }

    /**
     * 完了したタスクを、施工内容が空の勤務に入れる（タスクリストの計画 2-9。1日ずつの画面と同じ決まり）。入れた日の数を返す。
     * 入れる先: 日勤の出社があれば昼、無くて夜勤の出社があれば夜、時刻が無ければ昼。その欄が空のときだけ。保存は本人が押す。
     * 入れるのは、施工内容の字数に入る分だけ（CalcTask.reportFill。1 日ずつの画面と同じ計算）。文の途中では切らない。返す値: { days: 入れた日の数, leftDays: 入らないタスクのあった日の数 }
     */
    function fillFromTasks() {
      var out = { days: 0, leftDays: 0 };
      if (!data.completedTasks || MP.guard.viewing()) return out;
      if (data.closing && data.closing.closed) return out; // 締めた期間は入れない（管理者本人でも）
      rows.forEach(function (x, i) {
        var texts = data.completedTasks[x.day.date];
        if (!texts || !texts.length) return;
        var cur = x.cur;
        var col = cur['昼_出社'] ? '昼_施工内容' : cur['夜_出社'] ? '夜_施工内容' : (cur['昼_開始'] || cur['昼_終了'] || cur['昼_退社'] || cur['夜_開始'] || cur['夜_終了'] || cur['夜_退社']) ? null : '昼_施工内容';
        if (!col || String(cur[col]).trim() !== '' || !rowEditable(i)) return;
        var fill = window.CalcTask.reportFill(texts, data.rules.REPORT.CONTENT_MAX, CR.textLength);
        if (fill.left.length) out.leftDays++;
        if (fill.text === '') return;
        cur[col] = fill.text;
        out.days++;
      });
      return out;
    }

    function editable(i, c) { return columns[c].kind !== 'calc' && rowEditable(i); }

    /** その日を直せるか */
    function rowEditable(i) {
      var d = rows[i].day;
      return !saving && data.editable && d.canCalc && d.date <= data.today &&
        data.firstDate !== null && d.date >= data.firstDate && rows[i].status !== 'conflict';
    }

    function statusText(i, a) {
      var x = rows[i], d = x.day;
      if (x.status === 'conflict') return '他の画面で更新されています（下で選んでください）';
      if (d.date > data.today) return '';
      if (!d.canCalc) return '社員の履歴がありません（管理者へ）';
      if (x.status === 'error' && x.err) return '保存できません: ' + x.err.message;
      if (a.first) return '誤り: ' + a.first;
      if (x.status === 'unknown') return '保存できたか分かりません（もう一度「保存」）';
      if (isDirty(x)) return '保存していない' + (a.info ? '・' + a.info : '');
      if (x.status === 'saved') return '保存しました';
      if (d.needsRecalc) return '計算し直しが要る（管理者）';
      if (d.state === 'out' || d.plain || hasInput(x.cur)) return '';
      if (RD.isMissing(d, data.today)) return 'まだ';
      if (Array.isArray(d.leave) && d.leaveDay) return LV.dayContent(d.leave);
      return d.companyType === 'H' ? '休み' : '';
    }

    var cache = [];
    function analyzeAll() { cache = rows.map(function (x, i) { return analyze(i); }); }

    function display(i, c) {
      var col = columns[c], a = cache[i] || {};
      if (col.key === '実働') return a.work === null || a.work === undefined ? '' : fmt(a.work);
      if (col.key === '振替・不足') {
        if (!a.bal) return '';
        if (a.bal.furikae) return '+' + fmt(a.bal.furikae);
        if (a.bal.shortage) return '−' + fmt(a.bal.shortage);
        return '';
      }
      if (col.key === '状態') return statusText(i, a);
      var v = rows[i].cur[col.key];
      return col.kind === 'select' && v === '' ? '' : v;
    }

    function cellState(i, c) {
      var col = columns[c], x = rows[i], a = cache[i] || {};
      if (col.key === '状態') {
        var t = statusText(i, a);
        var cls = x.status === 'conflict' || (x.status === 'error' && x.err) || a.first ? 'st-err' : x.status === 'unknown' || isDirty(x) ? 'st-dirty' : x.status === 'saved' ? 'st-ok' : t === 'まだ' ? 'rp-late' : '';
        return { cls: cls + (isDirty(x) ? ' rp-edit' : ''), title: t };
      }
      if (col.kind === 'calc') return { cls: isDirty(x) ? 'rp-edit' : '' };
      var msg = a.cell && a.cell[col.key];
      var dirty = x.cur[col.key] !== x.base[col.key];
      return { cls: (msg ? 'err' : '') + (dirty ? ' dirty' : '') + (isDirty(x) ? ' rp-edit' : ''), title: msg || '' };
    }

    function change(list) {
      var touched = {};
      list.forEach(function (ch) {
        var col = columns[ch.c];
        if (!col || col.kind === 'calc') return;
        var v = ch.value === null || ch.value === undefined ? '' : String(ch.value);
        if (col.kind === 'time') v = GC.parseLooseTime(v).value;
        if (col.kind === 'select') { var t = v.trim(); v = t === 'なし' ? '' : t; }
        rows[ch.r].cur[col.key] = v;
        touched[ch.r] = true;
      });
      Object.keys(touched).forEach(function (r) {
        var x = rows[r];
        x.rid = null; // 中身を変えたら requestId を作り直す（3-7）
        if (x.status !== 'conflict') { x.status = ''; x.err = null; }
      });
      after();
    }

    function after() {
      analyzeAll();
      if (grid && !showNight && hasNight()) { showNight = true; rebuildGrid(); } // 夜の中身が入ったら、夜の欄を必ず出す
      else if (grid) grid.refresh();
      renderSummary();
    }

    function renderSummary() {
      var work = 0, dirty = 0, errs = 0;
      cache.forEach(function (a, i) { if (a.work) work += a.work; if (isDirty(rows[i])) dirty++; if (a.first || rows[i].status === 'error' || rows[i].status === 'conflict') errs++; });
      var dl = ui.clear(ui.$('totals'));
      var list = [['実働の合計', fmt(work) || '0:00']];
      if (!RD.allPlain(data) && !stale) list.push(['入れていない日', RD.missing(data).length + '日']);
      list.push(['保存していない日', dirty + '日'], ['誤りのある日', errs + '日', errs > 0]);
      list.forEach(function (kv) { dl.appendChild(ui.el('div', { class: kv[2] ? 'bad' : '' }, [ui.el('dt', { text: kv[0] }), ui.el('dd', { text: kv[1] })])); });
      ui.$('bar-note').textContent = dirty ? '黄色の行は、まだ保存していません' : '時刻は「9」や「930」と打っても入ります';
      ui.$('save').textContent = dirty ? '保存（' + dirty + ' 日分）' : '保存';
      showTools();
      ui.$('save').disabled = saving || loading || broken || !data.editable || MP.guard.viewing(); // 社員の画面を見ている間は保存しない
      renderConflicts();
    }

    function renderConflicts() {
      var list = rows.filter(function (x) { return x.status === 'conflict'; });
      var box = ui.$('conflicts');
      box.hidden = !list.length;
      var ul = ui.clear(ui.$('conflict-list'));
      var busy = saving || loading || broken; // 保存・読み込みの途中に作り直したボタンは ui.run が止めないので、ここで止める（描画が止まった後も）
      list.forEach(function (x) {
        ul.appendChild(ui.el('li', {}, [
          ui.el('div', { class: 'item-title', text: dateLabel(x.day) + ' は他の画面で更新されています' }),
          ui.el('div', { class: 'item-actions' }, [
            ui.el('button', { type: 'button', class: 'btn', text: '最新の内容にする', disabled: busy, on: { click: ui.drawing(function () { resolveConflict(x, false); }) } }),
            ui.el('button', { type: 'button', class: 'btn', text: '自分の入力で保存し直す', disabled: busy, on: { click: ui.drawing(function () { resolveConflict(x, true); }) } }),
          ]),
        ]));
      });
    }

    function resolveConflict(x, keepMine) {
      if (saving || loading || broken) return;
      var latest = inputOf(x.server);
      x.base = latest;
      x.baseVersion = x.serverVersion;
      if (!keepMine) x.cur = inputOf(x.server);
      x.day.row = x.server;
      x.status = '';
      x.err = null;
      x.rid = null;
      after();
      ui.pageMessage(keepMine ? dateLabel(x.day) + ' は、次の「保存」であなたの入力を保存します' : dateLabel(x.day) + ' を最新の内容にしました', 'ok');
    }

    // ------------------------------------------------------------------ 読み込み

    function load(date, employee, first) {
      var args = { employeeId: employee, date: date };
      var p = first ? MP.guard.enter({ load: { action: 'report.period', args: args } })
        : MP.api.call('report.period', args).then(function (res) { return { me: me, res: res }; });
      return p.then(function (r) {
        if (ui.isBroken()) return; // 「読み込み直す」だけにした後に届いた返事では、画面を描き直さない
        me = r.me;
        if (!r.res.ok) { ui.pageMessage(r.res.message, 'error'); return; }
        data = r.res.data;
        stale = false;
        broken = true; // 描画が最後まで終わったら外す
        try {
          drawLoaded();
        } catch (e) {
          ui.showBroken(); // 描画が止まったら、画面の中身を隠して「読み込み直す」だけを出す（前の社員・期間の表示や押せる物を残さない）
          throw e;
        }
      }).then(null, function (e) {
        if (broken) { try { lockBroken(); } catch (e2) { /* 画面はもう隠してある */ } }
        throw e;
      });
    }

    /** 読み込んだ答え（data）から、行・見出し・表・まとめを作る */
    function drawLoaded() {
      target = data.employee.employeeId === me.employeeId ? null : data.employee.employeeId;
      rows = data.days.map(function (d) {
        var inp = inputOf(d.row);
        return { day: d, base: inp, cur: inputOf(d.row), baseVersion: d.recordVersion, rid: null, status: '', err: null, server: null, serverVersion: null };
      });
      var filled = fillFromTasks();
      ui.$('view').hidden = false;
      if (filled.days || filled.leftDays) {
        ui.pageMessage([filled.days ? '完了したタスクから ' + filled.days + ' 日分の施工内容を入れました（黄色の行）。確かめて保存してください' : '',
          filled.leftDays ? filled.leftDays + ' 日分に、' + data.rules.REPORT.CONTENT_MAX + ' 字に収まらないため入れていないタスクがあります。短くして入れてください' : ''].filter(Boolean).join('\n'), 'info');
      }
      renderHead();
      analyzeAll();
      showNight = wantNight || hasNight(); // 夜の中身のある期間は、はじめから出す
      createGrid();
      var todayRow = 0;
      rows.forEach(function (x, i) { if (x.day.date <= data.today) todayRow = i; });
      grid.select(todayRow, 0);
      broken = false;
      renderSummary();
    }

    /**
     * 描画が止まった後は、表・保存・表を書き換える道具を押せなくする（ui.run が戻した後にも呼ぶ）。
     * 描画が終わった後（ui.run の外）に呼ぶと、道具を押せる形に戻す（道具を止めるのはここだけ）
     */
    function lockBroken() {
      ['copy-prev', 'use-pattern', 'bulk', 'revert-row', 'revert-all', 'toggle-night', 'toggle-bal'].forEach(function (id) { ui.$(id).disabled = broken; });
      if (!broken) return;
      if (grid) grid.setLocked(true);
      ui.$('save').disabled = true;
      Array.prototype.forEach.call(ui.$('conflict-list').querySelectorAll('button'), function (x) { x.disabled = true; });
    }

    function renderHead() {
      var admin = MP.guard.isAdmin(me);
      ui.$('title').textContent = target ? data.employee.name + 'さんの日報（表' + (data.viewOnly ? '・見るだけ' : '') + '）' : '日報（表）';
      ui.$('period-label').textContent = data.period.label;
      ui.$('next').disabled = !data.nextDate;
      ui.$('admin-bar').hidden = !admin || !(target || picking); // ふだんは「…」の「社員を選ぶ」から
      ui.$('pick-emp').hidden = !admin;
      ui.$('to-leave').hidden = !data.leaveReady || !!data.viewOnly || MP.guard.viewing();
      if (admin) {
        var sel = ui.clear(ui.$('emp-select'));
        (data.employees || []).forEach(function (e) {
          sel.appendChild(ui.el('option', { value: e.employeeId, text: e.name + (e.active ? '' : '（利用停止）'), selected: e.employeeId === data.employee.employeeId }));
        });
        ui.$('other-note').hidden = !target;
        ui.$('other-note').textContent = target ? data.employee.name + 'さんの日報を見ています。直すと修正履歴に残ります。' : '';
      }
      ui.$('use-pattern').hidden = !data.patterns;
      // 締めた期間の知らせ（手順8 2-4。直せるかはサーバーが editable で決める）
      var closed = !!(data.closing && data.closing.closed);
      var note = !closed ? '' : data.editable ? '締めた期間です。直すと修正履歴に残ります。' : 'この期間は締めました。直すときは管理者に頼んでください。';
      ui.$('closed-note').hidden = !note;
      ui.$('closed-note').textContent = note;
    }

    function confirmLeave() {
      if (!anyDirty()) return Promise.resolve(true);
      return ui.confirm('保存していない入力があります', '入れた内容を捨てて移りますか？', '捨てて移る', 'danger');
    }

    // ------------------------------------------------------------------ 保存（まとめて）

    function doSave() {
      if (loading || saving || broken) return; // 読み込み・保存の途中（ui.run が動かず、止めた表が戻らなくなるため）・描画が止まった後
      if (grid) grid.commitEdit();
      analyzeAll();
      var send = [], skipped = 0, waiting = 0;
      rows.forEach(function (x, i) {
        if (!isDirty(x) && x.status !== 'unknown') return;
        if (x.status === 'conflict') { waiting++; return; }
        if (!isDirty(x)) return;
        if (cache[i].first) { skipped++; return; }
        if (!x.rid) x.rid = MP.api.newRequestId();
        var s = toSend(x.cur).input;
        send.push({ x: x, day: { date: x.day.date, baseVersion: x.baseVersion, requestId: x.rid, entries: s.entries, note: s.note } });
      });
      if (!send.length) {
        ui.pageMessage(skipped || waiting ? '保存できる日がありません（誤りのある日 ' + skipped + ' 日・他の画面で更新された日 ' + waiting + ' 日）' : '保存していない日はありません', 'warn');
        after();
        return;
      }
      ui.run(ui.drawing(function () { // 保存の前後の描き直し。途中で止まったら「読み込み直す」だけにする
        // 止めるのは、ui.run が実際に動いたときだけ（ほかの送信の途中で動かないと、止めた表が戻らなくなるため）
        saving = true;
        grid.setLocked(true);
        ui.$('emp-select').disabled = true; // ui.run が止めるのはボタンだけなので、社員の選択も止める
        after();
        // 呼び出しがその場で例外を投げても、拒否と同じ処理で戻す
        var call;
        try { call = MP.api.call('report.saveMany', { employeeId: target, days: send.map(function (s) { return s.day; }) }); } catch (e) { call = Promise.reject(e); }
        return Promise.resolve(call).then(function (res) {
          if (ui.isBroken()) return null; // 「読み込み直す」だけにした後に届いた返事では、描き直さない
          var unlock = function () {
            saving = false;
            grid.setLocked(false);
            ui.$('emp-select').disabled = false;
          };
          if (!res.ok) {
            unlock();
            var unknown = res.code === 'NETWORK' || res.code === 'INTERNAL' || res.code === 'BUSY';
            if (unknown) send.forEach(function (s) { s.x.status = 'unknown'; }); // 同じ requestId のまま次の「保存」で送り直す
            ui.pageMessage(unknown ? '保存できたか分かりません。もう一度「保存」を押してください（同じ内容は二重になりません）' : res.message, 'error');
            if (MP.report) MP.report.attach(res); // 文を書き換えて出す場合も、その失敗のボタンをつなぐ
            after();
            return null;
          }
          var byDate = {};
          res.data.results.forEach(function (r) { byDate[r.date] = r; });
          send.forEach(function (s) {
            var x = s.x, r = byDate[x.day.date];
            if (!r) return;
            if (r.status === 'saved' || r.status === 'unchanged') {
              if (r.row) { x.day.row = r.row; x.day.state = r.state; x.base = inputOf(r.row); x.cur = inputOf(r.row); }
              else x.base = Object.assign({}, x.cur);
              if (typeof r.recordVersion === 'number') x.baseVersion = r.recordVersion;
              x.rid = null; x.status = 'saved'; x.err = null;
            } else if (r.code === 'CONFLICT') {
              x.status = 'conflict'; x.server = r.row; x.serverVersion = r.recordVersion; x.err = null; x.rid = null;
            } else {
              x.status = 'error'; x.err = { code: r.code, message: r.message };
            }
          });
          var d = res.data;
          var finish = function (note) {
            unlock();
            ui.pageMessage(d.saved + ' 日を保存しました' + (note || '') + (d.failed ? '。' + d.failed + ' 日は保存できませんでした（状態の列を見てください）' : '') +
              (skipped ? '。誤りのある ' + skipped + ' 日は送っていません' : ''), note || d.failed || skipped ? 'warn' : 'ok');
            after();
          };
          if (!data.leaveReady || !d.saved) { finish(''); return null; }
          // 休みの埋め方と「入れていない日」の数が変わるので、期間を読み直す（表の入力・状態はそのまま）
          stale = true;
          after();
          return refreshDays().then(function (ok) {
            if (ui.isBroken()) return;
            finish(ok ? '' : '。一覧は読み直せませんでした');
          });
        }, function (e) {
          // 例外で終わったときも、止めた表・社員の選択・保存を戻す（同じ requestId のまま、次の「保存」で送り直す）
          saving = false;
          grid.setLocked(false);
          ui.$('emp-select').disabled = false;
          send.forEach(function (s) { s.x.status = 'unknown'; });
          // 通信の例外は、ここで戻して知らせる（画面は使える。描画の例外ではないので「読み込み直す」にはしない）。中身は実行の記録に残す
          console.error('保存の通信で問題が起きました: ' + (e && e.message ? e.message : e));
          ui.pageMessage('保存できたか分かりません。もう一度「保存」を押してください（同じ内容は二重になりません）', 'error');
          after();
        });
      }));
    }

    /**
     * 保存した後の読み直し。日ごとの情報（day）だけを新しくする。書きかけ・誤り・競合の行の入力と版は変えない。読めたら true。
     * 読めなくても保存はできているので、例外にはしない
     */
    function refreshDays() {
      var call;
      try { call = MP.api.call('report.period', { employeeId: target, date: data.days[0].date }); } catch (e) { call = Promise.reject(e); }
      return Promise.resolve(call).then(function (res) { return res; }, function () { return { ok: false }; }).then(ui.drawing(function (res) {
        if (ui.isBroken() || !res.ok || res.data.days.length !== rows.length) return false;
        data = res.data;
        stale = false;
        rows.forEach(function (x, i) {
          var clean = !isDirty(x) && (x.status === '' || x.status === 'saved');
          x.day = data.days[i];
          if (!clean) return;
          x.base = inputOf(x.day.row);
          x.cur = inputOf(x.day.row);
          x.baseVersion = x.day.recordVersion;
        });
        renderHead();
        return true;
      }));
    }

    // ------------------------------------------------------------------ 元に戻す・前の日と同じ・いつもの勤務（サーバーでの名前は「定型パターン」のまま）・まとめて入れる

    function setRows(list, make, what) {
      if (broken) return; // 描画が止まった後（出ている表と data の社員が食い違うかもしれない）
      var n = 0, skip = 0;
      list.forEach(function (i) {
        if (!rowEditable(i)) { skip++; return; }
        var v = make(i);
        if (!v) { skip++; return; }
        rows[i].cur = v;
        rows[i].rid = null;
        if (rows[i].status !== 'conflict') { rows[i].status = ''; rows[i].err = null; }
        n++;
      });
      after();
      ui.pageMessage((typeof what === 'function' ? what() : what) + ': ' + n + ' 日に入れました' + (skip ? '（' + skip + ' 日は飛ばしました）' : ''), n ? 'ok' : 'warn');
    }

    function revertSelected() {
      var list = grid.selectedRows();
      list.forEach(function (i) { var x = rows[i]; if (x.status === 'conflict') return; x.cur = Object.assign({}, x.base); x.rid = null; x.status = ''; x.err = null; });
      after();
      ui.pageMessage('選んだ行を元に戻しました', 'ok');
    }

    function revertAll() {
      if (!anyDirty()) { ui.pageMessage('保存していない変更はありません', 'warn'); return; }
      ui.confirm('保存していない変更をすべて取り消す', '保存していない入力をすべて元に戻しますか？', '取り消す', 'danger').then(ui.drawing(function (ok) {
        if (!ok) return;
        rows.forEach(function (x) { if (x.status === 'conflict') return; x.cur = Object.assign({}, x.base); x.rid = null; x.status = ''; x.err = null; });
        after();
        ui.pageMessage('保存していない変更を取り消しました', 'ok');
      }));
    }

    /** 選んだ行に、直前に入れてある日の中身を写す（備考も）。期間の中に無ければ、期間の前の日 */
    function copyPrev() {
      var list = grid.selectedRows();
      var from = '';
      setRows(list, function (i) {
        for (var j = i - 1; j >= 0; j--) if (hasInput(rows[j].cur)) { from = from || dateLabel(rows[j].day); return Object.assign({}, rows[j].cur); }
        var before = data.neighbors && data.neighbors.before;
        var inp = inputOf(before ? before.input : null);
        if (!hasInput(inp)) return null;
        from = from || Number(before.date.slice(5, 7)) + '/' + Number(before.date.slice(8, 10));
        return inp;
      }, function () { return from ? from + ' と同じ' : '前の日と同じ'; });
    }

    /** いつもの勤務を、入力の15列（備考は今のまま）にする */
    function patternInput(p, keepNote) {
      var R = data.rules;
      var s = CR.toSlots(CR.normalizeDay({ entries: p.entries, note: '' }, R), CW, R);
      var out = emptyInput();
      if (s.ok) COLS.forEach(function (c) { out[c] = s.row[c]; });
      else {
        ['day', 'night'].forEach(function (slot, k) {
          var e = p.entries[k];
          if (e) Object.keys(KEYS).forEach(function (key) { out[SLOT[slot] + KEYS[key]] = e[key] || ''; });
        });
      }
      out['備考'] = keepNote;
      return out;
    }

    function choosePattern() {
      var list = data.patterns || [];
      if (!list.length) return ui.notice('いつもの勤務', 'まだ「いつもの勤務」がありません。「…」の「1 日ずつ入力する」で勤務を入れてから、「…」で登録できます').then(function () { return null; });
      var buttons = list.map(function (p, k) { return { label: p.name, value: k }; });
      buttons.push({ label: 'やめる', value: null });
      return ui.dialog({ title: 'いつもの勤務', text: '選んだ行に入れます（備考は変えません）', buttons: buttons }).then(function (k) { return k === null || k === undefined ? null : list[k]; });
    }

    function usePattern() {
      var rowsSel = grid.selectedRows();
      choosePattern().then(ui.drawing(function (p) {
        if (!p) return;
        setRows(rowsSel, function (i) { return patternInput(p, rows[i].cur['備考']); }, 'いつもの勤務「' + p.name + '」');
      }));
    }

    function bulkApply() {
      var src = grid.selectedRows()[0];
      var dates = rows.filter(function (x, i) { return rowEditable(i); }).map(function (x) { return x.day.date; });
      if (!dates.length) { ui.notice('まとめて入れる', '直せる日がありません'); return; }
      var opts = function (id, sel) {
        return ui.el('select', { id: id }, dates.map(function (d) { return ui.el('option', { value: d, text: dateLabel(rows.filter(function (x) { return x.day.date === d; })[0].day), selected: d === sel }); }));
      };
      var dows = [1, 2, 3, 4, 5, 6, 0];
      var source = ui.el('select', { id: 'bulk-source' }, [ui.el('option', { value: 'row', text: '選んでいる行（' + dateLabel(rows[src].day) + '）の中身' })]
        .concat((data.patterns || []).map(function (p, k) { return ui.el('option', { value: 'p' + k, text: 'いつもの勤務「' + p.name + '」' }); })));
      // ダイアログは閉じると消えるので、値は作った要素から読む
      var fromSel = opts('bulk-from', dates[0]), toSel = opts('bulk-to', dates[dates.length - 1]);
      var dowBox = {};
      dows.forEach(function (w) { dowBox[w] = ui.el('input', { type: 'checkbox', id: 'bulk-dow-' + w, checked: w >= 1 && w <= 5 }); });
      var overBox = ui.el('input', { type: 'checkbox', id: 'bulk-over' });
      var skipBox = ui.el('input', { type: 'checkbox', id: 'bulk-skip-off', checked: true });
      var body = ui.el('div', {}, [
        ui.el('div', { class: 'field' }, [ui.el('label', { for: 'bulk-from', text: 'いつから' }), fromSel]),
        ui.el('div', { class: 'field' }, [ui.el('label', { for: 'bulk-to', text: 'いつまで' }), toSel]),
        ui.el('fieldset', { class: 'field' }, [ui.el('legend', { text: '曜日' })].concat(dows.map(function (w) {
          return ui.el('label', { class: 'check' }, [dowBox[w], DOW[w]]);
        }))),
        ui.el('div', { class: 'field' }, [ui.el('label', { for: 'bulk-source', text: '入れる中身' }), source]),
        ui.el('label', { class: 'check' }, [overBox, 'もう入っている日も上書きする']),
        ui.el('label', { class: 'check' }, [skipBox, '会社の休みの日（所定が無い・分からない日）を除く']),
      ]);
      ui.dialog({ title: 'まとめて入れる', text: '表の上に入れます。保存は「保存」ボタンで。', body: body, buttons: [{ label: '入れる', value: true, kind: 'primary' }, { label: 'やめる', value: false }] }).then(ui.drawing(function (ok) {
        if (!ok) return;
        var from = fromSel.value, to = toSel.value;
        var on = {};
        dows.forEach(function (w) { on[w] = dowBox[w].checked; });
        var over = overBox.checked, skipOff = skipBox.checked;
        var sv = source.value;
        var base = sv === 'row' ? Object.assign({}, rows[src].cur) : null;
        var pat = sv === 'row' ? null : data.patterns[Number(sv.slice(1))];
        if (base && !hasInput(base)) { ui.notice('まとめて入れる', '選んでいる行が空です。中身の入った行を選んでから使ってください'); return; }
        var list = [];
        rows.forEach(function (x, i) {
          var d = x.day;
          if (d.date < from || d.date > to || !on[d.dow]) return;
          if (!over && hasInput(x.cur)) return;
          if (skipOff && !(d.companyScheduled > 0)) return;
          list.push(i);
        });
        setRows(list, function (i) { return pat ? patternInput(pat, rows[i].cur['備考']) : Object.assign({}, base); }, 'まとめて入れる');

      }));
    }

    // ------------------------------------------------------------------ つなぐ

    /**
     * 読み込み直す。ui.run は終わるとボタンを押せる形に戻すので、「次」と「保存」は終わった後に決め直す
     * （締めた期間へ移ったときなど。この呼び出しで実際に動いたときだけ。給与の目安・法律の時間外の画面と同じ）
     */
    function reload(date, employee) {
      var started = false;
      var again = function () {
        if (data && MP.guard.isAdmin(me)) ui.$('emp-select').value = data.employee.employeeId; // 読めなかった・動かなかったときは、出ている社員に戻す
        if (!started) return;
        loading = false;
        ui.$('emp-select').disabled = false;
        if (grid) grid.setLocked(false);
        if (!data) return;
        ui.$('next').disabled = !data.nextDate;
        ui.$('save').disabled = saving || !data.editable || MP.guard.viewing();
        lockBroken();
      };
      ui.run(function () {
        started = true;
        // 読み込みの途中に表を直したり社員を選び直したりしない（ui.run が止めるのはボタンだけ）
        loading = true;
        ui.$('emp-select').disabled = true;
        if (grid) grid.setLocked(true);
        return load(date, employee);
      }).then(ui.drawing(again), ui.drawing(function (e) { again(); throw e; })); // 後片づけ（表の描き直し）で止まっても「読み込み直す」だけにする
    }

    function go(date, employee) {
      if (saving) return;
      confirmLeave().then(ui.drawing(function (ok) {
        if (!ok) return;
        reload(date, employee);
      }));
    }
    // 押した・選んだときの処理は、すべて ui.drawing で包む（途中で止まったら「読み込み直す」だけにする）
    ui.$('prev').addEventListener('click', ui.drawing(function () { go(data.prevDate, target); }));
    ui.$('next').addEventListener('click', ui.drawing(function () { if (data.nextDate) go(data.nextDate, target); }));
    ui.$('emp-select').addEventListener('change', ui.drawing(function (ev) {
      var v = ev.target.value;
      if (saving) { ev.target.value = data.employee.employeeId; return; }
      confirmLeave().then(ui.drawing(function (ok) {
        if (!ok) { ev.target.value = data.employee.employeeId; return; }
        reload(data.days[0].date, v === me.employeeId ? null : v);
      }));
    }));
    ui.$('save').addEventListener('click', ui.drawing(doSave));
    ui.$('copy-prev').addEventListener('click', ui.drawing(copyPrev));
    ui.$('use-pattern').addEventListener('click', ui.drawing(usePattern));
    ui.$('bulk').addEventListener('click', ui.drawing(bulkApply));
    ui.$('revert-row').addEventListener('click', ui.drawing(revertSelected));
    ui.$('revert-all').addEventListener('click', ui.drawing(revertAll));
    ui.$('toggle-night').addEventListener('click', ui.drawing(toggleNight));
    ui.$('toggle-bal').addEventListener('click', ui.drawing(toggleBal));
    MP.reportMenu.wire();
    ui.$('menu-btn').addEventListener('click', ui.drawing(function () { if (grid) grid.commitEdit(); MP.reportMenu.open(); }));
    ui.$('pick-emp').addEventListener('click', ui.drawing(function () {
      picking = true;
      ui.$('admin-bar').hidden = false;
      ui.$('emp-select').focus();
    }));
    ui.$('how-to').addEventListener('click', ui.drawing(function () { ui.notice('表の打ち方', HOW_TO); }));
    // 選んだ行が変わったら「◯/◯ を前の日と同じに」の日付を直す（表の部品は選んだことを知らせないので、押した・打った後に見る）
    ['mousedown', 'mouseup', 'keydown'].forEach(function (type) {
      ui.$('grid').addEventListener(type, function () { window.setTimeout(ui.drawing(showTools), 0); });
    });
    ui.$('to-day').addEventListener('click', ui.drawing(function (ev) {
      ev.preventDefault();
      if (saving) return;
      var href = ui.$('to-day').href;
      confirmLeave().then(ui.drawing(function (ok) { if (ok && !ui.isBroken()) { rows.forEach(function (x) { x.cur = Object.assign({}, x.base); }); after(); remember('day'); window.location.href = href; } }));
    }));
    window.addEventListener('beforeunload', function (ev) { if (anyDirty() || saving) { ev.preventDefault(); ev.returnValue = ''; } });

    remember('grid');
    var q = new URLSearchParams(window.location.search);
    var date = q.get('date');
    var employee = q.get('employee');
    var today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); // 開く期間を決めるだけ（日付の確かめはサーバー）
    return load(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today, employee && /^E\d{4}$/.test(employee) ? employee : null, true);
  });
})();
