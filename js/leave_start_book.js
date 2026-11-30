/*
 * 休暇の使い始めの Excel（計画 docs/plans/stage2-leave-start-excel-plan.md 第1章・第2章）。ブラウザの機能を使わない（Node の試験で動かせる）
 *
 *   MP.leaveStartBook.HEADERS            … 「休暇の使い始め」のシートの見出し（A〜L）
 *   MP.leaveStartBook.exportRows(people) … leave.admin.overview の people → 書き出す行
 *   MP.leaveStartBook.build(ExcelJS, people) … ExcelJS の Workbook（「休暇の使い始め」「書き方」）
 *   MP.leaveStartBook.fileName(today)    … ポータル_休暇の使い始め_YYYY-MM-DD.xlsx
 *   MP.leaveStartBook.read(ExcelJS, バイト列) … Promise → { rows } か { error }（まとめて登録と同じ読み込みの道。bulk_book.js の readTable）
 *   MP.leaveStartBook.plan(rows, people) … 下見の計画 { fatal, rows: [行の区分・誤り・送るもの・保存の条件], counts }
 *   MP.leaveStartBook.planKey(plan)      … 行の区分・保存の条件・決まった社員ID の目印（取り込む前の作り直しで変わったかを見る）
 *   MP.leaveStartBook.profileArgs(row) / grantArgs(row, profileVersion) … leave.admin.start.import に送る引数
 *
 * 時間は 10 進の数（92.5・2.05）。分 = Math.round(時間 × 60)。比べ・差し引きはすべて整数の分で行う
 */
(function (root) {
  'use strict';
  var bb = root && root.MP && root.MP.bulkBook ? root.MP.bulkBook : (typeof require === 'function' ? require('./bulk_book.js') : null);

  var SHEET = { MAIN: '休暇の使い始め', GUIDE: '書き方' };
  var HEADERS = ['社員ID', '氏名', '総有給付与時間', '有給使用時間', '残有給時間', '振替休日時間', '振替出勤時間', '相殺結果', '有給の付与日', '使い始める日', 'メモ', '注意'];
  var COL = { ID: 0, NAME: 1, TOTAL: 2, USED: 3, REMAIN: 4, HOLIDAY: 5, WORKED: 6, NET: 7, GDATE: 8, START: 9, NOTE: 10, WARN: 11 };
  var WIDTHS = [10, 14, 14, 13, 12, 13, 13, 11, 14, 14, 24, 40];
  var TEXT_COLS = [COL.ID, COL.NAME, COL.NOTE, COL.WARN];
  // 日付の列は Excel の日付で書き出す（打ち込んだ・貼り付けた日付も Excel の日付のまま読める。文字の書式にすると、日付が通し番号になる）
  var DATE_COLS = [COL.GDATE, COL.START];
  /** サーバーの決まりと同じ値（tests/leave_start_book_test.js が server/config.js の RULES と同じかを確かめる） */
  var LIMITS = { NOTE_MAX: 30, ADJUST_MAX_MIN: 100000, EXPIRE_MONTHS: 24, HOURS_MAX: 100000 };
  var WARN_MANY = '今ある有給が 2 件以上あるので、この行は画面で直してください';
  var FONT = '游ゴシック';

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function trim(s) { return String(s === null || s === undefined ? '' : s).trim(); }

  // ---------------------------------------------------------------- 日付

  function daysIn(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  /** YYYY-MM-DD の n か月後（月末にそろえる。CalcLeave.addMonths と同じ） */
  function addMonths(d, n) {
    var y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)) + n, day = Number(d.slice(8, 10));
    y += Math.floor((m - 1) / 12);
    m = ((m - 1) % 12 + 12) % 12 + 1;
    return y + '-' + pad2(m) + '-' + pad2(Math.min(day, daysIn(y, m)));
  }
  function validDate(y, m, d) { return y >= 1900 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m); }
  /** セルの文字 → { d: 'YYYY-MM-DD' } / { d: null }（空）/ { error }。Excel の日付（2026-12-01）と「2026/12/1」「2026-12-01」の文字を読む */
  function dateOf(text) {
    var t = trim(text);
    if (t === '') return { d: null };
    var m = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/.exec(t);
    if (!m || !validDate(Number(m[1]), Number(m[2]), Number(m[3]))) return { error: /^\d{5}$/.test(t) ? '日付が数（' + t + '）になっています。マスの書式を日付にして入れ直してください' : '日付は 2026/12/1 の形で入れてください' };
    return { d: m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3])) };
  }
  function slash(d) { return d ? Number(d.slice(0, 4)) + '/' + Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)) : ''; }

  // ---------------------------------------------------------------- 時間

  /** セルの文字（時間の 10 進の数）→ { m: 分 } / { m: null }（空）/ { error }。neg が真ならマイナスも読む */
  function minutesOf(text, neg) {
    var t = trim(text);
    if (t === '') return { m: null };
    if (!/^-?\d+(\.\d+)?$/.test(t)) return { error: '時間は数で入れてください（例 92.5）' };
    var v = Number(t);
    if (v < 0 && !neg) return { error: 'マイナスは入れられません' };
    if (Math.abs(v) > LIMITS.HOURS_MAX) return { error: '時間が大きすぎます' };
    var m = Math.round(v * 60);
    if (Math.abs(v * 60 - m) > 1e-6) return { error: '1 分より細かい端数があります' };
    return { m: m === 0 ? 0 : m }; // -0 を 0 に
  }
  /** 分 → 書き出す時間の数（123 → 2.05） */
  function hoursOf(min) { return min / 60; }
  /** 分 → 「26 時間」「2 時間 5 分」「マイナス 92 時間 30 分」 */
  function hmText(min) {
    var a = Math.abs(min), h = Math.floor(a / 60), m = a % 60;
    return (min < 0 ? 'マイナス ' : '') + h + ' 時間' + (m ? ' ' + m + ' 分' : '');
  }

  // ---------------------------------------------------------------- 書き出す

  function activeInitials(p) {
    return (p.grants || []).filter(function (g) { return g.kind === 'initial' && g.state === '有効'; })
      .sort(function (x, y) { return x.grantId < y.grantId ? -1 : x.grantId > y.grantId ? 1 : 0; });
  }
  /** 書き出す人: 在籍中で、ずっと役員ではない人 */
  function exportPeople(people) { return people.filter(function (p) { return p.active && !p.officer; }); }

  /** 1 人 → 書き出す行（数は数、ほかは文字。空は ''） */
  function exportRow(p) {
    var row = HEADERS.map(function () { return ''; });
    row[COL.ID] = p.employeeId;
    row[COL.NAME] = p.name;
    var prof = p.profile;
    if (!prof) return row;
    var ini = activeInitials(p);
    if (ini.length === 1) {
      var g = ini[0];
      row[COL.REMAIN] = hoursOf(g.minutes);
      row[COL.GDATE] = slash(g.date);
      if (g.initialOrigDays !== null && g.initialOrigDays !== undefined && g.dayMin) {
        var orig = g.initialOrigDays * g.dayMin;
        row[COL.TOTAL] = hoursOf(orig);
        // 元の日数より残りが多い行（今の画面では保存できる）は D を空にする（C − E がマイナスになるため。Codex 3 回目 medium 4）
        if (orig - g.minutes >= 0) row[COL.USED] = hoursOf(orig - g.minutes);
      }
    } else if (ini.length > 1) {
      row[COL.WARN] = WARN_MANY;
    }
    var f = prof.initialFurikae || 0;
    // 内訳は持っていないので、マイナスは F に、プラスは G に（G − F で同じ値に戻る）
    if (f < 0) row[COL.HOLIDAY] = hoursOf(-f);
    if (f > 0) row[COL.WORKED] = hoursOf(f);
    row[COL.START] = slash(prof.startDate);
    row[COL.NOTE] = prof.note || '';
    return row;
  }
  function exportRows(people) { return exportPeople(people).map(exportRow); }

  function guideLines() {
    return [
      { text: '休暇の使い始めの書き方', bold: true },
      { text: '1 人 1 行です。社員ID と氏名は書き出したままにしてください（社員ID が空の行は、氏名で探します）。' },
      { text: '使い始める日が空の行は読み込みません（まだ入れない人はそのままで大丈夫です）。' },
      { text: '' },
      { text: '列の意味', bold: true },
      { text: '総有給付与時間・有給使用時間・残有給時間 … 今の管理表の値を、時間で入れます（例 88・40・2.05）。3 つとも入れたときは、総有給付与時間 − 有給使用時間 = 残有給時間 でなければ誤りになります。' },
      { text: '残有給時間 … 空なら「今ある有給なし」。入れたときは、有給の付与日も入れてください。残りはすべて、この付与日の分として入ります（日と時間への直しは、使い始める日の 1 日の所定で行います）。' },
      { text: '振替休日時間・振替出勤時間 … 振替の残り = 振替出勤時間 − 振替休日時間 です。相殺結果を入れたときは、この差と同じでなければ誤りになります。' },
      { text: '使い始める日 … アプリで休暇を数え始める日です（入社日より前にはできません）。有給の付与日は、使い始める日より前で、2 年以内にしてください。' },
      { text: 'メモ … 30 文字まで。' },
      { text: '' },
      { text: '書き方の決まり', bold: true },
      { text: '時間は 10 進の数で入れます（例 1 時間 30 分は 1.5）。1 分単位の端数がある値は、書き出したファイルの値をそのまま使ってください。' },
      { text: '日付は 2026/12/1 の形で入れます。' },
      { text: '管理表から貼り付けるときは「値として貼り付け」を使ってください（式のマスは誤りになります）。' },
      { text: '' },
      { text: 'Excel では入れられないもの（画面で入れてください）', bold: true },
      { text: '・今ある有給が 2 つ以上の付与日に分かれて残っている人' },
      { text: '・今ある有給を直したい人（画面で取り消して入れ直してください）' },
      { text: '・振替の調整、子の看護・介護の対象者、役員' },
    ];
  }

  /** kind: 'text'（文字の書式・値は文字）/ 'date'（Excel の日付。値は YYYY/M/D の文字から作る）/ ほか（数のまま） */
  function putCell(cell, value, kind, bold) {
    if (kind === 'text') cell.numFmt = '@';
    if (kind === 'date') cell.numFmt = 'yyyy/m/d';
    cell.font = bold ? { name: FONT, size: 11, bold: true } : { name: FONT, size: 11 };
    if (value === '' || value === undefined || value === null) return;
    if (kind === 'date') {
      var d = dateOf(value).d;
      cell.value = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))));
      return;
    }
    cell.value = kind === 'text' ? String(value) : value;
  }
  function kindOf(ci) { return TEXT_COLS.indexOf(ci) >= 0 ? 'text' : DATE_COLS.indexOf(ci) >= 0 ? 'date' : 'num'; }

  /** 書き出せる人数（見出しの 1 行を除いて、読み込みの行の上限〔bulk_book.js の ROWS_MAX〕に収まる数） */
  function exportMax() { return bb.BULK_BOOK.ROWS_MAX - 1; }

  /** 書き出せる人数を超えるときは例外（呼ぶ側は先に exportRows(people).length > exportMax() を確かめる） */
  function build(ExcelJS, people) {
    var rows = exportRows(people);
    if (rows.length > exportMax()) throw new Error('書き出せる人数を超えています');
    var wb = new ExcelJS.Workbook();
    wb.creator = '名和電設ポータル';
    wb.lastModifiedBy = '名和電設ポータル';
    var ws = wb.addWorksheet(SHEET.MAIN, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = WIDTHS.map(function (w) { return { width: w }; });
    HEADERS.forEach(function (h, i) { putCell(ws.getCell(1, i + 1), h, 'text', true); });
    rows.forEach(function (row, ri) {
      row.forEach(function (v, ci) { putCell(ws.getCell(ri + 2, ci + 1), v, kindOf(ci), false); });
    });
    // 書き出した人の行の下にも、同じ書式を付けておく（書き足す人の分。50 行まで。読み込みの行の上限を超えない数にする〔超えると、
    // 書き出したファイルをそのまま読めない。Codex 実装 2 回目 medium〕）
    var last = Math.min(rows.length + 51, exportMax() + 1);
    for (var r = rows.length + 2; r <= last; r++) HEADERS.forEach(function (h, ci) { putCell(ws.getCell(r, ci + 1), '', kindOf(ci), false); });
    var g = wb.addWorksheet(SHEET.GUIDE);
    g.columns = [{ width: 110 }];
    guideLines().forEach(function (ln, i) {
      var c = g.getCell(i + 1, 1);
      putCell(c, ln.text, 'text', !!ln.bold);
      c.alignment = { vertical: 'top', wrapText: true };
    });
    return wb;
  }

  function fileName(today) { return 'ポータル_休暇の使い始め_' + today + '.xlsx'; }

  // ---------------------------------------------------------------- 読む

  /** ファイル → Promise { rows: [{ line, cells, errors, cellErrors }] } か { error }（1 行目は見出し） */
  function read(ExcelJS, buf) {
    return bb.readTable(ExcelJS, buf, [{ name: SHEET.MAIN, key: 'rows', colErrors: true }]);
  }

  // ---------------------------------------------------------------- 下見の計画

  /**
   * 見出しの行 → 列の番号の対応 { 見出し: 列の添字 } か { error }。12 の見出しがすべて 1 つずつあること（ほかの列は読まない）
   */
  function headerMap(cells) {
    var map = {};
    var heads = cells.map(trim);
    for (var i = 0; i < HEADERS.length; i++) {
      var at = [];
      heads.forEach(function (h, k) { if (h === HEADERS[i]) at.push(k); });
      if (!at.length) return { error: '「' + HEADERS[i] + '」の見出しがありません（書き出したファイルを使ってください）' };
      if (at.length > 1) return { error: '「' + HEADERS[i] + '」の見出しが 2 つあります' };
      map[i] = at[0];
    }
    return { map: map };
  }

  function noteError(s) {
    if (Array.from(s).length > LIMITS.NOTE_MAX) return 'メモは ' + LIMITS.NOTE_MAX + ' 文字までです';
    if (/[\u0000-\u001f\u007f\p{Cf}]/u.test(s)) return 'メモに使えない文字（改行など）が入っています';
    return null;
  }

  /**
   * 読んだ行と overview の people → 下見の計画。
   * 行の kind: blank（使い始める日が空。表に出さない）/ new（新しく入れる）/ update（直す）/ same（同じ）/ skip（飛ばす）/ error（誤り）
   * 送るもの: profile（起点・振替・メモを送るか）・grant（'none' | 'same' | 'add'）
   * 保存の条件 cond: { profileVersion, grants: [{ grantId, recordVersion }] }（下見で見た今の状態）
   */
  function plan(fileRows, people) {
    if (!fileRows || !fileRows.length) return { fatal: '「' + SHEET.MAIN + '」のシートに見出しがありません（書き出したファイルを使ってください）', rows: [], counts: {} };
    var hm = headerMap(fileRows[0].cells);
    if (hm.error) return { fatal: hm.error, rows: [], counts: {} };
    var map = hm.map;
    var byId = {};
    people.forEach(function (p) { byId[p.employeeId] = p; });
    var out = [];
    fileRows.slice(1).forEach(function (fr) {
      var cell = function (i) { var k = map[i]; return k < fr.cells.length ? fr.cells[k] : ''; };
      var cellErr = function (i) { var k = map[i] + 1; var e = (fr.cellErrors || []).filter(function (x) { return x.col === k; })[0]; return e ? e.message : null; };
      var row = { line: fr.line, name: trim(cell(COL.NAME)), employeeId: null, kind: 'error', errors: [], notes: [], profile: false, grant: 'none', cond: null, values: null };
      out.push(row);
      // 1. 使い始める日が本当に空 → 飛ばす（この行のほかのセルの誤りは見ない）
      var jErr = cellErr(COL.START);
      // 本当に空（値も読み取りの誤りも無い）だけを飛ばす。空白だけのマスは誤り（Codex 実装 4 回目 low）
      if (!jErr && String(cell(COL.START)) === '') { row.kind = 'blank'; return; }
      if (jErr) { row.errors.push('使い始める日: ' + jErr); return; }
      if (trim(cell(COL.START)) === '') { row.errors.push('使い始める日: 空白だけが入っています。空にするか、日付を入れてください'); return; }
      var jd = dateOf(cell(COL.START));
      if (jd.error) { row.errors.push('使い始める日: ' + jd.error); return; }
      // 2〜4. 社員を決める
      var id = trim(cell(COL.ID)), p = null;
      if (cellErr(COL.ID) || cellErr(COL.NAME)) { row.errors.push('社員ID・氏名が読めません'); return; }
      if (id !== '') {
        p = byId[id] || null;
        if (!p) { row.errors.push('社員ID「' + id + '」の社員がいません'); return; }
        if (row.name !== '' && row.name !== p.name) { row.errors.push('社員ID と氏名が合いません（' + p.name + '）'); return; }
      } else {
        var hits = people.filter(function (q) { return q.active && q.name === row.name; });
        if (row.name === '' || !hits.length) { row.errors.push('氏名「' + row.name + '」の社員がいません'); return; }
        if (hits.length > 1) { row.errors.push('同じ氏名の社員が 2 人以上います。社員ID を入れてください'); return; }
        p = hits[0];
      }
      row.employeeId = p.employeeId;
      row.name = p.name;
      if (!p.active) { row.errors.push('退職した人です'); return; }
      if (p.officer) { row.kind = 'skip'; row.notes.push('役員は画面で入れてください'); return; }
      row.person = p;
    });
    // 5. 同じ社員に決まる行が 2 つ以上 → その行すべて誤り
    var seen = {};
    out.forEach(function (r) { if (r.employeeId && r.kind !== 'blank') seen[r.employeeId] = (seen[r.employeeId] || 0) + 1; });
    out.forEach(function (r) {
      if (r.employeeId && seen[r.employeeId] > 1 && r.kind !== 'blank') {
        r.kind = 'error';
        r.notes = [];
        r.person = null;
        r.errors = ['同じ社員の行が 2 つ以上あります'];
      }
    });
    // 6〜7. 形の確かめと、今の状態との比べ
    out.forEach(function (r) {
      if (!r.person) return;
      var fr = fileRows.filter(function (x) { return x.line === r.line; })[0];
      var cell = function (i) { var k = map[i]; return k < fr.cells.length ? fr.cells[k] : ''; };
      var cellErr = function (i) { var k = map[i] + 1; var e = (fr.cellErrors || []).filter(function (x) { return x.col === k; })[0]; return e ? e.message : null; };
      checkRow(r, cell, cellErr);
      delete r.person;
    });
    var counts = { new: 0, update: 0, same: 0, skip: 0, error: 0, blank: 0 };
    out.forEach(function (r) { counts[r.kind]++; });
    return { fatal: null, rows: out, counts: counts, errorCount: counts.error };
  }

  /** 1 行の形の確かめと今の状態との比べ（r.person が決まった行だけ） */
  function checkRow(r, cell, cellErr) {
    var p = r.person;
    var E = r.errors;
    // 読み取りの誤り（式・Excel の誤りの値など）は、注意の列を除いてすべて誤り
    HEADERS.forEach(function (h, i) { if (i !== COL.WARN && i !== COL.START && cellErr(i)) E.push(h + ': ' + cellErr(i)); });
    if (E.length) { r.kind = 'error'; return; }
    var num = function (i, neg) { var o = minutesOf(cell(i), neg); if (o.error) E.push(HEADERS[i] + ': ' + o.error); return o.m; };
    var C = num(COL.TOTAL), D = num(COL.USED), Ex = num(COL.REMAIN), F = num(COL.HOLIDAY), G = num(COL.WORKED), H = num(COL.NET, true);
    var gd = dateOf(cell(COL.GDATE)), st = dateOf(cell(COL.START));
    if (gd.error) E.push('有給の付与日: ' + gd.error);
    if (st.error) E.push('使い始める日: ' + st.error);
    var note = trim(cell(COL.NOTE));
    var ne = noteError(note);
    if (ne) E.push(ne);
    if (E.length) { r.kind = 'error'; return; }
    if (C !== null && D !== null && Ex !== null && C - D !== Ex) E.push('総有給付与時間 − 有給使用時間 が 残有給時間 と合いません');
    var fur = (G || 0) - (F || 0);
    if (H !== null && H !== fur) E.push('相殺結果が 振替出勤時間 − 振替休日時間（' + hoursOf(fur) + '）と合いません');
    if (Math.abs(fur) > LIMITS.ADJUST_MAX_MIN) E.push('振替の残りが大きすぎます（' + LIMITS.ADJUST_MAX_MIN + ' 分まで）');
    var start = st.d;
    if (!p.hireDate) E.push('入社日が入っていません（社員の管理で入れてください）');
    else if (start < p.hireDate) E.push('使い始める日は入社日（' + slash(p.hireDate) + '）より後にしてください');
    // 残有給時間を書いたら（0 でも）付与日が要る（計画 1-1 の I 列。Codex 実装 3 回目 low）
    if (Ex !== null) {
      if (!gd.d) E.push('残有給時間を入れたときは、有給の付与日も入れてください');
      else if (!(gd.d < start && addMonths(gd.d, LIMITS.EXPIRE_MONTHS) > start)) E.push('有給の付与日は、使い始める日より前で、2 年以内にしてください');
    }
    var ini = activeInitials(p);
    if (Ex === 0 && !ini.length) E.push('0 時間の有給は足せません。残有給時間を空にしてください');
    if (E.length) { r.kind = 'error'; return; }
    r.values = { startDate: start, furikae: fur, note: note, remain: Ex, grantDate: gd.d, orig: C };
    r.cond = { profileVersion: p.profile ? p.profile.recordVersion : 0, grants: ini.map(function (g) { return { grantId: g.grantId, recordVersion: g.recordVersion }; }) };
    // 今ある有給と比べる
    if (ini.length > 1) { r.kind = 'skip'; r.notes.push('今ある有給が 2 件以上あります。画面で直してください'); return; }
    if (ini.length === 1) {
      var g = ini[0];
      var curOrig = g.initialOrigDays === null || g.initialOrigDays === undefined ? null : g.initialOrigDays * g.dayMin;
      if (Ex === null || g.date !== gd.d || g.minutes !== Ex || curOrig !== C) { r.kind = 'skip'; r.notes.push('今ある有給が違います。画面で直してください'); return; }
      r.grant = 'same';
    } else {
      r.grant = Ex === null ? 'none' : 'add';
    }
    var prof = p.profile;
    r.profile = !(prof && prof.startDate === start && (prof.initialFurikae || 0) === fur && (prof.note || '') === note);
    r.kind = !r.profile && r.grant !== 'add' ? 'same' : prof ? 'update' : 'new';
  }

  /** 取り込む前の作り直しで比べる目印（行の区分・保存の条件・決まった社員ID・送る値） */
  function planKey(pl) {
    return JSON.stringify(pl.rows.map(function (r) { return [r.line, r.kind, r.employeeId, r.cond, r.profile, r.grant, r.values]; }));
  }

  function profileArgs(r) {
    return { part: 'profile', employeeId: r.employeeId, baseVersion: r.cond.profileVersion, startDate: r.values.startDate, initialFurikae: r.values.furikae,
      note: r.values.note, expectGrants: r.cond.grants };
  }
  function grantArgs(r, profileVersion) {
    return { part: 'grant', employeeId: r.employeeId, profileVersion: profileVersion, expectGrants: [], date: r.values.grantDate, remainMinutes: r.values.remain,
      origMinutes: r.values.orig };
  }

  var api = {
    SHEET: SHEET, HEADERS: HEADERS, COL: COL, LIMITS: LIMITS, WARN_MANY: WARN_MANY,
    addMonths: addMonths, exportMax: exportMax, dateOf: dateOf, minutesOf: minutesOf, hmText: hmText, exportRow: exportRow, exportRows: exportRows, build: build, fileName: fileName,
    read: read, plan: plan, planKey: planKey, profileArgs: profileArgs, grantArgs: grantArgs,
  };
  if (root) { root.MP = root.MP || {}; root.MP.leaveStartBook = api; }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
