/* 人事評価の個人の詳細・推移（hyouka.admin.person。評価の管理者だけ。計画 docs/plans/hyouka-plan.md 4 章・7-2・10 章）
 * hyouka_person.html?id=社員ID&period=期間ID
 * 総合点・部署内順位と部署の平均・推移（確定した期間ごとの折れ線と表）・カテゴリ別の棒（自己・上司・部署の平均〔上司〕・前回の上司）・
 * 項目別の点（要確認の印と「要確認だけ」）・本人と上司のコメント（提出済。期間を切り替えられる）
 * 見る人本人のときは自己評価だけ（サーバーも上司評価を返さない）
 * 上司評価は 2 段階（計画 hyouka-2stage-plan.md）。順位・差・判定・推移の線は二次評価（boss など）。一次評価（first・firstState・
 * firstComment1・firstComment2、項目・カテゴリの first）は二次の横に参考として出す。答えに一次が無くても壊れないようにする
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, $ = ui.$, el = ui.el, H = MP.hyouka;
    var q = new URLSearchParams(window.location.search);
    var id = String(q.get('id') || '');
    var periodId = q.get('period');
    var d = null;
    var scale = H.scaleOf(null);

    function kv(label, value, extra) {
      return el('div', {}, [el('span', { class: 'sub', text: label }), el('b', { text: value }), extra || null]);
    }

    function bar(cls, v, label) {
      var w = typeof v === 'number' ? Math.max(0, Math.min(100, v / 5 * 100)) : 0;
      var b = el('div', { class: 'hyouka-b ' + cls, title: label });
      b.style.width = w + '%'; // 画面の決まり（CSP）で style の属性は使えないので、JS で入れる
      return b;
    }

    /** 点の名前（無ければ「—」） */
    function scoreText(v) { return v === null || v === undefined ? '—' : (H.scoreLabel(scale, v) || '—'); }

    /** 一次評価のコメント（提出済みのときだけ。無ければ null） */
    function firstComments() {
      var a = d.firstComment1, b = d.firstComment2;
      if ((a === null || a === undefined) && (b === null || b === undefined)) return null;
      return { comment1: a || '', comment2: b || '' };
    }

    function render() {
      if (!d) return; // 使えなくなった後は出さない（Codex 2 回目 R4-06）
      var box = ui.clear($('hyouka-detail'));
      $('hyouka-title').textContent = d.person.name + ' さん';
      $('hyouka-sub').textContent = d.person.deptName + '・' + d.person.job + '・' + d.period.name;
      var sel = ui.clear($('hyouka-period-pick'));
      d.periods.forEach(function (p) { sel.appendChild(el('option', { value: p.periodId, text: p.name + '（' + p.state + '）', selected: p.periodId === d.period.periodId })); });
      $('hyouka-back-list').href = 'hyouka_compare.html';
      if (d.notice) box.appendChild(el('div', { class: 'msg info', text: d.notice }));

      var tiles = el('div', { class: 'hyouka-kv', id: 'hyouka-tiles' }, [
        d.isMe ? null : kv('二次評価', H.num(d.boss)),
        d.isMe ? null : kv('一次評価', H.num(d.first)),
        kv('自己評価', H.num(d.self)),
        d.isMe ? null : kv('部署内順位', d.rank === null ? '—' : d.rank + ' / ' + d.deptCount),
        d.isMe ? null : kv('部署の平均（二次）', H.num(d.deptBossAvg)),
        d.isMe ? null : kv('差（自己−二次）', H.num(d.diff), el('div', {}, [H.judgeTag(d.judge)])),
      ]);
      box.appendChild(tiles);
      var states = el('p', { class: 'sub' }, ['自己評価：', H.answerTag(d.selfState)]);
      if (!d.isMe) {
        states.appendChild(document.createTextNode('　一次評価：'));
        // 一次の評価者がいない人は「なし」
        if (typeof d.firstState === 'string' && d.firstState) states.appendChild(H.answerTag(d.firstState));
        else states.appendChild(el('span', { class: 'sub', text: 'なし' }));
        states.appendChild(document.createTextNode('　二次評価：'));
        states.appendChild(H.answerTag(d.bossState));
      }
      box.appendChild(states);

      var cols = el('div', { class: 'hyouka-detail' });
      box.appendChild(cols);
      // 推移
      var trendCard = el('div', { class: 'card', id: 'hyouka-trend' }, [el('h2', { text: '推移（確定した期間）' })]);
      if (!d.trend.length) trendCard.appendChild(el('p', { class: 'sub', text: '確定した期間はまだありません' }));
      else {
        var chart = H.lineChart(d.trend.map(function (t) { return { label: H.shortName(t.name), self: t.self, boss: t.boss }; }), { label: d.person.name + ' さんの推移' });
        if (chart) trendCard.appendChild(chart);
        trendCard.appendChild(el('div', { class: 'hyouka-legend' }, [
          d.isMe ? null : el('span', { text: '● 実線：二次評価' }), el('span', { text: '■ 点線：自己評価' }),
        ]));
        var tb = el('tbody');
        d.trend.forEach(function (t) {
          tb.appendChild(el('tr', {}, [el('td', { text: t.name }), el('td', { class: 'n', text: H.num(t.self) }), d.isMe ? null : el('td', { class: 'n', text: H.num(t.boss) }), d.isMe ? null : el('td', { class: 'n', text: t.rank === null ? '—' : String(t.rank) })]));
        });
        trendCard.appendChild(el('table', { class: 'hyouka-items-table' }, [el('thead', {}, [el('tr', {}, [
          el('th', { text: '期間' }), el('th', { text: '自己' }), d.isMe ? null : el('th', { text: '二次' }), d.isMe ? null : el('th', { text: '順位' }),
        ])]), tb]));
      }
      cols.appendChild(trendCard);
      // カテゴリ別
      var catCard = el('div', { class: 'card', id: 'hyouka-cats' }, [el('h2', { text: 'カテゴリ別' })]);
      d.categories.forEach(function (c) {
        var nums = '自己 ' + H.num(c.self) + (d.isMe ? '' : ' ／ 二次 ' + H.num(c.boss) + ' ／ 一次 ' + H.num(c.first) + ' ／ 部署の平均 ' + H.num(c.deptBossAvg) + ' ／ 前回 ' + H.num(c.prevBoss));
        catCard.appendChild(el('div', { class: 'hyouka-cbar' }, [
          el('div', { class: 'hyouka-cbar-head' }, [el('b', { text: c.category }), el('span', { text: nums })]),
          bar('hyouka-b-self', c.self, '自己'),
          d.isMe ? null : bar('hyouka-b-boss', c.boss, '二次'),
          d.isMe ? null : bar('hyouka-b-avg', c.deptBossAvg, '部署の平均（二次）'),
        ]));
      });
      catCard.appendChild(el('p', { class: 'sub', text: d.isMe ? '棒は自己評価（5 点が満点）' : '棒は上から 自己・二次・部署の平均（二次）（5 点が満点）' }));
      cols.appendChild(catCard);
      // 項目別
      var itemCard = el('div', { class: 'card', id: 'hyouka-items' }, [el('h2', { text: '項目別の点' })]);
      var flagged = d.items.filter(function (it) { return it.flag; }).length;
      var only = null;
      if (!d.isMe) {
        only = el('input', { type: 'checkbox', id: 'hyouka-only-flag' });
        itemCard.appendChild(el('label', { class: 'check', for: 'hyouka-only-flag' }, [only, '要確認だけ（自己と二次の差が ' + H.num(d.flagDiff) + ' 以上・' + flagged + ' 項目）']));
      }
      var tb2 = el('tbody');
      var fill = function () {
        ui.clear(tb2);
        d.items.forEach(function (it) {
          if (only && only.checked && !it.flag) return;
          tb2.appendChild(el('tr', { 'data-item': it.id }, [
            el('td', {}, [it.flag ? el('span', { class: 'hyouka-flag', text: '⚠ 要確認 ' }) : null, it.category + '：' + it.name]),
            el('td', { class: 'n', text: scoreText(it.self) }),
            d.isMe ? null : el('td', { class: 'n', text: scoreText(it.boss) }),
            // 一次は数字だけ（幅 390px で表が横にはみ出さないように）
            d.isMe ? null : el('td', { class: 'n', text: it.first === H.NA ? '対象外' : (typeof it.first === 'number' ? String(it.first) : '—') }),
          ]));
        });
      };
      if (only) only.addEventListener('change', fill);
      fill();
      itemCard.appendChild(el('table', { class: 'hyouka-items-table' }, [el('thead', {}, [el('tr', {}, [
        el('th', { text: '項目' }), el('th', { text: '自己' }), d.isMe ? null : el('th', { text: '二次' }), d.isMe ? null : el('th', { text: '一次' }),
      ])]), tb2]));
      cols.appendChild(itemCard);
      // コメント
      var cm = el('div', { class: 'card', id: 'hyouka-comments' }, [el('h2', { text: 'コメント（提出済み）' })]);
      var put = function (who, c, labels, none) {
        cm.appendChild(el('h3', { text: who }));
        if (!c) { cm.appendChild(el('p', { class: 'sub', text: none || 'まだ提出していません' })); return; }
        [c.comment1, c.comment2].forEach(function (t, i) {
          cm.appendChild(el('p', { class: 'sub', text: labels[i] }));
          cm.appendChild(el('p', { class: 'hyouka-quote', text: t || '（なし）' }));
        });
      };
      put('本人', d.comments.self, ['今期がんばったこと', '今後伸ばしたいこと・会社への要望']);
      if (!d.isMe) {
        put('二次評価', d.comments.boss, ['良かった点', '課題・今後期待すること']);
        var noFirst = !(typeof d.firstState === 'string' && d.firstState);
        put('一次評価', firstComments(), ['良かった点', '課題・今後期待すること'], noFirst ? '一次評価はありません' : null);
      }
      cols.appendChild(cm);
    }

    function load(pid) {
      var args = { employeeId: id };
      if (pid) args.periodId = pid;
      return args;
    }

    // 期間の切り替え: 読む間は選べなくし、失敗したら今の表示の期間に戻す。使えなくなったときは中身も消す（Codex R4-06）
    $('hyouka-period-pick').addEventListener('change', function () {
      var sel = this, pid = sel.value;
      ui.run(function () {
        sel.disabled = true;
        return MP.api.call('hyouka.admin.person', load(pid)).then(function (r) {
          sel.disabled = false;
          if (!r.ok) {
            sel.value = d.period.periodId;
            if (H.gone(r.code)) { d = null; $('hyouka-page').hidden = true; ui.pageMessage(r.message, 'error'); return; }
            ui.pageMessage(r.message, 'error');
            return;
          }
          ui.pageMessage('', 'error');
          d = r.data; render();
        }, function (e) { sel.disabled = false; sel.value = d.period.periodId; throw e; });
      });
    });

    if (!/^E\d{4,}$/.test(id) || (periodId !== null && !/^[A-Za-z0-9_-]{1,40}$/.test(periodId))) {
      ui.pageMessage('開く人が分かりません。比較の一覧から開いてください', 'error');
      return MP.guard.enter({ admin: true });
    }
    return MP.guard.enter({ admin: true, load: { action: 'hyouka.admin.person', args: load(periodId) } }).then(function (entered) {
      d = entered.res.data;
      $('hyouka-page').hidden = false;
      render();
    });
  });
})();
