/*
 * 部署の今日の日報（部長・管理者がスマホで見る、1 日分の縦の一覧。計画 docs/plans/manager-day-plan.md）
 *
 * まだの人 → 入れた人 → 休みの人。だれを出すか・どの組に入れるかはサーバー（report.manager.day）が決める。
 * 「今日」もサーバーの日付（端末の時計は使わない）
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, el = ui.el, CW = window.CalcWorktime;
    ui.watchBroken(['page_manager_day.js']); // このファイルから出て誰も拾わなかった例外が出たら「読み込み直す」だけにする（保険）
    var DOW = ['日', '月', '火', '水', '木', '金', '土'];
    var data = null, deptId = null;

    function load(date, first) {
      var args = { date: date, deptId: deptId };
      var p = first ? MP.guard.enter({ load: { action: 'report.manager.day', args: args } })
        : MP.api.call('report.manager.day', args).then(function (res) { return { res: res }; });
      return p.then(function (r) {
        if (ui.isBroken()) return false; // 「読み込み直す」だけにした後に届いた返事では、画面を描き直さない
        if (!r.res.ok) { ui.pageMessage(r.res.message, 'error'); return false; }
        data = r.res.data;
        try {
          ui.$('view').hidden = false;
          render();
        } catch (e) {
          ui.showBroken(); // 前の日・部署の表示を残さない
          throw e;
        }
        return true;
      });
    }

    function dateText(date) {
      return Number(date.slice(5, 7)) + '月' + Number(date.slice(8, 10)) + '日（' + DOW[new Date(CW.dayNumber(date) * 86400000).getUTCDay()] + '）';
    }

    function leaveTag(p) {
      return p.leave ? el('span', { class: 'md-tag', text: p.leave.label + (p.group !== 'leave' && p.leave.minutes ? ' ' + CW.formatHm(p.leave.minutes) : '') }) : null;
    }

    function nameRow(p) {
      return el('li', { class: 'md-name' }, [el('span', { text: p.name }), leaveTag(p) || (p.group === 'leave' ? el('span', { class: 'md-tag', text: '勤務なし' }) : null)]);
    }

    function timeText(s) { return s.arrive || s.leave ? (s.night ? '夜 ' : '') + s.arrive + '〜' + s.leave : ''; }

    function workRow(p) {
      var one = p.shifts.length === 1 ? timeText(p.shifts[0]) : ''; // 勤務が 1 つなら、時刻は名前の行に出す（2 つなら勤務ごと）
      var href = 'report.html?view=day&employee=' + encodeURIComponent(p.employeeId) + '&date=' + encodeURIComponent(data.date) + '#list'; // 1 か月の表と同じく、期間の一覧から
      return el('li', {}, [el('a', { class: 'md-work', href: href }, [
        el('span', { class: 'md-head' }, [el('b', { text: p.name }), leaveTag(p), el('span', { class: 'md-min', text: [one, p.minutes === null ? '' : '実働 ' + CW.formatHm(p.minutes)].filter(Boolean).join('　') })]),
      ].concat(p.shifts.map(function (s) {
        return el('span', { class: 'md-shift' }, [
          !one && timeText(s) ? el('span', { class: 'md-time', text: timeText(s) }) : null,
          s.place ? el('span', { text: s.place }) : null,
          s.content ? el('span', { text: s.content }) : null,
        ]);
      })))]);
    }

    function render() {
      var isToday = data.date === data.today;
      ui.$('title').textContent = isToday ? '部署の今日の日報' : '部署の日報';
      ui.$('date-label').textContent = dateText(data.date) + (isToday ? ' 今日' : '');
      ui.$('next').disabled = !data.nextDate;
      var sel = ui.clear(ui.$('dept'));
      sel.appendChild(el('option', { value: '', text: '見られる部署すべて', selected: !deptId }));
      data.departments.forEach(function (d) { sel.appendChild(el('option', { value: d.deptId, text: d.name, selected: d.deptId === deptId })); });
      var box = ui.clear(ui.$('groups'));
      [['open', 'まだ入れていない人', nameRow], ['work', '入れた人', workRow], ['leave', '休みの人', nameRow]].forEach(function (g) {
        var list = data.people.filter(function (p) { return p.group === g[0]; });
        if (!list.length) return;
        box.appendChild(el('section', { 'data-group': g[0] }, [el('h3', { text: g[1] + '（' + list.length + ' 人）' }), el('ul', { class: 'md-list' }, list.map(g[2]))]));
      });
      ui.$('empty').hidden = box.children.length > 0;
    }

    /**
     * 読み込み直す（1 か月の表の reload と同じ作り）。ui.run は終わるとボタンを押せる形に戻すので、「次の日」は終わった後に決め直す。
     * 読めなかった・動かなかったときは、部署の選択を出ている一覧の部署に戻す
     */
    function reload(date, nextDept) {
      var sel = ui.$('dept'), before = deptId, started = false;
      var end = function (loaded) {
        if (!started) { sel.value = deptId || ''; return; } // ほかの送信の途中で動かなかった
        sel.disabled = false;
        if (loaded !== true) { deptId = before; sel.value = before || ''; }
        if (data) ui.$('next').disabled = !data.nextDate;
      };
      ui.run(function () { started = true; sel.disabled = true; deptId = nextDept; return load(date); }).then(ui.drawing(end), ui.drawing(function (e) { end(false); throw e; }));
    }
    // 押した・選んだときの処理は、すべて ui.drawing で包む（途中で止まったら「読み込み直す」だけにする）
    ui.$('prev').addEventListener('click', ui.drawing(function () { reload(data.prevDate, deptId); }));
    ui.$('next').addEventListener('click', ui.drawing(function () { if (data.nextDate) reload(data.nextDate, deptId); }));
    ui.$('dept').addEventListener('change', ui.drawing(function (ev) { reload(data.date, ev.target.value || null); }));
    return load(null, true);
  });
})();
