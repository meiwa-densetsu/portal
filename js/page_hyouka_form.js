/* 人事評価の入力（hyouka.form.get・hyouka.form.save。計画 docs/plans/hyouka-plan.md 4 章・4-2・10 章）
 * hyouka_form.html?type=self（自己評価）／?type=boss1&target=社員ID（一次評価）／?type=boss2&target=社員ID（二次評価）
 * 知らない type（古い boss を含む）は、自己評価として開かずに誤りを出す（計画 hyouka-2stage-plan.md 2 章）
 * 二次評価では、一次が提出済みなら各項目の下に一次の点、コメントの上に一次のコメントを出す（読むだけ。答えの first）
 * 並べ方は案 A（2026-12-24 ユーザー決定）: 1 ページに全部の項目をカテゴリごとに並べ、各項目に 1〜5 の数字のボタン（左から 1→5）
 * - 上に入力状況（付いてくる）、下に「一時保存」「提出する」（付いてくる）
 * - 未入力のまま提出 → その項目を赤枠にして移す。提出の前に確かめる
 * - 締切・確定処理中・確定・処理中は見るだけ。保存していない変更があれば、離れる前に確かめる
 * 保存のときは form.get の 5 つ（期間ID・対象者ID・版ID・割当・recordVersion）を送り返す（サーバーが今と違えば断る）
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, $ = ui.$, el = ui.el, H = MP.hyouka;
    var q = new URLSearchParams(window.location.search);
    var KINDS = { self: '自己評価', boss1: '一次評価', boss2: '二次評価' };
    var type = q.get('type');
    var kind = Object.prototype.hasOwnProperty.call(KINDS, type) ? type : null;
    var isBoss = kind === 'boss1' || kind === 'boss2';
    var targetId = isBoss ? String(q.get('target') || '') : null;
    var save = MP.api.saver();
    var f = null;           // form.get の答え
    var scale = H.scaleOf(null);
    var scores = {};        // 今の入力（項目ID → 1〜5 / 'NA'）
    var dirty = false;
    var leavingOk = false;
    var rows = {};          // 項目ID → { node, seg, picked, err }
    var LABELS = !isBoss
      ? ['今期がんばったこと', '今後伸ばしたいこと・会社への要望']
      : ['良かった点', '課題・今後期待すること'];
    var COMMENT_MAX = 1000;

    function editable() { return !!(f && f.canSave); }

    /** 開いたときの値（直している途中の下書きがあればそれ、無ければ提出済み） */
    function startValues() {
      var src = f.draft || f.submitted;
      return {
        scores: src ? Object.assign({}, src.scores) : {},
        comment1: src ? src.comment1 : '', comment2: src ? src.comment2 : '',
      };
    }

    function answered() {
      return f.items.filter(function (it) { return Object.prototype.hasOwnProperty.call(scores, it.id); }).length;
    }

    function updateProgress() {
      var n = answered(), all = f.items.length;
      $('hyouka-count').textContent = '入力 ' + n + ' / ' + all + ' 項目';
      $('hyouka-bar-fill').style.width = (all ? Math.round(n * 100 / all) : 0) + '%';
      $('hyouka-bar').setAttribute('aria-valuenow', String(n));
      $('hyouka-bar').setAttribute('aria-valuemax', String(all));
    }

    function markMissing(id, on) {
      var r = rows[id];
      if (!r) return;
      r.node.classList.toggle('hyouka-missing', !!on);
      r.err.hidden = !on;
    }

    function pick(id, v) {
      if (!editable()) return;
      scores[id] = v;
      var r = rows[id];
      r.seg.set(v);
      r.picked.textContent = '';
      r.picked.appendChild(document.createTextNode('選んだもの：'));
      r.picked.appendChild(el('b', { text: H.scoreLabel(scale, v) }));
      markMissing(id, false);
      setDirty(true);
      updateProgress();
    }

    function setDirty(v) { dirty = v; }

    /** 二次評価のときの一次評価（提出済みのときだけ。無ければ null） */
    function firstOf() {
      return kind === 'boss2' && f && f.first && typeof f.first === 'object' ? f.first : null;
    }

    /** 画面の見出しに使う名前（例「山田 さんの二次評価」） */
    function whatName() {
      return isBoss ? f.targetName + ' さんの' + KINDS[kind] : KINDS.self;
    }

    function renderHead() {
      var box = ui.clear($('hyouka-head'));
      box.appendChild(el('h1', { text: whatName() }));
      box.appendChild(el('p', { class: 'sub' }, [
        f.period.name + '（締切 ' + H.dateLabel(f.period.endDate) + '） ', H.periodTag(f.period.state), ' ', H.answerTag(f.state),
      ]));
      if (isBoss) box.appendChild(el('p', { class: 'sub', text: f.deptName + '・' + f.job }));
      if (kind === 'boss2' && !firstOf()) box.appendChild(el('p', { class: 'sub', id: 'hyouka-first-none', text: '一次評価はまだありません' }));
      if (!editable()) box.appendChild(el('div', { class: 'msg info', id: 'hyouka-readonly', text: (f.notice || 'いまは入力できません') + '（見るだけです）' }));
      if (editable() && f.state === '提出済（直し中）') box.appendChild(el('div', { class: 'msg warn', id: 'hyouka-editing', text: '提出済みの内容は、もう一度「提出する」を押すまで変わりません' }));
      if (editable() && f.state === '提出済') box.appendChild(el('p', { class: 'sub', text: '提出済みです。締切までは、直してもう一度提出できます' }));
    }

    function renderGuide() {
      var dl = el('dl', {});
      scale.forEach(function (s) { dl.appendChild(el('dt', { text: String(s.v) })); dl.appendChild(el('dd', { text: s.label })); });
      var d = el('details', { class: 'hyouka-guide', id: 'hyouka-guide' }, [el('summary', { text: '5 段階の目安' }), dl, el('p', { class: 'sub', text: f.scaleNote || '' })]);
      // まだ 1 つも入っていないときは開いておく（10 章）
      d.open = answered() === 0;
      return d;
    }

    function renderItems() {
      var box = ui.clear($('hyouka-items'));
      rows = {};
      box.appendChild(renderGuide());
      var groups = [];
      f.items.forEach(function (it) {
        var key = it.kubun + '｜' + it.category;
        var g = groups.filter(function (x) { return x.key === key; })[0];
        if (!g) { g = { key: key, name: it.category, items: [] }; groups.push(g); }
        g.items.push(it);
      });
      groups.forEach(function (g, gi) {
        var countId = 'hyouka-cat-count-' + gi;
        box.appendChild(el('div', { class: 'hyouka-cat' }, [el('h2', { text: g.name }), el('span', { class: 'sub', id: countId })]));
        g.items.forEach(function (it) {
          var has = Object.prototype.hasOwnProperty.call(scores, it.id);
          var picked = el('p', { class: 'hyouka-picked', 'aria-live': 'polite' });
          if (has) { picked.appendChild(document.createTextNode('選んだもの：')); picked.appendChild(el('b', { text: H.scoreLabel(scale, scores[it.id]) })); }
          var err = el('p', { class: 'hyouka-err', role: 'alert', text: '⚠ まだ選んでいません', hidden: true });
          var fst = firstOf();
          var fv = fst && fst.scores && Object.prototype.hasOwnProperty.call(fst.scores, it.id) ? fst.scores[it.id] : null;
          var firstLine = fst ? el('p', { class: 'hyouka-hint hyouka-first', 'data-first': it.id,
            text: '一次評価: ' + (fv === H.NA ? '対象外' : (fv === null || fv === undefined ? '—' : String(fv))) }) : null;
          var seg = H.scaleButtons({ scale: scale, value: has ? scores[it.id] : null, naOk: it.naOk, disabled: !editable(), label: it.name,
            onChange: function (v) { pick(it.id, v); updateCatCounts(groups); } });
          var node = el('div', { class: 'hyouka-item', 'data-item': it.id }, [
            el('p', { class: 'hyouka-q', text: it.name }),
            it.hint ? el('p', { class: 'hyouka-hint', text: '着眼点：' + it.hint }) : null,
            seg.node,
            el('div', { class: 'hyouka-ends', 'aria-hidden': 'true' }, [el('span', { text: scale[0].label }), el('span', { text: scale[4].label })]),
            picked, firstLine, err,
          ]);
          rows[it.id] = { node: node, seg: seg, picked: picked, err: err };
          box.appendChild(node);
        });
      });
      updateCatCounts(groups);
      renderComments(box);
    }

    function updateCatCounts(groups) {
      groups.forEach(function (g, gi) {
        var n = g.items.filter(function (it) { return Object.prototype.hasOwnProperty.call(scores, it.id); }).length;
        var s = $('hyouka-cat-count-' + gi);
        if (s) s.textContent = n + ' / ' + g.items.length;
      });
    }

    function renderComments(box) {
      var v = startValues();
      var card = el('div', { class: 'card hyouka-comment' }, [el('h2', { text: 'コメント（任意）' })]);
      var fst = firstOf();
      if (fst) {
        // 一次のコメント（読むだけ）。一次の欄の名前は上司評価と同じ
        var fb = el('div', { id: 'hyouka-first-comments' }, [el('h3', { text: '一次評価のコメント' })]);
        [fst.comment1, fst.comment2].forEach(function (t, i) {
          fb.appendChild(el('p', { class: 'sub', text: LABELS[i] }));
          fb.appendChild(el('p', { class: 'hyouka-quote', text: t || '（なし）' }));
        });
        card.appendChild(fb);
      }
      [1, 2].forEach(function (n) {
        var id = 'hyouka-c' + n;
        var ta = el('textarea', { id: id, maxlength: String(COMMENT_MAX), rows: '4', disabled: !editable() });
        ta.value = n === 1 ? v.comment1 : v.comment2;
        var cnt = el('p', { class: 'sub hyouka-count', id: id + '-n' });
        var upd = function () { cnt.textContent = ta.value.length + ' / ' + COMMENT_MAX + ' 字'; };
        upd();
        ta.addEventListener('input', function () { upd(); setDirty(true); });
        card.appendChild(el('div', { class: 'field' }, [el('label', { for: id, text: LABELS[n - 1] }), ta, cnt]));
      });
      box.appendChild(card);
    }

    function renderSavebar() {
      var bar = $('hyouka-savebar');
      bar.hidden = !editable();
    }

    function renderAll() {
      scale = H.scaleOf(f.scale);
      var v = startValues();
      scores = v.scores;
      renderHead();
      renderItems();
      renderSavebar();
      updateProgress();
      setDirty(false);
      $('hyouka-progress').hidden = false;
    }

    function firstMissing() {
      return f.items.filter(function (it) { return !Object.prototype.hasOwnProperty.call(scores, it.id); });
    }

    function argsFor(mode) {
      return {
        kind: kind, targetId: f.targetId, periodId: f.period.periodId, versionId: f.versionId, assign: f.assign, recordVersion: f.recordVersion,
        mode: mode, scores: scores, comment1: $('hyouka-c1').value, comment2: $('hyouka-c2').value,
      };
    }

    function jumpTo(id) {
      var r = rows[id];
      if (!r) return;
      if (r.node.scrollIntoView) r.node.scrollIntoView({ block: 'center' });
      var b = r.node.querySelector('button');
      if (b && b.focus) b.focus({ preventScroll: true });
    }

    /** 送信の間はコメントを直せなくする（ui.run が止めるのはボタンだけ。届いた答えで欄を作り直すと、送信中に足した文字が消えるため） */
    function lockText(on) {
      ['hyouka-c1', 'hyouka-c2'].forEach(function (id) { var t = $(id); if (t) t.readOnly = on; });
    }

    function send(mode) {
      var args = argsFor(mode);
      lockText(true);
      return save('hyouka.form.save', args).then(function (r) {
        lockText(false);
        return r;
      }, function (e) { lockText(false); throw e; }).then(function (r) {
        if (!r.ok) {
          ui.pageMessage(r.message, 'error');
          return;
        }
        f = r.data.form;
        renderAll();
        ui.pageMessage(mode === 'submit' ? '提出しました' : '一時保存しました（まだ提出していません）', 'ok');
      });
    }

    function onDraft() {
      if (!editable()) return;
      ui.pageMessage('', 'error');
      ui.run(function () { return send('draft'); });
    }

    function onSubmit() {
      if (!editable()) return;
      ui.pageMessage('', 'error');
      var miss = firstMissing();
      f.items.forEach(function (it) { markMissing(it.id, false); });
      if (miss.length) {
        miss.forEach(function (it) { markMissing(it.id, true); });
        ui.pageMessage('まだ選んでいない項目が ' + miss.length + ' つあります。赤い枠の項目を選んでください', 'error');
        jumpTo(miss[0].id);
        return;
      }
      ui.dialog({
        title: whatName() + 'を提出します',
        text: f.items.length + ' 項目すべて入っています。\n締切（' + H.dateLabel(f.period.endDate) + '）までは、直してもう一度提出できます。',
        dismiss: false,
        buttons: [{ label: '提出する', value: true, kind: 'primary' }, { label: '戻る', value: false }],
      }).then(function (ok) {
        if (!ok) return;
        ui.run(function () { return send('submit'); });
      });
    }

    function backHome(ev) {
      if (!dirty) return;
      ev.preventDefault();
      ui.dialog({
        title: '保存していない変更があります', text: 'このまま戻ると、入力した内容は消えます。',
        dismiss: false, buttons: [{ label: '保存せずに戻る', value: true, kind: 'danger' }, { label: '入力に戻る', value: false }],
      }).then(function (go) { if (go) { leavingOk = true; MP.go('hyouka_home.html'); } });
    }

    window.addEventListener('beforeunload', function (ev) {
      if (dirty && !leavingOk) { ev.preventDefault(); ev.returnValue = ''; }
    });
    MP.api.onLeave(function () { leavingOk = true; });
    $('hyouka-draft').addEventListener('click', onDraft);
    $('hyouka-submit').addEventListener('click', onSubmit);
    $('hyouka-back').addEventListener('click', backHome);

    if (!kind) {
      ui.pageMessage('開く評価が分かりません。評価のホームから開いてください', 'error');
      return MP.guard.enter({});
    }
    var args = isBoss ? { kind: kind, targetId: targetId } : { kind: 'self' };
    if (isBoss && !/^E\d{4,}$/.test(targetId)) {
      ui.pageMessage('開く人が分かりません。評価のホームから開いてください', 'error');
      return MP.guard.enter({});
    }
    return MP.guard.enter({ load: { action: 'hyouka.form.get', args: args } }).then(function (entered) {
      f = entered.res.data;
      $('hyouka-page').hidden = false;
      renderAll();
    });
  });
})();
