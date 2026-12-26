/*
 * 日報の「入れていない日」の数え方（計画 docs/plans/ui-redesign-1-plan.md 第3章）。数える所はここ 1 つだけ。
 * 日報の 2 つの画面の帯・一覧の「まだ」・合計・保存した後・次に勧める日は、全部これを使う（サーバーの合計の数は読まない）。
 * 条件はサーバーの rep_isOpenDay_（server/report_api.js）と同じ ＋ 今日以前。画面の部品を使わない純粋な JS（Node の試験でも読み込む）
 *
 *   MP.reportDays.isMissing(日, 今日)  … その日が「入れていない日」か
 *   MP.reportDays.missing(data)        … report.period の答えの「入れていない日」の並び（古い順。days の中の同じ物を返す）
 *   MP.reportDays.allPlain(data)       … 期間の全部の日が、文字と知らせを出さない部署（plain）の日か
 */
(function (root) {
  'use strict';

  function isMissing(d, today) {
    return d.state === 'missing' && !d.plain && d.companyScheduled > 0 && !d.leaveDay && d.date <= today;
  }

  function missing(data) {
    return data.days.filter(function (d) { return isMissing(d, data.today); });
  }

  function allPlain(data) {
    var seen = data.days.filter(function (d) { return d.state !== 'out'; });
    return seen.length > 0 && seen.every(function (d) { return d.plain === true; });
  }

  var api = { isMissing: isMissing, missing: missing, allPlain: allPlain };
  if (root) { root.MP = root.MP || {}; root.MP.reportDays = api; }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
