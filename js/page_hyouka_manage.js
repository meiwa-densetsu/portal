/* 人事評価の管理（hyouka.admin.*。評価の管理者だけ。準備の前はポータルの管理者。計画 docs/plans/hyouka-plan.md 1-3・4 章・5 章・8 章・10 章）
 * 初回の準備・表示の切り替え・期間の一覧（状態・提出数）・新しい期間・状態の変更（確認を出す）・直す・消す・
 * 確定（結果の分からないときの読み直し・止まった処理の中止）・受付中の未提出の人・対象者の誤り・「最新にする」（下見を見せてから）・シートの作り直し
 * 答えに賞与の値は入らない（サーバーも返さない）。保存はすべて MP.api.saver（送り直しは同じ requestId）
 * 上司評価は 2 段階（計画 hyouka-2stage-plan.md）。今ある名前（boss・bossTargets・evaluatorName・changes.evaluator など）は二次、
 * 一次は頭に first を付けた名前（firstSubmitted・firstTargets・missing[].first・firstEvaluatorName・changes.firstEvaluator）。一次が答えに無くても壊れないようにする
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, $ = ui.$, el = ui.el, H = MP.hyouka;
    var save = MP.api.saver();
    var data = null;
    var editing = null; // 直している期間（null なら新しい期間）

    // ---------------- 日付の選び方（年・月・日の 3 つのプルダウン。ブラウザの日付の欄は使わない） ----------------
    function two(n) { return (n < 10 ? '0' : '') + n; }
    function daysIn(y, m) { return new Date(y, m, 0).getDate(); }
    function datePick(prefix, value, label) {
      var now = new Date();
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
      var y0 = m ? Number(m[1]) : now.getFullYear(), m0 = m ? Number(m[2]) : now.getMonth() + 1, d0 = m ? Number(m[3]) : now.getDate();
      var ys = el('select', { id: prefix + '-y', 'aria-label': label + '（年）' });
      for (var y = now.getFullYear() - 1; y <= now.getFullYear() + 2; y++) ys.appendChild(el('option', { value: String(y), text: y + '年', selected: y === y0 }));
      if (y0 < now.getFullYear() - 1 || y0 > now.getFullYear() + 2) ys.insertBefore(el('option', { value: String(y0), text: y0 + '年', selected: true }), ys.firstChild);
      var ms = el('select', { id: prefix + '-m', 'aria-label': label + '（月）' });
      for (var i = 1; i <= 12; i++) ms.appendChild(el('option', { value: String(i), text: i + '月', selected: i === m0 }));
      var ds = el('select', { id: prefix + '-d', 'aria-label': label + '（日）' });
      var fillDays = function (keep) {
        var n = daysIn(Number(ys.value), Number(ms.value));
        ui.clear(ds);
        for (var k = 1; k <= n; k++) ds.appendChild(el('option', { value: String(k), text: k + '日', selected: k === Math.min(keep, n) }));
      };
      fillDays(d0);
      ys.addEventListener('change', function () { fillDays(Number(ds.value)); });
      ms.addEventListener('change', function () { fillDays(Number(ds.value)); });
      var box = el('div', { class: 'row' }, [ys, ms, ds]);
      return { node: box, value: function () { return ys.value + '-' + two(Number(ms.value)) + '-' + two(Number(ds.value)); }, setDisabled: function (v) { ys.disabled = ms.disabled = ds.disabled = v; } };
    }

    // ---------------- 一覧 ----------------
    function opLine(p) {
      if (!p.operation) return null;
      var what = p.operation.kind || '処理';
      return el('p', { class: 'msg warn' }, [what + 'の処理が動いています（' + p.operation.startedAt + ' に開始）' + (p.operation.stale ? '。10 分を過ぎても終わっていません' : '')]);
    }

    function countsLine(p) {
      if (!p.counts) return null;
      var c = p.counts;
      var frac = function (a, b) { return typeof a === 'number' && typeof b === 'number' ? a + '/' + b : '—'; };
      return el('p', { class: 'sub', text: '対象 ' + c.targets + ' 人・自己評価の提出 ' + c.selfSubmitted + '/' + c.targets +
        '・上司評価の提出 一次 ' + frac(c.firstSubmitted, c.firstTargets) + '・二次 ' + frac(c.bossSubmitted, c.bossTargets) });
    }

    function namesBlock(title, list, fmt) {
      if (!list || !list.length) return null;
      return el('details', { class: 'hyouka-names-box' }, [el('summary', { text: title + '（' + list.length + ' 人）' }), el('p', { class: 'hyouka-names', text: list.map(fmt).join('、') })]);
    }

    /** 評価者 2 人の書き方（例「一次: 佐藤・二次: 生駒」。いなければ「なし」） */
    function evaluatorsText(t) {
      return ' 評価者 一次: ' + (t.firstEvaluatorName || 'なし') + '・二次: ' + (t.evaluatorName || 'なし');
    }

    /** 対象者の一覧（開閉。名前・部署・職種・評価者 2 人。計画 10 章） */
    function targetsBlock(list) {
      if (!list || !list.length) return null;
      return el('details', { class: 'hyouka-names-box hyouka-targets' }, [
        el('summary', { text: '対象者の一覧（' + list.length + ' 人）' }),
        el('ul', { class: 'hyouka-target-list' }, list.map(function (t) {
          return el('li', { 'data-target': t.id, text: t.name + '（' + [t.deptName, t.job].filter(Boolean).join('・') + '）' + evaluatorsText(t) });
        })),
      ]);
    }

    function btn(text, fn, kind) { return el('button', { type: 'button', class: 'btn' + (kind ? ' ' + kind : ''), text: text, on: { click: fn } }); }

    function periodCard(p) {
      var S = { DRAFT: '準備中', OPEN: '受付中', CLOSED: '締切', CONFIRMING: '確定処理中', CONFIRMED: '確定' };
      var acts = [];
      var busy = !!data.busy;
      if (p.state === S.DRAFT) acts.push(btn('受付を始める', function () { stateOp(p, 'open', '受付を始めます', '社員が入力できるようになります。', '受付を始める', '受付を始めました'); }, 'primary'));
      if (p.state === S.OPEN) acts.push(btn('締め切る', function () { stateOp(p, 'close', '締め切ります', '社員はもう入力できなくなります（受付に戻すこともできます）。', '締め切る', '締め切りました'); }));
      if (p.state === S.CLOSED) {
        acts.push(btn('確定する', function () { confirmOp(p); }, 'primary'));
        acts.push(btn('受付に戻す', function () { stateOp(p, 'reopen', '受付に戻します', '社員がまた入力できるようになります。', '受付に戻す', '受付に戻しました'); }));
      }
      if (p.state === S.CONFIRMED) acts.push(btn('確定を取り消す', function () { stateOp(p, 'unconfirm', '確定を取り消します', '締切に戻ります。賞与の査定の表は、確定を取り消した知らせに変わります。', '確定を取り消す', '確定を取り消しました', 'danger'); }, 'danger'));
      if (p.state === S.DRAFT || p.state === S.OPEN) acts.push(btn('対象者を最新にする', function () { refreshOp(p); }));
      if (p.state === S.OPEN || p.state === S.CLOSED || p.state === S.CONFIRMED) acts.push(btn('比較・賞与査定シートを作り直す', function () { reportOp(p); }));
      if (p.state !== S.CONFIRMING && p.state !== S.CONFIRMED) acts.push(btn('直す', function () { openEdit(p); }));
      if (p.state === S.DRAFT) acts.push(btn('消す', function () { deleteOp(p); }, 'danger'));
      if (p.operation && p.operation.stale) acts.push(btn('止まった処理を中止する', function () { abortOp(p); }, 'danger'));
      if (busy && !p.operation) acts.forEach(function (b) { b.disabled = true; });
      return el('div', { class: 'card', 'data-period': p.periodId }, [
        el('h2', {}, [p.name + ' ', H.periodTag(p.state)]),
        el('p', { class: 'sub', text: '受付：' + p.startDate + '〜' + p.endDate + '（締切）' }),
        p.memo ? el('p', { class: 'sub hyouka-names', text: 'メモ：' + p.memo }) : null,
        opLine(p), countsLine(p),
        namesBlock('まだ提出していない人', p.missing, function (x) { return x.name + '（' + [x.self ? null : '自己', x.first === false ? '一次' : null, x.boss === false ? '二次' : null].filter(Boolean).join('・') + '）'; }),
        namesBlock('入力済みのため職種を変えていない人', p.keptJob, function (x) { return x.name; }),
        targetsBlock(p.targetList),
        el('div', { class: 'hyouka-actions' }, acts),
      ]);
    }

    function render() {
      $('hyouka-show-state').textContent = data.show ? 'いまは社員に表示しています' : 'いまは社員に表示していません（評価の管理者だけが使えます）';
      $('hyouka-show-toggle').textContent = data.show ? '表示をやめる' : '社員に表示する';
      $('hyouka-show-toggle').className = 'btn' + (data.show ? ' danger' : ' primary');
      var notes = ui.clear($('hyouka-notes'));
      if (data.cleanupPending) notes.appendChild(el('div', { class: 'msg warn', text: '前の確定・作り直しの後片付けが残っています。少し待ってから、この画面を開き直してください' }));
      if (data.targetErrors && data.targetErrors.length) {
        notes.appendChild(el('div', { class: 'msg warn' }, [el('b', { text: '対象者の設定に誤りがあります（評価_評価対象者・評価_部署の職種で直してください）' }),
          el('ul', {}, data.targetErrors.map(function (e) { return el('li', { text: e.message }); }))]));
      }
      var box = ui.clear($('hyouka-periods'));
      if (!data.periods.length) box.appendChild(el('p', { class: 'sub', text: '期間はまだありません。下の「新しい期間を作る」から作ってください' }));
      data.periods.forEach(function (p) { box.appendChild(periodCard(p)); });
    }

    /** 読み直す。読めたら true（読み直しのボタンは、読めたときだけ消す。Codex 2 回目 R4-10） */
    function load() {
      return MP.api.call('hyouka.admin.manage', {}).then(function (r) {
        if (!r.ok) { ui.pageMessage(r.message, 'error'); $('hyouka-reload').hidden = false; return false; }
        apply(r.data);
        return true;
      });
    }

    /** 準備の直後は、管理の操作を出さずに「準備しました」だけを出す（まだ評価の管理者がいないので、読み直すと断られる。計画 1-3） */
    function apply(d) {
      if (d.setupDone) {
        data = null;
        $('hyouka-main').hidden = true;
        $('hyouka-setup-text').textContent = d.message;
        $('hyouka-setup-done').hidden = false;
        return;
      }
      $('hyouka-setup-done').hidden = true;
      $('hyouka-main').hidden = false;
      data = d;
      render();
    }

    /** 書いた後: 失敗は文を出す。結果が分からない（通信）ときは、読み直しを勧める */
    function after(r, okText) {
      if (!r.ok) {
        var unknown = r.code === 'NETWORK' || r.code === 'INTERNAL' || r.code === 'BUSY';
        ui.pageMessage(r.message + (unknown ? '\n「最新の状態を読み直す」を押して、結果を確かめてください' : ''), 'error');
        $('hyouka-reload').hidden = false;
        return null;
      }
      if (r.data && r.data.errors && r.data.errors.length) {
        ui.pageMessage(r.data.errors.map(function (e) { return e.message; }).join('\n'), 'error');
        return load();
      }
      var text = (r.data && r.data.message) || okText;
      if (r.data && r.data.processed) text += '（前に送った分が届いていました）';
      if (r.data && r.data.homeWarning) { ui.pageMessage(r.data.homeWarning, 'warn'); return load(); }
      if (r.data && r.data.result && r.data.result !== '完了') { ui.pageMessage('前の操作の結果: ' + r.data.result + '。もう一度押すと、やり直します', 'warn'); return load(); }
      ui.pageMessage(text, 'ok');
      return load();
    }

    function ask(title, text, okLabel, kind) {
      return ui.dialog({ title: title, text: text, dismiss: false, buttons: [{ label: okLabel, value: true, kind: kind || 'primary' }, { label: 'やめる', value: false }] });
    }

    function stateOp(p, op, title, text, okLabel, doneText, kind) {
      ask('「' + p.name + '」の' + title, text, okLabel, kind).then(function (ok) {
        if (!ok) return;
        ui.run(function () { return save('hyouka.admin.period.state', { periodId: p.periodId, recordVersion: p.recordVersion, op: op }).then(function (r) { return after(r, '「' + p.name + '」の' + doneText); }); });
      });
    }

    function confirmOp(p) {
      ask('「' + p.name + '」を確定します', '提出された評価で、比較・賞与の査定を確定します。賞与の入力の表（評価用のスプレッドシート）を入れ終えてから押してください。\n少し時間がかかります。', '確定する').then(function (ok) {
        if (!ok) return;
        ui.run(function () { return save('hyouka.admin.confirm', { periodId: p.periodId, recordVersion: p.recordVersion }).then(function (r) { return after(r, '確定しました'); }); });
      });
    }

    function reportOp(p) {
      ui.run(function () { return save('hyouka.admin.report', { periodId: p.periodId, recordVersion: p.recordVersion }).then(function (r) { return after(r, 'シートを作り直しました'); }); });
    }

    function abortOp(p) {
      ask('止まった処理を中止します', '「' + p.name + '」の' + (p.operation ? p.operation.kind : '') + 'の処理を中止します。中止した後に、もう一度その操作をしてください。', '中止する', 'danger').then(function (ok) {
        if (!ok) return;
        ui.run(function () { return save('hyouka.admin.operation.abort', { periodId: p.periodId, recordVersion: p.recordVersion }).then(function (r) { return after(r, '中止しました'); }); });
      });
    }

    function deleteOp(p) {
      ask('「' + p.name + '」を消します', '準備中で回答の無い期間だけ消せます。', '消す', 'danger').then(function (ok) {
        if (!ok) return;
        ui.run(function () { return save('hyouka.admin.period.delete', { periodId: p.periodId, recordVersion: p.recordVersion }).then(function (r) { return after(r, '消しました'); }); });
      });
    }

    function refreshOp(p) {
      ui.run(function () {
        return MP.api.call('hyouka.admin.period.refreshPreview', { periodId: p.periodId }).then(function (r) {
          if (!r.ok) { ui.pageMessage(r.message, 'error'); return null; }
          return r.data;
        });
      }).then(function (pv) {
        if (!pv) return;
        if (pv.errors) { ui.pageMessage('対象者の設定に誤りがあるため、最新にできません:\n' + pv.errors.map(function (e) { return e.message; }).join('\n'), 'error'); return; }
        var ch = pv.changes;
        var names = function (l) { return l.map(function (x) { return x.name; }).join('、'); };
        var firstEv = Array.isArray(ch.firstEvaluator) ? ch.firstEvaluator : [];
        var bossEv = Array.isArray(ch.evaluator) ? ch.evaluator : [];
        var lines = [['対象に入る人', ch.add], ['対象から外れる人', ch.out], ['対象に戻る人', ch.back], ['部署が変わる人', ch.dept], ['職種が変わる人', ch.job],
          ['一次の評価者が変わる人', firstEv], ['二次の評価者が変わる人', bossEv], ['氏名が変わる人', ch.name], ['部署の名前が変わる人', ch.deptName], ['入力済みのため職種を変えない人', pv.keptJob]]
          .filter(function (x) { return x[1] && x[1].length; }).map(function (x) { return x[0] + '：' + names(x[1]); });
        if (pv.changed === false) { ui.pageMessage('「' + p.name + '」の対象者は最新です（変わる所はありません）', 'ok'); return; }
        if (!lines.length) lines.push('対象者の記録を、今の評価_評価対象者・ポータルの社員の内容に合わせます');
        var text = lines.join('\n') + (firstEv.length || bossEv.length || (ch.back && ch.back.length)
          ? '\n\n評価者が変わる人は、その段階（一次・二次）の評価が新しく入れ直しになります。対象に戻る人は、一次・二次とも入れ直しになります。' : '');
        ask('「' + p.name + '」の対象者を最新にします', text, '最新にする').then(function (ok) {
          if (!ok) return;
          ui.run(function () { return save('hyouka.admin.period.refresh', { periodId: p.periodId, recordVersion: pv.recordVersion, digest: pv.digest }).then(function (r) { return after(r, '対象者を最新にしました'); }); });
        });
      });
    }

    // ---------------- 新しい期間・直す ----------------
    var startPick = null, endPick = null;
    function openEdit(p) {
      editing = p || null;
      $('hyouka-edit-title').textContent = p ? '「' + p.name + '」を直す' : '新しい期間を作る';
      $('hyouka-name').value = p ? p.name : '';
      $('hyouka-memo').value = p ? p.memo : '';
      startPick = datePick('hyouka-start', p ? p.startDate : '', '受付開始日');
      endPick = datePick('hyouka-end', p ? p.endDate : '', '締切日');
      ui.clear($('hyouka-start-box')).appendChild(startPick.node);
      ui.clear($('hyouka-end-box')).appendChild(endPick.node);
      var startFixed = !!p && p.state !== '準備中';
      startPick.setDisabled(startFixed);
      $('hyouka-start-note').hidden = !startFixed;
      $('hyouka-edit-save').textContent = p ? '直す' : '作る（準備中で作ります）';
      ui.clearFieldErrors($('hyouka-edit'));
      $('hyouka-edit').hidden = false;
      $('hyouka-name').focus();
    }
    function closeEdit() { $('hyouka-edit').hidden = true; editing = null; }

    $('hyouka-new').addEventListener('click', function () { openEdit(null); });
    $('hyouka-edit-cancel').addEventListener('click', closeEdit);
    $('hyouka-edit').addEventListener('submit', function (ev) {
      ev.preventDefault();
      ui.clearFieldErrors($('hyouka-edit'));
      var name = $('hyouka-name').value.trim();
      if (!name) { ui.fieldError($('hyouka-name'), '期間の名前を入れてください'); return; }
      var start = startPick.value(), end = endPick.value();
      if (start > end) { ui.fieldError($('hyouka-memo'), '受付開始日は締切日より前にしてください'); return; }
      var p = editing;
      var args = p
        ? { periodId: p.periodId, recordVersion: p.recordVersion, name: name, endDate: end, memo: $('hyouka-memo').value, startDate: p.state === '準備中' ? start : p.startDate }
        : { name: name, startDate: start, endDate: end, memo: $('hyouka-memo').value };
      var fields = [$('hyouka-name'), $('hyouka-memo')];
      fields.forEach(function (x) { x.readOnly = true; });
      var selects = Array.prototype.slice.call($('hyouka-edit').querySelectorAll('select')).filter(function (x) { return !x.disabled; });
      selects.forEach(function (x) { x.disabled = true; });
      var unlock = function () { fields.forEach(function (x) { x.readOnly = false; }); selects.forEach(function (x) { x.disabled = false; }); };
      ui.run(function () {
        return save(p ? 'hyouka.admin.period.edit' : 'hyouka.admin.period.create', args).then(function (r) { unlock(); return r; }, function (e) { unlock(); throw e; }).then(function (r) {
          if (r.ok && r.data && r.data.created === false) { ui.pageMessage(r.data.errors.map(function (e) { return e.message; }).join('\n'), 'error'); return null; }
          if (r.ok) closeEdit();
          return after(r, p ? '直しました' : '期間を作りました（準備中）');
        });
      });
    });

    // 表示の切り替え: 表示は変わったがホームへの反映（入口の世代）だけ失敗したとき・結果が分からないときは、送った内容と requestId を
    // 控えておき、「ホームへの反映をやり直す」で同じ内容・同じ requestId のまま送り直す（計画 8 章・12 章 38。押し直しで表示を逆にしない）
    var showRetry = null; // { args, requestId }
    function sendShow(args, requestId) {
      return MP.api.call('hyouka.admin.setShow', args, { requestId: requestId }).then(function (r) {
        var unknown = !r.ok && (r.code === 'NETWORK' || r.code === 'INTERNAL' || r.code === 'BUSY');
        showRetry = (unknown || (r.ok && r.data && r.data.homeWarning)) ? { args: args, requestId: requestId } : null;
        if (!r.ok && r.code === 'NETWORK') r.message = MP.api.SAVE_UNKNOWN_TEXT;
        $('hyouka-show-retry').hidden = !showRetry;
        return after(r, args.show ? '社員に表示しました' : '表示をやめました');
      });
    }
    $('hyouka-show-toggle').addEventListener('click', function () {
      var to = !data.show;
      ask(to ? '社員に表示します' : '表示をやめます',
        to ? 'ホームに「人事評価」の入口が出て、社員が使えるようになります。' : '社員のホームから入口が消え、社員は使えなくなります（評価の管理者は使えます）。',
        to ? '表示する' : '表示をやめる', to ? 'primary' : 'danger').then(function (ok) {
        if (!ok) return;
        showRetry = null;
        $('hyouka-show-retry').hidden = true;
        ui.run(function () { return sendShow({ show: to, recordVersion: data.showVersion }, MP.api.newRequestId()); });
      });
    });
    $('hyouka-show-retry').addEventListener('click', function () {
      if (!showRetry) return;
      var s = showRetry;
      ui.run(function () { return sendShow(s.args, s.requestId); });
    });
    $('hyouka-reload').addEventListener('click', function () {
      ui.run(function () {
        return load().then(function (ok) {
          if (!ok) return;
          $('hyouka-reload').hidden = true;
          ui.pageMessage('最新の状態を読み直しました', 'ok');
        });
      });
    });

    return MP.guard.enter({ admin: true, load: { action: 'hyouka.admin.manage' } }).then(function (entered) {
      $('hyouka-page').hidden = false;
      apply(entered.res.data);
    });
  });
})();
