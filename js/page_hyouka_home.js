/* 人事評価のホーム（hyouka.home・hyouka.mine.history。計画 docs/plans/hyouka-plan.md 4-1・10 章）
 * 最新の期間・自分の自己評価・担当する部下の上司評価（一次評価・二次評価に分けて）・過去の自己評価。評価の管理者には比較・管理の入口
 * 本人の上司評価は、どこにも出さない（サーバーも返さない。7-2）
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, $ = ui.$, el = ui.el, H = MP.hyouka;
    var STAGES = [{ stage: 'boss1', title: '一次評価' }, { stage: 'boss2', title: '二次評価' }];

    function formHref(kind, targetId) {
      return 'hyouka_form.html?type=' + kind + (targetId ? '&target=' + encodeURIComponent(targetId) : '');
    }

    function renderSetup() {
      var box = ui.clear($('hyouka-main'));
      box.appendChild(el('div', { class: 'card' }, [
        el('h2', { text: '人事評価の準備' }),
        el('p', { text: '人事評価はまだ準備が済んでいません。管理の画面を開くと、評価用のスプレッドシートに足りないシートを作ります。' }),
        el('div', { class: 'menu' }, [el('a', { class: 'btn primary', href: 'hyouka_manage.html', id: 'hyouka-go-setup', text: '準備する' })]),
      ]));
    }

    function render(d) {
      var box = ui.clear($('hyouka-main'));
      if (!d.show && d.evalAdmin) box.appendChild(el('div', { class: 'msg warn', id: 'hyouka-hidden-note', text: '人事評価は、いまは社員に表示していません（管理の画面で切り替えられます）' }));
      var p = d.period;
      if (!p) {
        box.appendChild(el('div', { class: 'card' }, [el('p', { class: 'sub', id: 'hyouka-no-period', text: 'いまは評価の期間がありません' })]));
      } else {
        box.appendChild(el('div', { class: 'card', id: 'hyouka-period' }, [
          el('h2', {}, [p.name + ' ', H.periodTag(p.state)]),
          el('p', { class: 'sub', text: '受付：' + H.dateLabel(p.startDate) + '〜' + H.dateLabel(p.endDate) + '（締切）' }),
          p.notice ? el('p', { class: 'sub', text: p.notice }) : null,
        ]));
        if (d.self) {
          box.appendChild(el('div', { class: 'card', id: 'hyouka-self' }, [
            el('h2', { text: '自分の自己評価' }),
            el('p', {}, [H.answerTag(d.self.state)]),
            el('div', { class: 'menu' }, [el('a', {
              class: 'btn' + (p.canSave ? ' primary' : ''), href: formHref('self'), id: 'hyouka-go-self',
              text: p.canSave ? (d.self.state === '未入力' ? '自己評価を入れる' : '自己評価を直す・見る') : '自己評価を見る',
            })]),
          ]));
        }
        // 部下の上司評価は、段階（一次・二次）ごとに見出しを分ける。入れる人がいない段階の見出しは出さない（計画 hyouka-2stage-plan.md 3 章）
        var subs = Array.isArray(d.subordinates) ? d.subordinates : [];
        STAGES.forEach(function (g) {
          var list = subs.filter(function (s) { return s.stage === g.stage; });
          if (!list.length) return;
          var done = list.filter(function (s) { return s.state === '提出済' || s.state === '提出済（直し中）'; }).length;
          var ul = el('ul', { class: 'list', id: 'hyouka-subs-' + g.stage });
          list.forEach(function (s) {
            ul.appendChild(el('li', { class: 'hyouka-row', 'data-target': s.targetId, 'data-stage': g.stage }, [
              el('a', { href: formHref(g.stage, s.targetId), text: s.name }),
              el('span', {}, [s.deptName ? el('span', { class: 'sub', text: s.deptName + ' ' }) : null, H.answerTag(s.state)]),
            ]));
          });
          box.appendChild(el('div', { class: 'card', id: 'hyouka-stage-' + g.stage }, [
            el('h2', {}, [g.title + ' ', el('span', { class: 'sub', text: done + ' / ' + list.length + ' 人提出済' })]),
            ul,
          ]));
        });
      }
      if (d.hasHistory) {
        box.appendChild(el('div', { class: 'card', id: 'hyouka-history' }, [
          el('h2', { text: '過去の自己評価' }),
          el('div', { id: 'hyouka-history-body' }, [el('button', { type: 'button', class: 'btn block', id: 'hyouka-history-open', text: '一覧を見る', on: { click: openHistory } })]),
        ]));
      }
      if (d.evalAdmin) {
        box.appendChild(el('div', { class: 'card', id: 'hyouka-admin' }, [
          el('h2', { text: '評価の管理' }),
          el('div', { class: 'menu' }, [
            el('a', { class: 'btn', href: 'hyouka_compare.html', text: '比較の一覧' }),
            el('a', { class: 'btn', href: 'hyouka_manage.html', text: '期間の管理' }),
          ]),
        ]));
      }
    }

    function openHistory() {
      ui.run(function () {
        return MP.api.call('hyouka.mine.history', {}).then(function (r) {
          if (!r.ok) { ui.pageMessage(r.message, 'error'); return; }
          var body = ui.clear($('hyouka-history-body'));
          if (!r.data.list.length) { body.appendChild(el('p', { class: 'sub', text: '過去の自己評価はありません' })); return; }
          var ul = el('ul', { class: 'list', id: 'hyouka-history-list' });
          r.data.list.forEach(function (x) {
            ul.appendChild(el('li', { class: 'hyouka-row', 'data-period': x.period.periodId }, [
              el('span', {}, [x.period.name + ' ', H.periodTag(x.period.state)]),
              el('span', {}, [
                el('span', { class: 'hyouka-nums', text: '自己評価 ' + H.num(x.total) + ' 点 ' }),
                el('button', { type: 'button', class: 'btn', text: '中身を見る', on: { click: function () { openOne(x.period.periodId); } } }),
              ]),
            ]));
          });
          body.appendChild(ul);
          body.appendChild(el('div', { id: 'hyouka-history-one' }));
        });
      });
    }

    function openOne(periodId) {
      ui.run(function () {
        return MP.api.call('hyouka.mine.history', { periodId: periodId }).then(function (r) {
          if (!r.ok) { ui.pageMessage(r.message, 'error'); return; }
          var d = r.data;
          var box = ui.clear($('hyouka-history-one'));
          var scale = H.scaleOf(null);
          box.appendChild(el('h3', { text: d.period.name + '（自己評価 ' + H.num(d.total) + ' 点）' }));
          var cats = el('div', {});
          d.categories.forEach(function (c) {
            cats.appendChild(el('div', { class: 'hyouka-row' }, [el('span', { text: c.category }), el('span', { class: 'hyouka-nums', text: H.num(c.score) })]));
          });
          box.appendChild(cats);
          var tb = el('tbody');
          d.items.forEach(function (it) {
            var v = Object.prototype.hasOwnProperty.call(d.scores, it.id) ? d.scores[it.id] : null;
            tb.appendChild(el('tr', {}, [el('td', { text: it.category + '：' + it.name }), el('td', { class: 'n', text: v === null ? '—' : H.scoreLabel(scale, v) })]));
          });
          box.appendChild(el('table', { class: 'hyouka-items-table' }, [el('thead', {}, [el('tr', {}, [el('th', { text: '項目' }), el('th', { text: '点' })])]), tb]));
          if (d.comment1) box.appendChild(el('div', {}, [el('p', { class: 'sub', text: '今期がんばったこと' }), el('p', { class: 'hyouka-quote', text: d.comment1 })]));
          if (d.comment2) box.appendChild(el('div', {}, [el('p', { class: 'sub', text: '今後伸ばしたいこと・会社への要望' }), el('p', { class: 'hyouka-quote', text: d.comment2 })]));
          if (box.scrollIntoView) box.scrollIntoView({ block: 'start' });
        });
      });
    }

    return MP.guard.enter({ load: { action: 'hyouka.home' } }).then(function (entered) {
      var d = entered.res.data;
      $('hyouka-page').hidden = false;
      if (!d.ready) { renderSetup(); return; }
      render(d);
    });
  });
})();
