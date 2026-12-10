-- ============================================================================
-- SISTEMA DE APOIO AO 1º HACKATHON DO CURSO — IFPR CAMPUS PINHAIS
-- Banco: PostgreSQL (Supabase)
-- Execute este arquivo uma única vez no SQL Editor do projeto Supabase.
-- ============================================================================

-- 1. Tabelas principais

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default 'Participante',
  role text not null default 'participant'
    check (role in ('participant', 'judge', 'organizer')),
  created_at timestamptz not null default now()
);

create table if not exists public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  project_title text not null default '',
  project_description text not null default '',
  captain_id uuid not null unique references auth.users(id) on delete restrict,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);
create unique index if not exists teams_name_lower_unique on public.teams (lower(name));
create index if not exists teams_status_idx on public.teams (status);

create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  full_name text not null,
  created_at timestamptz not null default now()
);
create index if not exists team_members_team_id_idx on public.team_members (team_id);

create table if not exists public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  is_published boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.schedule_items (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  location text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  constraint schedule_valid_period check (ends_at is null or ends_at >= starts_at)
);

create table if not exists public.event_settings (
  id integer primary key check (id = 1),
  event_name text not null default '1º Hackathon do Curso',
  event_subtitle text not null default 'Uma experiência de inovação, colaboração e desenvolvimento de soluções.',
  registrations_open boolean not null default true,
  results_published boolean not null default false
);

-- Rubrica inicial sugerida pela equipe de desenvolvimento (não definida no briefing).
-- Cada jurado atribui de 0 a 10 em cada critério; máximo de 40 pontos por avaliação.
create table if not exists public.scores (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  judge_id uuid not null references auth.users(id) on delete restrict,
  innovation numeric(4,1) not null check (innovation between 0 and 10),
  impact numeric(4,1) not null check (impact between 0 and 10),
  technical numeric(4,1) not null check (technical between 0 and 10),
  presentation numeric(4,1) not null check (presentation between 0 and 10),
  comment text not null default '',
  submitted_at timestamptz not null default now(),
  unique (team_id, judge_id)
);
create index if not exists scores_team_id_idx on public.scores (team_id);

insert into public.event_settings (id) values (1)
on conflict (id) do nothing;

-- 2. Criação automática de perfil ao registrar uma conta.
-- O papel é sempre participant; ninguém pode se tornar jurado/organizador pelo formulário.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'Participante'),
    'participant'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- 3. Funções auxiliares para políticas de segurança (evitam recursão de RLS).
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid();
$$;

create or replace function public.is_organizer()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'organizer', false);
$$;

create or replace function public.is_judge()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.current_user_role() = 'judge', false);
$$;

-- 4. RPC transacional para registrar equipe e seus 3 a 5 integrantes.
-- Evita criar uma equipe sem os membros caso alguma validação falhe.
create or replace function public.create_team(
  p_name text,
  p_project_title text,
  p_project_description text,
  p_members text[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_team_id uuid;
  v_member text;
  v_count integer;
begin
  if v_user_id is null then
    raise exception 'Você precisa entrar na sua conta para inscrever uma equipe.';
  end if;

  if public.current_user_role() is distinct from 'participant' then
    raise exception 'Somente contas de participante podem inscrever equipes.';
  end if;

  if p_name is null or char_length(trim(p_name)) < 3 or char_length(trim(p_name)) > 80 then
    raise exception 'O nome da equipe deve ter entre 3 e 80 caracteres.';
  end if;

  if not exists (select 1 from public.event_settings where id = 1 and registrations_open = true) then
    raise exception 'As inscrições estão encerradas pela organização.';
  end if;

  if p_members is null then
    raise exception 'Informe entre 3 e 5 integrantes.';
  end if;

  select count(*) into v_count
  from unnest(p_members) as x(member_name)
  where member_name is not null and char_length(trim(member_name)) > 0;

  if v_count < 3 or v_count > 5 or v_count <> cardinality(p_members) then
    raise exception 'A equipe deve ter de 3 a 5 nomes preenchidos.';
  end if;

  if exists (select 1 from unnest(p_members) as x(member_name) where char_length(trim(member_name)) > 100) then
    raise exception 'Cada nome de integrante deve ter no máximo 100 caracteres.';
  end if;

  if exists (
    select 1
    from unnest(p_members) as x(member_name)
    group by lower(trim(member_name))
    having count(*) > 1
  ) then
    raise exception 'Remova nomes repetidos da lista de integrantes.';
  end if;

  if exists (select 1 from public.teams where captain_id = v_user_id) then
    raise exception 'Sua conta já possui uma equipe inscrita.';
  end if;

  insert into public.teams (name, project_title, project_description, captain_id)
  values (
    trim(p_name),
    left(coalesce(trim(p_project_title), ''), 100),
    left(coalesce(trim(p_project_description), ''), 1000),
    v_user_id
  )
  returning id into v_team_id;

  foreach v_member in array p_members loop
    insert into public.team_members (team_id, full_name)
    values (v_team_id, left(trim(v_member), 100));
  end loop;

  return v_team_id;
end;
$$;

revoke all on function public.create_team(text, text, text, text[]) from public;
grant execute on function public.create_team(text, text, text, text[]) to authenticated;
grant execute on function public.current_user_role() to anon, authenticated;
grant execute on function public.is_organizer() to anon, authenticated;
grant execute on function public.is_judge() to anon, authenticated;

-- 5. Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.teams enable row level security;
alter table public.team_members enable row level security;
alter table public.announcements enable row level security;
alter table public.schedule_items enable row level security;
alter table public.event_settings enable row level security;
alter table public.scores enable row level security;

-- Profiles: o usuário vê o próprio perfil; organização pode consultar os perfis.
drop policy if exists profiles_read_self_or_organizer on public.profiles;
create policy profiles_read_self_or_organizer on public.profiles
for select to authenticated
using (id = auth.uid() or public.is_organizer());

-- Teams: o público vê somente equipes aprovadas; capitães veem a própria inscrição;
-- organização vê todas e pode mudar o status.
drop policy if exists teams_public_or_owner_read on public.teams;
create policy teams_public_or_owner_read on public.teams
for select to anon, authenticated
using (status = 'approved' or captain_id = auth.uid() or public.is_organizer());

drop policy if exists teams_organizer_update on public.teams;
create policy teams_organizer_update on public.teams
for update to authenticated
using (public.is_organizer())
with check (public.is_organizer());

drop policy if exists teams_organizer_delete on public.teams;
create policy teams_organizer_delete on public.teams
for delete to authenticated
using (public.is_organizer());

-- Team members: apenas o capitão da equipe e a organização podem ver os nomes.
drop policy if exists members_owner_or_organizer_read on public.team_members;
create policy members_owner_or_organizer_read on public.team_members
for select to authenticated
using (
  public.is_organizer()
  or exists (select 1 from public.teams t where t.id = team_id and t.captain_id = auth.uid())
);

-- Announcements: todos veem os publicados; a organização gerencia todos.
drop policy if exists announcements_public_read on public.announcements;
create policy announcements_public_read on public.announcements
for select to anon, authenticated
using (is_published = true or public.is_organizer());

drop policy if exists announcements_organizer_insert on public.announcements;
create policy announcements_organizer_insert on public.announcements
for insert to authenticated
with check (public.is_organizer());

drop policy if exists announcements_organizer_update on public.announcements;
create policy announcements_organizer_update on public.announcements
for update to authenticated
using (public.is_organizer()) with check (public.is_organizer());

drop policy if exists announcements_organizer_delete on public.announcements;
create policy announcements_organizer_delete on public.announcements
for delete to authenticated
using (public.is_organizer());

-- Programação: leitura pública e escrita exclusiva da organização.
drop policy if exists schedule_public_read on public.schedule_items;
create policy schedule_public_read on public.schedule_items
for select to anon, authenticated using (true);

drop policy if exists schedule_organizer_insert on public.schedule_items;
create policy schedule_organizer_insert on public.schedule_items
for insert to authenticated with check (public.is_organizer());

drop policy if exists schedule_organizer_update on public.schedule_items;
create policy schedule_organizer_update on public.schedule_items
for update to authenticated using (public.is_organizer()) with check (public.is_organizer());

drop policy if exists schedule_organizer_delete on public.schedule_items;
create policy schedule_organizer_delete on public.schedule_items
for delete to authenticated using (public.is_organizer());

-- Configurações: leitura pública; edição somente pela organização.
drop policy if exists settings_public_read on public.event_settings;
create policy settings_public_read on public.event_settings
for select to anon, authenticated using (true);

drop policy if exists settings_organizer_update on public.event_settings;
create policy settings_organizer_update on public.event_settings
for update to authenticated using (public.is_organizer()) with check (public.is_organizer());

-- Scores: jurado vê/edita somente suas avaliações; organização vê tudo;
-- público recebe apenas notas quando a classificação for publicada.
drop policy if exists scores_judge_organizer_public_read on public.scores;
create policy scores_judge_organizer_public_read on public.scores
for select to anon, authenticated
using (
  judge_id = auth.uid()
  or public.is_organizer()
  or exists (select 1 from public.event_settings s where s.id = 1 and s.results_published = true)
);

drop policy if exists scores_judge_insert on public.scores;
create policy scores_judge_insert on public.scores
for insert to authenticated
with check (
  judge_id = auth.uid()
  and public.is_judge()
  and exists (select 1 from public.teams t where t.id = team_id and t.status = 'approved')
);

drop policy if exists scores_judge_update on public.scores;
create policy scores_judge_update on public.scores
for update to authenticated
using (judge_id = auth.uid() and public.is_judge())
with check (
  judge_id = auth.uid()
  and public.is_judge()
  and exists (select 1 from public.teams t where t.id = team_id and t.status = 'approved')
);

drop policy if exists scores_organizer_delete on public.scores;
create policy scores_organizer_delete on public.scores
for delete to authenticated using (public.is_organizer());

-- 6. Permissões em nível de tabela/coluna.
-- Primeiro, revoga permissões amplas que poderiam expor dados pessoais.
revoke all on public.profiles from anon, authenticated;
revoke all on public.teams from anon, authenticated;
revoke all on public.team_members from anon, authenticated;
revoke all on public.announcements from anon, authenticated;
revoke all on public.schedule_items from anon, authenticated;
revoke all on public.event_settings from anon, authenticated;
revoke all on public.scores from anon, authenticated;

-- Perfil: apenas leitura autenticada; RLS restringe ao próprio usuário/organização.
grant select on public.profiles to authenticated;

-- Equipes: o público recebe somente campos de divulgação. Usuários autenticados
-- recebem os campos de gestão, sempre filtrados pelas políticas RLS.
grant select (id, name, project_title, created_at) on public.teams to anon;
grant select (id, name, project_title, project_description, status, created_at) on public.teams to authenticated;
grant update, delete on public.teams to authenticated;

-- Lista de integrantes nunca é exposta anonimamente.
grant select on public.team_members to authenticated;

grant select on public.announcements to anon, authenticated;
grant insert, update, delete on public.announcements to authenticated;

grant select on public.schedule_items to anon, authenticated;
grant insert, update, delete on public.schedule_items to authenticated;

grant select on public.event_settings to anon, authenticated;
grant update on public.event_settings to authenticated;

-- Colunas seguras para classificação pública: sem comentário nem ID do jurado.
grant select (id, team_id, innovation, impact, technical, presentation, submitted_at) on public.scores to anon;
grant select, insert, update, delete on public.scores to authenticated;

-- 7. Garantia de que usuários autenticados possam consultar suas próprias funções.
-- Não conceder permissões para alterar role diretamente pelo navegador.

-- 8. Depois de criar sua conta pelo site, promova manualmente o primeiro organizador:
-- UPDATE public.profiles
-- SET role = 'organizer'
-- WHERE id = (SELECT id FROM auth.users WHERE email = 'SEU_EMAIL_AQUI');
--
-- Para cadastrar um jurado, repita usando role = 'judge'.
-- Essas consultas devem ser executadas no SQL Editor, por alguém com acesso ao projeto.
-- ============================================================================
