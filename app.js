/* Sistema de apoio ao Hackathon IFPR — interface sem etapa de build. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const config = window.APP_CONFIG || {};
  const configured = Boolean(
    config.SUPABASE_URL &&
    config.SUPABASE_ANON_KEY &&
    !config.SUPABASE_URL.includes("COLE_") &&
    !config.SUPABASE_ANON_KEY.includes("COLE_")
  );

  const state = {
    db: null,
    user: null,
    profile: null,
    page: "home",
    authMode: "signin",
    adminTab: "teams",
    settings: {
      id: 1,
      event_name: "1º Hackathon do Curso",
      event_subtitle: "Uma experiência de inovação, colaboração e desenvolvimento de soluções.",
      registrations_open: true,
      results_published: false
    },
    announcements: [],
    adminAnnouncements: [],
    schedule: [],
    publicTeams: [],
    publicScores: [],
    myTeam: null,
    myMembers: [],
    adminTeams: [],
    adminMembers: [],
    judgeTeams: [],
    judgeScores: [],
    loading: false
  };

  const escapeHTML = (value = "") => String(value).replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[ch]);
  const fmtDate = (value, options = {}) => {
    if (!value) return "Data a definir";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Data a definir";
    return new Intl.DateTimeFormat("pt-BR", options).format(date);
  };
  const toISO = value => value ? new Date(value).toISOString() : null;
  const textRole = role => ({ organizer: "Organização", judge: "Jurado", participant: "Participante" }[role] || "Conta");
  const statusText = status => ({ pending: "Pendente", approved: "Aprovada", rejected: "Recusada" }[status] || status);
  const statusClass = status => ({ pending: "status-pending", approved: "status-approved", rejected: "status-rejected" }[status] || "");
  const toast = (message, type = "") => {
    const region = $("#toast-region");
    if (!region) return;
    const item = document.createElement("div");
    item.className = `toast ${type}`;
    item.textContent = message;
    region.appendChild(item);
    setTimeout(() => item.remove(), 4800);
  };
  const showError = (error, fallback = "Não foi possível concluir a operação.") => {
    console.error(error);
    toast(error?.message || fallback, "error");
  };

  function topbar() {
    const nav = $("#navigation");
    const account = $("#account-area");
    const items = [
      ["home", "Início"],
      ["agenda", "Programação"],
      ["results", "Classificação"]
    ];
    nav.innerHTML = items.map(([target, label]) =>
      `<button class="nav-button ${state.page === "home" && target === "home" ? "active" : ""}" data-scroll="${target}">${label}</button>`
    ).join("");
    if (state.user) {
      const name = state.profile?.full_name || state.user.email || "Usuário";
      account.innerHTML = `<span class="account-name">${escapeHTML(name)}</span><button class="btn btn-secondary btn-small" data-nav="dashboard">Meu painel</button><button class="btn btn-quiet btn-small" data-action="signout">Sair</button>`;
    } else {
      account.innerHTML = `<button class="btn btn-primary btn-small" data-nav="auth">Entrar</button>`;
    }
  }

  async function init() {
    if (configured && window.supabase?.createClient) {
      state.db = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY);
      state.db.auth.onAuthStateChange((_event, session) => {
        state.user = session?.user || null;
        // Evita executar consultas de dados dentro do callback interno do Auth.
        setTimeout(async () => {
          await refreshUserState();
          await refreshPublicData();
          topbar();
          render();
        }, 0);
      });
      const { data, error } = await state.db.auth.getSession();
      if (error) console.warn(error);
      state.user = data?.session?.user || null;
      await refreshPublicData();
      await refreshUserState();
    }
    topbar();
    render();
    if (state.db) {
      // Atualiza avisos, agenda e classificação a cada minuto enquanto a página está visível.
      // Não redesenha formulários que estejam sendo preenchidos.
      setInterval(async () => {
        if (document.visibilityState !== "visible") return;
        await refreshPublicData();
        if (state.user) await refreshUserState();
        const editing = $("input:focus, textarea:focus, select:focus");
        if (!editing) render();
      }, 60000);
    }
  }

  async function refreshPublicData() {
    if (!state.db) return;
    const db = state.db;
    const [settingsRes, announcementsRes, scheduleRes, teamsRes] = await Promise.all([
      db.from("event_settings").select("id,event_name,event_subtitle,registrations_open,results_published").eq("id", 1).maybeSingle(),
      db.from("announcements").select("id,title,body,created_at").eq("is_published", true).order("created_at", { ascending: false }).limit(8),
      db.from("schedule_items").select("id,title,description,location,starts_at,ends_at").order("starts_at", { ascending: true }),
      db.from("teams").select("id,name,project_title,created_at").eq("status", "approved").order("created_at", { ascending: true })
    ]);
    if (settingsRes.data) state.settings = settingsRes.data;
    if (announcementsRes.data) state.announcements = announcementsRes.data;
    else if (announcementsRes.error) console.warn("Avisos:", announcementsRes.error.message);
    if (scheduleRes.data) state.schedule = scheduleRes.data;
    else if (scheduleRes.error) console.warn("Agenda:", scheduleRes.error.message);
    if (teamsRes.data) state.publicTeams = teamsRes.data;
    else if (teamsRes.error) console.warn("Equipes públicas:", teamsRes.error.message);

    if (state.settings.results_published) {
      const scoresRes = await db.from("scores").select("id,team_id,innovation,impact,technical,presentation,submitted_at");
      state.publicScores = scoresRes.data || [];
      if (scoresRes.error) console.warn("Classificação:", scoresRes.error.message);
    } else {
      state.publicScores = [];
    }
  }

  async function refreshUserState() {
    state.profile = null;
    state.myTeam = null;
    state.myMembers = [];
    state.adminTeams = [];
    state.adminMembers = [];
    state.adminAnnouncements = [];
    state.judgeTeams = [];
    state.judgeScores = [];
    if (!state.db || !state.user) return;

    const { data: profile, error: profileError } = await state.db
      .from("profiles").select("id,full_name,role").eq("id", state.user.id).maybeSingle();
    if (profileError) console.warn("Perfil:", profileError.message);
    state.profile = profile;
    const role = profile?.role || "participant";

    if (role === "organizer") {
      const { data: teams, error } = await state.db.from("teams").select("id,name,project_title,project_description,status,created_at").order("created_at", { ascending: false });
      if (!error && teams) {
        state.adminTeams = teams;
        const { data: allAnnouncements, error: announcementsError } = await state.db.from("announcements").select("id,title,body,is_published,created_at").order("created_at", { ascending: false });
        if (!announcementsError && allAnnouncements) state.adminAnnouncements = allAnnouncements;
        const ids = teams.map(team => team.id);
        if (ids.length) {
          const { data: members, error: membersError } = await state.db.from("team_members").select("id,team_id,full_name").in("team_id", ids);
          if (!membersError) state.adminMembers = members || [];
        }
      } else if (error) console.warn("Equipes da organização:", error.message);
    } else if (role === "judge") {
      const [teamsRes, scoresRes] = await Promise.all([
        state.db.from("teams").select("id,name,project_title").eq("status", "approved").order("name"),
        state.db.from("scores").select("*").eq("judge_id", state.user.id)
      ]);
      state.judgeTeams = teamsRes.data || [];
      state.judgeScores = scoresRes.data || [];
      if (teamsRes.error) console.warn("Equipes para jurados:", teamsRes.error.message);
      if (scoresRes.error) console.warn("Notas do jurado:", scoresRes.error.message);
    } else {
      const { data: team, error } = await state.db.from("teams")
        .select("id,name,project_title,project_description,status,created_at")
        .eq("captain_id", state.user.id).maybeSingle();
      if (!error && team) {
        state.myTeam = team;
        const { data: members, error: membersError } = await state.db.from("team_members")
          .select("id,full_name").eq("team_id", team.id).order("created_at");
        if (!membersError) state.myMembers = members || [];
      } else if (error) console.warn("Inscrição:", error.message);
    }
  }

  function render() {
    topbar();
    const main = $("#main");
    if (state.page === "auth") main.innerHTML = renderAuth();
    else if (state.page === "dashboard") main.innerHTML = renderDashboard();
    else main.innerHTML = renderHome();
    bindLocalActions();
  }

  function renderHome() {
    const title = escapeHTML(state.settings.event_name || "1º Hackathon do Curso");
    const subtitle = escapeHTML(state.settings.event_subtitle || "Uma experiência de inovação, colaboração e desenvolvimento de soluções.");
    const configWarning = !state.db ? `
      <div class="notice-banner"><strong>Configuração necessária:</strong> esta cópia ainda não está conectada ao banco de dados. Configure a URL e a chave pública do Supabase em <code>config.js</code>, execute <code>schema.sql</code> e verifique sua conexão com a internet. Veja o passo a passo no README.</div>` : "";
    const approvedCount = state.publicTeams.length;
    const dateCount = state.schedule.length;
    const noticesCount = state.announcements.length;

    return `${configWarning}
      <section class="hero">
        <div class="hero-content">
          <span class="eyebrow">IFPR · CAMPUS PINHAIS</span>
          <h1>${title}<br><span>ideias em ação.</span></h1>
          <p>${subtitle}</p>
          <div class="hero-actions">
            <button class="btn btn-light" data-nav="${state.user ? "dashboard" : "auth"}">${state.user ? "Acessar meu painel" : "Acessar o sistema"} <span>↗</span></button>
            <button class="btn btn-outline-light" data-scroll="agenda">Ver programação</button>
          </div>
          <div class="hero-meta"><span><i></i> Evento presencial no campus</span><span><i></i> Colaboração e tecnologia</span><span><i></i> 24 a 48 horas previstas</span></div>
        </div>
      </section>

      <section class="metrics-grid" aria-label="Resumo do evento">
        <div class="metric-card"><span>Equipes aprovadas</span><strong>${approvedCount}</strong></div>
        <div class="metric-card"><span>Itens na programação</span><strong>${dateCount}</strong></div>
        <div class="metric-card"><span>Avisos publicados</span><strong>${noticesCount}</strong></div>
      </section>

      <section class="section content-grid" id="avisos">
        <div class="card">
          <div class="section-kicker">Fique por dentro</div><h3>Avisos da organização</h3><p class="card-subtitle">Comunicados e atualizações importantes do evento.</p>
          <div class="notice-list">${state.announcements.length ? state.announcements.map(item => `
            <article class="notice-item"><div class="notice-date">${fmtDate(item.created_at, { day: "2-digit", month: "long", year: "numeric" })}</div><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.body)}</p></article>`).join("") : `<div class="empty-state"><strong>Nenhum aviso publicado</strong>Quando a organização divulgar um comunicado, ele aparecerá aqui.</div>`}</div>
        </div>
        <div class="card" id="agenda">
          <div class="section-kicker">Planeje-se</div><h3>Programação</h3><p class="card-subtitle">Agenda atualizada do Hackathon.</p>
          <div class="schedule-list">${state.schedule.length ? state.schedule.slice(0, 6).map(item => {
            const d = new Date(item.starts_at);
            const day = Number.isNaN(d.getTime()) ? "—" : fmtDate(d, { day: "2-digit" });
            const month = Number.isNaN(d.getTime()) ? "A definir" : fmtDate(d, { month: "short" }).replace(".", "");
            return `<article class="schedule-item"><div class="schedule-datebox"><b>${day}</b><small>${escapeHTML(month)}</small></div><div><strong>${escapeHTML(item.title)}</strong><div class="schedule-time">${fmtDate(item.starts_at, { hour: "2-digit", minute: "2-digit" })}${item.ends_at ? ` – ${fmtDate(item.ends_at, { hour: "2-digit", minute: "2-digit" })}` : ""}</div><p>${escapeHTML(item.description || "")}${item.location ? `<br>Local: ${escapeHTML(item.location)}` : ""}</p></div></article>`;
          }).join("") : `<div class="empty-state"><strong>Programação em preparação</strong>Os horários e locais serão informados pela organização.</div>`}</div>
        </div>
      </section>

      <section class="section" id="equipes">
        <div class="section-heading"><div><div class="section-kicker">Quem está participando</div><h2>Equipes confirmadas</h2><p>Somente equipes aprovadas pela organização são exibidas publicamente.</p></div><button class="btn btn-secondary" data-nav="${state.user ? "dashboard" : "auth"}">Inscrever equipe ↗</button></div>
        ${state.publicTeams.length ? `<div class="dashboard-grid">${state.publicTeams.map(team => `<article class="card"><div class="section-kicker">Equipe confirmada</div><h3>${escapeHTML(team.name)}</h3><p class="card-subtitle">${escapeHTML(team.project_title || "Projeto ainda não divulgado")}</p></article>`).join("")}</div>` : `<div class="empty-state"><strong>As equipes aparecerão aqui</strong>Após a aprovação das inscrições, os nomes das equipes serão exibidos nesta área pública.</div>`}
      </section>

      <section class="section" id="results">
        <div class="section-heading"><div><div class="section-kicker">Resultado oficial</div><h2>Classificação</h2><p>As notas são divulgadas somente quando a organização liberar os resultados.</p></div></div>
        ${state.settings.results_published ? renderPublicLeaderboard() : `<div class="empty-state"><strong>Resultado ainda não publicado</strong>A classificação será disponibilizada ao público após a liberação oficial da organização.</div>`}
      </section>`;
  }

  function renderPublicLeaderboard() {
    const rows = calculateScores(state.publicTeams, state.publicScores);
    if (!rows.length) return `<div class="empty-state"><strong>Nenhuma nota disponível</strong>A classificação aparecerá quando os jurados registrarem as avaliações.</div>`;
    return `<div class="table-wrap"><table><thead><tr><th>Posição</th><th>Equipe</th><th>Projeto</th><th>Média (0–40)</th><th>Avaliações</th></tr></thead><tbody>${rows.map((row, index) => `<tr><td class="rank">${index + 1}º</td><td><strong>${escapeHTML(row.name)}</strong></td><td>${escapeHTML(row.project_title || "—")}</td><td><span class="score-pill">${row.average.toFixed(2)}</span></td><td>${row.count}</td></tr>`).join("")}</tbody></table></div>`;
  }

  function calculateScores(teams, scores) {
    return (teams || []).map(team => {
      const items = (scores || []).filter(score => score.team_id === team.id);
      const values = items.map(score => Number(score.innovation) + Number(score.impact) + Number(score.technical) + Number(score.presentation));
      const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
      return { ...team, average, count: items.length };
    }).filter(row => row.count > 0).sort((a, b) => b.average - a.average || a.name.localeCompare(b.name, "pt-BR"));
  }

  function renderAuth() {
    const signup = state.authMode === "signup";
    return `<div class="auth-layout">
      <aside class="auth-aside"><div><span class="eyebrow">ACESSO AO SISTEMA</span><h2>Um só lugar para organizar o Hackathon.</h2><p>Use sua conta para inscrever uma equipe, registrar avaliações ou administrar as informações do evento.</p></div><small>IFPR · Engenharia de Software I</small></aside>
      <section class="auth-form-area">
        <h2>${signup ? "Criar conta" : "Bem-vindo de volta"}</h2><p>${signup ? "Crie uma conta de participante com seu nome e e-mail." : "Entre com o e-mail e a senha cadastrados."}</p>
        <form class="form" id="auth-form">
          ${signup ? `<div class="field"><label for="full-name">Nome completo</label><input id="full-name" name="full_name" autocomplete="name" minlength="3" maxlength="100" placeholder="Seu nome completo" required></div>` : ""}
          <div class="field"><label for="email">E-mail</label><input id="email" name="email" type="email" autocomplete="email" placeholder="voce@exemplo.com" required></div>
          <div class="field"><label for="password">Senha</label><input id="password" name="password" type="password" minlength="8" autocomplete="${signup ? "new-password" : "current-password"}" placeholder="Mínimo de 8 caracteres" required></div>
          ${signup ? `<div class="callout">O nome e o e-mail são usados para autenticação e administração da inscrição. A página pública não exibe e-mail nem dados de contato.</div><div class="field"><label style="display:flex;align-items:flex-start;gap:8px;font-weight:600"><input type="checkbox" name="privacy_ack" required style="width:auto;margin-top:2px"> Estou ciente do uso desses dados para o funcionamento do sistema.</label></div>` : ""}
          <button class="btn btn-primary" type="submit">${signup ? "Criar minha conta" : "Entrar"} <span>→</span></button>
        </form>
        <div class="mode-switch">${signup ? "Já possui conta?" : "Ainda não possui conta?"}<button data-action="auth-mode">${signup ? "Entrar" : "Criar conta"}</button></div>
        <div class="form-divider" style="margin-top:20px"></div>
        <p class="helper">Ao criar sua conta, somente os dados necessários para o funcionamento do sistema devem ser informados. O cadastro de conta não concede permissões de jurado ou organização.</p>
      </section>
    </div>`;
  }

  function renderDashboard() {
    if (!state.user) return `<div class="empty-state"><strong>Entre para acessar o painel</strong><button class="btn btn-primary" data-nav="auth">Ir para login</button></div>`;
    if (!state.profile) return `<div class="loading-state"><span class="spinner"></span><p>Carregando seu perfil…</p></div>`;
    const role = state.profile.role || "participant";
    if (role === "organizer") return renderOrganizerDashboard();
    if (role === "judge") return renderJudgeDashboard();
    return renderParticipantDashboard();
  }

  function renderParticipantDashboard() {
    const title = escapeHTML(state.profile.full_name || "Participante");
    let content = "";
    if (state.myTeam) {
      const team = state.myTeam;
      content = `<section class="card"><div class="inline-actions" style="justify-content:space-between"><div><div class="section-kicker">Minha inscrição</div><h3>${escapeHTML(team.name)}</h3></div><span class="status ${statusClass(team.status)}">${statusText(team.status)}</span></div>
        <p class="card-subtitle">${escapeHTML(team.project_title || "Projeto sem título")}</p>
        <p class="card-subtitle">${escapeHTML(team.project_description || "")}</p>
        <div class="form-divider"></div><strong style="font-size:11px;color:var(--navy)">Integrantes cadastrados</strong>
        <ul class="muted" style="font-size:11px;line-height:1.9">${state.myMembers.map(member => `<li>${escapeHTML(member.full_name)}</li>`).join("")}</ul>
        <p class="helper">${team.status === "pending" ? "Sua inscrição está aguardando análise da organização." : team.status === "approved" ? "Sua equipe está confirmada. O nome já pode aparecer na página pública." : "A inscrição não foi aprovada. Procure a organização para entender o motivo."}</p>
      </section>`;
    } else if (state.settings.registrations_open) {
      content = `<section class="card"><div class="section-kicker">Nova inscrição</div><h3>Inscrever uma equipe</h3><p class="card-subtitle">Cadastre o nome da equipe, o projeto e de 3 a 5 integrantes. Inclua seu próprio nome na lista.</p>
        <form id="team-form" class="form" style="margin-top:17px">
          <div class="form-row"><div class="field"><label>Nome da equipe</label><input name="team_name" minlength="3" maxlength="80" placeholder="Ex.: Byte Builders" required></div><div class="field"><label>Nome do projeto</label><input name="project_title" maxlength="100" placeholder="Título da solução"></div></div>
          <div class="field"><label>Descrição breve do projeto</label><textarea name="project_description" maxlength="1000" placeholder="Que problema a solução pretende resolver?"></textarea></div>
          <div class="form-divider"></div><strong style="font-size:12px;color:var(--navy)">Integrantes (3 a 5 pessoas)</strong>
          ${[1,2,3,4,5].map(n => `<div class="field"><label>Integrante ${n}${n <= 3 ? " · obrigatório" : " · opcional"}</label><input name="member_${n}" maxlength="100" placeholder="Nome completo" ${n <= 3 ? "required" : ""}></div>`).join("")}
          <p class="helper">Por cuidado com a privacidade, não informe telefone, documentos ou outros dados pessoais desnecessários. O sistema registra apenas os nomes dos integrantes.</p>
          <button class="btn btn-primary" type="submit">Enviar inscrição ↗</button>
        </form>
      </section>`;
    } else {
      content = `<div class="empty-state"><strong>Inscrições encerradas</strong>A organização fechou o período de inscrições para equipes.</div>`;
    }
    return `<div class="dashboard-head"><div><div class="section-kicker">Área do participante</div><h1>Olá, ${title}.</h1><p>Acompanhe sua inscrição e as informações do evento.</p></div><span class="role-label">Participante</span></div>
      ${!configured ? `<div class="notice-banner">O sistema ainda não foi conectado ao Supabase. Configure os arquivos conforme o README para habilitar as operações.</div>` : ""}
      ${content}`;
  }

  function renderJudgeDashboard() {
    const title = escapeHTML(state.profile.full_name || "Jurado");
    const existing = new Map(state.judgeScores.map(score => [score.team_id, score]));
    return `<div class="dashboard-head"><div><div class="section-kicker">Área de avaliação</div><h1>Olá, ${title}.</h1><p>Registre uma avaliação por equipe. Você poderá atualizar sua nota enquanto a avaliação estiver aberta.</p></div><span class="role-label">Jurado</span></div>
      <div class="callout"><strong>Rubrica inicial sugerida:</strong> cada critério recebe uma nota de 0 a 10. A soma máxima é 40 pontos por jurado. Os documentos enviados não definem os critérios oficiais; a comissão deve validá-los antes do evento.</div>
      ${state.judgeTeams.length ? state.judgeTeams.map(team => {
        const score = existing.get(team.id) || {};
        return `<article class="card" style="margin-bottom:14px"><div class="inline-actions" style="justify-content:space-between"><div><h3>${escapeHTML(team.name)}</h3><p class="card-subtitle">${escapeHTML(team.project_title || "Projeto não informado")}</p></div>${score.id ? `<span class="status status-approved">Nota registrada</span>` : `<span class="status status-pending">Pendente</span>`}</div>
          <form class="score-form" data-score-form="${team.id}">
            <div class="score-grid">
              ${[["innovation","Inovação"],["impact","Impacto"],["technical","Execução técnica"],["presentation","Apresentação"]].map(([key,label]) => `<div class="field"><label>${label} (0–10)</label><input name="${key}" type="number" min="0" max="10" step="0.5" value="${score[key] ?? ""}" required></div>`).join("")}
            </div>
            <div class="field" style="margin-top:10px"><label>Comentário para a organização (opcional)</label><textarea name="comment" maxlength="1000" placeholder="Pontos fortes e observações para a comissão">${escapeHTML(score.comment || "")}</textarea></div>
            <div class="action-row"><button class="btn btn-primary btn-small" type="submit">${score.id ? "Atualizar avaliação" : "Salvar avaliação"}</button></div>
          </form>
        </article>`;
      }).join("") : `<div class="empty-state"><strong>Nenhuma equipe aprovada</strong>As equipes aparecerão aqui depois que a organização aprovar as inscrições.</div>`}`;
  }

  function renderOrganizerDashboard() {
    const total = state.adminTeams.length;
    const pending = state.adminTeams.filter(team => team.status === "pending").length;
    const approved = state.adminTeams.filter(team => team.status === "approved").length;
    const tabs = [["teams","Equipes"],["schedule","Programação"],["announcements","Avisos"],["settings","Configurações"]];
    return `<div class="dashboard-head"><div><div class="section-kicker">Painel administrativo</div><h1>Central da organização.</h1><p>Gerencie inscrições, programação, comunicados e divulgação dos resultados.</p></div><span class="role-label">Organização</span></div>
      <div class="metrics-grid" style="margin-bottom:23px"><div class="metric-card"><span>Total de equipes</span><strong>${total}</strong></div><div class="metric-card"><span>Aguardando aprovação</span><strong>${pending}</strong></div><div class="metric-card"><span>Equipes aprovadas</span><strong>${approved}</strong></div></div>
      <div class="dashboard-nav">${tabs.map(([key,label]) => `<button class="dashboard-tab ${state.adminTab === key ? "active" : ""}" data-admin-tab="${key}">${label}</button>`).join("")}</div>
      ${state.adminTab === "teams" ? renderAdminTeams() : state.adminTab === "schedule" ? renderAdminSchedule() : state.adminTab === "announcements" ? renderAdminAnnouncements() : renderAdminSettings()}`;
  }

  function renderAdminTeams() {
    const membersFor = id => state.adminMembers.filter(member => member.team_id === id);
    return `<section class="card"><div class="section-kicker">Inscrições recebidas</div><h3>Gerenciar equipes</h3><p class="card-subtitle">Aprove ou recuse as equipes. Somente equipes aprovadas aparecem na área pública e para os jurados.</p>
      ${state.adminTeams.length ? state.adminTeams.map(team => `<article class="admin-team"><div class="admin-team-top"><div><h4>${escapeHTML(team.name)}</h4><p>${escapeHTML(team.project_title || "Projeto sem título")}</p></div><span class="status ${statusClass(team.status)}">${statusText(team.status)}</span></div><p>${escapeHTML(team.project_description || "")}</p>
        <strong style="font-size:10px;color:var(--navy)">Integrantes</strong><ul>${membersFor(team.id).map(member => `<li>${escapeHTML(member.full_name)}</li>`).join("") || "<li>Sem integrantes cadastrados</li>"}</ul>
        ${team.status === "pending" ? `<div class="action-row"><button class="btn btn-success btn-small" data-team-status="${team.id}" data-status="approved">Aprovar</button><button class="btn btn-danger btn-small" data-team-status="${team.id}" data-status="rejected">Recusar</button></div>` : team.status === "approved" ? `<div class="action-row"><button class="btn btn-quiet btn-small" data-team-status="${team.id}" data-status="pending">Voltar para pendente</button></div>` : `<div class="action-row"><button class="btn btn-quiet btn-small" data-team-status="${team.id}" data-status="pending">Reabrir análise</button></div>`}
      </article>`).join("") : `<div class="empty-state"><strong>Nenhuma inscrição recebida</strong>Quando uma equipe se inscrever, ela aparecerá nesta lista.</div>`}</section>`;
  }

  function renderAdminSchedule() {
    return `<div class="dashboard-grid"><section class="card"><div class="section-kicker">Nova atividade</div><h3>Adicionar à programação</h3><form id="schedule-form" class="form" style="margin-top:15px">
      <div class="field"><label>Título</label><input name="title" maxlength="100" required placeholder="Ex.: Abertura oficial"></div>
      <div class="field"><label>Descrição</label><textarea name="description" maxlength="1000" placeholder="Detalhes da atividade"></textarea></div>
      <div class="field"><label>Local</label><input name="location" maxlength="120" placeholder="Ex.: Auditório"></div>
      <div class="field"><label>Início</label><input name="starts_at" type="datetime-local" required></div>
      <div class="field"><label>Término (opcional)</label><input name="ends_at" type="datetime-local"></div>
      <button class="btn btn-primary" type="submit">Adicionar atividade</button>
    </form></section>
    <section class="card"><div class="section-kicker">Agenda cadastrada</div><h3>Atividades</h3><div class="schedule-list">${state.schedule.length ? state.schedule.map(item => `<article class="notice-item"><strong>${escapeHTML(item.title)}</strong><p>${fmtDate(item.starts_at,{dateStyle:"short",timeStyle:"short"})}${item.location ? ` · ${escapeHTML(item.location)}` : ""}</p><div class="action-row"><button class="btn btn-danger btn-small" data-delete-schedule="${item.id}">Excluir</button></div></article>`).join("") : `<div class="empty-state">Nenhuma atividade cadastrada.</div>`}</div></section></div>`;
  }

  function renderAdminAnnouncements() {
    return `<div class="dashboard-grid"><section class="card"><div class="section-kicker">Comunicado</div><h3>Publicar aviso</h3><form id="announcement-form" class="form" style="margin-top:15px">
      <div class="field"><label>Título</label><input name="title" maxlength="120" required placeholder="Ex.: Mudança de sala"></div>
      <div class="field"><label>Mensagem</label><textarea name="body" maxlength="3000" required placeholder="Escreva o comunicado para os participantes"></textarea></div>
      <div class="field"><label style="display:flex;align-items:center;gap:8px"><input type="checkbox" name="is_published" checked style="width:auto"> Publicar imediatamente</label></div>
      <button class="btn btn-primary" type="submit">Salvar aviso</button>
    </form></section>
    <section class="card"><div class="section-kicker">Histórico</div><h3>Avisos cadastrados</h3><div class="notice-list">${state.adminAnnouncements.length ? state.adminAnnouncements.map(item => `<article class="notice-item"><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.body)}</p><div class="action-row"><button class="btn btn-danger btn-small" data-delete-announcement="${item.id}">Excluir</button></div></article>`).join("") : `<div class="empty-state">Nenhum aviso cadastrado ou publicado.</div>`}</div></section></div>`;
  }

  function renderAdminSettings() {
    return `<section class="card"><div class="section-kicker">Dados gerais do evento</div><h3>Configurações</h3><p class="card-subtitle">Altere o título e a mensagem exibidos na página inicial. Controle também as inscrições e a publicação dos resultados.</p>
      <form id="settings-form" class="form" style="margin-top:17px;max-width:650px">
        <div class="field"><label>Nome do evento</label><input name="event_name" maxlength="120" value="${escapeHTML(state.settings.event_name || "")}" required></div>
        <div class="field"><label>Texto de apresentação</label><textarea name="event_subtitle" maxlength="300" required>${escapeHTML(state.settings.event_subtitle || "")}</textarea></div>
        <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="registrations_open" style="width:auto" ${state.settings.registrations_open ? "checked" : ""}> Receber novas inscrições</label></div>
        <div class="field"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="results_published" style="width:auto" ${state.settings.results_published ? "checked" : ""}> Publicar classificação para todos</label></div>
        <div class="callout"><strong>Atenção:</strong> ao publicar a classificação, as notas individuais (sem comentários privados ou identificação dos jurados) passam a compor o resultado público. Confira as avaliações antes de ativar esta opção.</div>
        <button class="btn btn-primary" type="submit">Salvar configurações</button>
      </form>
    </section>`;
  }

  function bindLocalActions() {
    // Não é necessário ligar controles por elemento aqui: os eventos são delegados no documento.
  }

  document.addEventListener("click", async event => {
    const nav = event.target.closest("[data-nav]");
    if (nav) {
      state.page = nav.dataset.nav;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const scroll = event.target.closest("[data-scroll]");
    if (scroll) {
      if (state.page !== "home") {
        state.page = "home";
        render();
      }
      setTimeout(() => {
        const target = scroll.dataset.scroll === "agenda" ? "#agenda" : scroll.dataset.scroll === "results" ? "#results" : "#avisos";
        $(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 50);
      return;
    }
    const action = event.target.closest("[data-action]");
    if (action) {
      if (action.dataset.action === "auth-mode") {
        state.authMode = state.authMode === "signin" ? "signup" : "signin";
        render();
      } else if (action.dataset.action === "signout" && state.db) {
        const { error } = await state.db.auth.signOut();
        if (error) showError(error);
        else {
          state.user = null; state.profile = null; state.page = "home";
          await refreshPublicData(); render(); toast("Você saiu da sua conta.", "success");
        }
      }
      return;
    }
    const adminTab = event.target.closest("[data-admin-tab]");
    if (adminTab) { state.adminTab = adminTab.dataset.adminTab; render(); return; }

    const teamStatus = event.target.closest("[data-team-status]");
    if (teamStatus && state.db) {
      if (!confirm(`Alterar o status desta equipe para "${statusText(teamStatus.dataset.status)}"?`)) return;
      const { error } = await state.db.from("teams").update({ status: teamStatus.dataset.status }).eq("id", teamStatus.dataset.teamStatus);
      if (error) showError(error, "Não foi possível alterar o status da equipe.");
      else { await refreshPublicData(); await refreshUserState(); render(); toast("Status da equipe atualizado.", "success"); }
      return;
    }
    const delSchedule = event.target.closest("[data-delete-schedule]");
    if (delSchedule && state.db) {
      if (!confirm("Excluir esta atividade da programação?")) return;
      const { error } = await state.db.from("schedule_items").delete().eq("id", delSchedule.dataset.deleteSchedule);
      if (error) showError(error); else { await refreshPublicData(); render(); toast("Atividade excluída.", "success"); }
      return;
    }
    const delAnnouncement = event.target.closest("[data-delete-announcement]");
    if (delAnnouncement && state.db) {
      if (!confirm("Excluir este aviso?")) return;
      const { error } = await state.db.from("announcements").delete().eq("id", delAnnouncement.dataset.deleteAnnouncement);
      if (error) showError(error); else { await refreshPublicData(); await refreshUserState(); render(); toast("Aviso excluído.", "success"); }
    }
  });

  document.addEventListener("submit", async event => {
    const form = event.target;
    if (!form.matches("form")) return;
    event.preventDefault();
    if (!state.db) {
      toast("Configure primeiro a conexão com o Supabase seguindo o README.", "error");
      return;
    }
    const button = $("button[type=submit]", form);
    if (button) { button.disabled = true; button.dataset.originalText = button.textContent; button.textContent = "Salvando…"; }
    try {
      const data = new FormData(form);
      if (form.id === "auth-form") {
        const email = String(data.get("email") || "").trim();
        const password = String(data.get("password") || "");
        if (state.authMode === "signup") {
          const fullName = String(data.get("full_name") || "").trim();
          const { data: result, error } = await state.db.auth.signUp({ email, password, options: { data: { full_name: fullName } } });
          if (error) throw error;
          if (result.session) {
            state.user = result.user; state.page = "dashboard";
            await refreshUserState(); await refreshPublicData(); render(); toast("Conta criada com sucesso.", "success");
          } else {
            toast("Conta criada. Verifique seu e-mail para confirmar o cadastro e depois entre no sistema.", "success");
            state.authMode = "signin"; render();
          }
        } else {
          const { data: result, error } = await state.db.auth.signInWithPassword({ email, password });
          if (error) throw error;
          state.user = result.user; state.page = "dashboard";
          await refreshUserState(); await refreshPublicData(); render(); toast("Login realizado.", "success");
        }
      } else if (form.id === "team-form") {
        const members = [1,2,3,4,5].map(n => String(data.get(`member_${n}`) || "").trim()).filter(Boolean);
        if (members.length < 3 || members.length > 5) throw new Error("A equipe precisa ter entre 3 e 5 integrantes.");
        const { error } = await state.db.rpc("create_team", {
          p_name: String(data.get("team_name") || "").trim(),
          p_project_title: String(data.get("project_title") || "").trim(),
          p_project_description: String(data.get("project_description") || "").trim(),
          p_members: members
        });
        if (error) throw error;
        await refreshPublicData(); await refreshUserState(); render(); toast("Inscrição enviada para análise da organização.", "success");
      } else if (form.matches("[data-score-form]")) {
        const teamId = form.dataset.scoreForm;
        const score = {
          team_id: teamId,
          judge_id: state.user.id,
          innovation: Number(data.get("innovation")),
          impact: Number(data.get("impact")),
          technical: Number(data.get("technical")),
          presentation: Number(data.get("presentation")),
          comment: String(data.get("comment") || "").trim()
        };
        for (const key of ["innovation", "impact", "technical", "presentation"]) {
          if (!Number.isFinite(score[key]) || score[key] < 0 || score[key] > 10) throw new Error("Todas as notas devem estar entre 0 e 10.");
        }
        const { error } = await state.db.from("scores").upsert(score, { onConflict: "team_id,judge_id" });
        if (error) throw error;
        await refreshPublicData(); await refreshUserState(); render(); toast("Avaliação salva.", "success");
      } else if (form.id === "schedule-form") {
        const starts = toISO(data.get("starts_at"));
        const ends = toISO(data.get("ends_at"));
        if (ends && new Date(ends) < new Date(starts)) throw new Error("O horário de término não pode ser anterior ao início.");
        const { error } = await state.db.from("schedule_items").insert({
          title: String(data.get("title") || "").trim(), description: String(data.get("description") || "").trim(),
          location: String(data.get("location") || "").trim(), starts_at: starts, ends_at: ends
        });
        if (error) throw error;
        await refreshPublicData(); render(); toast("Atividade adicionada à programação.", "success");
      } else if (form.id === "announcement-form") {
        const { error } = await state.db.from("announcements").insert({
          title: String(data.get("title") || "").trim(), body: String(data.get("body") || "").trim(),
          is_published: data.get("is_published") === "on"
        });
        if (error) throw error;
        await refreshPublicData(); await refreshUserState(); render(); toast("Aviso salvo.", "success");
      } else if (form.id === "settings-form") {
        const settings = {
          event_name: String(data.get("event_name") || "").trim(),
          event_subtitle: String(data.get("event_subtitle") || "").trim(),
          registrations_open: data.get("registrations_open") === "on",
          results_published: data.get("results_published") === "on"
        };
        const { error } = await state.db.from("event_settings").update(settings).eq("id", 1);
        if (error) throw error;
        await refreshPublicData(); render(); toast("Configurações atualizadas.", "success");
      }
    } catch (error) {
      showError(error);
      if (button) { button.disabled = false; button.textContent = button.dataset.originalText || "Tentar novamente"; }
    }
  });

  init().catch(error => {
    console.error(error);
    $("#main").innerHTML = `<div class="empty-state"><strong>Não foi possível iniciar a aplicação</strong>Confira a conexão com o Supabase e atualize a página.<br><small>${escapeHTML(error.message || "Erro desconhecido")}</small></div>`;
  });
})();
