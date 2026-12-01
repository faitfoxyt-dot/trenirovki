// Настоящий режим: данные в Supabase. Права проверяет база (RLS и функции),
// поэтому здесь только запросы.

import { createClient } from '../../vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_KEY } from '../config.js';
import { general } from '../util.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

function check({ data, error }) {
  if (error) throw new Error(friendly(error.message));
  return data;
}

function noTable({ data, error }) {
  if (error && /swap_requests/.test(error.message)) return [];
  return check({ data, error });
}

function friendly(message) {
  if (/Invalid login credentials/i.test(message)) return 'Неверная почта или пароль';
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return 'Нет связи с сервером';
  return general(message);
}

export const api = {
  demo: false,

  async session() {
    const { data } = await sb.auth.getSession();
    return data.session ? { id: data.session.user.id } : null;
  },

  async signIn(email, password) {
    check(await sb.auth.signInWithPassword({ email, password }));
  },

  async signOut() {
    await sb.auth.signOut();
  },

  async me() {
    const { data } = await sb.auth.getUser();
    const id = data.user?.id;
    return check(await sb.from('profiles').select('id, role, name').eq('id', id).single());
  },

  async athletes() {
    return check(await sb.from('profiles').select('id, name').eq('role', 'athlete').order('created_at'));
  },

  async clock() {
    return check(await sb.rpc('app_clock'));
  },

  async settings() {
    return check(await sb.from('settings').select('*').eq('id', 1).single());
  },

  async updateSettings(patch) {
    check(await sb.from('settings').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1));
  },

  async weekTemplate() {
    return check(await sb.from('week_template').select('dow, status').order('dow'));
  },

  async setWeekday(dow, status) {
    check(await sb.from('week_template').update({ status }).eq('dow', dow));
  },

  async exercises() {
    return check(await sb.from('exercises').select('*').order('position').order('id'));
  },

  async saveExercise(ex) {
    const row = {
      name: ex.name, unit: ex.unit ?? 'reps', sets: ex.sets, target_reps: ex.target_reps,
      position: ex.position, active: ex.active, archived: ex.archived ?? false,
    };
    // Замена по просьбе (v3.11) — только если в базе уже есть эти колонки.
    if ('swap_id' in ex) Object.assign(row, { swap_id: ex.swap_id ?? null, swap_target: ex.swap_target ?? null });
    if (ex.id) return check(await sb.from('exercises').update(row).eq('id', ex.id).select().single());
    return check(await sb.from('exercises').insert(row).select().single());
  },

  // Комплексы А, Б, В… по порядку: [{position, items: [{id, sets, target_reps}]}].
  async complexes() {
    const row = check(await sb.from('settings').select('complexes').eq('id', 1).single());
    return (row.complexes ?? []).map((items, position) => ({ position, items }));
  },

  // list — комплексы по порядку: [[{id, sets, target_reps}], …]; next — какой сегодня (или на ближайшей тренировке).
  // Пробный «Выбор упражнения»: переключатель и выбор варианта (миграция 0015).
  async setChoice(on) {
    check(await sb.rpc('set_choice', { p_on: on }));
  },

  async chooseExercise(date, i, k) {
    return check(await sb.rpc('choose_exercise', { p_date: date, p_i: i, p_k: k }));
  },

  async saveComplexes(list, next) {
    check(await sb.rpc('save_complexes', { p_list: list, p_next: next }));
  },

  // [{date, status, complex}] — какой комплекс в какой день.
  async complexSchedule(athleteId, from, to) {
    return check(await sb.rpc('complex_schedule', { p_athlete: athleteId, p_from: from, p_to: to }));
  },

  async openDay(date, athleteId) {
    const d = check(await sb.rpc('open_day', { p_date: date, p_athlete: athleteId ?? null }));
    // Функция возвращает пустую строку, если день ещё не наступил.
    return d && d.date ? d : null;
  },

  async days(athleteId, from, to) {
    return check(await sb.from('days').select('*')
      .eq('athlete_id', athleteId).gte('date', from).lte('date', to));
  },

  async logs(athleteId, from, to) {
    return check(await sb.from('set_logs').select('*')
      .eq('athlete_id', athleteId).gte('date', from).lte('date', to));
  },

  async mornings(athleteId, from, to) {
    return check(await sb.from('morning_checks').select('*')
      .eq('athlete_id', athleteId).gte('date', from).lte('date', to));
  },

  async logSet(date, exerciseId, setNo, claimed, hasVideo) {
    return check(await sb.rpc('log_set', {
      p_date: date, p_exercise_id: exerciseId, p_set_no: setNo,
      p_claimed: claimed, p_has_video: hasVideo,
    }));
  },

  async saveMorning({ muscles = null, energy = null, note = null }) {
    return check(await sb.rpc('save_morning', { p_muscles: muscles, p_energy: energy, p_note: note }));
  },

  async pendingLogs() {
    return check(await sb.from('set_logs').select('*')
      .eq('review', 'pending').not('claimed', 'is', null)
      .order('date').order('exercise_id').order('set_no'));
  },

  async reviewSet(id, decision, confirmed, comment) {
    return check(await sb.rpc('review_set', {
      p_id: id, p_decision: decision, p_confirmed: confirmed, p_comment: comment,
    }));
  },

  // Генерал поправляет подходы прошедшего дня (миграция 0031).
  async fixSets(athleteId, date, items, comment) {
    return check(await sb.rpc('fix_sets', { p_athlete: athleteId, p_date: date, p_items: items, p_comment: comment ?? null }));
  },

  // ── Видео из Telegram ──
  // Событие дня: до миграции 0017 функций нет — тогда события просто нет.
  async eventDay(date, athleteId) {
    const { data, error } = await sb.rpc('event_day', { p_date: date, p_athlete: athleteId ?? null });
    return error ? null : data;
  },
  async playEvent(date, score, done) {
    return check(await sb.rpc('play_event', { p_date: date, p_score: score, p_done: done }));
  },
  async setEvent(athleteId, date, game, title) {
    return check(await sb.rpc('set_event', { p_athlete: athleteId, p_date: date, p_game: game, p_title: title ?? null }));
  },

  // Вызовы генерала (0032): до миграции функций нет — тогда вызовов просто нет.
  async challenges(date, athleteId) {
    const { data, error } = await sb.rpc('challenges_day', { p_date: date, p_athlete: athleteId ?? null });
    return error ? [] : data ?? [];
  },
  async answerChallenge(id, yes) {
    return check(await sb.rpc('answer_challenge', { p_id: id, p_yes: yes }));
  },
  async challengePending() {
    const { data, error } = await sb.rpc('challenge_pending');
    return error ? [] : data ?? [];
  },
  async challengeReview(id, ok) {
    return check(await sb.rpc('challenge_review', { p_id: id, p_ok: ok }));
  },
  async challengeList(athleteId, from) {
    const { data, error } = await sb.rpc('challenge_list', { p_athlete: athleteId, p_from: from });
    return error ? [] : data ?? [];
  },
  async saveChallenge(athleteId, p) {
    return check(await sb.rpc('save_challenge', { p_athlete: athleteId, p }));
  },

  async videoSettings() { return check(await sb.rpc('video_settings')); },
  async setVideoAuto(on) { check(await sb.rpc('set_video_auto', { p_on: on })); },
  async waitingVideos(athleteId, date) {
    return check(await sb.rpc('waiting_videos', { p_athlete: athleteId, p_date: date }));
  },
  async videoConfirmed() { return check(await sb.rpc('video_confirmed')); },
  async undoVideo(id) { return check(await sb.rpc('undo_video', { p_id: id })); },

  async setDayStatus(athleteId, date, status) {
    return check(await sb.rpc('set_day_status', { p_athlete: athleteId, p_date: date, p_status: status }));
  },

  // ── v3: очки, магазин, больничный, идеи ──

  async rules() {
    return check(await sb.rpc('rules_now'));
  },

  // Числа «Всё или ничего» сохраняются отдельно, в те же сегодняшние правила.
  async saveRules(rules) {
    const saved = check(await sb.rpc('save_rules', { p: rules }));
    if (!('allin_price' in rules)) return saved;
    return check(await sb.rpc('save_allin', { p: rules }));
  },

  async wallet(athleteId) {
    return check(await sb.rpc('wallet', { p_athlete: athleteId ?? null }));
  },

  async ledger(athleteId, limit = 60) {
    return check(await sb.from('ledger').select('*')
      .eq('athlete_id', athleteId).order('id', { ascending: false }).limit(limit));
  },

  async purchases(athleteId, from) {
    return check(await sb.from('purchases').select('*')
      .eq('athlete_id', athleteId).eq('status', 'active').gte('date', from).order('date'));
  },

  async buyRestDay(date) {
    return check(await sb.rpc('buy_rest_day', { p_date: date }));
  },

  async buyRestToday() {
    return check(await sb.rpc('buy_rest_today'));
  },

  async buyAllin(date) {
    return check(await sb.rpc('buy_allin', { p_date: date }));
  },

  // «Всё или ничего» на день: null — не куплено, иначе {done, missed, waiting, total, items, mult, best, k, up, down,
  // points, bonus, final, test, applied}.
  async allinDay(date, athleteId) {
    return check(await sb.rpc('allin_day', { p_date: date, p_athlete: athleteId ?? null }));
  },

  async pariPlan(start) {
    return check(await sb.rpc('pari_plan', { p_start: start }));
  },
  async buyPari(start, bets) {
    return check(await sb.rpc('buy_pari', { p_start: start, p_bets: bets }));
  },
  async cancelPari(id) {
    return check(await sb.rpc('cancel_pari', { p_id: id }));
  },
  // До применения 0024 в базе функций нет — тогда просто пусто.
  async pariList(from, athleteId) {
    const { data, error } = await sb.rpc('pari_list', { p_from: from, p_athlete: athleteId ?? null });
    return error ? [] : data;
  },
  async pariPending() {
    const { data, error } = await sb.rpc('pari_pending');
    return error ? [] : data ?? [];
  },
  async pariReview(pariId, n, ok) {
    return check(await sb.rpc('pari_review', { p_pari: pariId, p_n: n, p_ok: ok }));
  },
  async pariDay(date, athleteId) {
    const { data, error } = await sb.rpc('pari_day', { p_date: date, p_athlete: athleteId ?? null });
    return error ? null : data;
  },

  // «Русская рулетка»: до миграции 0027 функций нет — тогда колеса просто нет.
  async rouletteDay(date, athleteId) {
    const { data, error } = await sb.rpc('roulette_day', { p_date: date, p_athlete: athleteId ?? null });
    return error ? null : data;
  },
  async spinRoulette() {
    return check(await sb.rpc('spin_roulette'));
  },
  async skipRoulette() {
    return check(await sb.rpc('skip_roulette'));
  },
  async pullTrigger(pull) {
    return check(await sb.rpc('pull_trigger', { p_pull: pull }));
  },
  async saveRoulette(cfg) {
    return check(await sb.rpc('save_roulette', { p: cfg }));
  },

  async cancelPurchase(id) {
    return check(await sb.rpc('cancel_purchase', { p_id: id }));
  },

  async sickRequests(athleteId, from) {
    return check(await sb.from('sick_requests').select('*')
      .eq('athlete_id', athleteId).gte('date', from).order('date', { ascending: false }));
  },

  async pendingSick() {
    return check(await sb.from('sick_requests').select('*').eq('status', 'pending').order('created_at'));
  },

  async requestSick(note) {
    return check(await sb.rpc('request_sick', { p_note: note ?? null }));
  },

  // Пока миграция 0014 не выполнена, таблицы нет — экраны работают без замен.
  async swapRequests(athleteId, from) {
    return noTable(await sb.from('swap_requests').select('*')
      .eq('athlete_id', athleteId).gte('date', from).order('date', { ascending: false }));
  },

  async pendingSwaps() {
    return noTable(await sb.from('swap_requests').select('*').eq('status', 'pending').order('created_at'));
  },

  async requestSwap(ids, note) {
    return check(await sb.rpc('request_swap', { p_ids: ids, p_note: note ?? null }));
  },

  async decideSwap(id, approve) {
    return check(await sb.rpc('decide_swap', { p_id: id, p_approve: approve }));
  },

  async decideSick(id, approve) {
    return check(await sb.rpc('decide_sick', { p_id: id, p_approve: approve }));
  },

  async ideas(athleteId) {
    return check(await sb.from('ideas').select('*')
      .eq('athlete_id', athleteId).order('id', { ascending: false }).limit(50));
  },

  async addIdea(text) {
    return check(await sb.rpc('add_idea', { p_text: text }));
  },

  async setIdeaStatus(id, status) {
    return check(await sb.rpc('set_idea_status', { p_id: id, p_status: status }));
  },

  // ── v3.1 ──

  async theory(athleteId, from, to) {
    return check(await sb.from('theory_points').select('*')
      .eq('athlete_id', athleteId).gte('date', from).lte('date', to));
  },

  async setDayPlan(athleteId, date, plan, note) {
    return check(await sb.rpc('set_day_plan', { p_athlete: athleteId, p_date: date, p_plan: plan, p_note: note ?? null }));
  },

  async grantPoints(athleteId, amount, note, rating) {
    return check(await sb.rpc('grant_points', { p_athlete: athleteId, p_amount: amount, p_note: note, p_rating: Boolean(rating) }));
  },

  async buyPhone() {
    return check(await sb.rpc('buy_phone'));
  },

  async deleteIdea(id) {
    return check(await sb.rpc('delete_idea', { p_id: id }));
  },

  async resetAthlete(athleteId) {
    return check(await sb.rpc('reset_athlete', { p_athlete: athleteId }));
  },

  // ── v3.2 ──

  async clearAthlete(athleteId, what, from, to) {
    return check(await sb.rpc('clear_athlete', { p_athlete: athleteId, p_what: what, p_from: from || null, p_to: to || null }));
  },

  async deleteLedger(id) {
    return check(await sb.rpc('delete_ledger', { p_id: id }));
  },

  // ── v3.10: взвешивание ──

  // Все взвешивания атлета по дате: [{date, weight, fat}]; from/to — по желанию.
  async body(athleteId, from, to) {
    let q = sb.from('body_checks').select('date, weight, fat').eq('athlete_id', athleteId);
    if (from) q = q.gte('date', from);
    if (to) q = q.lte('date', to);
    return check(await q.order('date'));
  },

  // Вес и % жира за сегодня; повторная запись заменяет.
  async saveBody(weight, fat) {
    return check(await sb.rpc('save_body', { p_weight: weight, p_fat: fat }));
  },

  async deleteBody(athleteId, date) {
    return check(await sb.rpc('delete_body', { p_athlete: athleteId, p_date: date }));
  },
};
