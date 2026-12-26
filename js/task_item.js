/*
 * タスクリストの「1件の行」と「知らせの1件」を作る共通の部品（計画 docs/plans/stage2-tasklist-v2-plan.md 2-8・2-10）。
 * スマホの一覧（page_tasks.js）・知らせの欄（page_tasks.js）・依頼したものの一覧（page_task_requests.js）が同じ形で出す。
 * 何を出すか（締め切りの印・行の印の文字）の計算は task_view.js。ここは要素を作るだけで、押したときの処理は呼んだ側から受け取る。
 * 値はすべて MP.ui.el（textContent）で入れる
 *
 *   MP.taskItem.due(it, data)     … 締め切りの印（無ければ null）。data は { nowDate, nowMin, rules: { dueSoonDays } }
 *   MP.taskItem.tags(it, data)    … 行の印（依頼:名前・新・相談・🔒・↻3）をまとめた要素（無ければ null）
 *   MP.taskItem.row(e, data, o)   … 1件の行 <li>。[番号] [□] [急ぎ 内容 … 印] [〆]
 *        e: { kind: 'task' | 'plan' | 'mark', it, no }（plan = 定型タスクの予定。押せない行）
 *        o: { canCheck（□ を押せるか）, disabled, onCheck(it, done), onOpen(it, no) }
 *   MP.taskItem.line(e, data, o)  … タスクリストの一覧の 1 行（計画 docs/plans/ui-redesign-2-tasks-plan.md 1-2）。[□] [名前 / 小さい字]。引数は row と同じ（番号は出さない）
 *   MP.taskItem.notice(n, o)      … 知らせの1件 <li>。o: { canDismiss, disabled, onDismiss(n) }
 */
(function () {
  'use strict';

  function shortName(name) { return String(name || '').split(/[ 　]/)[0]; }
  function md(d) { return Number(d.slice(5, 7)) + '/' + Number(d.slice(8, 10)); }

  function due(it, data) {
    var d = MP.taskView.due(it, data);
    return d ? MP.ui.el('span', { class: 'due due-' + d.level, text: d.text }) : null;
  }

  function tags(it, data) {
    var ui = MP.ui;
    var warn = data.rules && typeof data.rules.deferWarn === 'number' ? data.rules.deferWarn : 3;
    var open = it.state === '未完了';
    var list = [];
    if (it.requester) list.push(ui.el('span', { class: 'tk-tag', text: '依頼:' + shortName(it.requesterName) }));
    if (it.fresh) list.push(ui.el('span', { class: 'tk-tag new', text: '新' }));
    if (it.consult) list.push(ui.el('span', { class: 'tk-tag', text: '相談' }));
    if (it.hidden) list.push(ui.el('span', { class: 'tk-tag', text: '🔒' }));
    if (it.deferCount >= warn && open) list.push(ui.el('span', { class: 'tk-tag warn', text: '↻' + it.deferCount }));
    if (it.remindTime && open) list.push(ui.el('span', { class: 'tk-tag', text: MP.taskView.remindMark(it) }));
    return list.length ? ui.el('span', { class: 'tk-tags' }, list) : null;
  }

  function row(e, data, o) {
    var ui = MP.ui, CT = window.CalcTask;
    var it = e.it;
    if (e.kind === 'mark') {
      return ui.el('li', { class: 'tk-row tk-mark' }, [ui.el('span', { class: 'tk-no' }), ui.el('span', { class: 'tk-box-ro', text: '→' }),
        ui.el('span', { class: 'tk-main-ro' }, [ui.el('span', { class: 'tk-text', text: md(it.to) + 'へ先送り ' + it.content + (it.hidden ? ' 🔒' : '') })])]);
    }
    // 定型タスクの予定（計画 stage2-task-plan-ahead-plan.md 3-2）: 見えるだけ。ボタンを作らず、内容・急ぎ・🔒 だけを読む（状態・できること・印は無い）
    if (e.kind === 'plan') {
      return ui.el('li', { class: 'tk-row tk-plan' }, [ui.el('span', { class: 'tk-no' }), ui.el('span', { class: 'tk-box-ro', text: '・' }),
        ui.el('span', { class: 'tk-main-ro' }, [ui.el('span', { class: 'tk-text', text: MP.taskView.planText(it) }), ui.el('span', { class: 'tk-tag', text: '予定' })])]);
    }
    var done = it.state === '完了', cancelled = it.state === '取りやめ';
    var box = o.canCheck
      ? ui.el('button', { type: 'button', class: 'tk-check' + (done ? ' on' : ''), 'aria-label': (done ? '未完了に戻す: ' : '完了にする: ') + it.content, disabled: o.checkDisabled !== undefined ? o.checkDisabled : o.disabled, // チェックは送っている間も押せる（計画 stage2-task-speed-plan.md 3-8）
        on: { click: function () { o.onCheck(it, done); } } }, [ui.el('span', { class: 'tk-box', text: done ? '✓' : '' })])
      : ui.el('span', { class: 'tk-box-ro', text: done ? '✓' : cancelled ? '—' : '・' });
    var u = CT.urgencyMark(it.urgency);
    var main = ui.el('button', { type: 'button', class: 'tk-main', 'aria-label': 'くわしく: ' + it.content, disabled: o.disabled, on: { click: function () { o.onOpen(it, e.no); } } }, [
      ui.el('span', { class: 'tk-text' }, [u ? ui.el('span', { class: 'tk-urg', text: u + ' ' }) : null, it.content, it.note && done ? '（' + it.note + '）' : '', it.pending ? MP.taskView.PENDING_MARK : '']),
      tags(it, data),
      due(it, data),
    ]);
    return ui.el('li', { class: 'tk-row ' + MP.taskView.cls(e) }, [ui.el('span', { class: 'tk-no', text: String(e.no) }), box, main]);
  }

  /** 名前の下の小さい字（あるものだけ。row の印を減らさずに言葉にする） */
  function subs(it, data) {
    var ui = MP.ui, TV = MP.taskView, mdw = MP.taskSheet.mdw;
    var warn = data.rules && typeof data.rules.deferWarn === 'number' ? data.rules.deferWarn : 3;
    var open = it.state === '未完了', done = it.state === '完了';
    var list = [];
    var add = function (text, cls) { list.push(ui.el('span', { class: 'tk-sub' + (cls ? ' ' + cls : ''), text: text })); };
    if (it.state === '取りやめ') add('取りやめ');
    if (it.requester) add(it.requesterName + 'から');
    if (it.fresh) add('新しい依頼', 'new');
    var d = TV.due(it, data);
    if (d) add((d.level === 'over' ? '〆過ぎ ' : '') + mdw(it.due) + (it.dueTime ? ' ' + Number(it.dueTime.slice(0, 2)) + ':' + it.dueTime.slice(3, 5) : '') + (d.level === 'over' ? '' : ' まで'), 'due-' + d.level);
    if (it.recurring) add('くり返し');
    if (it.remindTime && open) add(TV.remindMark(it));
    if (it.hidden) add('🔒');
    if (it.deferCount >= warn && open) add('先送り ' + it.deferCount + ' 回', 'warn');
    if (it.consult) add('相談中');
    if (it.note && done) add(it.note);
    return list.length ? ui.el('span', { class: 'tk-subs' }, list) : null;
  }

  function line(e, data, o) {
    var ui = MP.ui;
    var it = e.it;
    if (e.kind !== 'task') { // 先送りの印・定型タスクの予定: 見えるだけ（□ もボタンも無い）
      var plan = e.kind === 'plan';
      return ui.el('li', { class: 'tk-row ' + (plan ? 'tk-plan' : 'tk-mark') }, [ui.el('span', { class: 'tk-main-ro' }, [
        ui.el('span', { class: 'tk-text', text: plan ? MP.taskView.planText(it) : '→' + md(it.to) + 'へ先送り ' + it.content + (it.hidden ? ' 🔒' : '') }),
        plan ? ui.el('span', { class: 'tk-subs' }, [ui.el('span', { class: 'tk-sub', text: 'くり返しの予定' })]) : null])]);
    }
    var done = it.state === '完了';
    var box = o.canCheck
      ? ui.el('button', { type: 'button', class: 'tk-check' + (done ? ' on' : ''), 'aria-label': (done ? '未完了に戻す: ' : '完了にする: ') + it.content, 'data-id': it.taskId, disabled: o.checkDisabled,
        on: { click: function () { o.onCheck(it, done); } } }, [ui.el('span', { class: 'tk-box', text: done ? '✓' : '' })])
      : ui.el('span', { class: 'tk-box-ro', text: done ? '✓' : it.state === '取りやめ' ? '—' : '・' });
    var hot = it.urgency !== '通常' && it.state === '未完了';
    var main = ui.el('button', { type: 'button', class: 'tk-main', 'aria-label': 'くわしく: ' + it.content, 'aria-haspopup': 'dialog', 'data-id': it.taskId, disabled: o.disabled, on: { click: function () { o.onOpen(it); } } }, [
      ui.el('span', { class: 'tk-text' }, [hot ? ui.el('span', { class: 'tk-urg', text: it.urgency + ' ' }) : null, it.content, it.pending ? MP.taskView.PENDING_MARK : '']),
      subs(it, data),
    ]);
    return ui.el('li', { class: 'tk-row ' + MP.taskView.cls(e) }, [box, main]);
  }

  function notice(n, o) {
    var ui = MP.ui;
    var text = n.kind === 'done'
      ? n.ownerName + 'さんが「' + n.content + '」を完了しました' + (n.text ? '（一言: ' + n.text + '）' : '')
      : n.ownerName + 'さんから相談があります:「' + n.text + '」（タスク: ' + n.content + '）';
    var kids = [ui.el('div', { class: 'notice-text', text: text }), ui.el('div', { class: 'sub', text: ui.fmtDateTime(n.at) })];
    if (o.canDismiss) {
      kids.push(ui.el('div', { class: 'item-actions' }, [ui.el('button', { type: 'button', class: 'btn', text: '✕ 確かめた', 'aria-label': '知らせを消す: ' + n.content,
        disabled: o.disabled, on: { click: function () { o.onDismiss(n); } } })]));
    }
    return ui.el('li', { class: 'notice-item notice-' + n.kind }, kids);
  }

  MP.taskItem = { due: due, tags: tags, row: row, line: line, notice: notice, shortName: shortName };
})();
