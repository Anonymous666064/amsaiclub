-- =====================================================================
--  Albany Middle School AI Club  (Dougherty County)
--  Supabase schema: accounts, assignments, submissions, chats, DMs,
--  notifications, moderation, live preview + teacher assist.
--  Safe to re-run: uses IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
--  Paste into Supabase > SQL Editor > Run.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- PROFILES ----------------------------------------------------
create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  full_name     text not null default '',
  email         text not null default '',
  grade         smallint check (grade in (6,7,8)),
  role          text not null default 'student' check (role in ('student','teacher')),
  status        text not null default 'active'  check (status in ('active','banned')),
  locked        boolean not null default false,
  timeout_until timestamptz,
  kicked_at     timestamptz,
  last_seen     timestamptz,
  created_at    timestamptz not null default now()
);

-- Private settings (no RLS policies = nobody can read them from the browser)
create table if not exists public.app_secrets (key text primary key, value text not null);
alter table public.app_secrets enable row level security;
-- TEACHER PORTAL PASSWORD (32 characters). It lives only in the database,
-- never in the website files, so students can't find it with View Source.
-- To change it: edit the value below and run this file again.
insert into public.app_secrets(key, value) values ('teacher_code', 'wiyDMQ42jdfyMTmBzMZP6Dhoyu9GV9VN')
on conflict (key) do update set value = excluded.value;

-- ---------- HELPERS -----------------------------------------------------
create or replace function public.is_teacher() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'teacher');
$$;

create or replace function public.is_teacher_id(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = uid and role = 'teacher');
$$;

create or replace function public.my_grade() returns smallint
language sql stable security definer set search_path = public as $$
  select grade from profiles where id = auth.uid();
$$;

-- Can the current user post (chat/DM)? Not banned, not locked, not timed out.
create or replace function public.can_post() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and status = 'active' and not locked
      and (timeout_until is null or timeout_until < now())
  );
$$;

-- New sign-up -> profile (role is ALWAYS student; teachers use claim_teacher)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare g text := new.raw_user_meta_data->>'grade';
begin
  insert into profiles (id, email, full_name, grade)
  values (new.id, coalesce(new.email, ''),
          coalesce(new.raw_user_meta_data->>'full_name', ''),
          case when g in ('6','7','8') then g::smallint else null end)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- NO EMAIL CONFIRMATION ---------------------------------------
-- Confirms every account automatically (old ones now, new ones on sign-up),
-- so students never see "Email not confirmed".
update auth.users set email_confirmed_at = now() where email_confirmed_at is null;
create or replace function public.auto_confirm_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and new.email_confirmed_at is null then
    new.email_confirmed_at := now();
  end if;
  return new;
end $$;
drop trigger if exists auto_confirm_user on auth.users;
create trigger auto_confirm_user before insert on auth.users
  for each row execute function public.auto_confirm_user();

-- Teacher upgrade with the private access code
create or replace function public.claim_teacher(code text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from app_secrets where key = 'teacher_code' and value = code) then
    update profiles set role = 'teacher', grade = null,
      full_name = case when full_name = '' then 'Teacher' else full_name end
    where id = auth.uid();
    return true;
  end if;
  return false;
end $$;

-- Checks the teacher password before signing in (no account needed)
create or replace function public.check_teacher_password(code text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_secrets where key = 'teacher_code' and value = code);
$$;

-- Teachers' names for students' DM list
create or replace function public.list_teachers()
returns table (id uuid, full_name text)
language sql stable security definer set search_path = public as $$
  select id, full_name from profiles where role = 'teacher' order by full_name;
$$;

-- ---------- MODERATION --------------------------------------------------
create table if not exists public.moderation_log (
  id          uuid primary key default gen_random_uuid(),
  teacher_id  uuid references public.profiles(id) on delete set null,
  student_id  uuid references public.profiles(id) on delete cascade,
  action      text not null,
  minutes     int,
  created_at  timestamptz not null default now()
);

create or replace function public.moderate_student(target uuid, action text, minutes int default 10)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_teacher() then raise exception 'Teachers only'; end if;
  if is_teacher_id(target) then raise exception 'Cannot moderate a teacher'; end if;
  case action
    when 'kick'      then update profiles set kicked_at = now() where id = target;
    when 'timeout'   then update profiles set timeout_until = now() + make_interval(mins => greatest(minutes,1)) where id = target;
    when 'untimeout' then update profiles set timeout_until = null where id = target;
    when 'ban'       then update profiles set status = 'banned', kicked_at = now() where id = target;
    when 'unban'     then update profiles set status = 'active' where id = target;
    when 'lock'      then update profiles set locked = true where id = target;
    when 'unlock'    then update profiles set locked = false where id = target;
    else raise exception 'Unknown action %', action;
  end case;
  insert into moderation_log (teacher_id, student_id, action, minutes)
  values (auth.uid(), target, action, case when action = 'timeout' then minutes end);
end $$;

-- ---------- ASSIGNMENTS -------------------------------------------------
create table if not exists public.assignments (
  id           uuid primary key default gen_random_uuid(),
  title        text not null,
  description  text not null default '',
  kind         text not null default 'code' check (kind in ('code','doc','slides')),
  starter_html text not null default '',
  starter_css  text not null default '',
  starter_js   text not null default '',
  doc_url      text,
  grades       smallint[] not null default '{6,7,8}',
  points       int not null default 100,
  due_at       timestamptz,
  is_default   boolean not null default false,
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);

-- ---------- SUBMISSIONS -------------------------------------------------
create table if not exists public.submissions (
  id            uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  student_id    uuid not null references public.profiles(id) on delete cascade,
  html          text not null default '',
  css           text not null default '',
  js            text not null default '',
  link_url      text,
  status        text not null default 'in_progress'
                check (status in ('in_progress','turned_in','returned','graded')),
  score         numeric,
  feedback      text,
  turned_in_at  timestamptz,
  updated_at    timestamptz not null default now(),
  unique (assignment_id, student_id)
);

-- Students can't grade themselves or edit graded work
create or replace function public.guard_submission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not is_teacher() then
    if new.student_id <> auth.uid() then raise exception 'Not your submission'; end if;
    if tg_op = 'UPDATE' and old.status = 'graded' then raise exception 'This assignment is already graded'; end if;
    if new.status not in ('in_progress','turned_in') then raise exception 'Invalid status'; end if;
    if tg_op = 'UPDATE' then new.score := old.score; new.feedback := old.feedback;
    else new.score := null; new.feedback := null; end if;
  end if;
  if new.status = 'turned_in' and (tg_op = 'INSERT' or old.status is distinct from 'turned_in') then
    new.turned_in_at := now();
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_guard_submission on public.submissions;
create trigger trg_guard_submission before insert or update on public.submissions
  for each row execute function public.guard_submission();

-- ---------- NOTIFICATIONS -----------------------------------------------
create table if not exists public.notifications (
  id           uuid primary key default gen_random_uuid(),
  audience     text not null default 'user' check (audience in ('user','teachers')),
  recipient_id uuid references public.profiles(id) on delete cascade,
  kind         text not null,
  body         text not null,
  ref_id       uuid,
  read         boolean not null default false,
  created_at   timestamptz not null default now()
);

create or replace function public.notify_submission() returns trigger
language plpgsql security definer set search_path = public as $$
declare sname text; atitle text;
begin
  select full_name into sname from profiles where id = new.student_id;
  select title into atitle from assignments where id = new.assignment_id;
  if new.status = 'turned_in' and (tg_op = 'INSERT' or old.status is distinct from 'turned_in') then
    insert into notifications (audience, kind, body, ref_id)
    values ('teachers', 'turned_in', coalesce(sname,'A student') || ' turned in "' || atitle || '"', new.id);
  elsif tg_op = 'UPDATE' and new.status in ('graded','returned') and old.status is distinct from new.status then
    insert into notifications (audience, recipient_id, kind, body, ref_id)
    values ('user', new.student_id, new.status,
      case when new.status = 'graded'
        then '"' || atitle || '" was graded: ' || coalesce(new.score::text,'-')
        else '"' || atitle || '" was returned. Please redo it for a better score.' end,
      new.id);
  end if;
  return new;
end $$;
drop trigger if exists trg_notify_submission on public.submissions;
create trigger trg_notify_submission after insert or update on public.submissions
  for each row execute function public.notify_submission();

-- New assignment -> notify students in those grades (one row per student)
create or replace function public.notify_assignment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.is_default then
    insert into notifications (audience, recipient_id, kind, body, ref_id)
    select 'user', p.id, 'assignment', 'New assignment: "' || new.title || '"', new.id
    from profiles p where p.role = 'student' and p.grade = any(new.grades);
  end if;
  return new;
end $$;
drop trigger if exists trg_notify_assignment on public.assignments;
create trigger trg_notify_assignment after insert on public.assignments
  for each row execute function public.notify_assignment();

-- ---------- CHATS -------------------------------------------------------
create table if not exists public.direct_messages (
  id           uuid primary key default gen_random_uuid(),
  sender_id    uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  body         text not null check (length(body) between 1 and 2000),
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);

create table if not exists public.chat_messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  author_name text not null default '',
  author_role text not null default 'student',
  topic       text not null default 'general' check (topic in ('general','html','css','javascript','ai','help')),
  body        text not null check (length(body) between 1 and 1000),
  deleted     boolean not null default false,
  created_at  timestamptz not null default now()
);

create or replace function public.stamp_chat_author() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select full_name, role into new.author_name, new.author_role from profiles where id = new.user_id;
  return new;
end $$;
drop trigger if exists trg_stamp_chat on public.chat_messages;
create trigger trg_stamp_chat before insert on public.chat_messages
  for each row execute function public.stamp_chat_author();

create table if not exists public.teacher_chat (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  author_name text not null default '',
  body        text not null check (length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
drop trigger if exists trg_stamp_tchat on public.teacher_chat;
create or replace function public.stamp_tchat_author() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select full_name into new.author_name from profiles where id = new.user_id;
  return new;
end $$;
create trigger trg_stamp_tchat before insert on public.teacher_chat
  for each row execute function public.stamp_tchat_author();

-- ---------- LIVE PREVIEW + TEACHER ASSIST -------------------------------
create table if not exists public.live_sessions (
  student_id uuid primary key references public.profiles(id) on delete cascade,
  view       text not null default 'home',
  title      text not null default '',
  html       text not null default '',
  css        text not null default '',
  js         text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.assist_sessions (
  student_id   uuid primary key references public.profiles(id) on delete cascade,
  active       boolean not null default false,
  teacher_name text not null default '',
  html         text not null default '',
  css          text not null default '',
  js           text not null default '',
  updated_at   timestamptz not null default now()
);

-- ---------- ROW LEVEL SECURITY ------------------------------------------
alter table public.profiles        enable row level security;
alter table public.assignments     enable row level security;
alter table public.submissions     enable row level security;
alter table public.notifications   enable row level security;
alter table public.direct_messages enable row level security;
alter table public.chat_messages   enable row level security;
alter table public.teacher_chat    enable row level security;
alter table public.moderation_log  enable row level security;
alter table public.live_sessions   enable row level security;
alter table public.assist_sessions enable row level security;

-- profiles: see yourself; teachers see everyone. Students may only change name / last_seen.
drop policy if exists "profiles read"   on public.profiles;
drop policy if exists "profiles update" on public.profiles;
create policy "profiles read"   on public.profiles for select to authenticated using (id = auth.uid() or public.is_teacher());
create policy "profiles update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
revoke update on public.profiles from authenticated, anon;
grant  update (full_name, last_seen) on public.profiles to authenticated;

-- assignments
drop policy if exists "assignments read"  on public.assignments;
drop policy if exists "assignments write" on public.assignments;
create policy "assignments read"  on public.assignments for select to authenticated
  using (public.is_teacher() or public.my_grade() = any(grades));
create policy "assignments write" on public.assignments for all to authenticated
  using (public.is_teacher()) with check (public.is_teacher());

-- submissions
drop policy if exists "subs read"   on public.submissions;
drop policy if exists "subs insert" on public.submissions;
drop policy if exists "subs update" on public.submissions;
drop policy if exists "subs delete" on public.submissions;
create policy "subs read"   on public.submissions for select to authenticated using (student_id = auth.uid() or public.is_teacher());
create policy "subs insert" on public.submissions for insert to authenticated with check (student_id = auth.uid() or public.is_teacher());
create policy "subs update" on public.submissions for update to authenticated using (student_id = auth.uid() or public.is_teacher());
create policy "subs delete" on public.submissions for delete to authenticated using (public.is_teacher());

-- notifications
drop policy if exists "notif read"   on public.notifications;
drop policy if exists "notif update" on public.notifications;
create policy "notif read"   on public.notifications for select to authenticated
  using (recipient_id = auth.uid() or (audience = 'teachers' and public.is_teacher()));
create policy "notif update" on public.notifications for update to authenticated
  using (recipient_id = auth.uid() or (audience = 'teachers' and public.is_teacher()));

-- direct messages: students may only message teachers
drop policy if exists "dm read"   on public.direct_messages;
drop policy if exists "dm insert" on public.direct_messages;
drop policy if exists "dm update" on public.direct_messages;
create policy "dm read"   on public.direct_messages for select to authenticated
  using (sender_id = auth.uid() or recipient_id = auth.uid() or public.is_teacher());
create policy "dm insert" on public.direct_messages for insert to authenticated
  with check (sender_id = auth.uid() and public.can_post()
              and (public.is_teacher() or public.is_teacher_id(recipient_id)));
create policy "dm update" on public.direct_messages for update to authenticated
  using (recipient_id = auth.uid());

-- public monitored chat
drop policy if exists "chat read"     on public.chat_messages;
drop policy if exists "chat insert"   on public.chat_messages;
drop policy if exists "chat moderate" on public.chat_messages;
create policy "chat read"     on public.chat_messages for select to authenticated using (not deleted or public.is_teacher());
create policy "chat insert"   on public.chat_messages for insert to authenticated with check (user_id = auth.uid() and public.can_post());
create policy "chat moderate" on public.chat_messages for update to authenticated using (public.is_teacher());

-- teacher-only chat + logs
drop policy if exists "tchat all" on public.teacher_chat;
create policy "tchat all" on public.teacher_chat for all to authenticated
  using (public.is_teacher()) with check (public.is_teacher() and user_id = auth.uid());
drop policy if exists "modlog read" on public.moderation_log;
create policy "modlog read" on public.moderation_log for select to authenticated using (public.is_teacher());

-- live preview: student writes own row, teachers read all
drop policy if exists "live read"   on public.live_sessions;
drop policy if exists "live insert" on public.live_sessions;
drop policy if exists "live update" on public.live_sessions;
create policy "live read"   on public.live_sessions for select to authenticated using (student_id = auth.uid() or public.is_teacher());
create policy "live insert" on public.live_sessions for insert to authenticated with check (student_id = auth.uid());
create policy "live update" on public.live_sessions for update to authenticated using (student_id = auth.uid());

-- teacher assist: teachers write, the student reads their own row
drop policy if exists "assist read"  on public.assist_sessions;
drop policy if exists "assist write" on public.assist_sessions;
create policy "assist read"  on public.assist_sessions for select to authenticated using (student_id = auth.uid() or public.is_teacher());
create policy "assist write" on public.assist_sessions for all to authenticated using (public.is_teacher()) with check (public.is_teacher());

-- ---------- STUDENT PASSWORDS (shown on the teacher dashboard) ----------
-- Students save their own; only teachers can read them.
create table if not exists public.student_passwords (
  student_id uuid primary key references public.profiles(id) on delete cascade,
  password   text not null,
  updated_at timestamptz not null default now()
);
alter table public.student_passwords enable row level security;
drop policy if exists "pw teacher read" on public.student_passwords;
drop policy if exists "pw own insert"   on public.student_passwords;
drop policy if exists "pw own update"   on public.student_passwords;
create policy "pw teacher read" on public.student_passwords for select to authenticated using (public.is_teacher());
create policy "pw own insert"   on public.student_passwords for insert to authenticated with check (student_id = auth.uid());
create policy "pw own update"   on public.student_passwords for update to authenticated using (student_id = auth.uid()) with check (student_id = auth.uid());

grant execute on function public.check_teacher_password(text) to anon, authenticated;
grant execute on function public.claim_teacher(text), public.list_teachers(),
  public.moderate_student(uuid, text, int) to authenticated;

-- ---------- REALTIME ----------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['profiles','assignments','submissions','notifications','direct_messages',
                           'chat_messages','teacher_chat','live_sessions','assist_sessions'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- 4 DEFAULT STARTER ASSIGNMENTS -------------------------------
insert into public.assignments (title, description, kind, starter_html, starter_css, starter_js, grades, is_default)
select * from (values
 ('1. Hello, World! (HTML basics)',
  'Learn the building blocks of a web page. Change the heading to your name, add a paragraph about your favorite hobby, and add a list of 3 things you want to build with code.',
  'code',
  E'<!-- A heading is a big title -->\n<h1>Hello, World!</h1>\n\n<!-- A paragraph is normal text -->\n<p>My name is ...</p>\n\n<!-- TODO: add a <ul> list with 3 <li> items -->\n',
  E'body {\n  font-family: Arial, sans-serif;\n  padding: 20px;\n}\n',
  E'// No JavaScript needed yet!\n', '{6,7,8}'::smallint[], true),
 ('2. Style It Up (CSS basics)',
  'Use CSS to change colors, sizes and spacing. Give the card a background color, round its corners, and make the title a different color.',
  'code',
  E'<div class="card">\n  <h2 class="title">My Style Card</h2>\n  <p>CSS makes pages look great.</p>\n</div>\n',
  E'/* Change these values and watch the preview */\n.card {\n  background: #f1f5f9;\n  padding: 16px;\n  border-radius: 4px;\n}\n\n.title {\n  color: #1e293b;\n}\n',
  E'// No JavaScript needed yet!\n', '{6,7,8}'::smallint[], true),
 ('3. Click Counter (JavaScript basics)',
  'Make a button that counts clicks. Then add a Reset button that sets the count back to 0.',
  'code',
  E'<h2>Clicks: <span id="count">0</span></h2>\n<button id="addBtn">Click me</button>\n<!-- TODO: add a reset button with id="resetBtn" -->\n',
  E'button {\n  padding: 8px 16px;\n  font-size: 16px;\n}\n',
  E'// 1. Find the elements by their id\nconst countEl = document.getElementById("count");\nconst addBtn = document.getElementById("addBtn");\n\nlet count = 0;\n\n// 2. Run code when the button is clicked\naddBtn.addEventListener("click", () => {\n  count = count + 1;\n  countEl.textContent = count;\n});\n\n// TODO: make resetBtn set count back to 0\n',
  '{6,7,8}'::smallint[], true),
 ('4. Talk to a Robot (AI basics)',
  'Build a tiny "chatbot" that answers questions using if/else rules. This is how early AI worked! Add at least 3 more answers.',
  'code',
  E'<h2>Robo Buddy</h2>\n<input id="question" placeholder="Ask me something...">\n<button id="askBtn">Ask</button>\n<p id="answer"></p>\n',
  E'#answer {\n  font-weight: bold;\n  color: #2563eb;\n}\n',
  E'const input = document.getElementById("question");\nconst answer = document.getElementById("answer");\n\ndocument.getElementById("askBtn").addEventListener("click", () => {\n  const q = input.value.toLowerCase();\n\n  if (q.includes("hello")) {\n    answer.textContent = "Hi there! I am Robo Buddy.";\n  } else if (q.includes("name")) {\n    answer.textContent = "My name is Robo Buddy.";\n  } else {\n    // TODO: add more else if rules above this line\n    answer.textContent = "I am still learning that one!";\n  }\n});\n',
  '{6,7,8}'::smallint[], true)
) as v(title, description, kind, starter_html, starter_css, starter_js, grades, is_default)
where not exists (select 1 from public.assignments a where a.is_default and a.title = v.title);
