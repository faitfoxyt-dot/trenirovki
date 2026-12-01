-- 0032: «Вызовы генерала» — подарок с секретным приказом и дуэль.
--
-- 🎁 Подарок (gift): в open_at на «Сегодня» у друга появляется подарок, бот пишет в группу. Внутри — секретный приказ:
--    задание видно, только когда друг нажал «Принять вызов». Видео с подписью «Приказ» — приз сразу (генерал может
--    оспорить). Принял и не прислал видео до конца дня (до 03:00) — штраф fine. Отказался — ничего.
-- ⚔️ Дуэль (duel): генерал заранее вписывает свой результат general в упражнении exercise_id (можно держать в секрете).
--    Друг принимает или отказывается. Видео «Дуэль 35»: больше генерала — приз сразу, поровну — ничья,
--    меньше (или видео не пришло, или генерал оспорил) — на следующую тренировку в план добавляется штрафное
--    упражнение punish_id × punish_reps: 1 подход, без очков (price 0), но обязательное, как любое из плана.

-- Новый вид записи в истории очков. Значение используется только внутри функций — можно в той же транзакции.
alter type public.ledger_kind add value if not exists 'challenge';

create table if not exists public.challenges (
  id          bigserial primary key,
  athlete_id  uuid not null references public.profiles(id) on delete cascade,
  date        date not null,
  kind        text not null check (kind in ('gift', 'duel')),
  open_at     time not null default '00:00',
  prize       int not null default 0 check (prize >= 0),
  fine        int not null default 0 check (fine >= 0),
  icon        text,
  task        text,
  text        text,
  exercise_id bigint references public.exercises(id),
  general     int,
  secret      boolean not null default true,
  punish_id   bigint references public.exercises(id),
  punish_reps int,
  answer      text check (answer in ('yes', 'no')),
  answered_at timestamptz,
  reps        int,
  video_url   text,
  video_at    timestamptz,
  review      text check (review in ('pending', 'accepted', 'rejected')),
  reviewed_at timestamptz,
  created_at  timestamptz not null default now(),
  unique (athlete_id, kind, date)
);
-- Читают и пишут только функции ниже (секрет задания не должен утечь через select).
alter table public.challenges enable row level security;

-- Ближайший тренировочный день после p_date (для штрафного за дуэль).
create or replace function public.next_training(p_athlete uuid, p_date date) returns date
language plpgsql stable security definer set search_path = public as $$
declare d date := p_date + 1;
begin
  for k in 1..14 loop
    if day_status_of(p_athlete, d) = 'training' then return d; end if;
    d := d + 1;
  end loop;
  return null;
end $$;

-- Состояние вызова. p_admin = false — для друга: задание подарка до «Принять» и секретный результат генерала скрыты.
-- state: offer — ждёт ответа, declined — отказ, missed — день прошёл без ответа, wait — принял, ждём видео,
-- check — видео пришло, приз начислен, won — генерал принял, draw — ничья, lost — не вышло.
create or replace function public.challenge_state(c challenges, p_admin boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t     date := app_today();
  open_ boolean := c.date < t or (c.date = t and app_now()::time >= c.open_at);
  st    text := 'offer';
  beat  int;
  e     exercises;
  pe    exercises;
  res   jsonb;
begin
  if c.answer = 'no' then st := 'declined';
  elsif c.answer = 'yes' then
    if c.review = 'rejected' then st := 'lost';
    elsif c.kind = 'duel' and c.reps is not null then
      beat := sign(c.reps - c.general);
      st := case when beat > 0 then case when c.review = 'accepted' then 'won' else 'check' end
                 when beat = 0 then 'draw' else 'lost' end;
    elsif c.kind = 'gift' and c.review = 'accepted' then st := 'won';
    elsif c.kind = 'gift' and c.review = 'pending' then st := 'check';
    else st := case when c.date < t then 'lost' else 'wait' end;
    end if;
  elsif c.date < t then st := 'missed';
  end if;

  res := jsonb_build_object('id', c.id, 'athlete_id', c.athlete_id, 'date', c.date, 'kind', c.kind,
    'open_at', to_char(c.open_at, 'HH24:MI'), 'opened', open_, 'state', st, 'prize', c.prize, 'fine', c.fine,
    'answer', c.answer, 'reps', c.reps, 'video_url', c.video_url, 'video_at', c.video_at, 'review', c.review,
    'test', is_test_day(c.date));
  if c.kind = 'gift' then
    if p_admin or c.answer = 'yes' then
      res := res || jsonb_build_object('icon', c.icon, 'task', c.task, 'text', c.text);
    end if;
  else
    select * into e from exercises where id = c.exercise_id;
    select * into pe from exercises where id = c.punish_id;
    res := res || jsonb_build_object(
      'exercise_id', c.exercise_id, 'exercise', jsonb_build_object('id', e.id, 'name', e.name, 'unit', e.unit),
      'general', case when p_admin or not c.secret or c.reps is not null then c.general end, 'secret', c.secret,
      'punish_id', c.punish_id, 'punish_reps', c.punish_reps,
      'punish', case when pe.id is not null then jsonb_build_object('id', pe.id, 'name', pe.name, 'unit', pe.unit, 'reps', c.punish_reps) end,
      'punish_date', next_training(c.athlete_id, c.date));
  end if;
  return res;
end $$;

-- Штрафное за проигранную дуэль — в план следующей тренировки (если план уже есть). Выиграл после пересмотра —
-- убираем, пока к нему нет подходов.
create or replace function public.duel_punish(c challenges) returns void
language plpgsql security definer set search_path = public as $$
declare
  pd   date := next_training(c.athlete_id, c.date);
  d    days;
  lost boolean := (challenge_state(c, true) ->> 'state') = 'lost';
  has  boolean;
  e    exercises;
begin
  if c.kind <> 'duel' or c.punish_id is null or pd is null then return; end if;
  select * into d from days where athlete_id = c.athlete_id and date = pd;
  if not found or d.plan is null then return; end if;   -- плана ещё нет — добавит ensure_day
  has := exists (select 1 from jsonb_array_elements(d.plan) x where (x ->> 'duel')::bigint = c.id);
  if lost and not has then
    select * into e from exercises where id = c.punish_id;
    if exists (select 1 from jsonb_array_elements(d.plan) x where (x ->> 'id')::bigint = e.id) then return; end if;
    update days set plan = plan || jsonb_build_array(jsonb_build_object('id', e.id, 'name', e.name, 'unit', e.unit,
      'sets', 1, 'target_reps', c.punish_reps, 'price', 0, 'duel', c.id)), updated_at = now()
    where athlete_id = c.athlete_id and date = pd;
  elsif not lost and has and not exists (select 1 from set_logs where athlete_id = c.athlete_id and date = pd and exercise_id = c.punish_id) then
    update days set plan = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(plan) x
                            where (x ->> 'duel') is distinct from c.id::text), updated_at = now()
    where athlete_id = c.athlete_id and date = pd;
  end if;
end $$;

-- Очки вызова: приз, пока видео не оспорено; штраф подарка, если принял и не сделал. Ключ challenge:<id>.
create or replace function public.challenge_apply(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  c     challenges;
  s     jsonb;
  want  int := 0;
  have  int;
  delta int;
  what  text;
begin
  select * into c from challenges where id = p_id;
  if not found then return; end if;
  perform duel_punish(c);
  if is_test_day(c.date) then return; end if;
  s := challenge_state(c, true);
  if s ->> 'state' in ('won', 'check') then want := c.prize;
  elsif c.kind = 'gift' and s ->> 'state' = 'lost' then want := -c.fine;
  end if;
  select coalesce(sum(rating), 0) into have from ledger where athlete_id = c.athlete_id and key like 'challenge:' || c.id || ':%';
  delta := want - have;
  if delta = 0 then return; end if;
  what := case when c.kind = 'gift' then 'Секретный приказ: ' || coalesce(c.task, '')
               else 'Дуэль с генералом: ' || coalesce((s -> 'exercise' ->> 'name'), '') || ', ' || coalesce(c.reps::text, '—') || ' против ' || c.general end;
  insert into ledger (athlete_id, date, kind, amount, rating, note, key)
  values (c.athlete_id, c.date, 'challenge', greatest(delta, -balance_of(c.athlete_id)), delta,
          case when want > 0 then case when have <> 0 then 'Пересмотр: ' else '' end || what
               when want < 0 then what || ' — не выполнен'
               else what || ' — приз снят' end,
          'challenge:' || c.id || ':' || (select count(*) from ledger where athlete_id = c.athlete_id and key like 'challenge:' || c.id || ':%'));
end $$;

-- ensure_day: штрафное за дуэль попадает в план, когда план дня собирается.
create or replace function public.ensure_day(p_athlete uuid, p_date date) returns days
language plpgsql security definer set search_path = public as $$
declare
  d  public.days;
  c  challenges;
  fresh boolean := false;
begin
  select * into d from days where athlete_id = p_athlete and date = p_date;
  if not found then
    if p_date > app_today() then
      return null;
    end if;
    insert into days (athlete_id, date, status)
    values (p_athlete, p_date,
            (select status from week_template where dow = extract(isodow from p_date)))
    returning * into d;
  end if;
  if d.status = 'training' and d.plan is null and p_date <= app_today() then
    update days set plan = current_plan(p_athlete, p_date), updated_at = now()
    where athlete_id = p_athlete and date = p_date
    returning * into d;
    fresh := true;
  end if;
  if fresh then
    for c in select * from challenges where athlete_id = p_athlete and kind = 'duel' and punish_id is not null
               and date < p_date and date >= p_date - 14 loop
      perform duel_punish(c);
    end loop;
    select * into d from days where athlete_id = p_athlete and date = p_date;
  end if;
  return d;
end $$;

-- Вызовы дня: другу — только открытые (после open_at), с секретами под замком.
create or replace function public.challenges_day(p_date date, p_athlete uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  who uuid := coalesce(p_athlete, auth.uid());
  adm boolean := is_admin();
begin
  if auth.uid() is null then raise exception 'Нужно войти'; end if;
  if who <> auth.uid() and not adm then raise exception 'Нет доступа'; end if;
  return (select coalesce(jsonb_agg(s order by s ->> 'kind' desc), '[]'::jsonb) from (
    select challenge_state(c, adm) s from challenges c where c.athlete_id = who and c.date = p_date) x
    where adm or (s ->> 'opened')::boolean);
end $$;

create or replace function public.answer_challenge(p_id bigint, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c challenges;
begin
  if auth.uid() is null then raise exception 'Нужно войти'; end if;
  perform lock_athlete(auth.uid());
  select * into c from challenges where id = p_id and athlete_id = auth.uid() for update;
  if not found or c.date <> app_today() or app_now()::time < c.open_at then raise exception 'Этот вызов уже недоступен'; end if;
  if c.answer is not null then raise exception 'Ответ уже дан'; end if;
  update challenges set answer = case when p_yes then 'yes' else 'no' end, answered_at = now() where id = p_id returning * into c;
  return challenge_state(c, false);
end $$;

create or replace function public.challenge_pending() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Только для генерала'; end if;
  -- Генералу смотреть только видео, за которые приз уже начислен (проигрыш и ничью оспаривать незачем).
  return (select coalesce(jsonb_agg(s order by s ->> 'video_at'), '[]'::jsonb) from (
    select challenge_state(c, true) s from challenges c where c.review = 'pending') x where s ->> 'state' = 'check');
end $$;

create or replace function public.challenge_review(p_id bigint, p_ok boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c challenges;
begin
  if not is_admin() then raise exception 'Только для генерала'; end if;
  select * into c from challenges where id = p_id;
  if not found or c.video_url is null then raise exception 'Видео нет'; end if;
  perform lock_athlete(c.athlete_id);
  update challenges set review = case when p_ok then 'accepted' else 'rejected' end, reviewed_at = now()
  where id = p_id returning * into c;
  perform challenge_apply(c.id);
  return challenge_state(c, true);
end $$;

create or replace function public.challenge_list(p_athlete uuid, p_from date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Только для генерала'; end if;
  return (select coalesce(jsonb_agg(challenge_state(c, true) order by c.date, c.kind desc), '[]'::jsonb)
          from challenges c where c.athlete_id = p_athlete and c.date >= p_from);
end $$;

-- Генерал ставит, меняет или убирает вызов (пока друг не ответил). p: {kind, date, remove?, open_at, prize, fine,
-- icon, task, text | exercise_id, general, secret, punish_id, punish_reps}.
create or replace function public.save_challenge(p_athlete uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  old challenges;
  c   challenges;
  k   text := p ->> 'kind';
  dt  date := (p ->> 'date')::date;
begin
  if not is_admin() then raise exception 'Только для генерала'; end if;
  if k not in ('gift', 'duel') then raise exception 'Неизвестный вызов'; end if;
  if dt is null or dt < app_today() then raise exception 'Вызов можно поставить только на сегодня или позже'; end if;
  select * into old from challenges where athlete_id = p_athlete and kind = k and date = dt;
  if found and old.answer is not null then raise exception 'Друг уже ответил — вызов не поменять'; end if;
  if coalesce((p ->> 'remove')::boolean, false) then
    if found then update challenges set date = date - 10000 where id = old.id; end if;  -- без delete: прячем далеко в прошлое
    return null;
  end if;
  if k = 'gift' and coalesce(trim(p ->> 'text'), '') = '' then raise exception 'Впиши задание'; end if;
  if k = 'duel' and (coalesce((p ->> 'general')::int, 0) <= 0 or (p ->> 'exercise_id') is null) then
    raise exception 'Выбери упражнение и впиши свой результат';
  end if;
  insert into challenges (athlete_id, date, kind, open_at, prize, fine, icon, task, text,
                          exercise_id, general, secret, punish_id, punish_reps)
  values (p_athlete, dt, k, coalesce(nullif(p ->> 'open_at', '')::time, '00:00'),
          coalesce((p ->> 'prize')::int, 0), coalesce((p ->> 'fine')::int, 0),
          nullif(trim(p ->> 'icon'), ''), nullif(trim(p ->> 'task'), ''), nullif(trim(p ->> 'text'), ''),
          (p ->> 'exercise_id')::bigint, (p ->> 'general')::int, coalesce((p ->> 'secret')::boolean, true),
          nullif(p ->> 'punish_id', '')::bigint, (p ->> 'punish_reps')::int)
  on conflict (athlete_id, kind, date) do update set open_at = excluded.open_at, prize = excluded.prize, fine = excluded.fine,
    icon = excluded.icon, task = excluded.task, text = excluded.text, exercise_id = excluded.exercise_id,
    general = excluded.general, secret = excluded.secret, punish_id = excluded.punish_id, punish_reps = excluded.punish_reps
  returning * into c;
  return challenge_state(c, true);
end $$;

-- Видео от бота: «Приказ» — подарок этого дня или вчера, «Дуэль 35» — дуэль с числом в подписи. Возвращает {ok, reply}.
create or replace function public.challenge_take(p_athlete uuid, p_date date, p_url text, p_caption text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cap  text := lower(coalesce(p_caption, ''));
  k    text := case when cap ~ 'дуэл' then 'duel' else 'gift' end;
  c    challenges;
  n    int;
  s    jsonb;
  was  text;
  gen  text;
begin
  perform lock_athlete(p_athlete);
  select * into c from challenges where athlete_id = p_athlete and kind = k and date in (p_date, p_date - 1)
    and answer = 'yes' and review is distinct from 'accepted' order by date desc limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'reply', case when k = 'duel'
      then 'Сейчас у тебя нет принятой дуэли с генералом — видео не засчитано.'
      else 'Сейчас у тебя нет принятого приказа генерала — видео не засчитано.' end);
  end if;
  was := c.review;
  if k = 'duel' then
    n := substring(cap from '(\d{1,4})')::int;
    if n is null then
      return jsonb_build_object('ok', false, 'reply', 'Напиши в подписи, сколько сделал. Например: Дуэль 35 (зажми видео → Изменить).');
    end if;
    update challenges set reps = n where id = c.id;
  end if;
  update challenges set video_url = p_url, video_at = now(), review = 'pending', reviewed_at = null where id = c.id
  returning * into c;
  perform challenge_apply(c.id);
  s := challenge_state(c, true);
  if k = 'gift' then
    return jsonb_build_object('ok', true, 'reply', case
      when was = 'pending' then 'Видео обновил 👍 Приз за приказ уже у тебя.'
      when (s ->> 'test')::boolean then '🫡 Приказ выполнен! Генерал посмотрит. В тестовый период очков нет.'
      else '🫡 Приказ выполнен! +' || c.prize || '. Генерал ещё посмотрит видео.' end);
  end if;
  gen := c.reps || ' : ' || c.general;
  return jsonb_build_object('ok', true, 'reply', case s ->> 'state'
    when 'check' then '⚔️ Дуэль: ты ' || c.reps || ', генерал ' || c.general || '. Победа! '
                      || case when (s ->> 'test')::boolean then '' else '+' || c.prize || ' 🏆' end
    when 'draw' then '⚔️ Дуэль: ' || gen || '. Ничья 🤝 Ничего не меняется.'
    else '⚔️ Дуэль: ты ' || c.reps || ', генерал ' || c.general || '. Генерал сильнее 💀'
         || coalesce(' На тренировке ' || bot_day_title((s ->> 'punish_date')::date) || ' — штрафное: '
                     || (s -> 'punish' ->> 'name') || ' × ' || c.punish_reps || '.', '') end);
end $$;

-- settle, bot_video, bot_outbox: дописываем вызовы в живые функции (правка текста функции, без копии целиком).
do $do$
declare d text;
begin
  -- settle: итог вызовов прошедших дней (штраф подарка без видео, проигрыш дуэли без видео → штрафное).
  d := pg_get_functiondef('public.settle(uuid)'::regprocedure);
  if position('challenge_apply' in d) = 0 then
    d := replace(d, E'  price := (rules_for(today)).phone_price;',
      E'  -- Вызовы генерала (0032): прошедшие дни — штраф подарка, проигрыш дуэли без видео.\n'
      || E'  perform challenge_apply(c.id) from challenges c where c.athlete_id = p_athlete and c.date < today and c.date >= today - 60;\n\n'
      || E'  price := (rules_for(today)).phone_price;');
    if position('challenge_apply' in d) = 0 then raise exception 'settle: не нашёл место вставки'; end if;
    execute d;
  end if;

  -- bot_video: «Приказ» / «Дуэль 35» — видео на вызов генерала.
  d := pg_get_functiondef('public.bot_video(jsonb)'::regprocedure);
  if position('challenge_take' in d) = 0 then
    d := replace(d, E'  -- «#пари …» или «Спор с генералом»',
      E'  -- «Приказ» или «Дуэль 35» — видео на вызов генерала (0032): приз сразу, генерал может оспорить.\n'
      || E'  if cap ~* \'приказ\' or cap ~* \'дуэл\' then\n'
      || E'    pr := challenge_take(a.id, dt, url, cap);\n'
      || E'    stat := case when (pr ->> \'ok\')::boolean then \'matched\' else \'bad\' end;\n'
      || E'    res := jsonb_build_object(\'react\', case when stat = \'matched\' then \'🫡\' else \'\' end, \'reply\', pr ->> \'reply\');\n'
      || E'    insert into tg_videos (chat_id, message_id, athlete_id, date, no, caption, url, status, set_id)\n'
      || E'    values (cfg.chat_id, (p ->> \'message_id\')::bigint, a.id, dt, null, cap, url, stat, null)\n'
      || E'    on conflict (chat_id, message_id) do update set date = excluded.date, no = null, caption = excluded.caption,\n'
      || E'      status = excluded.status, set_id = null, react = null, reacted = true, updated_at = now();\n'
      || E'    return res;\n'
      || E'  end if;\n\n'
      || E'  -- «#пари …» или «Спор с генералом»');
    if position('challenge_take' in d) = 0 then raise exception 'bot_video: не нашёл место вставки'; end if;
    execute d;
  end if;

  -- bot_outbox: подарок открылся / дуэль началась — пишем другу; друг ответил — пишем генералу.
  d := pg_get_functiondef('public.bot_outbox()'::regprocedure);
  if position('challenges' in d) = 0 then
    d := replace(d, E'      select \'idea:\' || i.id',
      E'      select \'chopen:\' || c.id, coalesce(\'@\' || nullif(a.tg_username, \'\'), who) || case c.kind\n'
      || E'               when \'gift\' then \', крутой генерал оставил тебе подарок 🎁 Открой «Сегодня» в приложении — внутри секретный приказ.\'\n'
      || E'               else \', крутой генерал вызывает тебя на дуэль ⚔️ Подробности — на «Сегодня» в приложении.\' end\n'
      || E'        from challenges c where c.athlete_id = a.id and c.date = today and c.answer is null and now_l::time >= c.open_at\n'
      || E'      union all\n'
      || E'      select \'chanswer:\' || c.id, who || case when c.answer = \'yes\' then \' принял \' else \' отказался от \' end\n'
      || E'             || case when c.kind = \'gift\' then case when c.answer = \'yes\' then \'секретный приказ\' else \'секретного приказа\' end\n'
      || E'                     else case when c.answer = \'yes\' then \'дуэль\' else \'дуэли\' end end\n'
      || E'             || case when c.kind = \'gift\' then coalesce(\' «\' || c.task || \'»\', \'\') else \'\' end || \'.\'\n'
      || E'        from challenges c where c.athlete_id = a.id and c.answer is not null and c.answered_at > now() - interval \'2 days\'\n'
      || E'      union all\n'
      || E'      select \'idea:\' || i.id');
    if position('challenges' in d) = 0 then raise exception 'bot_outbox: не нашёл место вставки'; end if;
    execute d;
  end if;
end $do$;

revoke all on function public.challenge_state(challenges, boolean), public.duel_punish(challenges), public.challenge_apply(bigint),
  public.challenge_take(uuid, date, text, text), public.next_training(uuid, date) from public, anon, authenticated;
grant execute on function public.challenges_day(date, uuid), public.answer_challenge(bigint, boolean),
  public.challenge_pending(), public.challenge_review(bigint, boolean), public.challenge_list(uuid, date),
  public.save_challenge(uuid, jsonb) to authenticated;
