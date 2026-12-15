// 予定のリマインド：.ics ファイルを作ってスマホのカレンダーアプリに追加してもらう
// 予定の日の朝7時からの予定として書き出し、通知（VALARM）を付ける。
// 終日の予定にしないのは、Google カレンダーが読み込み時に通知を外しても、
// 時刻のある予定ならいつもの通知設定で知らせてくれるため。
// UID は予定の id から作るので、同じ予定を書き出し直すと上書きできるアプリもある。

import { APP_NAME } from './utils.js';

export const REMIND_OPTIONS = [
  { id: 'morning', label: '当日の朝7時', trigger: '-PT0M' },
  { id: 'evening', label: '前の日の夜8時', trigger: '-PT11H' }, // 朝7時の11時間前
];

const REMIND_KEY = 'garden.remindWhen';
export function loadRemindWhen() {
  try { return localStorage.getItem(REMIND_KEY) === 'evening' ? 'evening' : 'morning'; } catch { return 'morning'; }
}
export function saveRemindWhen(v) {
  try { localStorage.setItem(REMIND_KEY, v); } catch { /* 保存できなくても動く */ }
}

// 文字の中の \ ; , 改行 を .ics の書き方に直す
function escText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// 1行は75バイトまで。超えたら改行＋空白で続ける（日本語は1文字3バイト）
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function utcStamp(d) {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// plan: { id, date: 'YYYY-MM-DD', memo }、what: 予定の内容（「🍅トマト 追肥」など）
export function buildPlanIcs({ id, date, memo }, what, when = 'morning') {
  const opt = REMIND_OPTIONS.find((o) => o.id === when) || REMIND_OPTIONS[0];
  const d = date.replace(/-/g, '');
  const title = `${what}（${APP_NAME}）`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Sowing Days//garden-app//JA',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${id}@sowing-days`,
    `DTSTAMP:${utcStamp(new Date())}`,
    `DTSTART:${d}T070000`,
    `DTEND:${d}T073000`,
    `SUMMARY:${escText(title)}`,
    ...(memo ? [`DESCRIPTION:${escText(memo)}`] : []),
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escText(what)}`,
    `TRIGGER:${opt.trigger}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const text = lines.map(fold).join('\r\n') + '\r\n';
  return new File([text], `sowing-days-${date}.ics`, { type: 'text/calendar' });
}

// ダウンロードする（Android では通知の「開く」やダウンロード一覧からカレンダーアプリで開ける）
export function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
