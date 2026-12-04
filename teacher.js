/* AI Club - teacher portal */
const T = {
  user: null, profile: null, view: "home",
  students: [], assignments: [], subs: [], notifs: [], live: {},
  grade: 6, topic: "general", dmWith: null, unreadDm: 0,
  watch: null,          // student id open in the live viewer
  ide: null, assist: false, lastTeacherEdit: 0,
  recorder: null, recChunks: []
};
const ONLINE_MS = 45000;

/* ---------------- auth: one hard-coded 32-character teacher password ---------------- */
function showForm() { $("#auth").classList.remove("hidden"); }
$("#tpw").onsubmit = async (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get("code").trim();
  const btn = e.target.querySelector("button"); btn.disabled = true;
  try {
    const { data: ok, error: e1 } = await sb.rpc("check_teacher_password", { code });
    if (e1) return err(e1);
    if (!ok) return toast("Incorrect password. Please try again.");
    const { data: { session } } = await sb.auth.getSession();
    if (!session) { const { error: e2 } = await sb.auth.signInAnonymously(); if (e2) return toast(e2.message); }
    const { data: claimed, error: e3 } = await sb.rpc("claim_teacher", { code });
    if (e3) return err(e3);
    if (!claimed) return toast("Incorrect password. Please try again.");
    e.target.reset(); boot();
  } finally { btn.disabled = false; }
};
$("#signout").onclick = async (e) => { e.preventDefault(); stopAssist(); await sb.auth.signOut(); location.reload(); };

/* ---------------- boot ---------------- */
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { showForm(); return; }
  T.user = session.user;
  let { data: p } = await sb.from("profiles").select("*").eq("id", T.user.id).maybeSingle();
  if (!p) { await new Promise((r) => setTimeout(r, 1200)); ({ data: p } = await sb.from("profiles").select("*").eq("id", T.user.id).maybeSingle()); }
  if (!p || p.role !== "teacher") { showForm(); return; }
  T.profile = p;
  $("#auth").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#me-name").textContent = p.full_name;
  await Promise.all([loadStudents(), loadAssignments(), loadSubs(), loadNotifs(), loadLive(), countUnread()]);
  subscribe();
  setInterval(() => { updateLiveBadge(); if (T.view === "live" && !T.watch) render(); }, 10000);
  go(location.hash.slice(1) || "home");
}

/* ---------------- data ---------------- */
async function loadStudents() {
  const { data, error } = await sb.from("profiles").select("*").eq("role", "student").order("full_name");
  if (error) return err(error); T.students = data || [];
  const { data: pw } = await sb.from("student_passwords").select("student_id,password");
  T.pw = {}; (pw || []).forEach((r) => T.pw[r.student_id] = r.password);
}
async function loadAssignments() {
  const { data, error } = await sb.from("assignments").select("*").order("is_default", { ascending: false }).order("created_at");
  if (error) return err(error); T.assignments = data || [];
}
async function loadSubs() {
  const { data, error } = await sb.from("submissions").select("id,assignment_id,student_id,status,score,feedback,turned_in_at,updated_at,link_url");
  if (error) return err(error); T.subs = data || [];
}
async function loadNotifs() {
  const { data } = await sb.from("notifications").select("*").eq("audience", "teachers").order("created_at", { ascending: false }).limit(40);
  T.notifs = data || []; setBadge("#b-notif", T.notifs.filter((n) => !n.read).length);
}
async function loadLive() {
  const { data } = await sb.from("live_sessions").select("*");
  T.live = {}; (data || []).forEach((r) => T.live[r.student_id] = r); updateLiveBadge();
}
async function countUnread() {
  const { count } = await sb.from("direct_messages").select("id", { count: "exact", head: true }).eq("recipient_id", T.user.id).is("read_at", null);
  T.unreadDm = count || 0; setBadge("#b-msgs", T.unreadDm);
}
function setBadge(sel, n) { const b = $(sel); b.textContent = n; b.classList.toggle("hidden", !n); }
const student = (id) => T.students.find((s) => s.id === id);
const isOnline = (id) => { const r = T.live[id]; return r && r.view !== "offline" && Date.now() - new Date(r.updated_at) < ONLINE_MS; };
function updateLiveBadge() { const n = T.students.filter((s) => isOnline(s.id)).length; const b = $("#b-live"); b.textContent = n + " live"; b.classList.toggle("hidden", !n); }
const subOf = (aid, sid) => T.subs.find((s) => s.assignment_id === aid && s.student_id === sid);
const forGrade = (g) => T.assignments.filter((a) => a.grades.includes(g));
function studentStatus(s) {
  const c = [];
  if (s.status === "banned") c.push(`<span class="chip bad">Banned</span>`);
  if (s.locked) c.push(`<span class="chip warn">Locked</span>`);
  if (s.timeout_until && new Date(s.timeout_until) > new Date()) c.push(`<span class="chip warn">Timed out</span>`);
  if (isOnline(s.id)) c.push(`<span class="chip ok">Online</span>`);
  return c.join(" ") || `<span class="chip">Offline</span>`;
}

/* ---------------- realtime ---------------- */
function subscribe() {
  const me = T.user.id;
  sb.channel("teacher-" + me)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications" }, (p) => {
      if (p.new.audience !== "teachers") return;
      T.notifs.unshift(p.new); setBadge("#b-notif", T.notifs.filter((n) => !n.read).length);
      toast(p.new.body, 6000); if (T.view === "home") render();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "submissions" }, async () => { await loadSubs(); if (["classes", "students", "home"].includes(T.view) && !$(".modal-bg")) render(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, async () => { await loadStudents(); if (T.view === "students" && !$(".modal-bg")) render(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "live_sessions" }, (p) => onLive(p.new))
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "direct_messages", filter: `recipient_id=eq.${me}` }, (p) => {
      if (T.view === "messages" && T.dmWith === p.new.sender_id) { appendDm(p.new); markDmRead(p.new.sender_id); }
      else { T.unreadDm++; setBadge("#b-msgs", T.unreadDm); toast("New message from " + (student(p.new.sender_id)?.full_name || "a student")); }
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages" }, (p) => { if (T.view === "chat" && p.new.topic === T.topic) appendChat(p.new); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "teacher_chat" }, (p) => { if (T.view === "teachers") appendTChat(p.new); })
    .subscribe();
}

/* ---------------- router ---------------- */
function go(v) {
  if (T.view === "live" && v !== "live") closeWatch();
  T.view = v; location.hash = v;
  $$(".side a.nav").forEach((a) => a.classList.toggle("on", a.dataset.v === v));
  $("#side").classList.remove("open"); render();
}
$$(".side a.nav").forEach((a) => a.onclick = () => go(a.dataset.v));
function render() {
  ({ home: viewHome, classes: viewClasses, students: viewStudents, live: viewLive, chat: viewChat, messages: viewMessages, teachers: viewTeachers }[T.view] || viewHome)($("#view"));
}

/* ---------------- Home ---------------- */
function viewHome(v) {
  const waiting = T.subs.filter((s) => s.status === "turned_in").sort((a, b) => new Date(b.turned_in_at) - new Date(a.turned_in_at));
  v.innerHTML = `<h1>Welcome, ${esc(T.profile.full_name)}</h1><p class="muted">Albany Middle School AI Club</p>
    <div class="grid" style="margin:18px 0">
      ${GRADES.map((g) => `<div class="card stat"><b>${T.students.filter((s) => s.grade === g).length}</b><span class="muted">${ordinal(g)} grade students</span></div>`).join("")}
      <div class="card stat"><b>${waiting.length}</b><span class="muted">Waiting to grade</span></div>
      <div class="card stat"><b>${T.students.filter((s) => isOnline(s.id)).length}</b><span class="muted">Online now</span></div>
    </div>
    <div class="card"><div class="row"><h2 style="margin:0">Notifications</h2><span class="spacer"></span><button class="btn sm" id="readall">Mark all read</button></div><div class="list" id="nlist"></div></div>
    <div class="card" style="margin-top:12px"><h2>Ready to grade</h2><div class="list" id="wlist"></div></div>`;
  $("#nlist").innerHTML = T.notifs.slice(0, 12).map((n) => `<div class="item ${n.ref_id ? "click" : ""}" data-ref="${n.ref_id || ""}">${n.read ? "" : '<span class="badge">new</span>'}<div style="flex:1">${esc(n.body)}</div><span class="small muted">${fmtTime(n.created_at)}</span></div>`).join("") || `<p class="muted">No notifications yet.</p>`;
  $$("#nlist .item.click").forEach((el) => el.onclick = () => openGrading(el.dataset.ref));
  $("#readall").onclick = async () => { await sb.from("notifications").update({ read: true }).eq("audience", "teachers").eq("read", false); loadNotifs().then(render); };
  $("#wlist").innerHTML = waiting.slice(0, 15).map((s) => {
    const a = T.assignments.find((x) => x.id === s.assignment_id), st = student(s.student_id);
    return `<div class="item click" data-id="${s.id}"><div style="flex:1"><div class="t">${esc(st?.full_name)}</div><div class="small muted">${esc(a?.title)} · ${st ? ordinal(st.grade) : ""}</div></div><span class="small muted">${fmtTime(s.turned_in_at)}</span></div>`;
  }).join("") || `<p class="muted">Nothing waiting.</p>`;
  $$("#wlist .item").forEach((el) => el.onclick = () => openGrading(el.dataset.id));
}

/* ---------------- Classes (grade level management) ---------------- */
function gradeSeg() { return `<div class="seg" id="gseg">${GRADES.map((g) => `<button data-g="${g}" class="${g === T.grade ? "on" : ""}">${ordinal(g)}</button>`).join("")}</div>`; }
function bindSeg(cb) { $$("#gseg button").forEach((b) => b.onclick = () => { T.grade = +b.dataset.g; cb(); }); }

function viewClasses(v) {
  const list = forGrade(T.grade), roster = T.students.filter((s) => s.grade === T.grade);
  v.innerHTML = `<h1>Classes</h1><p class="muted">Every assignment created or uploaded for each grade.</p>
    <div class="row" style="margin:14px 0">${gradeSeg()}<span class="spacer"></span><button class="btn primary" id="newA">New assignment</button></div>
    <div class="card"><table class="t"><thead><tr><th>Assignment</th><th>Type</th><th>Due</th><th>Turned in</th><th>Graded</th><th></th></tr></thead><tbody id="atb"></tbody></table></div>`;
  bindSeg(() => render());
  $("#newA").onclick = () => editAssignment(null);
  $("#atb").innerHTML = list.map((a) => {
    const subs = T.subs.filter((s) => s.assignment_id === a.id && roster.some((r) => r.id === s.student_id));
    const tin = subs.filter((s) => ["turned_in", "graded"].includes(s.status)).length, gr = subs.filter((s) => s.status === "graded").length;
    return `<tr class="click" data-id="${a.id}"><td><b>${esc(a.title)}</b>${a.is_default ? ' <span class="chip">Starter</span>' : ""}</td><td>${kindLabel(a.kind)}</td><td>${fmtDate(a.due_at) || "-"}</td><td>${tin}/${roster.length}</td><td>${gr}</td><td><button class="btn sm edit" data-id="${a.id}">Edit</button></td></tr>`;
  }).join("") || `<tr><td colspan="6" class="muted">No assignments for this grade yet.</td></tr>`;
  $$("#atb tr.click").forEach((tr) => tr.onclick = (e) => { if (e.target.classList.contains("edit")) return editAssignment(e.target.dataset.id); viewAssignment(tr.dataset.id); });
}

function viewAssignment(id) {
  const a = T.assignments.find((x) => x.id === id), v = $("#view");
  const roster = T.students.filter((s) => s.grade === T.grade);
  v.innerHTML = `<a href="#" id="back" class="small">&larr; ${ordinal(T.grade)} grade assignments</a>
    <h1 style="margin-top:10px">${esc(a.title)}</h1><p class="muted small">${kindLabel(a.kind)} · ${a.points} pts · Grades ${a.grades.map(ordinal).join(", ")}${a.due_at ? " · Due " + fmtTime(a.due_at) : ""}</p>
    <p style="white-space:pre-wrap">${esc(a.description)}</p>
    <div class="card"><table class="t"><thead><tr><th>Student</th><th>Status</th><th>Turned in</th><th>Score</th></tr></thead><tbody id="rtb"></tbody></table></div>`;
  $("#back").onclick = (e) => { e.preventDefault(); render(); };
  $("#rtb").innerHTML = roster.map((s) => { const sub = subOf(a.id, s.id); return `<tr class="click" data-s="${s.id}"><td>${esc(s.full_name)}</td><td>${statusChip(sub, a)}</td><td>${fmtTime(sub?.turned_in_at) || "-"}</td><td>${sub?.score ?? "-"}</td></tr>`; }).join("") || `<tr><td colspan="4" class="muted">No students in this grade yet.</td></tr>`;
  $$("#rtb tr").forEach((tr) => tr.onclick = () => { const sub = subOf(a.id, tr.dataset.s); sub ? openGrading(sub.id) : toast("This student hasn't started yet."); });
}

function editAssignment(id) {
  const a = id ? T.assignments.find((x) => x.id === id) : { title: "", description: "", kind: "code", grades: [T.grade], points: 100, starter_html: "", starter_css: "", starter_js: "", doc_url: "" };
  const due = a.due_at ? new Date(new Date(a.due_at) - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
  modal(`<h2>${id ? "Edit" : "New"} assignment</h2><form id="af" class="stack">
    <div><label class="f">Name</label><input class="input" name="title" required value="${esc(a.title)}"></div>
    <div><label class="f">Instructions</label><textarea class="input" name="description" rows="3">${esc(a.description)}</textarea></div>
    <div class="row"><div style="flex:1"><label class="f">Type</label><select class="input" name="kind">
      <option value="code" ${a.kind === "code" ? "selected" : ""}>Code (IDE)</option><option value="doc" ${a.kind === "doc" ? "selected" : ""}>Google Docs</option><option value="slides" ${a.kind === "slides" ? "selected" : ""}>Google Slides</option></select></div>
      <div style="width:110px"><label class="f">Points</label><input class="input" type="number" name="points" min="1" value="${a.points}"></div>
      <div style="flex:1"><label class="f">Due (optional)</label><input class="input" type="datetime-local" name="due" value="${due}"></div></div>
    <div><label class="f">Assign to grades</label><div class="row">${GRADES.map((g) => `<label class="row" style="gap:4px"><input type="checkbox" name="g" value="${g}" ${a.grades.includes(g) ? "checked" : ""}> ${ordinal(g)}</label>`).join("")}</div></div>
    <div id="docf"><label class="f">Google Docs / Slides link (students make a copy)</label><input class="input" name="doc_url" placeholder="https://docs.google.com/..." value="${esc(a.doc_url || "")}"></div>
    <div id="codef" class="stack"><div><label class="f">Starter HTML</label><textarea class="input" name="starter_html" rows="4" style="font-family:monospace">${esc(a.starter_html)}</textarea></div>
      <div><label class="f">Starter CSS</label><textarea class="input" name="starter_css" rows="3" style="font-family:monospace">${esc(a.starter_css)}</textarea></div>
      <div><label class="f">Starter JS</label><textarea class="input" name="starter_js" rows="3" style="font-family:monospace">${esc(a.starter_js)}</textarea></div></div>
    <div class="row">${id ? '<button type="button" class="btn danger" id="del">Delete</button>' : ""}<span class="spacer"></span><button type="button" class="btn" id="cancel">Cancel</button><button class="btn primary">${id ? "Save" : "Assign"}</button></div></form>`,
  (el, close) => {
    const f = $("#af", el), sync = () => { const k = f.kind.value; $("#docf", el).classList.toggle("hidden", k === "code"); $("#codef", el).classList.toggle("hidden", k !== "code"); };
    f.kind.onchange = sync; sync();
    $("#cancel", el).onclick = close;
    if (id) $("#del", el).onclick = async () => { if (!confirm("Delete this assignment and all its submissions?")) return; const { error } = await sb.from("assignments").delete().eq("id", id); if (error) return err(error); close(); await loadAssignments(); await loadSubs(); render(); };
    f.onsubmit = async (e) => {
      e.preventDefault(); const d = new FormData(f);
      const grades = d.getAll("g").map(Number); if (!grades.length) return toast("Pick at least one grade.");
      const row = { title: d.get("title").trim(), description: d.get("description"), kind: d.get("kind"), points: +d.get("points") || 100, grades,
        due_at: d.get("due") ? new Date(d.get("due")).toISOString() : null,
        doc_url: d.get("kind") === "code" ? null : d.get("doc_url").trim(),
        starter_html: d.get("starter_html"), starter_css: d.get("starter_css"), starter_js: d.get("starter_js") };
      if (row.kind !== "code" && !/^https:\/\/(docs|drive)\.google\.com\//.test(row.doc_url)) return toast("Paste a Google Docs or Slides link.");
      const q = id ? sb.from("assignments").update(row).eq("id", id) : sb.from("assignments").insert({ ...row, created_by: T.user.id });
      const { error } = await q; if (error) return err(error);
      toast(id ? "Saved" : "Assigned to " + grades.map(ordinal).join(", ") + " grade"); close(); await loadAssignments(); render();
    };
  });
}

/* ---------------- Grading ---------------- */
async function openGrading(subId) {
  const { data: sub, error } = await sb.from("submissions").select("*").eq("id", subId).maybeSingle();
  if (error || !sub) return toast("Submission not found.");
  const a = T.assignments.find((x) => x.id === sub.assignment_id), st = student(sub.student_id);
  let ide = null;
  const close = modal(`<div class="row"><h2 style="margin:0">${esc(st?.full_name)} · ${esc(a?.title)}</h2><span class="spacer"></span>${statusChip(sub, a)}</div>
    <p class="small muted">${st ? ordinal(st.grade) + " grade · " : ""}${sub.turned_in_at ? "Turned in " + fmtTime(sub.turned_in_at) : "Not turned in yet"}</p>
    <div id="gwork"></div>
    <form id="gf" class="stack" style="margin-top:12px">
      <div class="row"><div style="width:140px"><label class="f">Score (out of ${a?.points})</label><input class="input" type="number" name="score" step="0.5" min="0" value="${sub.score ?? ""}"></div></div>
      <div><label class="f">Feedback</label><textarea class="input" name="feedback" rows="3">${esc(sub.feedback || "")}</textarea></div>
      <div class="row"><button type="button" class="btn" id="msg">Message student</button><span class="spacer"></span>
        <button type="button" class="btn" id="ret">Return to redo</button><button class="btn primary">Grade & return</button></div>
    </form>`, (el) => {
      el.style.maxWidth = "1100px";
      if (a?.kind === "code") ide = new IDE($("#gwork", el), { code: sub, readOnly: true });
      else $("#gwork", el).innerHTML = sub.link_url ? `<a class="btn" target="_blank" rel="noopener" href="${esc(sub.link_url)}">Open student's ${kindLabel(a?.kind)}</a>` : `<p class="muted">No link submitted.</p>`;
      const save = async (status) => {
        const f = new FormData($("#gf", el)); const score = f.get("score") === "" ? null : +f.get("score");
        if (status === "graded" && score == null) return toast("Enter a score.");
        const { error } = await sb.from("submissions").update({ status, score, feedback: f.get("feedback") }).eq("id", sub.id);
        if (error) return err(error);
        toast(status === "graded" ? "Graded and returned to the student." : "Returned to the student to redo.");
        ide && ide.destroy(); el.parentElement.remove(); await loadSubs(); render();
      };
      $("#ret", el).onclick = () => save("returned");
      $("#gf", el).onsubmit = (e) => { e.preventDefault(); save("graded"); };
      $("#msg", el).onclick = () => { ide && ide.destroy(); el.parentElement.remove(); T.dmWith = sub.student_id; go("messages"); };
    });
}

/* ---------------- Students ---------------- */
let sFilter = { grade: 0, q: "" };
function viewStudents(v) {
  v.innerHTML = `<h1>Students</h1><p class="muted small">Click a password to show it.</p>
    <div class="row" style="margin:14px 0"><div class="seg" id="sseg">${[0, ...GRADES].map((g) => `<button data-g="${g}" class="${g === sFilter.grade ? "on" : ""}">${g ? ordinal(g) : "All"}</button>`).join("")}</div>
    <span class="spacer"></span><input class="input" id="sq" placeholder="Search name or email" style="max-width:240px" value="${esc(sFilter.q)}"></div>
    <div class="card"><table class="t"><thead><tr><th>Name</th><th>Email</th><th>Password</th><th>Grade</th><th>Done</th><th>Missing</th><th>Status</th></tr></thead><tbody id="stb"></tbody></table></div>`;
  $$("#sseg button").forEach((b) => b.onclick = () => { sFilter.grade = +b.dataset.g; render(); });
  $("#sq").oninput = (e) => { sFilter.q = e.target.value; fill(); };
  function fill() {
    const q = sFilter.q.toLowerCase();
    const rows = T.students.filter((s) => (!sFilter.grade || s.grade === sFilter.grade) && (!q || (s.full_name + s.email).toLowerCase().includes(q)));
    $("#stb").innerHTML = rows.map((s) => { const r = studentReport(s); return `<tr class="click" data-id="${s.id}"><td><b>${esc(s.full_name)}</b></td><td>${esc(s.email)}</td><td>${pwCell(s.id)}</td><td>${s.grade ? ordinal(s.grade) : "-"}</td><td>${r.done.length}/${r.all.length}</td><td>${r.missing.length ? `<span class="chip bad">${r.missing.length}</span>` : "0"}</td><td>${studentStatus(s)}</td></tr>`; }).join("") || `<tr><td colspan="7" class="muted">No students found.</td></tr>`;
    $$("#stb .pw").forEach((x) => x.onclick = (e) => { e.stopPropagation(); x.textContent = x.textContent === "••••••" ? x.dataset.pw : "••••••"; });
    $$("#stb tr.click").forEach((tr) => tr.onclick = () => viewStudent(tr.dataset.id));
  }
  fill();
}
function pwCell(id) { const p = T.pw?.[id]; return p ? `<span class="pw click" data-pw="${esc(p)}" title="Click to show">••••••</span>` : `<span class="muted small">not saved yet</span>`; }
function studentReport(s) {
  const all = s.grade ? forGrade(s.grade) : [];
  const done = [], turned = [], missing = [], open = [];
  all.forEach((a) => {
    const sub = subOf(a.id, s.id);
    if (sub?.status === "graded") done.push(a);
    else if (sub?.status === "turned_in") { done.push(a); turned.push(a); }
    else if (a.due_at && new Date(a.due_at) < new Date()) missing.push(a);
    else open.push(a);
  });
  return { all, done, turned, missing, open };
}
function viewStudent(id) {
  const s = student(id); if (!s) return;
  const r = studentReport(s), v = $("#view");
  const to = s.timeout_until && new Date(s.timeout_until) > new Date();
  v.innerHTML = `<a href="#" id="back" class="small">&larr; All students</a>
    <div class="row" style="margin:10px 0 2px"><h1 style="margin:0">${esc(s.full_name)}</h1>${studentStatus(s)}</div>
    <p class="muted small">${esc(s.email)} · Password: ${T.pw?.[id] ? `<code>${esc(T.pw[id])}</code>` : "not saved yet"} · ${s.grade ? ordinal(s.grade) + " grade" : "No grade"} · Joined ${fmtDate(s.created_at)}${s.last_seen ? " · Last seen " + fmtTime(s.last_seen) : ""}</p>
    <div class="row" style="margin:12px 0"><button class="btn" id="dm">Message</button><button class="btn" id="watch">Watch live</button><button class="btn" id="reset">Send password reset</button>
      <select class="input" id="grade" style="width:auto">${GRADES.map((g) => `<option value="${g}" ${s.grade === g ? "selected" : ""}>Move to ${ordinal(g)}</option>`).join("")}</select></div>
    <div class="card"><h2>Account management</h2><div class="row">
      <button class="btn" data-act="kick">Kick (sign out)</button>
      ${to ? `<button class="btn" data-act="untimeout">End timeout</button>` : `<select class="input" id="mins" style="width:auto"><option value="5">5 min</option><option value="10" selected>10 min</option><option value="30">30 min</option><option value="60">1 hour</option><option value="1440">1 day</option></select><button class="btn" data-act="timeout">Timeout</button>`}
      ${s.locked ? `<button class="btn ok" data-act="unlock">Unlock device</button>` : `<button class="btn" data-act="lock">Lock device</button>`}
      ${s.status === "banned" ? `<button class="btn ok" data-act="unban">Unban</button>` : `<button class="btn danger" data-act="ban">Ban</button>`}
    </div><p class="small muted" style="margin:8px 0 0">Kick signs them out. Timeout blocks chat and messages. Lock covers the AI Club site on their device until you unlock it. Ban blocks their account.</p></div>
    <div class="grid" style="margin:12px 0"><div class="card stat"><b>${r.done.length}</b><span class="muted">Completed</span></div><div class="card stat"><b>${r.turned.length}</b><span class="muted">Turned in, not graded</span></div>
      <div class="card stat"><b>${r.missing.length}</b><span class="muted">Missing</span></div><div class="card stat"><b>${r.open.length}</b><span class="muted">Not submitted yet</span></div></div>
    <div class="card"><h2>Assignments</h2><table class="t"><thead><tr><th>Assignment</th><th>Status</th><th>Score</th></tr></thead><tbody>
      ${r.all.map((a) => { const sub = subOf(a.id, s.id); return `<tr class="${sub ? "click" : ""}" data-sub="${sub?.id || ""}"><td>${esc(a.title)}</td><td>${statusChip(sub, a)}</td><td>${sub?.score != null ? sub.score + "/" + a.points : "-"}</td></tr>`; }).join("")}
    </tbody></table></div>`;
  $("#back").onclick = (e) => { e.preventDefault(); render(); };
  $$("tr.click", v).forEach((tr) => tr.onclick = () => openGrading(tr.dataset.sub));
  $("#dm").onclick = () => { T.dmWith = id; go("messages"); };
  $("#watch").onclick = () => { go("live"); openWatch(id); };
  $("#reset").onclick = async () => {
    const { error } = await sb.auth.resetPasswordForEmail(s.email, { redirectTo: location.href.replace(/teacher\.html.*$/, "index.html") });
    error ? err(error) : toast("Password reset email sent to " + s.email);
  };
  $("#grade").onchange = async (e) => { const { error } = await sb.rpc("set_student_grade", { target: id, new_grade: +e.target.value }); if (error) return err(error); toast("Grade updated"); await loadStudents(); viewStudent(id); };
  $$("[data-act]", v).forEach((b) => b.onclick = async () => {
    const act = b.dataset.act;
    if (["ban", "lock", "kick"].includes(act) && !confirm(`${act[0].toUpperCase() + act.slice(1)} ${s.full_name}?`)) return;
    const { error } = await sb.rpc("moderate_student", { target: id, action: act, minutes: +($("#mins")?.value || 10) });
    if (error) return err(error);
    toast("Done: " + act); await loadStudents(); viewStudent(id);
  });
}

/* ---------------- Live dashboard ---------------- */
function onLive(row) {
  if (!row || !row.student_id) return;
  const prev = T.live[row.student_id]; T.live[row.student_id] = row; updateLiveBadge();
  if (T.view !== "live") return;
  if (T.watch === row.student_id) return updateWatch(row);
  if (!T.watch) {
    const card = $(`.live-card[data-id="${row.student_id}"]`);
    if (!card) return render();
    $(".lt", card).textContent = row.title || row.view;
    if (!prev || prev.html !== row.html || prev.css !== row.css || prev.js !== row.js) setMini(card, row);
  }
}
function setMini(card, row) {
  const has = row.html || row.css || row.js;
  $(".empty", card).classList.toggle("hidden", !!has);
  $("iframe", card).srcdoc = has ? buildDoc(row.html, row.css, row.js) : "";
}
function viewLive(v) {
  if (T.watch) return openWatch(T.watch);
  const online = T.students.filter((s) => isOnline(s.id));
  v.innerHTML = `<h1>Live Dashboard</h1><p class="muted small">See what students are building on AI Club right now. Click a student to watch, record or help.</p>
    <div class="row" style="margin:12px 0">${gradeFilter()}</div>
    <div class="live-grid" id="lg"></div>`;
  $$("#lseg button").forEach((b) => b.onclick = () => { T.liveGrade = +b.dataset.g; render(); });
  const list = online.filter((s) => !T.liveGrade || s.grade === T.liveGrade);
  $("#lg").innerHTML = list.map((s) => `<div class="live-card" data-id="${s.id}"><div class="lh"><span class="chip ok">Live</span><b>${esc(s.full_name)}</b><span class="spacer"></span><span class="small muted lt">${esc(T.live[s.id].title || T.live[s.id].view)}</span></div>
    <div class="frame"><iframe sandbox="allow-scripts" tabindex="-1"></iframe><div class="empty">Not coding right now</div></div></div>`).join("") || `<p class="muted">No students online right now.</p>`;
  $$(".live-card").forEach((c) => { setMini(c, T.live[c.dataset.id]); c.onclick = () => openWatch(c.dataset.id); });
}
function gradeFilter() { const g = T.liveGrade || 0; return `<div class="seg" id="lseg">${[0, ...GRADES].map((x) => `<button data-g="${x}" class="${x === g ? "on" : ""}">${x ? ordinal(x) : "All"}</button>`).join("")}</div>`; }

function openWatch(id) {
  T.watch = id; T.assist = false;
  const s = student(id), row = T.live[id] || { html: "", css: "", js: "" }, v = $("#view");
  v.innerHTML = `<a href="#" id="back" class="small">&larr; Live dashboard</a>
    <div class="row" style="margin:10px 0"><h1 style="margin:0">${esc(s?.full_name)}</h1><span id="wst">${isOnline(id) ? '<span class="chip ok">Live</span>' : '<span class="chip">Offline</span>'}</span>
      <span class="small muted" id="wtitle">${esc(row.title || row.view || "")}</span><span class="spacer"></span>
      <span class="rec hidden" id="recdot">REC</span><button class="btn" id="rec">Screen record</button>
      <button class="btn primary" id="assist">Start teacher assist</button></div>
    <div id="assistnote" class="banner hidden">Assist mode: you are controlling this student's code. Your edits appear on their screen as you type.</div>
    <div id="wbox"></div>`;
  $("#back").onclick = (e) => { e.preventDefault(); closeWatch(); render(); };
  $("#rec").onclick = toggleRecord;
  $("#assist").onclick = () => T.assist ? stopAssist(true) : startAssist();
  T.ide = new IDE($("#wbox"), { code: row, readOnly: true, full: true, onChange: onAssistEdit });
}
function updateWatch(row) {
  $("#wtitle") && ($("#wtitle").textContent = row.title || row.view);
  $("#wst") && ($("#wst").innerHTML = row.view === "offline" ? '<span class="chip">Offline</span>' : '<span class="chip ok">Live</span>');
  if (!T.ide) return;
  if (T.assist && Date.now() - T.lastTeacherEdit < 2500) return; // don't overwrite while the teacher is typing
  const c = T.ide.getCode();
  if (c.html !== row.html || c.css !== row.css || c.js !== row.js) T.ide.setCode(row);
}
async function startAssist() {
  const id = T.watch, c = T.ide.getCode();
  const { error } = await sb.from("assist_sessions").upsert({ student_id: id, active: true, teacher_name: T.profile.full_name, ...c, updated_at: new Date().toISOString() });
  if (error) return err(error);
  T.assist = true; T.ide.setReadOnly(false);
  $("#assist").textContent = "Stop assist"; $("#assistnote").classList.remove("hidden");
  toast("Assist started. The student can see that you're helping.");
}
let assistT = null;
function onAssistEdit(code) {
  if (!T.assist) return;
  T.lastTeacherEdit = Date.now();
  clearTimeout(assistT);
  assistT = setTimeout(() => sb.from("assist_sessions").upsert({ student_id: T.watch, active: true, teacher_name: T.profile.full_name, ...code, updated_at: new Date().toISOString() }).then(({ error }) => error && err(error)), 350);
}
function stopAssist(fromButton) {
  if (!T.assist || !T.watch) return;
  T.assist = false;
  sb.from("assist_sessions").update({ active: false, updated_at: new Date().toISOString() }).eq("student_id", T.watch).then(() => {});
  if (fromButton) { T.ide.setReadOnly(true); $("#assist").textContent = "Start teacher assist"; $("#assistnote").classList.add("hidden"); toast("Assist ended."); }
}
function closeWatch() {
  stopAssist(); if (T.recorder) toggleRecord();
  if (T.ide) { T.ide.destroy(); T.ide = null; }
  T.watch = null;
}
async function toggleRecord() {
  if (T.recorder) { T.recorder.stop(); return; }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser", frameRate: 15 }, audio: false, preferCurrentTab: true, selfBrowserSurface: "include" });
    const name = (student(T.watch)?.full_name || "student").replace(/\W+/g, "-");
    T.recChunks = [];
    const rec = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" : "video/webm" });
    rec.ondataavailable = (e) => e.data.size && T.recChunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(T.recChunks, { type: "video/webm" }), a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = `aiclub-${name}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.webm`; a.click();
      T.recorder = null; $("#recdot")?.classList.add("hidden"); if ($("#rec")) $("#rec").textContent = "Screen record";
      toast("Recording saved to your Downloads.");
    };
    stream.getVideoTracks()[0].onended = () => T.recorder && T.recorder.stop();
    rec.start(1000); T.recorder = rec;
    $("#recdot").classList.remove("hidden"); $("#rec").textContent = "Stop recording";
  } catch (e) { toast("Recording was cancelled or isn't allowed in this browser."); }
}

/* ---------------- Club Chat moderation ---------------- */
async function viewChat(v) {
  v.innerHTML = `<h1>Club Chat</h1><p class="muted small">Public student chat. You can post, remove messages, and time out or lock students.</p>
    <div class="seg" style="margin:10px 0" id="topics">${TOPICS.map((t) => `<button data-t="${t}" class="${t === T.topic ? "on" : ""}">${t === "javascript" ? "JS" : t === "ai" ? "AI" : t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
    <div class="card chat"><div class="msgs" id="msgs"></div><form id="cform"><input class="input" id="cinput" maxlength="1000" autocomplete="off" placeholder="Post as teacher"><button class="btn primary">Send</button></form></div>`;
  $$("#topics button").forEach((b) => b.onclick = () => { T.topic = b.dataset.t; viewChat(v); });
  $("#cform").onsubmit = async (e) => { e.preventDefault(); const body = $("#cinput").value.trim(); if (!body) return; $("#cinput").value = ""; const { error } = await sb.from("chat_messages").insert({ user_id: T.user.id, topic: T.topic, body }); if (error) err(error); };
  const { data } = await sb.from("chat_messages").select("*").eq("topic", T.topic).order("created_at", { ascending: false }).limit(100);
  $("#msgs").innerHTML = ""; (data || []).reverse().forEach(appendChat);
}
function appendChat(m) {
  const box = $("#msgs"); if (!box) return;
  const d = document.createElement("div");
  d.className = "msg" + (m.user_id === T.user.id ? " me" : "") + (m.deleted ? " deleted" : "");
  d.innerHTML = `<div class="who"><b>${esc(m.author_name)}</b>${m.author_role === "teacher" ? ' <span class="chip info">Teacher</span>' : ""} · ${fmtTime(m.created_at)}
    ${m.deleted ? " · removed" : ` <a href="#" class="rm small">Remove</a>`}${m.author_role !== "teacher" ? ` · <a href="#" class="who-s small">Manage</a>` : ""}</div>${esc(m.body)}`;
  const rm = $(".rm", d); if (rm) rm.onclick = async (e) => { e.preventDefault(); const { error } = await sb.from("chat_messages").update({ deleted: true }).eq("id", m.id); if (error) return err(error); d.classList.add("deleted"); rm.remove(); };
  const ws = $(".who-s", d); if (ws) ws.onclick = (e) => { e.preventDefault(); T.view = "students"; $$(".side a.nav").forEach((a) => a.classList.toggle("on", a.dataset.v === "students")); viewStudent(m.user_id); };
  box.appendChild(d); box.scrollTop = box.scrollHeight;
}

/* ---------------- Messages (private DMs with students) ---------------- */
async function viewMessages(v) {
  v.innerHTML = `<h1>Messages</h1><p class="muted small">Private messages with students about assignments and grades.</p>
    <div class="split" style="margin-top:12px"><div class="card" style="max-height:calc(100vh - 170px);overflow:auto"><input class="input" id="dq" placeholder="Find a student" style="margin-bottom:8px"><div class="list" id="slist"></div></div>
    <div class="card chat"><div class="row" id="dhead"></div><div class="msgs" id="dms"><p class="muted">Pick a student.</p></div>
    <form id="dform" class="hidden"><input class="input" id="dinput" maxlength="2000" autocomplete="off" placeholder="Write a private message"><button class="btn primary">Send</button></form></div></div>`;
  const { data: unread } = await sb.from("direct_messages").select("sender_id").eq("recipient_id", T.user.id).is("read_at", null);
  const uc = {}; (unread || []).forEach((r) => uc[r.sender_id] = (uc[r.sender_id] || 0) + 1);
  const fill = () => {
    const q = $("#dq").value.toLowerCase();
    const list = T.students.filter((s) => !q || s.full_name.toLowerCase().includes(q)).sort((a, b) => (uc[b.id] || 0) - (uc[a.id] || 0));
    $("#slist").innerHTML = list.map((s) => `<div class="item click" data-id="${s.id}"><div style="flex:1"><div class="t">${esc(s.full_name)}</div><div class="small muted">${s.grade ? ordinal(s.grade) : ""}</div></div>${uc[s.id] ? `<span class="badge">${uc[s.id]}</span>` : ""}</div>`).join("");
    $$("#slist .item").forEach((el) => el.onclick = () => openDm(el.dataset.id));
  };
  $("#dq").oninput = fill; fill();
  $("#dform").onsubmit = async (e) => {
    e.preventDefault(); const body = $("#dinput").value.trim(); if (!body || !T.dmWith) return; $("#dinput").value = "";
    const { data, error } = await sb.from("direct_messages").insert({ sender_id: T.user.id, recipient_id: T.dmWith, body }).select().single();
    if (error) return err(error); appendDm(data);
  };
  if (T.dmWith) openDm(T.dmWith);
}
async function openDm(sid) {
  T.dmWith = sid; const s = student(sid);
  $$("#slist .item").forEach((el) => el.style.background = el.dataset.id === sid ? "var(--accent-soft)" : "");
  $("#dhead").innerHTML = `<b>${esc(s?.full_name)}</b><span class="small muted">${esc(s?.email || "")}</span>`;
  $("#dform").classList.remove("hidden");
  const me = T.user.id;
  const { data } = await sb.from("direct_messages").select("*").or(`and(sender_id.eq.${me},recipient_id.eq.${sid}),and(sender_id.eq.${sid},recipient_id.eq.${me})`).order("created_at").limit(300);
  $("#dms").innerHTML = ""; (data || []).forEach(appendDm); markDmRead(sid);
}
function appendDm(m) {
  const box = $("#dms"); if (!box) return;
  const mine = m.sender_id === T.user.id, d = document.createElement("div");
  d.className = "msg" + (mine ? " me" : "");
  d.innerHTML = `<div class="who"><b>${mine ? "You" : esc(student(m.sender_id)?.full_name || "Student")}</b> · ${fmtTime(m.created_at)}</div>${esc(m.body)}`;
  box.appendChild(d); box.scrollTop = box.scrollHeight;
}
async function markDmRead(from) { await sb.from("direct_messages").update({ read_at: new Date().toISOString() }).eq("recipient_id", T.user.id).eq("sender_id", from).is("read_at", null); countUnread(); }

/* ---------------- Teacher Room (teachers only) ---------------- */
async function viewTeachers(v) {
  v.innerHTML = `<h1>Teacher Room</h1><p class="muted small">Private chat for teachers only. Students can't see this.</p>
    <div class="card chat" style="margin-top:12px"><div class="msgs" id="tmsgs"></div><form id="tform"><input class="input" id="tinput" maxlength="2000" autocomplete="off" placeholder="Message teachers"><button class="btn primary">Send</button></form></div>`;
  $("#tform").onsubmit = async (e) => { e.preventDefault(); const body = $("#tinput").value.trim(); if (!body) return; $("#tinput").value = ""; const { error } = await sb.from("teacher_chat").insert({ user_id: T.user.id, body }); if (error) err(error); };
  const { data } = await sb.from("teacher_chat").select("*").order("created_at", { ascending: false }).limit(150);
  (data || []).reverse().forEach(appendTChat);
}
function appendTChat(m) {
  const box = $("#tmsgs"); if (!box) return;
  const d = document.createElement("div"); d.className = "msg" + (m.user_id === T.user.id ? " me" : "");
  d.innerHTML = `<div class="who"><b>${esc(m.author_name)}</b> · ${fmtTime(m.created_at)}</div>${esc(m.body)}`;
  box.appendChild(d); box.scrollTop = box.scrollHeight;
}

window.addEventListener("beforeunload", () => stopAssist());
boot();
