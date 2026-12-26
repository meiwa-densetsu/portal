/* ホーム（入口。メニューは決まった中身なので、控えの「自分の情報」があればすぐ出す。計画 stage2-switch-speed-plan.md 1-2）
 * 段階4（計画 stage4-board-plan.md 第3-1節・11-3・11-5）: 社内ポータル（安否確認・受付・お知らせ・リンク）を portal.home の 1 回の読み込みで出す。
 *   端末の控え（MP.store.homeView。見出しだけ）があれば先に出し、本物の答えが来たらすべて置き換える（本物に無いものは消える）。
 *   控えは本人のログインのときだけ書く（答えを頼んだときのログインが今と同じ・見ている間でない・共有のログインでない）
 * 画面の作り直し（計画 docs/plans/ui-redesign-1-plan.md 第1章）: 上に「今日やること」。行は、安否・重要なお知らせ・受付（控えにもある）と、
 *   休みの申請・日報・タスク（本物の答えだけ。控えない）。読めていないときに「ありません」と言わないよう、状態は todoState の 1 か所で決める
 */
(function () {
  'use strict';
  MP.boot.start(function () {
    var ui = MP.ui, el = ui.el;
    var VERSION_WAIT_MS = 2000; // 控えの仕組み（sw.js）の答えを待つ長さ。来なければ「なし」
    var WIDE = '(min-width: 700px)'; // これより広いと、管理者の仕事を開いたままにする（css/home.css の幅と同じにする）
    var PEOPLE_MAX = 5; // 「日報が抜けている人」の行に名前を出す人数
    var NOTICE = { FAILED: '読み込めませんでした', PARTIAL: '一部を読み込めませんでした' };
    var asked = false;
    var now = { portal: null, cached: false, failed: false }; // 今日やることに出している答え
    var myself = null; // 今の me

    /** 今この画面を受け持っている sw.js に版を聞く → 版の文字か null（受け持つものが無い・答えが来ない・形が違う） */
    function swVersion() {
      return new Promise(function (resolve) {
        var sw = navigator.serviceWorker && navigator.serviceWorker.controller;
        if (!sw || typeof MessageChannel !== 'function') { resolve(null); return; }
        var ch = new MessageChannel();
        var timer = setTimeout(function () { resolve(null); }, VERSION_WAIT_MS);
        ch.port1.onmessage = function (ev) {
          clearTimeout(timer);
          var v = ev.data && ev.data.version;
          resolve(typeof v === 'string' && /^[A-Za-z0-9._-]{1,20}$/.test(v) ? v : null);
        };
        try { sw.postMessage({ type: 'version' }, [ch.port2]); } catch (e) { clearTimeout(timer); resolve(null); }
      });
    }

    /** 管理者のホームにだけ、一番下に「画面の版 22・控えの仕組み 22」（計画 stage2-calendar-import-sw-plan.md 第6章） */
    function showVersion(me) {
      var p = MP.ui.$('app-version');
      var admin = MP.guard.isAdmin(me);
      p.hidden = !admin;
      if (!admin || asked) return;
      asked = true;
      var app = '画面の版 ' + MP.config.APP_VERSION;
      p.textContent = app + '・控えの仕組み 確かめています';
      swVersion().then(function (v) { p.textContent = app + '・控えの仕組み ' + (v || 'なし'); });
    }

    /**
     * メニューを出す（管理者・部長のメニューの出し分け）。本物の答えが来たら、もう一度呼ばれる。
     * fresh … サーバーの今の答えの me か。「給与の目安」は、今の答えが canSeeMoney のときだけ出す（端末の控えの me では出さない。計画 money-guard-plan.md 5 章）
     */
    function show(me, fresh) {
      myself = me;
      MP.ui.$('home').hidden = false;
      MP.ui.$('admin-menu').hidden = !MP.guard.isAdmin(me);
      MP.ui.$('manager-menu').hidden = me.role !== '部長'; // 部長の一覧（手順9）・部署の安否確認。管理者は管理者の仕事から
      MP.ui.$('admin-pay-link').hidden = !(fresh === true && MP.guard.isAdmin(me) && MP.guard.canSeeMoney(me));
      showVersion(me);
    }

    // ---- 今日やること（計画 1-2・5-1）----
    function has(o, key) { return Object.prototype.hasOwnProperty.call(o, key); }
    function arr(v) { return Array.isArray(v) ? v : []; }
    function admin() { return MP.guard.isAdmin(myself) && !MP.guard.viewing(); } // 管理者本人（社員の画面を見ている間は偽）

    /** 1 行（行ぜんぶが 1 つのリンク）。o: { key, tag, red, title, note, go, href, id, attrs } */
    function todoRow(o) {
      return el('li', Object.assign({ 'data-todo': o.key, id: o.id }, o.attrs || {}), [el('a', { class: 'home-todo', href: o.href }, [
        el('span', { class: 'tag ' + (o.red ? 'off' : 'warn'), text: o.tag }),
        el('span', { class: 'home-todo-text' }, [o.title, el('small', { text: o.note })]),
        el('span', { class: 'home-go', text: o.go + ' ›' }),
      ])]);
    }

    /** 「10月分の日報が抜けている人」（期間ごとに 1 行） */
    function missingRow(p) {
      var people = arr(p.people);
      var names = people.slice(0, PEOPLE_MAX).map(function (x) { return x.name + ' ' + x.days + ' 日'; }).join('・');
      if (people.length > PEOPLE_MAX) names += ' ほか ' + (people.length - PEOPLE_MAX) + ' 人';
      return todoRow({ key: 'missing', tag: people.length + ' 人', title: String(p.label).split('（')[0].replace(/^\d+年/, '') + 'の日報が抜けている人',
        note: names + '（締め日 ' + MP.portal.dateLabel(p.closeDate) + '）', go: '見る', href: 'admin_closing.html?period=' + encodeURIComponent(p.periodId), attrs: { 'data-period': p.periodId } });
    }

    /** 今日やることの行（上から）。控え（d に leave・todo が無い）からも同じように作る */
    function todoRows(d) {
      var rows = [];
      if (!d) return rows;
      var s = d.safety, leave = d.leave, t = d.todo || {};
      if (s && s.active && !s.answered) {
        rows.push(todoRow({ key: 'safety', id: 'portal-safety', tag: '未回答', red: true, title: (s.training ? '【訓練】' : '') + '安否確認: 答えてください', note: s.title, go: '答える', href: 'safety.html' }));
      }
      var important = arr(d.posts).filter(function (p) { return p.important && !p.read; });
      important.forEach(function (p) {
        rows.push(todoRow({ key: 'post', tag: '重要', title: p.title, note: '読んで「読みました」を押す', go: '読む', href: 'board.html?id=' + encodeURIComponent(p.postId) }));
      });
      var more = (typeof d.unreadImportant === 'number' ? d.unreadImportant : 0) - important.length;
      if (more > 0) rows.push(todoRow({ key: 'post-more', tag: '重要', title: '重要なお知らせ ほかに ' + more + ' 件', note: 'まだ「読みました」を押していません', go: '見る', href: 'board.html' }));
      arr(d.forms).filter(waiting).forEach(function (f) {
        rows.push(todoRow({ key: 'form', tag: '未回答', title: f.title, note: '回答をお願いします' + (f.deadlineLabel ? '（締切 ' + f.deadlineLabel + '）' : ''), go: '答える', href: formUrl(f), attrs: { 'data-form': f.formId } }));
      });
      // ここから下は本物の答えだけにある（端末には控えない）。休みの件数は leave.admin.unseen と同じ数え方。承認は無い（送信するとそのまま確定）
      if (admin() && leave) {
        if (leave.unseen > 0) rows.push(todoRow({ key: 'leave', tag: leave.unseen + ' 件', title: '新しい休みの申請', note: '見て「確認した」を押す', go: '見る', href: 'admin_leave.html' }));
        if (leave.pendingGrants > 0) rows.push(todoRow({ key: 'grant', tag: leave.pendingGrants + ' 人', title: '有給の付与の確認', note: '日数を確かめて決める', go: '見る', href: 'admin_leave.html' }));
      }
      if (admin()) arr(t.missing).forEach(function (p) { rows.push(missingRow(p)); });
      if (t.report === 'todo') rows.push(todoRow({ key: 'report', tag: 'まだ', title: '今日の日報', note: '出社・退社の時刻を入れる', go: '入れる', href: 'report.html?view=day' }));
      if (t.tasks && t.tasks.left > 0) {
        rows.push(todoRow({ key: 'tasks', tag: t.tasks.left + ' 件', title: '今日のタスク', note: t.tasks.urgent > 0 ? '急ぎが ' + t.tasks.urgent + ' 件あります' : '終わっていないタスクがあります', go: '見る', href: 'tasks.html' }));
      }
      if (t.tasks && t.tasks.notices > 0) rows.push(todoRow({ key: 'notices', tag: t.tasks.notices + ' 件', title: '頼んだタスク', note: '完了・相談の知らせがあります', go: '見る', href: 'tasks.html' }));
      return rows;
    }

    /** やることの下に小さく出す知らせ（答えた安否・決まった日程） */
    function todoNotes(d) {
      var out = [];
      if (!d) return out;
      if (d.safety && d.safety.active && d.safety.answered) {
        out.push(el('li', { id: 'portal-safety', class: 'done' }, [el('a', { class: 'home-li', href: 'safety.html', text: (d.safety.training ? '【訓練】' : '') + '安否確認（' + d.safety.title + '）に答えました（見る・直す）' })]));
      }
      arr(d.forms).filter(function (f) { return f.confirmedDate; }).forEach(function (f) {
        out.push(el('li', { 'data-form': f.formId }, [el('a', { class: 'home-li', href: formUrl(f) }, [el('span', { text: f.title + ' 日程が決まりました ' + MP.portal.dateLabel(f.confirmedDate) })])]));
      });
      return out;
    }

    /**
     * 今日やることの状態（計画 5-1。上から順に見る）。確かめていないのに「ありません」と言わないための、ただ 1 つの決め所
     *   failed … 読み込めなかった / loading … 答えを待っている / old … todo を知らない前のサーバー / partial … 数えられなかった項目がある / empty / ok
     */
    function todoState(portal, cached, failed) {
      if (failed) return 'failed';
      if (cached || !portal) return 'loading';
      if (!has(portal, 'todo')) return 'old';
      var t = portal.todo;
      if (!t || !t.report || !t.tasks || portal.safety === null || (admin() && (!Array.isArray(t.missing) || !portal.leave))) return 'partial';
      return todoRows(portal).length ? 'ok' : 'empty';
    }

    function renderTodo() {
      var state = todoState(now.portal, now.cached, now.failed);
      var rows = todoRows(now.portal), notes = todoNotes(now.portal);
      var today = now.portal && now.portal.todo ? now.portal.todo.today : '';
      ui.$('todo').setAttribute('data-state', state);
      ui.$('todo').hidden = state === 'old' && !rows.length && !notes.length;
      ui.$('todo-title').textContent = '今日やること' + (MP.portal.dayLabel(today) ? '　' + MP.portal.dayLabel(today) : '');
      fill('todo-list', rows);
      fill('todo-notes', notes);
      ui.$('portal-stale').hidden = state !== 'loading';
      ui.$('todo-empty').hidden = state !== 'empty';
      var bad = state === 'failed' || state === 'partial';
      ui.$('todo-fail').textContent = state === 'failed' ? NOTICE.FAILED : state === 'partial' ? NOTICE.PARTIAL : '';
      ui.$('todo-fail').hidden = !bad;
      ui.$('todo-retry-box').hidden = !bad;
    }

    function fill(id, items) {
      var ul = ui.clear(ui.$(id));
      items.forEach(function (x) { ul.appendChild(x); });
      ul.hidden = !items.length;
    }

    // ---- そのほか（お知らせ・受付・リンク）----
    function formUrl(f) { return 'form.html?id=' + encodeURIComponent(f.formId); }
    function waiting(f) { return f.open && !f.answered && !f.confirmedDate; } // 今日やることに出す受付

    /** 答え終わった受付（締切までは直せるので、入口を残す）。未回答は今日やること、日程が決まったものはその下 */
    function renderForms(list) {
      var done = list.filter(function (f) { return !waiting(f) && !f.confirmedDate; });
      ui.$('portal-forms').hidden = !done.length;
      fill('form-list', done.map(function (f) {
        return el('li', { 'data-form': f.formId }, [el('a', { class: 'home-li', href: formUrl(f) }, [
          el('span', {}, [f.title, el('small', { text: (f.answered ? '回答済み' : '') + (f.deadlineLabel ? '（締切 ' + f.deadlineLabel + '）' : '') })]),
        ])]);
      }));
    }

    /** cached … 控えを出している間。控えが空でも、今あるかは分からないので「ありません」と出さない */
    function renderPosts(list, more, cached) {
      var items = list.map(function (p) {
        return el('li', { 'data-post': p.postId }, [el('a', { class: 'home-li', href: 'board.html?id=' + encodeURIComponent(p.postId) }, [el('span', {}, [
          p.title, el('small', { text: [p.important ? '重要' : '', p.read ? '' : '未読', MP.portal.dateLabel(p.date)].filter(Boolean).join('・') }),
        ])])]);
      });
      if (!list.length && !cached) items.push(el('li', { class: 'home-note', text: 'お知らせはありません' }));
      if (more) items.push(el('li', { class: 'home-note', text: 'ほかにもお知らせがあります' }));
      ui.$('portal-posts').hidden = !items.length;
      fill('post-list', items);
    }

    function renderLinks(list) {
      var box = ui.clear(ui.$('link-list'));
      ui.$('portal-links').hidden = !list.length;
      list.forEach(function (l) {
        var a = MP.portal.link(l.name, l.url);
        a.className = a.tagName === 'A' ? 'home-li' : 'home-note';
        box.appendChild(a);
      });
    }

    /** 答え（か控え）を出す。控えが無いとき（null）は、今日やることに「読み込んでいます…」だけ */
    function renderPortal(d, cached) {
      now = { portal: d && typeof d === 'object' ? d : null, cached: cached, failed: false };
      renderTodo();
      if (!now.portal) return;
      renderForms(arr(d.forms));
      renderPosts(arr(d.posts), d.postsMore === true, cached);
      renderLinks(arr(d.links));
    }

    /** 端末に控える形（見出しだけ。健康診断の確定日・本文は入れない。計画 11-3） */
    function forCache(d) {
      return {
        posts: (d.posts || []).map(function (p) { return { postId: p.postId, title: p.title, important: p.important, date: p.date, read: p.read }; }),
        postsMore: d.postsMore === true, unreadImportant: d.unreadImportant || 0,
        links: (d.links || []).map(function (l) { return { linkId: l.linkId, name: l.name, url: l.url }; }),
        forms: (d.forms || []).filter(function (f) { return !f.confirmedDate || f.open; }).map(function (f) {
          return { formId: f.formId, kind: f.kind, title: f.title, deadline: f.deadline, deadlineLabel: f.deadlineLabel, open: f.open, answered: f.answered, confirmedDate: '' };
        }),
        safety: d.safety && d.safety.active ? { active: true, checkId: d.safety.checkId, title: d.safety.title, training: d.safety.training, answered: d.safety.answered } : { active: false },
      };
    }

    /**
     * 人事評価の入口（計画 hyouka-plan.md 2-3）: 本物の答えの hyouka.show のときだけ。準備の前（setup）はポータルの管理者に「人事評価（準備）」。
     * 端末の控え（forCache）には入れない（控えで先に出すと、非表示にした後も出てしまう）。見ている間は出さない（サーバーも出さない）
     */
    function renderHyouka(h) {
      var box = ui.$('hyouka-entry');
      var on = !!(h && typeof h === 'object' && h.show === true) && !MP.guard.viewing();
      box.hidden = !on;
      if (!on) return;
      var a = ui.$('hyouka-entry-link');
      a.textContent = h.setup ? '人事評価（準備）' : '人事評価';
      a.href = h.setup ? 'hyouka_manage.html' : 'hyouka_home.html';
    }

    /** 本物の答え（me と portal.home の答え） */
    function real(me, res) {
      show(me, true);
      if (!res || !res.ok) return;
      renderPortal(res.data, false);
      renderHyouka(res.data.hyouka);
      if (!me.viewAs) {
        MP.store.setHomeView(me.employeeId, forCache(res.data), res.sentMark);
        if (MP.remind && MP.remind.safety && res.data.safety) MP.remind.safety(res.data.safety, res.sentMark);
      }
    }

    /** 読み込み。again … 「もう一度」（出ている行・メニューはそのまま残し、答えが来たら全部置き換える） */
    function load(again) {
      var onFail = function () { now.failed = true; renderTodo(); };
      return MP.guard.enter({ instant: true, noLoadingNote: true, load: { action: 'portal.home' }, onMe: real, onFail: onFail }).then(function (entered) {
        if (!entered.early) { real(entered.me, entered.res); return; }
        if (again) return;
        show(entered.me, false);
        renderPortal(MP.store.homeView(), true); // 控え（無ければ「読み込んでいます…」だけ）
      });
    }

    ui.$('todo-retry').addEventListener('click', function () {
      ui.pageMessage('');
      now.cached = true; now.failed = false; // 答えを待つ間は「読み込んでいます…」（ボタンも隠れるので、続けて押せない）
      renderTodo();
      ui.$('todo-title').focus(); // 押したボタンが隠れるので、読み上げの位置を見出しへ
      load(true);
    });

    // 管理者の仕事: スマホは押した種類だけ開く。パソコンは開いたまま（閉じない）で、読む順もそのほかの後ろにする
    var wide = window.matchMedia(WIDE);
    var groups = Array.prototype.slice.call(document.querySelectorAll('.home-group'));
    function layout() {
      groups.forEach(function (g) {
        g.open = wide.matches;
        g.firstElementChild.tabIndex = wide.matches ? -1 : 0;
      });
      var grid = ui.$('home-grid');
      if (wide.matches) grid.appendChild(ui.$('admin-menu')); else grid.appendChild(ui.$('home-side'));
    }
    groups.forEach(function (g) { g.firstElementChild.addEventListener('click', function (ev) { if (wide.matches) ev.preventDefault(); }); });
    if (wide.addEventListener) wide.addEventListener('change', layout); else wide.addListener(layout); // 古い iPhone は addListener だけ
    layout();

    // 「戻る」で前のページがそのまま戻ったとき: 離れる前の「今日やること」のままにせず、読み直す。ログインが替わっていたら入口から
    var openedAs = MP.store.tokenMark();
    window.addEventListener('pageshow', function (ev) {
      if (!ev.persisted) return;
      if (MP.store.tokenMark() !== openedAs) { window.location.reload(); return; }
      now.cached = true; now.failed = false;
      renderTodo();
      load(true);
    });

    return load(false);
  });
})();
