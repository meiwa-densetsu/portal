/*
 * 休暇の使い始めの Excel の書き出し・読み込み・取り込み（管理者だけ）。計画 docs/plans/stage2-leave-start-excel-plan.md 第2章
 * ファイルの形・読み取り・下見の計画は leave_start_book.js。保存は leave.admin.start.import を 1 人ずつ・1 つの表ずつ送る
 *
 * 送り残しの控え（2-4）: mp_leave_start_pending:<管理者の社員ID>:<requestId> … { action, requestId, args, at }。送る前に書き、結果がはっきりしたら消す。
 *   ログアウトでは消さない（まとめて登録の控えとは別の名前）。控えの決着は、サーバーがロックの中で決める確定（master.admin.settleRequests）で行う（時間では決めない）
 * 取り込みは 1 つのタブでしか動かさない（navigator.locks。別のタブが送信中の控えを確定すると、その送信を止めてしまうため。Codex 9 回目 medium 1）
 */
(function () {
  'use strict';
  var MP = window.MP = window.MP || {};
  var ACTION = 'leave.admin.start.import';
  var UNKNOWN = ['NETWORK', 'INTERNAL', 'BUSY'];
  var RID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  var KEY_HEAD = 'mp_leave_start_pending:';
  var LOCK_NAME = 'mp-leave-start-import';
  var FILE_MAX_BYTES = 2 * 1024 * 1024;

  MP.leaveStartImport = {
    /** opt: { me, data: () => overview の答え, reload: () => Promise<boolean>（読み直して社員ごとの欄も描き直す） } */
    setup: function (opt) {
      var ui = MP.ui, $ = ui.$, el = ui.el, LB = MP.leaveStartBook;
      var me = opt.me;
      var st = { fileRows: null, plan: null, running: false, usable: false };
      $('ls-book').hidden = false;

      function block(text) {
        st.usable = false;
        $('ls-blocked').textContent = text;
        $('ls-blocked').hidden = false;
        $('ls-file').disabled = true;
        $('ls-import').disabled = true;
      }
      function lockUi(on) {
        $('ls-file').disabled = on || !st.usable;
        $('ls-export').disabled = on;
        $('ls-import').disabled = on || !importable();
      }

      if (!me || typeof me.employeeId !== 'string' || !/^E\d{4,}$/.test(me.employeeId)) { block('画面が古くなっています。画面を読み込み直してください'); return; }
      // 「他の人も使う」のログインでは使わない（送り残しの控え〔社員ID・日付・時間〕が端末に残るため。まとめて登録と同じ）
      if (MP.store.tokenShared()) {
        $('ls-export').hidden = true;
        $('ls-file-field').hidden = true;
        block('「他の人も使う」でログインしているため、Excel の書き出し・取り込みは使えません（途中の記録が端末に残るため）。自分の端末でログインし直してください');
        return;
      }
      var PREFIX = KEY_HEAD + me.employeeId + ':';

      // ------------------------------------------------ 送り残しの控え
      function storageOk() {
        try {
          var k = 'mp_leave_start_storage_check';
          window.localStorage.setItem(k, '1');
          window.localStorage.removeItem(k);
          return true;
        } catch (e) { return false; }
      }
      /** 自分の控え [{ requestId, args, at }]（古い順）と、読めない控えがあるか・ほかの管理者の控えの数 */
      function listPending() {
        var out = [], bad = false, others = 0;
        try {
          for (var i = 0; i < window.localStorage.length; i++) {
            var k = window.localStorage.key(i);
            if (!k || k.indexOf(KEY_HEAD) !== 0) continue;
            if (k.indexOf(PREFIX) !== 0) { others++; continue; }
            try {
              var v = JSON.parse(window.localStorage.getItem(k));
              if (!v || v.action !== ACTION || typeof v.requestId !== 'string' || !RID.test(v.requestId) || k !== PREFIX + v.requestId ||
                !v.args || typeof v.args !== 'object' || typeof v.at !== 'number') throw new Error('形');
              out.push({ requestId: v.requestId, args: v.args, at: v.at });
            } catch (e) { bad = true; }
          }
        } catch (e) { bad = true; }
        out.sort(function (a, b) { return a.at - b.at; });
        return { items: out, bad: bad, others: others };
      }
      function putPending(rid, args) {
        window.localStorage.setItem(PREFIX + rid, JSON.stringify({ action: ACTION, requestId: rid, args: args, at: Date.now() }));
      }
      function dropPending(rid) {
        try { window.localStorage.removeItem(PREFIX + rid); } catch (e) { /* 次に開いたときに決着させて消す */ }
      }

      /**
       * 控え 1 つの決着（2-4）。確定 → 「準備中で正本に入っている」なら同じ requestId で送り直して確定し直す（2 回まで）。
       * 返り値: { state: 'yes', profileVersion, grantId } / { state: 'no' } / { state: 'unknown', message }。yes・no なら控えを消す
       */
      function settleOne(item) {
        var tries = 0;
        function round() {
          tries++;
          return MP.api.call('master.admin.settleRequests', { requestIds: [item.requestId] }).then(function (r) {
            if (!r.ok) return { state: 'unknown', message: r.code === 'UNAUTHORIZED' ? 'ログインし直してください' : '時間をおいて開き直してください（' + r.message + '）' };
            var x = (r.data.items || [])[0] || {};
            if (x.status === 'notReceived' || x.status === 'failed') { dropPending(item.requestId); return { state: 'no' }; }
            if (x.status === 'done') { dropPending(item.requestId); return { state: 'yes', profileVersion: x.profileVersion, grantId: x.grantId }; }
            if (x.status === 'otherActor') return { state: 'unknown', message: 'ほかの管理者の取り込みです' };
            if (x.status === 'pending' && tries < 2) {
              // 正本に入っているので、送り直しは続きの道を通る。答えにかかわらず確定し直す（送り直しの答えだけで控えを消さない）
              return MP.api.call(ACTION, item.args, { requestId: item.requestId }).then(round, round);
            }
            return { state: 'unknown', message: '時間をおいて開き直してください' };
          });
        }
        return round();
      }

      function nameOf(employeeId) {
        var p = (opt.data().people || []).filter(function (q) { return q.employeeId === employeeId; })[0];
        return p ? p.name : employeeId;
      }
      /** 控えの決着の結果を見せる（開き直したときも「入った」「入っていない」が分かるように。Codex 実装 1 回目 medium 2） */
      function showSettled(list) {
        if (!list.length) return;
        var ul = ui.clear($('ls-result-list'));
        list.forEach(function (x) {
          var what = x.args.part === 'grant' ? '有給' : '起点・振替';
          ul.appendChild(el('li', {}, [el('div', { class: 'item-title' }, [nameOf(x.args.employeeId) + ' の' + what + ' ', el('span', { class: 'tag ' + (x.state === 'yes' ? 'ok' : 'warn'), text: x.state === 'yes' ? '入っていました' : '入っていません' })])]));
        });
        $('ls-progress').textContent = '前の取り込みで結果が分からなかった送信を確かめました。入っていない分は、もう一度読み込んで取り込んでください';
        $('ls-result').hidden = false;
      }

      /** 自分の控えをすべて決着させる。決まらなければ止める（新しい requestId では送らない）。返り値: Promise<boolean> */
      function settleAll() {
        var p = listPending();
        if (p.bad) { block('前の取り込みの記録が読めません。管理者（開発者）に連絡してください'); return Promise.resolve(false); }
        var i = 0, settled = [];
        function next() {
          if (i >= p.items.length) return Promise.resolve(true);
          var it = p.items[i++];
          return settleOne(it).then(function (s) {
            if (s.state === 'unknown') { block('前の取り込みの結果が分かりません。' + s.message); return false; }
            settled.push({ args: it.args, state: s.state });
            return next();
          });
        }
        return next().then(function (ok) {
          if (ok && settled.length) { $('ls-blocked').hidden = true; showSettled(settled); }
          return ok;
        });
      }

      // ------------------------------------------------ 1 件を送る
      /** 返り値: { state: 'ok', data } / { state: 'denied', code, message } / { state: 'unknown', message } */
      function sendTracked(args) {
        var rid = MP.api.newRequestId();
        try { putPending(rid, args); } catch (e) { return Promise.resolve({ state: 'denied', code: 'STORAGE', message: '途中の記録を端末に書けませんでした' }); }
        return MP.api.call(ACTION, args, { requestId: rid }).then(function (r) {
          if (r.ok) { dropPending(rid); return { state: 'ok', data: r.data }; }
          // 最初の送信の断りは、何も書かなかった確かな結果（控えに残さない）
          if (UNKNOWN.indexOf(r.code) < 0) { dropPending(rid); return { state: 'denied', code: r.code, message: r.message }; }
          return settleOne({ requestId: rid, args: args }).then(function (s) {
            if (s.state === 'yes') return { state: 'ok', data: { profile: { recordVersion: s.profileVersion }, grant: { grantId: s.grantId } } };
            if (s.state === 'no') return { state: 'denied', code: 'NOT_RECEIVED', message: '届いていませんでした（入っていません）' };
            return { state: 'unknown', message: s.message };
          });
        });
      }

      // ------------------------------------------------ 書き出し
      function today() {
        var d = new Date();
        var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
        return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
      }
      $('ls-export').addEventListener('click', function () {
        if (st.running || $('ls-export').disabled) return;
        $('ls-export').disabled = true;
        var p = ui.run(function () {
          $('ls-exported').hidden = true;
          return opt.reload().then(function (ok) {
            if (!ok) return;
            if (LB.exportRows(opt.data().people).length > LB.exportMax()) { ui.pageMessage('社員が ' + LB.exportMax() + ' 人を超えているので、Excel に書き出せません', 'error'); return; }
            var name = LB.fileName(today());
            return MP.bulkBook.toBlob(LB.build(window.ExcelJS, opt.data().people)).then(function (blob) {
              var url = URL.createObjectURL(blob);
              var a = el('a', { href: url, download: name, hidden: true });
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
              $('ls-exported').textContent = 'ファイルを作りました（' + name + '）。社員 ' + LB.exportRows(opt.data().people).length + ' 人';
              $('ls-exported').hidden = false;
            }, function () { ui.pageMessage('Excel のファイルを作れませんでした。もう一度お試しください', 'error'); });
          });
        });
        var end = function () { $('ls-export').disabled = false; };
        if (p) p.then(end, end); else end();
      });

      // ------------------------------------------------ 読み込み・下見
      function fileStatus(text) { $('ls-file-status').textContent = text; $('ls-file-status').hidden = !text; }
      function importable() { return !!(st.usable && st.plan && !st.plan.fatal && !st.plan.errorCount && st.plan.rows.some(sendable)); }
      function sendable(r) { return r.kind === 'new' || r.kind === 'update'; }
      var KIND = { new: ['新しく入れる', 'ok'], update: ['直す', 'ok'], same: ['同じ（送りません）', 'off'], skip: ['飛ばす', 'warn'], error: ['誤り', 'warn'] };

      function rowDetail(r) {
        var v = r.values;
        if (!v) return [];
        var out = [];
        if (r.profile) out.push('起点・振替: 使い始める日 ' + v.startDate.replace(/-/g, '/') + '・振替の残り ' + LB.hmText(v.furikae) + (v.note ? '・メモ「' + v.note + '」' : ''));
        if (r.grant === 'add') out.push('有給を足す: 付与日 ' + v.grantDate.replace(/-/g, '/') + '・残り ' + LB.hmText(v.remain) + (v.orig !== null ? '（総付与 ' + LB.hmText(v.orig) + '）' : ''));
        return out;
      }

      function renderPreview() {
        var pl = st.plan;
        $('ls-preview').hidden = false;
        var list = ui.clear($('ls-rows'));
        if (pl.fatal) {
          $('ls-counts').textContent = pl.fatal;
        } else {
          var c = pl.counts;
          $('ls-counts').textContent = '新しく入れる ' + c.new + ' 人・直す ' + c.update + ' 人・同じ ' + c.same + ' 人・飛ばす ' + c.skip + ' 人・誤り ' + c.error + ' 行' +
            (c.error ? '。誤りを直したファイルを読み込み直してください（誤りがあると取り込めません）' : '');
          pl.rows.filter(function (r) { return r.kind !== 'blank'; }).forEach(function (r) {
            var k = KIND[r.kind];
            list.appendChild(el('li', {}, [
              el('div', { class: 'item-title' }, [r.line + ' 行目 ' + (r.name || '（氏名なし）') + ' ', el('span', { class: 'tag ' + k[1], text: k[0] })]),
            ].concat(rowDetail(r).map(function (t) { return el('p', { class: 'bulk-op', text: '・' + t }); }))
              .concat(r.notes.map(function (n) { return el('p', { class: 'bulk-note', text: n }); }))
              .concat(r.errors.map(function (e) { return el('p', { class: 'bulk-err', text: '誤り: ' + e }); }))));
          });
        }
        $('ls-import').disabled = !importable();
      }

      $('ls-file').addEventListener('change', function () {
        var input = $('ls-file');
        var f = input.files && input.files[0];
        if (!f) return;
        if (st.running || !st.usable) { input.value = ''; return; }
        st.fileRows = null; st.plan = null;
        $('ls-preview').hidden = true;
        $('ls-result').hidden = true;
        ui.pageMessage('');
        var name = String(f.name);
        var fail = function (text) { fileStatus(''); ui.pageMessage(text, 'error'); };
        if (!/\.xlsx$/i.test(name)) { input.value = ''; fail('Excel のファイル（.xlsx）を選んでください'); return; }
        if (f.size > FILE_MAX_BYTES) { input.value = ''; fail('ファイルが大きすぎます（2MB まで）'); return; }
        input.disabled = true;
        var p = ui.run(function () {
          fileStatus('読み込んでいます…');
          return f.arrayBuffer().then(function (buf) { return LB.read(window.ExcelJS, buf); }, function () { return { error: 'Excel のファイルとして読めませんでした' }; })
            .then(function (r) {
              if (r.error) { fail(r.error); return; }
              // 控えが残っていれば、下見の前に決着させる（2-4）
              return settleAll().then(function (ok) {
                if (!ok) { fileStatus(''); return; }
                return opt.reload().then(function (loaded) {
                  if (!loaded) { fileStatus(''); return; }
                  st.fileRows = r.rows;
                  st.plan = LB.plan(r.rows, opt.data().people);
                  fileStatus('読み込みました: ' + name);
                  renderPreview();
                });
              });
            }, function () { fail('Excel のファイルとして読めませんでした'); });
        });
        // ui.run は終わると、始めに押せたボタンを押せる状態に戻すので、取り込むボタンはここで決め直す（誤りがあるのに押せる、にしない）
        var end = function () { input.value = ''; input.disabled = !st.usable; $('ls-import').disabled = !importable(); };
        if (p) p.then(end, end); else end();
      });

      // ------------------------------------------------ 取り込む
      var RES_TEXT = { ok: '入れた', same: '同じ', none: '', no: '入っていない', unsent: '送っていない', unknown: '分からない' };

      function resultItem(x) {
        var r = x.row;
        var lines = [];
        lines.push('起点・振替: ' + (x.profile === 'ok' ? '入れた' : x.profile === 'same' ? '同じ' : x.profile === 'unknown' ? '分からない' : '入っていない（' + x.pMessage + '）'));
        if (r.grant !== 'none') {
          lines.push('有給: ' + (x.grant === 'ok' ? '足した' : x.grant === 'same' ? '同じ' : x.grant === 'unknown' ? '分からない' : x.grant === 'unsent' ? '送っていない' : '入っていない（' + x.gMessage + '）'));
        }
        var notes = [];
        var closed = x.pCode === 'CLOSED_EFFECT' || x.gCode === 'CLOSED_EFFECT';
        if (x.profile === 'ok' && (x.grant === 'no' || x.grant === 'unsent')) {
          notes.push('起点・振替だけ入りました。有給は入っていません' + (!closed && (x.gCode === 'CONFLICT' || x.gCode === 'NOT_RECEIVED') ? '。もう一度取り込むと有給だけ入ります' : ''));
        }
        if (closed) notes.push('締めた期間の振り分けが変わるため入れていません。下の社員ごとの欄で確かめて保存してください');
        if (x.profile === 'unknown' || x.grant === 'unknown') notes.push('結果が分かりません。画面を開き直すと、続きを確かめます');
        var ok = (x.profile === 'ok' || x.profile === 'same') && (x.grant === 'ok' || x.grant === 'same' || x.grant === 'none');
        return el('li', {}, [
          el('div', { class: 'item-title' }, [r.line + ' 行目 ' + r.name + ' ', el('span', { class: 'tag ' + (ok ? 'ok' : 'warn'), text: ok ? '入りました' : '確かめてください' })]),
        ].concat(lines.map(function (t) { return el('p', { class: 'bulk-op', text: '・' + t }); }))
          .concat(notes.map(function (t) { return el('p', { class: 'bulk-note', text: t }); })));
      }

      function runRows(rows) {
        var results = [], i = 0, stopped = false;
        var list = ui.clear($('ls-result-list'));
        $('ls-result').hidden = false;
        function next() {
          if (i >= rows.length) return Promise.resolve();
          var r = rows[i++];
          $('ls-progress').textContent = '取り込み中です（' + i + ' / ' + rows.length + ' 人）。画面を閉じないでください';
          var x = { row: r, profile: r.profile ? 'unsent' : 'same', grant: r.grant === 'add' ? 'unsent' : r.grant };
          results.push(x);
          var pv = r.cond.profileVersion;
          var step = r.profile ? sendTracked(LB.profileArgs(r)).then(function (o) {
            if (o.state === 'ok') { x.profile = 'ok'; pv = o.data.profile.recordVersion; return true; }
            x.profile = o.state === 'unknown' ? 'unknown' : 'no';
            x.pMessage = o.message; x.pCode = o.code;
            if (o.state === 'unknown') stopped = true;
            return false;
          }) : Promise.resolve(true);
          return step.then(function (go) {
            // 起点・振替が入らなかった人には、有給を送らない
            if (!go || r.grant !== 'add') return;
            return sendTracked(LB.grantArgs(r, pv)).then(function (o) {
              if (o.state === 'ok') { x.grant = 'ok'; return; }
              x.grant = o.state === 'unknown' ? 'unknown' : 'no';
              x.gMessage = o.message; x.gCode = o.code;
              if (o.state === 'unknown') stopped = true;
            });
          }).then(function () {
            list.appendChild(resultItem(x));
            if (!stopped) return next();
          });
        }
        return next().then(function () {
          var bad = results.filter(function (x) { return !((x.profile === 'ok' || x.profile === 'same') && (x.grant === 'ok' || x.grant === 'same' || x.grant === 'none')); }).length;
          $('ls-progress').textContent = stopped
            ? '結果の分からない送信があったので、途中で止めました（' + results.length + ' / ' + rows.length + ' 人目まで）。画面を開き直すと、続きを確かめます'
            : '終わりました（' + rows.length + ' 人）' + (bad ? '。確かめてほしい人が ' + bad + ' 人います' : '');
          st.plan = null;
          $('ls-preview').hidden = true;
          // 終わったら（止めたときも）読み直して、社員ごとの欄を新しくする（Codex 4 回目 medium 3）
          return opt.reload();
        });
      }

      $('ls-import').addEventListener('click', function () {
        if (st.running || !importable()) return;
        st.running = true;
        lockUi(true);
        var p = ui.run(function () {
          ui.pageMessage('');
          return settleAll().then(function (ok) {
            if (!ok) return;
            return opt.reload().then(function (loaded) {
              if (!loaded) return;
              // 下見を作り直し、行の区分・保存の条件・決まった社員ID が 1 つでも変わっていたら取り込まない（Codex 2 回目 high 2・3 回目 high 3）
              var again = LB.plan(st.fileRows, opt.data().people);
              if (LB.planKey(again) !== LB.planKey(st.plan)) {
                st.plan = again;
                renderPreview();
                ui.pageMessage('下見の後に変わりました。新しい下見を確かめてから、もう一度「取り込む」を押してください', 'error');
                return;
              }
              return runRows(again.rows.filter(sendable));
            });
          });
        });
        var end = function () {
          st.running = false;
          // 結果の分からない控えが残っていれば、読み込みも取り込みもしない（開き直して決着させる。Codex 実装 1 回目 medium 2）
          if (listPending().items.length) block('前の取り込みの結果が分かりません。画面を開き直すと確かめます');
          lockUi(false);
        };
        if (p) p.then(end, end); else end();
      });

      // 送信中に閉じようとしたら確かめる（まとめて登録と同じ）。ログインが切れた・読み込み直すなど、共通の扱いが画面を移すときは止めない
      // （止めると、とどまったときに取り込みの終わりの処理に届かず、操作が止まる。Codex 実装 1 回目 medium 1）
      var apiLeaving = false;
      MP.api.onLeave(function () { apiLeaving = true; });
      window.addEventListener('beforeunload', function (ev) { if (st.running && !apiLeaving) { ev.preventDefault(); ev.returnValue = ''; } });

      // ------------------------------------------------ 始める
      if (!storageOk()) { block('この端末では途中の記録を残せないため、取り込みを使えません。下の社員ごとの欄で入れてください'); return; }
      var others = listPending().others;
      if (others) {
        $('ls-blocked').textContent = 'ほかの管理者の取り込みの結果が分からないまま残っています（' + others + ' 件）。その管理者がログインして、この画面を開くと確かめます';
        $('ls-blocked').hidden = false;
      }
      if (!navigator.locks || typeof navigator.locks.request !== 'function') { block('この端末では取り込みを使えません（新しいブラウザで開いてください）。書き出しは使えます'); return; }
      navigator.locks.request(LOCK_NAME, { ifAvailable: true }, function (lock) {
        if (!lock) { block('別のタブで休暇の使い始めの取り込みを開いています。そちらを使うか、閉じてから開き直してください'); return; }
        st.usable = true;
        // 開いたときに控えを決着させる。決まるまで読み込みも取り込みもしない
        ui.run(function () {
          return settleAll().then(function (ok) {
            if (!ok) return;
            $('ls-file').disabled = false;
            if (listPending().items.length === 0 && !others) $('ls-blocked').hidden = true;
            return opt.reload();
          });
        });
        return new Promise(function () { /* 画面を閉じるまで鍵を持つ */ });
      }).then(null, function () { block('この端末では取り込みを使えません（新しいブラウザで開いてください）。書き出しは使えます'); });
    },
  };
})();
