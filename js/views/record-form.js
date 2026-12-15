// ③ 記録する（スタンプ・写真・メモ）／予定を入れる（スタンプ・メモ）
// #/record/new?crop=ID   その作付けの記録
// #/record/new           まとめて記録（野菜を選ぶ）
// #/record/ID/edit       記録・予定の編集
// &kind=plan を付けると「予定」で開く。画面上部の切り替えで記録⇔予定を選べる

import * as db from '../db.js';
import { esc, uuid, todayStr, roundLabel, compareCrops, blobUrl, toast } from '../utils.js';
import { STAMPS, STAMP_MAP, sortStamps } from '../stamps.js';
import { REMIND_OPTIONS, loadRemindWhen, saveRemindWhen, buildPlanIcs, downloadFile, googleCalendarUrl } from '../ics.js';
import { processPhoto } from '../photo.js';
import { moonOfDay } from '../moon.js';

const STAMP_ROWS = [
  { label: '', cats: ['work'] },
  { label: '様子・天気', cats: ['observe', 'weather'] },
];

export async function render(ctx) {
  const editId = ctx.params.id;
  const [areas, crops, record] = await Promise.all([
    db.listAreas(), db.listCrops(), editId ? db.getRecord(editId) : null,
  ]);
  const fromCrop = ctx.query.crop || null;
  // カレンダーなどから来たときは back= で戻り先を受け取る（アプリ内の # で始まる場所だけ許可）
  const backParam = ctx.query.back && ctx.query.back.startsWith('#/') ? ctx.query.back : null;
  const backHash = backParam || (fromCrop ? `#/crop/${fromCrop}` : '#/');
  const initialDate = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.date || '') ? ctx.query.date : todayStr();

  if (editId && !record) {
    ctx.setHeader({ title: '見つかりません', back: backHash });
    ctx.el.innerHTML = '<p class="empty">この記録は削除されたようです。</p>';
    return;
  }
  const isEdit = !!editId;
  const isBulk = !isEdit && !fromCrop;
  const titleFor = (kind) => {
    if (kind === 'plan') return isEdit ? '予定を編集' : '予定を入れる';
    return isEdit ? '記録を編集' : (isBulk ? 'まとめて記録' : '記録する');
  };

  const state = {
    kind: record ? (db.isPlan(record) ? 'plan' : 'record') : (ctx.query.kind === 'plan' ? 'plan' : 'record'),
    date: record?.date || initialDate,
    cropIds: new Set(record?.cropIds || (fromCrop ? [fromCrop] : [])),
    stamps: new Set(record?.stamps || []),
    memo: record?.memo || '',
    keptPhotoIds: [...(record?.photoIds || [])],
    removedPhotoIds: [],
    newPhotos: [], // { blob, thumb, url }
  };
  const wasPlan = state.kind === 'plan';
  ctx.setHeader({ title: titleFor(state.kind), back: backHash });

  const cropMap = new Map(crops.map((c) => [c.id, c]));
  const areaIds = new Set(areas.map((a) => a.id));
  // 選べる野菜：栽培中のもの＋すでに選ばれているもの
  const candidates = crops
    .filter((c) => c.status !== 'finished' || state.cropIds.has(c.id))
    .sort(compareCrops);
  const groups = areas.map((a) => ({ area: a, crops: candidates.filter((c) => c.areaId === a.id) }));
  groups.push({ area: null, crops: candidates.filter((c) => !areaIds.has(c.areaId)) });

  const cropChip = (c) => {
    const rl = roundLabel(c, crops);
    const sub = [c.variety, rl].filter(Boolean).join(' ');
    return `<button type="button" class="chip toggle crop-chip" data-crop="${esc(c.id)}" aria-pressed="${state.cropIds.has(c.id)}">
      ${esc(c.icon)} ${esc(c.name)}${sub ? ` <small>${esc(sub)}</small>` : ''}</button>`;
  };

  // 作業 / 様子・天気 の2段に分けてスタンプを並べる（病害虫・晴れ・雨で1行）
  const stampSections = STAMP_ROWS.map(({ label, cats }) => {
    const list = STAMPS.filter((s) => cats.includes(s.category));
    return `
      ${label ? `<p class="stamp-cat">${label}</p>` : ''}
      <div class="stamp-grid">
        ${list.map((s) => `
          <button type="button" class="stamp cat-${s.category}" data-stamp="${s.id}" aria-pressed="${state.stamps.has(s.id)}">
            <span class="stamp-emoji">${s.emoji}</span><span class="stamp-label">${s.label}</span>
          </button>`).join('')}
      </div>`;
  }).join('');

  ctx.el.innerHTML = `
    <form class="form" novalidate>
      <div class="seg kind-seg" role="group" aria-label="記録か予定か">
        <button type="button" data-kind="record">📝 記録</button>
        <button type="button" data-kind="plan">📌 予定</button>
      </div>
      <p class="hint" data-plan-only>これからする作業を入れておくと、カレンダーに表示されます。野菜は選ばなくてもかまいません。</p>
      ${isEdit && wasPlan ? '<button type="button" class="btn btn-big done-btn" data-act="done">✅ やったので記録にする</button>' : ''}

      <div class="field">
        <span class="label">野菜</span>
        <div class="target-summary"></div>
        <button type="button" class="btn btn-ghost" data-act="toggle-picker">${isBulk ? '' : 'ほかの野菜も選ぶ ▾'}</button>
        <div class="crop-picker" ${isBulk ? '' : 'hidden'}>
          ${groups.filter((g) => g.crops.length).map((g) => `
            <div class="picker-group" style="--area-color:${esc(g.area ? g.area.color : 'var(--area-none)')}">
              <div class="picker-head">
                <span><span class="area-dot"></span>${esc(g.area ? g.area.name : 'エリア未設定')}</span>
                <button type="button" class="btn-small" data-all="${esc(g.area ? g.area.id : '')}">全部</button>
              </div>
              <div class="chip-wrap">${g.crops.map(cropChip).join('')}</div>
            </div>`).join('') || '<p class="empty-small">栽培中の野菜がありません</p>'}
        </div>
      </div>

      <div class="field">
        <span class="label" data-record-only>したこと・様子</span>
        <span class="label" data-plan-only>する作業</span>
        ${stampSections}
      </div>

      <div class="field" data-record-only>
        <span class="label">写真</span>
        <div class="photo-btns">
          <label class="btn">📷 撮る<input type="file" accept="image/*" capture="environment" data-photo-input hidden></label>
          <label class="btn">🖼️ アルバム<input type="file" accept="image/*" multiple data-photo-input hidden></label>
        </div>
        <div class="photo-previews"></div>
      </div>

      <div class="field">
        <label class="label" for="f-memo">メモ <span class="optional">（任意）</span></label>
        <textarea id="f-memo" class="input" rows="3" placeholder="気づいたこと、収穫量など">${esc(state.memo)}</textarea>
      </div>

      <div class="field">
        <label class="label" for="f-date">日付 <span class="moon-inline" data-moon></span></label>
        <input id="f-date" class="input" type="date" value="${esc(state.date)}" required>
      </div>

      <div class="field remind-field" data-plan-only>
        <span class="label">🔔 リマインド <span class="optional">（任意）</span></span>
        <p class="hint">カレンダーアプリに予定を追加して、通知で知らせてもらえます。</p>
        <div class="seg remind-seg" role="group" aria-label="通知の時刻">
          ${REMIND_OPTIONS.map((o) => `<button type="button" data-remind="${o.id}">${o.label}</button>`).join('')}
        </div>
        <button type="button" class="btn btn-big" data-act="remind-google">🔔 保存して Google カレンダーに追加</button>
        <p class="hint">開いた画面で「保存」を押すと追加されます。</p>
        <button type="button" class="btn-small" data-act="remind-ics">ほかのカレンダーアプリ用のファイル（.ics）</button>
      </div>

      <div class="bottom-bar">
        ${isEdit ? '<button type="button" class="btn btn-danger" data-act="delete">削除</button>' : ''}
        <button type="submit" class="btn btn-primary">保存する</button>
      </div>
    </form>`;

  const el = ctx.el;
  const summary = el.querySelector('.target-summary');
  const picker = el.querySelector('.crop-picker');
  const toggleBtn = el.querySelector('[data-act="toggle-picker"]');
  const previews = el.querySelector('.photo-previews');
  if (isBulk) toggleBtn.hidden = true;

  // ---- 記録 / 予定 の切り替え ----
  const drawKind = () => {
    const plan = state.kind === 'plan';
    el.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === state.kind)));
    el.querySelectorAll('[data-plan-only]').forEach((x) => { x.hidden = !plan; });
    el.querySelectorAll('[data-record-only]').forEach((x) => { x.hidden = plan; });
    const doneBtn = el.querySelector('[data-act="done"]');
    if (doneBtn) doneBtn.hidden = !plan;
    const title = titleFor(state.kind);
    document.getElementById('title').textContent = title;
    drawSummary();
  };
  el.querySelector('.kind-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b || b.dataset.kind === state.kind) return;
    state.kind = b.dataset.kind;
    drawKind();
  });

  // 日付の横に月齢を出す（日付を変えたら更新）
  const dateInput = el.querySelector('#f-date');
  const moonEl = el.querySelector('[data-moon]');
  const drawMoon = () => {
    const v = dateInput.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { moonEl.textContent = ''; return; }
    const m = moonOfDay(v);
    moonEl.textContent = `${m.emoji} 月齢 ${m.ageText}${m.phase ? `（${m.phase}）` : ''}`;
  };
  drawMoon();
  dateInput.addEventListener('change', drawMoon);

  const drawSummary = () => {
    const selected = [...state.cropIds].map((id) => cropMap.get(id)).filter(Boolean);
    summary.innerHTML = selected.length
      ? selected.map((c) => `<span class="target-chip">${esc(c.icon)} ${esc(c.name)}${c.variety ? ` <small>${esc(c.variety)}</small>` : ''}</span>`).join('')
      : `<span class="hint">${state.kind === 'plan' ? '野菜を選ばなくても予定は入れられます' : '↓ 記録する野菜を選んでください'}</span>`;
    picker.querySelectorAll('.crop-chip').forEach((b) => b.setAttribute('aria-pressed', String(state.cropIds.has(b.dataset.crop))));
  };
  drawKind();

  // 予定が済んだら：記録に切り替える（先の日付の予定なら今日にする）。保存は「保存する」で
  el.querySelector('[data-act="done"]')?.addEventListener('click', () => {
    state.kind = 'record';
    if (dateInput.value > todayStr()) { dateInput.value = todayStr(); drawMoon(); }
    drawKind();
    toast('記録に切り替えました。写真やメモを足して「保存する」を押してください');
  });

  toggleBtn.addEventListener('click', () => {
    picker.hidden = !picker.hidden;
    toggleBtn.textContent = picker.hidden ? 'ほかの野菜も選ぶ ▾' : '閉じる ▴';
  });

  picker.addEventListener('click', (e) => {
    const chip = e.target.closest('.crop-chip');
    if (chip) {
      const id = chip.dataset.crop;
      if (state.cropIds.has(id)) state.cropIds.delete(id); else state.cropIds.add(id);
      drawSummary();
      return;
    }
    const all = e.target.closest('[data-all]');
    if (all) {
      const ids = [...all.closest('.picker-group').querySelectorAll('.crop-chip')].map((b) => b.dataset.crop);
      const allOn = ids.every((id) => state.cropIds.has(id));
      ids.forEach((id) => (allOn ? state.cropIds.delete(id) : state.cropIds.add(id)));
      drawSummary();
    }
  });

  el.querySelectorAll('.stamp').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.dataset.stamp;
      if (state.stamps.has(id)) state.stamps.delete(id); else state.stamps.add(id);
      b.setAttribute('aria-pressed', String(state.stamps.has(id)));
    });
  });

  // ---- 写真 ----
  const drawPhotos = () => {
    previews.innerHTML =
      state.keptPhotoIds.map((pid) => `
        <div class="preview"><img data-photo="${esc(pid)}" alt=""><button type="button" class="preview-del" data-del-old="${esc(pid)}" aria-label="写真を外す">✕</button></div>`).join('') +
      state.newPhotos.map((p, i) => `
        <div class="preview"><img src="${p.url}" alt=""><button type="button" class="preview-del" data-del-new="${i}" aria-label="写真を外す">✕</button></div>`).join('');
    previews.querySelectorAll('img[data-photo]').forEach((img) => {
      db.getPhoto(img.dataset.photo).then((p) => { if (p && ctx.isCurrent()) img.src = blobUrl(p.thumb); });
    });
  };
  drawPhotos();

  previews.addEventListener('click', (e) => {
    const oldBtn = e.target.closest('[data-del-old]');
    if (oldBtn) {
      const pid = oldBtn.dataset.delOld;
      state.keptPhotoIds = state.keptPhotoIds.filter((x) => x !== pid);
      state.removedPhotoIds.push(pid);
      drawPhotos();
      return;
    }
    const newBtn = e.target.closest('[data-del-new]');
    if (newBtn) {
      state.newPhotos.splice(Number(newBtn.dataset.delNew), 1);
      drawPhotos();
    }
  });

  let processing = 0;
  el.querySelectorAll('[data-photo-input]').forEach((input) => {
    input.addEventListener('change', async () => {
      const files = [...input.files];
      input.value = '';
      for (const f of files) {
        processing++;
        try {
          const p = await processPhoto(f);
          state.newPhotos.push({ ...p, url: blobUrl(p.thumb) });
          if (ctx.isCurrent()) drawPhotos();
        } catch (err) {
          toast(err.message);
        } finally {
          processing--;
        }
      }
    });
  });

  // ---- 削除 ----
  if (isEdit) {
    el.querySelector('[data-act="delete"]').addEventListener('click', async () => {
      const msg = state.kind === 'plan' && !state.keptPhotoIds.length
        ? 'この予定を削除しますか？\n（元に戻せません）'
        : 'この記録を削除しますか？\n（写真も削除されます。元に戻せません）';
      if (!confirm(msg)) return;
      await db.deleteRecord(editId);
      toast('削除しました');
      ctx.goBackOr(backHash);
    });
  }

  // ---- リマインド（通知の時刻を選んで、保存と一緒に .ics を書き出す） ----
  let remindWhen = loadRemindWhen();
  const drawRemind = () => el.querySelectorAll('[data-remind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.remind === remindWhen)));
  drawRemind();
  el.querySelector('.remind-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-remind]');
    if (!b) return;
    remindWhen = b.dataset.remind;
    saveRemindWhen(remindWhen);
    drawRemind();
  });
  el.querySelector('[data-act="remind-google"]').addEventListener('click', () => save({ remind: 'google' }));
  el.querySelector('[data-act="remind-ics"]').addEventListener('click', () => save({ remind: 'ics' }));

  // カレンダーアプリに出す予定の名前：「🍅トマト 追肥・土寄せ」。スタンプがなければメモの1行目
  const planTitle = (memo) => {
    const names = [...state.cropIds].map((id) => cropMap.get(id)).filter(Boolean).map((c) => `${c.icon}${c.name}`);
    const work = sortStamps([...state.stamps]).map((id) => STAMP_MAP[id]?.label || id).join('・');
    return [names.join('・'), work || memo.split('\n')[0]].filter(Boolean).join(' ') || '畑の作業';
  };

  // ---- 保存 ----
  let saving = false;
  el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    save();
  });

  async function save({ remind = false } = {}) {
    if (saving) return;
    if (processing > 0) { toast('写真を準備中です。少し待ってください'); return; }
    const memo = el.querySelector('#f-memo').value.trim();
    const date = el.querySelector('#f-date').value || todayStr();
    const plan = state.kind === 'plan';
    if (!plan && state.cropIds.size === 0) {
      toast('野菜を選んでください');
      picker.hidden = false;
      return;
    }
    if (plan && state.stamps.size === 0 && !memo) {
      toast('する作業のスタンプかメモを入れてください');
      return;
    }
    if (!plan && state.stamps.size === 0 && !memo && state.newPhotos.length === 0 && state.keptPhotoIds.length === 0) {
      toast('スタンプ・写真・メモのどれかを入れてください');
      return;
    }
    const id = record?.id || uuid();
    // カレンダーを開く・ダウンロードは、ボタンを押した流れのまま先に始める（保存を待つとブラウザに止められることがある）
    if (remind === 'google' && plan) {
      window.open(googleCalendarUrl({ date, memo }, planTitle(memo), remindWhen), '_blank', 'noopener');
    } else if (remind === 'ics' && plan) {
      downloadFile(buildPlanIcs({ id, date, memo }, planTitle(memo), remindWhen));
    }
    saving = true;
    try {
      const { kind: _oldKind, ...base } = record || {};
      await db.saveRecord({
        ...base,
        ...(plan ? { kind: 'plan' } : {}),
        id,
        cropIds: [...state.cropIds],
        date,
        stamps: [...state.stamps],
        memo,
        photoIds: state.keptPhotoIds,
      }, {
        // 予定には写真を付けない（記録から予定に切り替えたときも写真は残す）
        newPhotos: plan ? [] : state.newPhotos.map(({ blob, thumb }) => ({ blob, thumb })),
        removedPhotoIds: state.removedPhotoIds,
      });
      if (plan && remind === 'google') toast('保存しました。Google カレンダーの画面で「保存」を押してください');
      else if (plan && remind === 'ics') toast('保存しました。ダウンロードしたファイルを開くとカレンダーに追加できます');
      else if (plan) toast('予定を入れました');
      else if (wasPlan) toast('予定を記録にしました');
      else toast(state.cropIds.size > 1 ? `${state.cropIds.size}つの野菜に記録しました` : '記録しました');
      ctx.goBackOr(backHash);
    } catch (err) {
      saving = false;
      toast('保存できませんでした：' + err.message);
    }
  }
}
