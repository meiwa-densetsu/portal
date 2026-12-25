/* 人事評価の比較の一覧（hyouka.admin.compare。評価の管理者だけ。計画 docs/plans/hyouka-plan.md 4 章・7-2・10 章）
 * 期間のプルダウン（初めは最新）・提出数と差がある人の数・部署の絞り込み・名前の検索・並べ替え（名簿順／上司評価の高い順／差の大きい順）
 * 部署ごとの見出し（人数・平均・提出数）と、各社員（部署内順位・自己・上司・差・判定・状態・前回からの上司評価の増減）。50 人ずつ「もっと見る」
 * 見る人本人の上司評価は出さない（サーバーも返さない）
 * 上司評価は 2 段階（計画 hyouka-2stage-plan.md）。順位・差・判定・並べ替えは二次評価（boss・diff など）。一次評価（first・firstState）は二次の横に参考として出す
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, $ = ui.$, el = ui.el, H = MP.hyouka;
    var PAGE = 50;
    var data = null;
    var shown = PAGE;

    function personHref(id) {
      return 'hyouka_person.html?id=' + encodeURIComponent(id) + '&period=' + encodeURIComponent(data.period.periodId);
    }

    function fillChoices() {
      var sel = ui.clear($('hyouka-period-pick'));
      data.periods.forEach(function (p) {
        sel.appendChild(el('option', { value: p.periodId, text: p.name + '（' + p.state + '）', selected: p.periodId === data.period.periodId }));
      });
      var dsel = $('hyouka-dept-pick');
      var keep = dsel.value;
      ui.clear(dsel);
      dsel.appendChild(el('option', { value: '', text: '全部の部署' }));
      data.depts.forEach(function (d) { dsel.appendChild(el('option', { value: d.dept, text: d.deptName, selected: d.dept === keep })); });
    }

    function sorted(list) {
      var how = $('hyouka-sort').value;
      var out = list.slice();
      var nulls = function (a, b, f) {
        var x = f(a), y = f(b);
        if (x === null && y === null) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        return y - x;
      };
      if (how === 'boss') out.sort(function (a, b) { return nulls(a, b, function (p) { return typeof p.boss === 'number' ? p.boss : null; }); });
      if (how === 'diff') out.sort(function (a, b) { return nulls(a, b, function (p) { return typeof p.diff === 'number' ? Math.abs(p.diff) : null; }); });
      return out; // 名簿順は、サーバーの順のまま（sort は同じ値の順を変えない）
    }

    function done(state) { return state === '提出済' || state === '提出済（直し中）'; }

    /** 提出数「n/m」（数が答えに無ければ「—」） */
    function frac(a, b) { return typeof a === 'number' && typeof b === 'number' ? a + '/' + b : '—'; }

    function stateNote(p) {
      var out = [];
      if (!done(p.selfState)) out.push('自己：' + p.selfState);
      // 一次の評価者がいない人（firstState が無い）は数えない
      if (!p.isMe && typeof p.firstState === 'string' && p.firstState && !done(p.firstState)) out.push('一次：' + p.firstState);
      if (!p.isMe && !done(p.bossState)) out.push('二次：' + p.bossState);
      return out.length ? el('span', { class: 'tag warn', text: out.join('・') }) : null;
    }

    function personRow(p) {
      var nums = el('div', { class: 'hyouka-nums' }, [
        '自己 ' + H.num(p.self) + ' ／ 二次 ' + (p.isMe ? '（出しません）' : H.num(p.boss)) + (p.isMe ? '' : ' ／ 一次 ' + H.num(p.first)) + ' ',
        p.isMe ? null : (H.delta(p.prevBossDelta) || (data.prevPeriodId ? el('span', { class: 'sub', text: '前回なし' }) : null)),
      ]);
      return el('a', { class: 'hyouka-person', href: personHref(p.id), 'data-person': p.id }, [
        el('span', { class: 'hyouka-rank', text: p.rank === null || p.rank === undefined ? '—' : String(p.rank), 'aria-label': '部署内順位' }),
        el('div', {}, [el('div', { class: 'hyouka-name', text: p.name + (p.isMe ? '（あなた）' : '') }), nums, stateNote(p)]),
        el('div', { class: 'hyouka-judge' }, [p.isMe ? null : H.judgeTag(p.judge), p.isMe || typeof p.diff !== 'number' ? null : el('div', { class: 'sub', text: '差 ' + H.num(p.diff) })]),
      ]);
    }

    function render() {
      if (!data) return; // 使えなくなった後（gone）は、手元に残した評価を出さない（Codex 2 回目 R4-06）
      var box = ui.clear($('hyouka-list'));
      var s = data.summary;
      ui.clear($('hyouka-sum'));
      [['自己の提出', frac(s.selfSubmitted, s.targets)], ['一次の提出', frac(s.firstSubmitted, s.firstTargets)], ['二次の提出', frac(s.bossSubmitted, s.bossTargets)], ['差がある人', s.diffCount + ' 人']].forEach(function (x) {
        $('hyouka-sum').appendChild(el('div', {}, [el('span', { class: 'sub', text: x[0] }), el('b', { text: x[1] })]));
      });
      $('hyouka-notice').hidden = !data.notice;
      $('hyouka-notice').textContent = data.notice || '';
      var dept = $('hyouka-dept-pick').value;
      var word = $('hyouka-search').value.trim();
      var list = data.people.filter(function (p) { return (!dept || p.dept === dept) && (!word || p.name.indexOf(word) >= 0); });
      if (!list.length) { box.appendChild(el('p', { class: 'sub', id: 'hyouka-empty', text: '当てはまる人はいません' })); $('hyouka-more').hidden = true; return; }
      var count = 0;
      data.depts.forEach(function (d) {
        var members = sorted(list.filter(function (p) { return p.dept === d.dept; }));
        if (!members.length || count >= shown) return;
        box.appendChild(el('div', { class: 'hyouka-dept' }, [
          el('span', { text: d.deptName + '（' + d.count + ' 人）' }),
          el('span', { class: 'sub', text: '二次の平均 ' + H.num(d.bossAvg) + '・自己の平均 ' + H.num(d.selfAvg) + '・提出 自己 ' + d.selfSubmitted + '/' + d.count +
            '・一次 ' + frac(d.firstSubmitted, d.firstTargets) + '・二次 ' + d.bossSubmitted + '/' + d.bossTargets }),
        ]));
        members.forEach(function (p) {
          if (count >= shown) return;
          box.appendChild(personRow(p));
          count++;
        });
      });
      $('hyouka-more').hidden = count >= list.length;
    }

    /** 期間を切り替える。読む間は期間を選べなくし、失敗したら選びを今の表示の期間に戻す（Codex R4-06: 別の期間の評価に見えないように）。
     *  使えなくなった（非表示・準備の前・権限）ときは、表示していた評価も消す */
    function load(periodId) {
      var args = periodId ? { periodId: periodId } : {};
      var sel = $('hyouka-period-pick');
      return ui.run(function () {
        sel.disabled = true;
        return MP.api.call('hyouka.admin.compare', args).then(function (r) {
          sel.disabled = false;
          if (!r.ok) {
            sel.value = data.period.periodId;
            if (H.gone(r.code)) { data = null; $('hyouka-page').hidden = true; ui.pageMessage(r.message, 'error'); return; }
            ui.pageMessage(r.message, 'error');
            return;
          }
          ui.pageMessage('', 'error');
          data = r.data; shown = PAGE;
          fillChoices(); render();
        }, function (e) { sel.disabled = false; sel.value = data.period.periodId; throw e; });
      });
    }

    $('hyouka-period-pick').addEventListener('change', function () { load(this.value); });
    $('hyouka-dept-pick').addEventListener('change', function () { shown = PAGE; render(); });
    $('hyouka-sort').addEventListener('change', function () { shown = PAGE; render(); });
    $('hyouka-search').addEventListener('input', function () { shown = PAGE; render(); });
    $('hyouka-more').addEventListener('click', function () { shown += PAGE; render(); });

    return MP.guard.enter({ admin: true, load: { action: 'hyouka.admin.compare' } }).then(function (entered) {
      data = entered.res.data;
      $('hyouka-page').hidden = false;
      fillChoices();
      render();
    });
  });
})();
