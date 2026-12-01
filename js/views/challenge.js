// «Вызовы генерала» на «Сегодня»:
// 🎁 подарок — внутри секретный приказ. Принял — видно задание, сделал на видео с подписью «Приказ» — приз сразу,
//    не сделал до конца дня — штраф. Отказался — ничего не происходит.
// ⚔️ дуэль — упражнение за один подход: больше генерала — приз, меньше — штрафное на следующую тренировку,
//    поровну — ничья. Результат друг пишет в подписи видео: «Дуэль 35».

import { html, dayTitle } from '../util.js';
import { pariTimes } from '../logic.js';
import { confetti } from './goal.js';

const NOPE = 'Ты, конечно, крутой, но рисковать не любишь 😏';
export const GIFT_CAP = 'Приказ';
export const duelCap = (n) => `Дуэль ${n ?? 'число'}`;

export function challengeCards(list, { isAdmin }) {
  return list.map((c) => (c.kind === 'gift' ? giftCard(c, isAdmin) : duelCard(c, isAdmin)));
}

// ── Подарок ──

function giftCard(c, isAdmin) {
  const prize = c.test ? 'приз (в тестовый период очков нет)' : `+${c.prize}`;
  if (c.state === 'offer' || c.state === 'missed') {
    if (isAdmin) {
      return html`<section class="card ch-card ch-gift-card">
        <div class="row"><h2 class="h2">🎁 Подарок генерала</h2><span class="chip">${c.opened ? (c.state === 'missed' ? 'не открыт' : 'ждёт друга') : `в ${c.open_at}`}</span></div>
        <p>${c.icon} <b>${c.task}</b> — ${c.text}</p>
        <p class="label">${c.opened ? (c.state === 'missed' ? 'Друг так и не открыл подарок.' : 'Друг ещё не открыл подарок.') : `Подарок появится у друга в ${c.open_at}, бот напишет в группу.`}</p>
      </section>`;
    }
    if (c.state === 'missed') return '';
    return html`<button type="button" class="card ch-gift" data-gift="${c.id}">
      <span class="ch-gift-box" aria-hidden="true"><span class="ch-lid"></span><span class="ch-box"></span><i></i><i></i><i></i></span>
      <span class="ch-gift-txt">
        <span class="ch-tag">Подарок от генерала</span>
        <b>Тебе посылка 🎁</b>
        <small>Внутри — секретный приказ. Нажми, чтобы открыть</small>
      </span>
    </button>`;
  }
  const head = html`<div class="row"><h2 class="h2">📜 Секретный приказ</h2>${giftChip(c)}</div>`;
  if (c.state === 'declined') {
    return html`<section class="card ch-card ch-off">${head}
      <p>${isAdmin ? 'Друг отказался от приказа.' : NOPE}</p>
      ${isAdmin ? html`<p class="label">Задание было: ${c.icon} ${c.task}</p>` : ''}</section>`;
  }
  const task = html`<div class="ch-task"><span class="ch-task-ic" aria-hidden="true">${c.icon}</span>
    <div><p class="ch-task-name">${c.task}</p><p>${c.text}</p></div></div>`;
  let body;
  if (c.state === 'wait') {
    body = html`${steps(GIFT_CAP, '1. Сними на видео, как делаешь задание.', isAdmin)}
      <ul class="ch-terms"><li>✅ Видео сегодня — <b>${prize}</b> сразу</li>${c.fine ? html`<li>❌ Не сделаешь до конца дня — <b>−${c.fine}</b></li>` : ''}</ul>`;
  } else if (c.state === 'check') {
    body = html`<p class="ok strong">${c.test ? 'Видео пришло!' : `+${c.prize} уже твои!`}</p>
      <p class="label">Генерал ещё посмотрит видео. Если задание не сделано — может оспорить.</p>`;
  } else if (c.state === 'won') {
    body = html`<p class="ok strong">Приказ выполнен 🫡 ${c.test ? '' : `+${c.prize}`}</p>`;
  } else {
    body = html`<p class="warn-strong">${c.review === 'rejected' ? 'Генерал оспорил видео' : 'Видео не пришло'}${c.fine && !c.test ? ` · −${c.fine}` : ''}</p>`;
  }
  return html`<section class="card ch-card">${head}${task}${body}</section>`;
}

const GIFT_STATE = {
  wait: '⏳ ждёт видео', check: '🔥 приз начислен', won: '🏆 выполнен', lost: '❌ не выполнен', declined: '🙅 отказ',
};
const giftChip = (c) => html`<span class="chip">${GIFT_STATE[c.state] ?? ''}</span>`;

function steps(cap, first, isAdmin, copyText = cap) {
  return html`<ol class="news-steps">
      <li><span class="news-n">1</span><span>${first.replace(/^1\. /, '')}</span></li>
      <li><span class="news-n">2</span><span>Отправь в группу, в тему «Видео», с подписью:</span></li>
    </ol>
    <div class="pari-cap"><span class="news-cap">${cap}</span>
      ${isAdmin ? '' : html`<button type="button" class="ghost pari-copy" data-ch-cap="${copyText}">📋 Скопировать</button>`}</div>
    <p class="label pari-copy-note" role="status"></p>`;
}

// Подарок открывается на весь экран: крышка улетает, внутри конверт «Секретно».
function openGift(ctx, c) {
  const layer = document.createElement('div');
  layer.className = 'gd-overlay ch-overlay';
  const prize = c.test ? 'приз (в тестовый период очков нет)' : `+${c.prize} очков`;
  layer.innerHTML = String(html`<div class="gd-sheet ch-sheet" role="dialog" aria-modal="true" aria-label="Секретный приказ генерала">
    <div class="row"><span class="ch-tag">🎁 Подарок от генерала</span>
      <button type="button" class="ghost icon gd-close" data-close aria-label="Закрыть">✕</button></div>
    <div class="ch-stage">
      <div class="ch-env">
        <span class="ch-stamp">Секретно</span>
        <p class="ch-env-from">Лично в руки · от крутого генерала</p>
        <h2 class="ch-title">Секретный приказ генерала</h2>
        <p>Генерал приготовил тебе особое задание. Какое — секрет. Узнаешь, только когда примешь вызов.</p>
        <ul class="ch-terms">
          <li>✅ Сделаешь сегодня на видео — <b>${prize}</b></li>
          ${c.fine ? html`<li>❌ Принял и не сделал — <b>−${c.fine}</b></li>` : ''}
          <li>🤫 Задание не тяжёлое. Но странное</li>
        </ul>
      </div>
      <div class="ch-actions">
        <button type="button" class="btn ch-go" data-ch-yes>Принять вызов</button>
        <button type="button" class="ghost" data-ch-no>Отказаться</button>
      </div>
    </div>
  </div>`);
  document.body.append(layer);
  document.body.classList.add('gd-lock');
  const stage = layer.querySelector('.ch-stage');
  let answered = false;
  const close = () => {
    layer.remove();
    document.body.classList.remove('gd-lock');
    if (answered) ctx.refresh();
  };
  layer.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  const answer = async (yes, btn) => {
    layer.querySelectorAll('[data-ch-yes], [data-ch-no]').forEach((b) => { b.disabled = true; });
    let s;
    try { s = await ctx.api.answerChallenge(c.id, yes); } catch (err) { ctx.toast(err.message); close(); return; }
    answered = true;
    if (yes) {
      stage.innerHTML = String(html`<div class="ch-reveal">
        <span class="ch-stamp ch-stamp-ok">Принято</span>
        <div class="ch-big-ic" aria-hidden="true">${s.icon}</div>
        <h2 class="ch-title">${s.task}</h2>
        <p class="ch-reveal-text">${s.text}</p>
        ${steps(GIFT_CAP, '1. Сними на видео, как делаешь задание.', false)}
        <p class="label">Бот получит видео — ${prize} сразу твои. Генерал потом посмотрит.</p>
        <button type="button" class="btn ch-go" data-close>Есть, генерал! 🫡</button>
      </div>`);
      wireCopy(stage);
      confetti();
    } else {
      stage.innerHTML = String(html`<div class="ch-reveal ch-nope">
        <div class="ch-big-ic" aria-hidden="true">😏</div>
        <h2 class="ch-title">${NOPE.replace(' 😏', '')}</h2>
        <p class="label">Приказ сгорел. Ничего не потерял — и ничего не получил.</p>
        <button type="button" class="ghost" data-close>Ну ладно</button>
      </div>`);
    }
    stage.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
    btn?.blur();
  };
  layer.querySelector('[data-ch-yes]').addEventListener('click', (e) => answer(true, e.currentTarget));
  layer.querySelector('[data-ch-no]').addEventListener('click', (e) => answer(false, e.currentTarget));
}

// ── Дуэль ──

function duelCard(c, isAdmin) {
  const ex = c.exercise;
  const times = (n) => pariTimes(n, ex?.unit);
  const gen = c.general == null ? html`<span class="ch-lock" title="Секрет">🔒</span>` : c.general;
  const mine = c.reps ?? '?';
  const win = c.state === 'check' || c.state === 'won';
  const vs = html`<div class="ch-vs ${win ? 'ch-vs-win' : c.state === 'lost' ? 'ch-vs-lose' : ''}">
    <div class="ch-side"><span class="ch-who">Ты</span><span class="ch-num">${mine}</span></div>
    <span class="ch-x" aria-hidden="true">VS</span>
    <div class="ch-side"><span class="ch-who">Генерал</span><span class="ch-num">${gen}</span></div>
  </div>`;
  const punish = c.punish ? html`<b>${c.punish.name} — ${times(c.punish.reps)}</b>` : html`<b>штрафное от генерала</b>`;
  const when = c.punish_date ? `на тренировке ${dayTitle(c.punish_date)}` : 'на следующей тренировке';
  const terms = html`<ul class="ch-terms">
    <li>🏆 Больше генерала — <b>${c.test ? 'приз' : `+${c.prize}`}</b></li>
    <li>⚔️ Меньше — штрафное ${when}: ${punish} (без очков, но обязательно)</li>
    <li>🤝 Поровну — ничья, ничего не меняется</li>
  </ul>`;
  const head = html`<div class="row"><h2 class="h2">⚔️ Дуэль с генералом</h2><span class="chip chip-duel">${DUEL_STATE[c.state] ?? ''}</span></div>`;
  const what = html`<p class="ch-duel-ex"><b>${ex?.name}</b> — один подход, сколько сможешь.</p>`;
  let body;
  if (c.state === 'offer') {
    body = html`${what}${vs}
      <p class="label">${c.general == null ? 'Генерал уже сделал свой подход. Сколько — секрет, узнаешь после своего видео.' : `Генерал сделал ${times(c.general)}. Побьёшь?`}</p>
      ${terms}
      ${isAdmin ? html`<p class="label">Друг ещё не ответил.</p>` : html`<div class="ch-actions ch-actions-row">
        <button type="button" class="btn ch-duel-go" data-duel="${c.id}" data-ch-yes>Принять вызов</button>
        <button type="button" class="ghost" data-duel="${c.id}">Отказаться</button></div>`}`;
  } else if (c.state === 'declined' || c.state === 'missed') {
    body = html`${what}<p>${isAdmin ? (c.state === 'missed' ? 'Друг не ответил на вызов.' : 'Друг отказался от дуэли.') : NOPE}</p>`;
  } else if (c.state === 'wait') {
    body = html`${what}${vs}${terms}
      ${steps(duelCap(), '1. Сними свой подход на видео.', isAdmin, 'Дуэль ')}
      <p class="label">Вместо «число» — сколько сделал, например <b>${duelCap(35)}</b>. Бот сразу скажет, кто победил.</p>`;
  } else {
    const res = {
      check: html`<p class="ok strong">Победа! ${c.test ? '' : `+${c.prize} уже твои 🏆`}</p><p class="label">Генерал ещё посмотрит видео и может оспорить.</p>`,
      won: html`<p class="ok strong">Победа над генералом! ${c.test ? '' : `+${c.prize}`} 🏆</p>`,
      draw: html`<p class="strong">Ничья 🤝 Ничего не меняется.</p>`,
      lost: html`<p class="warn-strong">${c.review === 'rejected' ? 'Генерал оспорил видео.' : c.reps == null ? 'Видео не пришло — дуэль проиграна.' : 'Генерал сильнее.'}</p>
        <p>${when[0].toUpperCase() + when.slice(1)} — штрафное: ${punish}.</p>`,
    }[c.state];
    body = html`${what}${vs}${res}`;
  }
  return html`<section class="card ch-card ch-duel">${head}${body}</section>`;
}

const DUEL_STATE = {
  offer: '⚔️ вызов', declined: '🙅 отказ', missed: '— без ответа', wait: '⏳ ждёт видео', check: '🏆 победа', won: '🏆 победа', draw: '🤝 ничья', lost: '💀 проигрыш',
};

// ── Обработчики ──

export function wireChallenges(el, ctx, list) {
  el.querySelectorAll('[data-gift]').forEach((b) => b.addEventListener('click', () => {
    const c = list.find((x) => x.id === Number(b.dataset.gift));
    b.classList.add('ch-opening');
    setTimeout(() => { b.classList.remove('ch-opening'); openGift(ctx, c); }, 450);
  }));
  el.querySelectorAll('[data-duel]').forEach((b) => b.addEventListener('click', async () => {
    const yes = b.hasAttribute('data-ch-yes');
    b.closest('.ch-actions').querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try {
      await ctx.api.answerChallenge(Number(b.dataset.duel), yes);
      ctx.toast(yes ? 'Вызов принят ⚔️' : 'Дуэль отменена');
      ctx.refresh();
    } catch (err) { ctx.toast(err.message); ctx.refresh(); }
  }));
  wireCopy(el);
}

function wireCopy(root) {
  root.querySelectorAll('[data-ch-cap]').forEach((b) => b.addEventListener('click', async () => {
    const text = b.dataset.chCap;
    const ok = await copy(text);
    b.closest('.pari-cap').nextElementSibling.textContent = ok ? `Скопировано: ${text.trim()}` : 'Не получилось скопировать — перепиши подпись вручную';
  }));
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
