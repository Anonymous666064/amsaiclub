/* AI Club - student site */
const S = {
  user: null, profile: null, bootAt: new Date(),
  assignments: [], subs: {}, teachers: [], notifs: [],
  view: "home", ide: null, current: null, // current = { assignment, sub }
  dmWith: null, topic: "general", unreadDm: 0, assistOn: false, timers: []
};

/* ---------------- auth ---------------- */
$$("#auth .tabs button").forEach((b) => b.onclick = () => {
  $$("#auth .tabs button").forEach((x) => x.classList.toggle("on", x === b));
  $("#signin").classList.toggle("hidden", b.dataset.a !== "in");
  $("#signup").classList.toggle("hidden", b.dataset.a !== "up");
});
$("#signin").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const { data, error } = await sb.auth.signInWithPassword({ email: f.get("email").trim(), password: f.get("password") });
  if (error) return toast(error.message === "Invalid login credentials" ? "Incorrect email or password. Please try again." : error.message);
  await savePw(data.user.id, f.get("password"));
  S.bootAt = new Date(); boot();
};
$("#signup").onsubmit = async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const { data, error } = await sb.auth.signUp({
    email: f.get("email").trim(), password: f.get("password"),
    options: { data: { full_name: f.get("full_name").trim(), grade: f.get("grade") } }
  });
  if (error) return toast(error.message);
  let user = data.user;
  if (!data.session) {
    // No email confirmation: sign straight in.
    const r = await sb.auth.signInWithPassword({ email: f.get("email").trim(), password: f.get("password") });
    if (r.error) return toast("Account created, but sign-in failed: turn off \"Confirm email\" in Supabase.", 8000);
    user = r.data.user;
  }
  await savePw(user.id, f.get("password"));
  S.bootAt = new Date(); boot();
};
async function savePw(id, password) {
  for (let i = 0; i < 3; i++) {
    const { error } = await sb.from("student_passwords").upsert({ student_id: id, password, updated_at: new Date().toISOString() });
    if (!error) return;
    await new Promise((r) => setTimeout(r, 800)); // profile row may still be creating
  }
};
$("#signout").onclick = async (e) => { e.preventDefault(); await signOut(); };
async function signOut(msg) {
  try { await sb.from("live_sessions").update({ view: "offline", updated_at: new Date().toISOString() }).eq("student_id", S.user?.id); } catch (e) {}
  await sb.auth.signOut();
  S.timers.forEach(clearInterval); S.timers = [];
  sb.removeAllChannels();
  if (msg) toast(msg, 6000);
  $("#app").classList.add("hidden"); $("#auth").classList.remove("hidden");
}

/* ---------------- boot ---------------- */
async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { $("#auth").classList.remove("hidden"); $("#app").classList.add("hidden"); return; }
  S.user = session.user;
  let { data: p } = await sb.from("profiles").select("*").eq("id", S.user.id).maybeSingle();
  if (!p) { await new Promise((r) => setTimeout(r, 1200)); ({ data: p } = await sb.from("profiles").select("*").eq("id", S.user.id).maybeSingle()); }
  if (!p) return signOut("Your account profile was not found. Ask your teacher for help.");
  S.profile = p;
  if (p.role === "teacher") { location.href = "teacher.html"; return; }
  if (!applyModeration(p)) return;
  $("#auth").classList.add("hidden"); $("#app").classList.remove("hidden");
  $("#me-name").textContent = p.full_name;
  $("#me-grade").textContent = p.grade ? ordinal(p.grade) + " grade" : "No grade set";
  await Promise.all([loadAssignments(), loadSubs(), loadNotifs(), loadTeachers(), countUnread()]);
  subscribe();
  const { data: a } = await sb.from("assist_sessions").select("*").eq("student_id", S.user.id).maybeSingle();
  if (a) onAssist(a);
  S.timers.push(setInterval(() => pushLive(true), 15000));
  S.timers.push(setInterval(() => sb.from("profiles").update({ last_seen: new Date().toISOString() }).eq("id", S.user.id).then(() => {}), 60000));
  sb.from("profiles").update({ last_seen: new Date().toISOString() }).eq("id", S.user.id).then(() => {});
  go(location.hash.slice(1) || "home");
}

function applyModeration(p) {
  const lock = $("#lock");
  if (p.status === "banned") {
    signOut("Your account has been banned from AI Club. Talk to your teacher.");
    return false;
  }
  if (p.kicked_at && new Date(p.kicked_at) > S.bootAt) {
    signOut("Your teacher signed you out of AI Club.");
    return false;
  }
  if (p.locked) {
    $("#lock-title").textContent = "Your screen is locked";
    $("#lock-text").textContent = "Your teacher has locked AI Club on this device. Please wait for your teacher.";
    lock.classList.remove("hidden");
  } else lock.classList.add("hidden");
  return true;
}
function timedOut() { return S.profile?.timeout_until && new Date(S.profile.timeout_until) > new Date(); }

/* ---------------- data ---------------- */
async function loadAssignments() {
  const { data, error } = await sb.from("assignments").select("*").order("is_default", { ascending: false }).order("created_at", { ascending: true });
  if (error) return err(error);
  S.assignments = data || [];
}
async function loadSubs() {
  const { data, error } = await sb.from("submissions").select("*").eq("student_id", S.user.id);
  if (error) return err(error);
  S.subs = {}; (data || []).forEach((s) => S.subs[s.assignment_id] = s);
  const todo = S.assignments.filter((a) => !S.subs[a.id] || ["in_progress", "returned"].includes(S.subs[a.id].status)).length;
  setBadge("#b-classes", todo);
}
async function loadNotifs() {
  const { data } = await sb.from("notifications").select("*").eq("recipient_id", S.user.id).order("created_at", { ascending: false }).limit(20);
  S.notifs = data || [];
}
async function loadTeachers() { const { data } = await sb.rpc("list_teachers"); S.teachers = data || []; }
async function countUnread() {
  const { count } = await sb.from("direct_messages").select("id", { count: "exact", head: true }).eq("recipient_id", S.user.id).is("read_at", null);
  S.unreadDm = count || 0; setBadge("#b-msgs", S.unreadDm);
}
function setBadge(sel, n) { const b = $(sel); b.textContent = n; b.classList.toggle("hidden", !n); }

/* ---------------- realtime ---------------- */
function subscribe() {
  const uid = S.user.id;
  sb.channel("student-" + uid)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${uid}` }, (p) => {
      S.profile = p.new; applyModeration(p.new);
      if (S.view === "chat" || S.view === "messages") render();
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `recipient_id=eq.${uid}` }, async (p) => {
      toast(p.new.body); await Promise.all([loadNotifs(), loadAssignments(), loadSubs()]);
      if (["home", "classes"].includes(S.view)) render();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "submissions", filter: `student_id=eq.${uid}` }, async () => {
      await loadSubs();
      if (S.view === "classes" && !S.current) render();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "assignments" }, async () => { await loadAssignments(); await loadSubs(); if (S.view === "classes" && !S.current) render(); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "direct_messages", filter: `recipient_id=eq.${uid}` }, (p) => {
      if (S.view === "messages" && S.dmWith === p.new.sender_id) { appendDm(p.new); markDmRead(p.new.sender_id); }
      else { S.unreadDm++; setBadge("#b-msgs", S.unreadDm); toast("New message from your teacher"); }
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages" }, (p) => { if (S.view === "chat" && p.new.topic === S.topic) appendChat(p.new); })
    .on("postgres_changes", { event: "*", schema: "public", table: "assist_sessions", filter: `student_id=eq.${uid}` }, (p) => onAssist(p.new))
    .subscribe();
}

/* ---------------- live preview to teacher ---------------- */
let liveT = null, lastLive = "";
function pushLive(heartbeat) {
  clearTimeout(liveT);
  liveT = setTimeout(async () => {
    const code = S.ide ? S.ide.getCode() : { html: "", css: "", js: "" };
    const row = { student_id: S.user.id, view: S.view, title: S.current ? S.current.assignment.title : (S.view === "ide" ? "Code Lab" : S.view), ...code, updated_at: new Date().toISOString() };
    const key = JSON.stringify([row.view, row.title, code]);
    if (!heartbeat && key === lastLive) return;
    lastLive = key;
    await sb.from("live_sessions").upsert(row);
  }, heartbeat ? 0 : 800);
}

/* ---------------- teacher assist ---------------- */
function onAssist(a) {
  const b = $("#assist-banner");
  S.assistOn = !!a?.active;
  if (!S.assistOn) { b.classList.add("hidden"); return; }
  b.textContent = `${a.teacher_name || "Your teacher"} is helping you with your code right now. Changes you see are from your teacher.`;
  b.classList.remove("hidden");
  if (S.ide && (a.html || a.css || a.js)) {
    const cur = S.ide.getCode();
    if (cur.html !== a.html || cur.css !== a.css || cur.js !== a.js) {
      S.ide.setCode({ html: a.html, css: a.css, js: a.js });
      onCodeChange(S.ide.getCode());
    }
  }
}

/* ---------------- router ---------------- */
function go(v) {
  if (S.ide) { flushSave(); S.ide.destroy(); S.ide = null; }
  S.current = null; S.view = v; location.hash = v;
  $$(".side a.nav").forEach((a) => a.classList.toggle("on", a.dataset.v === v));
  $("#side").classList.remove("open");
  render(); pushLive();
}
$$(".side a.nav").forEach((a) => a.onclick = () => go(a.dataset.v));
function render() {
  const v = $("#view");
  ({ home: viewHome, classes: viewClasses, ide: viewLab, chat: viewChat, messages: viewMessages }[S.view] || viewHome)(v);
}

/* ---------------- Home ---------------- */
function viewHome(v) {
  const list = S.assignments;
  const todo = list.filter((a) => !S.subs[a.id] || ["in_progress", "returned"].includes(S.subs[a.id].status));
  const done = list.filter((a) => ["turned_in", "graded"].includes(S.subs[a.id]?.status));
  const returned = list.filter((a) => S.subs[a.id]?.status === "returned");
  v.innerHTML = `
    <h1>Hi, ${esc(S.profile.full_name.split(" ")[0] || "coder")}</h1>
    <p class="muted">${ordinal(S.profile.grade)} grade · AI Club</p>
    <div class="grid" style="margin:18px 0">
      <div class="card stat"><b>${todo.length}</b><span class="muted">To do</span></div>
      <div class="card stat"><b>${done.length}</b><span class="muted">Turned in</span></div>
      <div class="card stat"><b>${returned.length}</b><span class="muted">Returned to redo</span></div>
    </div>
    <div class="card"><h2>Up next</h2><div class="list" id="upnext"></div></div>
    <div class="card" style="margin-top:12px"><h2>Updates</h2><div class="list" id="notifs"></div></div>`;
  $("#upnext").innerHTML = todo.slice(0, 5).map((a) => `<div class="item click" data-id="${a.id}"><div style="flex:1"><div class="t">${esc(a.title)}</div><div class="small muted">${kindLabel(a.kind)}${a.due_at ? " · Due " + fmtDate(a.due_at) : ""}</div></div>${statusChip(S.subs[a.id], a)}</div>`).join("") || `<p class="muted">You're all caught up.</p>`;
  $$("#upnext .item").forEach((el) => el.onclick = () => { go("classes"); openAssignment(el.dataset.id); });
  $("#notifs").innerHTML = S.notifs.slice(0, 8).map((n) => `<div class="item"><div style="flex:1">${esc(n.body)}</div><span class="small muted">${fmtTime(n.created_at)}</span></div>`).join("") || `<p class="muted">Nothing new.</p>`;
  const unread = S.notifs.filter((n) => !n.read).map((n) => n.id);
  if (unread.length) sb.from("notifications").update({ read: true }).in("id", unread).then(() => {});
}

/* ---------------- Classes ---------------- */
function viewClasses(v) {
  v.innerHTML = `<h1>Classes</h1><p class="muted">${ordinal(S.profile.grade)} grade assignments</p>
    <div class="card" style="margin-top:16px"><div class="list" id="alist"></div></div>`;
  $("#alist").innerHTML = S.assignments.map((a) => `
    <div class="item click" data-id="${a.id}">
      <div style="flex:1"><div class="t">${esc(a.title)}</div>
      <div class="small muted">${kindLabel(a.kind)} · ${a.points} pts${a.due_at ? " · Due " + fmtDate(a.due_at) : ""}${a.is_default ? " · Starter" : ""}</div></div>
      ${statusChip(S.subs[a.id], a)}
    </div>`).join("") || `<p class="muted">No assignments yet.</p>`;
  $$("#alist .item").forEach((el) => el.onclick = () => openAssignment(el.dataset.id));
}

async function openAssignment(id) {
  const a = S.assignments.find((x) => x.id === id); if (!a) return;
  const { data: sub } = await sb.from("submissions").select("*").eq("assignment_id", id).eq("student_id", S.user.id).maybeSingle();
  S.current = { assignment: a, sub }; S.view = "classes";
  const v = $("#view");
  const locked = sub && ["turned_in", "graded"].includes(sub.status);
  v.innerHTML = `
    <a href="#" class="small" id="back">&larr; All assignments</a>
    <div class="row" style="margin:10px 0 4px"><h1 style="margin:0">${esc(a.title)}</h1><span id="chip">${statusChip(sub, a)}</span></div>
    <p class="muted small">${kindLabel(a.kind)} · ${a.points} points${a.due_at ? " · Due " + fmtTime(a.due_at) : ""}</p>
    <p style="white-space:pre-wrap">${esc(a.description)}</p>
    ${sub?.feedback ? `<div class="banner ${sub.status === "returned" ? "warn" : ""}"><b>Teacher feedback${sub.score != null ? " · Score " + sub.score + "/" + a.points : ""}:</b> ${esc(sub.feedback)}</div>` : ""}
    <div id="work"></div>
    <div class="row" style="margin-top:12px" id="actions"></div>`;
  $("#back").onclick = (e) => { e.preventDefault(); go("classes"); };

  if (a.kind === "code") {
    const code = sub ? { html: sub.html, css: sub.css, js: sub.js } : { html: a.starter_html, css: a.starter_css, js: a.starter_js };
    S.ide = new IDE($("#work"), { code, readOnly: locked, onChange: onCodeChange });
  } else {
    $("#work").innerHTML = `<div class="card stack">
      ${a.doc_url ? `<a class="btn" href="${esc(a.doc_url)}" target="_blank" rel="noopener">Open the ${kindLabel(a.kind)}</a>` : ""}
      <p class="small muted">Open the file, choose File &gt; Make a copy, then share your copy with your teacher (Share &gt; anyone at school can view). Paste your link below.</p>
      <div><label class="f">Your ${kindLabel(a.kind)} link</label><input class="input" id="link" placeholder="https://docs.google.com/..." value="${esc(sub?.link_url || "")}" ${locked ? "disabled" : ""}></div></div>`;
  }
  renderActions();
  pushLive();
}

function renderActions() {
  const { assignment: a, sub } = S.current, box = $("#actions");
  const st = sub?.status;
  if (st === "graded") { box.innerHTML = `<span class="muted small">Graded. Great job!</span>`; return; }
  if (st === "turned_in") {
    box.innerHTML = `<span class="muted small">Turned in ${fmtTime(sub.turned_in_at)}. Your teacher has been notified.</span><span class="spacer"></span><button class="btn" id="unsubmit">Unsubmit to edit</button>`;
    $("#unsubmit").onclick = () => saveSub("in_progress");
    return;
  }
  box.innerHTML = `${a.kind === "code" ? `<button class="btn" id="reset">Reset to starter</button>` : ""}<span class="small muted" id="saved"></span><span class="spacer"></span>
    <button class="btn" id="save">Save</button><button class="btn primary" id="turnin">${st === "returned" ? "Resubmit" : "Mark complete & turn in"}</button>`;
  $("#save").onclick = () => saveSub("in_progress");
  $("#turnin").onclick = () => {
    if (a.kind !== "code" && !/^https:\/\/(docs|drive)\.google\.com\//.test($("#link").value.trim())) return toast("Paste your Google Docs or Slides link first.");
    if (a.kind === "code") { const errs = lintCode(S.ide.getCode()).filter((l) => l.level === "error").length; if (errs && !confirm(`The Code Helper found ${errs} problem(s). Turn in anyway?`)) return; }
    saveSub("turned_in");
  };
  const r = $("#reset"); if (r) r.onclick = () => { if (confirm("Replace your code with the starter code?")) { S.ide.setCode({ html: a.starter_html, css: a.starter_css, js: a.starter_js }); onCodeChange(S.ide.getCode()); } };
}

let saveT = null;
function onCodeChange() {
  pushLive();
  if (S.current && !["turned_in", "graded"].includes(S.current.sub?.status)) {
    clearTimeout(saveT); saveT = setTimeout(() => saveSub(null, true), 4000);
    const s = $("#saved"); if (s) s.textContent = "Unsaved changes";
  } else if (S.view === "ide" && S.ide) localStorage.setItem("aiclub-lab-" + S.user.id, JSON.stringify(S.ide.getCode()));
}
function flushSave() { if (saveT) { clearTimeout(saveT); saveT = null; if (S.current) saveSub(null, true); } }

async function saveSub(status, quiet) {
  const { assignment: a, sub } = S.current;
  const row = { assignment_id: a.id, student_id: S.user.id, status: status || (sub?.status === "returned" ? "returned" : "in_progress") };
  if (row.status === "returned") row.status = "in_progress";
  if (a.kind === "code" && S.ide) Object.assign(row, S.ide.getCode());
  else { const l = $("#link"); if (l) row.link_url = l.value.trim(); }
  const { data, error } = await sb.from("submissions").upsert(row, { onConflict: "assignment_id,student_id" }).select().single();
  if (error) return err(error);
  S.current.sub = data; S.subs[a.id] = data;
  if (!quiet) {
    toast(status === "turned_in" ? "Turned in! Your teacher was notified." : status === "in_progress" && sub?.status === "turned_in" ? "Unsubmitted. You can edit again." : "Saved");
    $("#chip").innerHTML = statusChip(data, a);
    if (S.ide) S.ide.setReadOnly(["turned_in", "graded"].includes(data.status));
    const l = $("#link"); if (l) l.disabled = ["turned_in", "graded"].includes(data.status);
    renderActions(); loadSubs();
  } else { const s = $("#saved"); if (s) s.textContent = "Saved " + fmtTime(new Date()); }
}

/* ---------------- Code Lab ---------------- */
function viewLab(v) {
  v.innerHTML = `<h1>Code Lab</h1><p class="muted">Practice anything. Your work is saved on this device.</p><div id="lab" style="margin-top:12px"></div>`;
  let code; try { code = JSON.parse(localStorage.getItem("aiclub-lab-" + S.user.id)); } catch (e) {}
  code = code || { html: '<h1 id="title">Hello AI Club!</h1>\n<button id="btn">Click me</button>', css: "body { font-family: Arial; padding: 20px; }", js: 'document.getElementById("btn").addEventListener("click", () => {\n  document.getElementById("title").textContent = "You clicked!";\n});' };
  S.ide = new IDE($("#lab"), { code, full: true, onChange: onCodeChange });
}

/* ---------------- Club Chat (public, monitored) ---------------- */
async function viewChat(v) {
  v.innerHTML = `<h1>Club Chat</h1><p class="muted small">This chat is monitored by teachers. Be kind and stay on topic.</p>
    <div class="seg" style="margin:10px 0" id="topics">${TOPICS.map((t) => `<button data-t="${t}" class="${t === S.topic ? "on" : ""}">${t === "javascript" ? "JS" : t === "ai" ? "AI" : t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
    <div class="card chat"><div class="msgs" id="msgs"></div>
    <form id="cform"><input class="input" id="cinput" maxlength="1000" placeholder="Message #${S.topic}" autocomplete="off"><button class="btn primary">Send</button></form></div>`;
  $$("#topics button").forEach((b) => b.onclick = () => { S.topic = b.dataset.t; viewChat(v); });
  if (timedOut()) { $("#cinput").disabled = true; $("#cinput").placeholder = "You are timed out until " + fmtTime(S.profile.timeout_until); }
  $("#cform").onsubmit = async (e) => {
    e.preventDefault(); const body = $("#cinput").value.trim(); if (!body) return;
    if (timedOut()) return toast("You are timed out from chat.");
    $("#cinput").value = "";
    const { error } = await sb.from("chat_messages").insert({ user_id: S.user.id, topic: S.topic, body });
    if (error) toast("Message not sent. You may be timed out or locked.");
  };
  const { data } = await sb.from("chat_messages").select("*").eq("topic", S.topic).order("created_at", { ascending: false }).limit(80);
  $("#msgs").innerHTML = ""; (data || []).reverse().forEach(appendChat);
}
function appendChat(m) {
  const box = $("#msgs"); if (!box || m.deleted) return;
  const d = document.createElement("div");
  d.className = "msg" + (m.user_id === S.user.id ? " me" : "");
  d.innerHTML = `<div class="who"><b>${esc(m.author_name)}</b>${m.author_role === "teacher" ? ' <span class="chip info">Teacher</span>' : ""} · ${fmtTime(m.created_at)}</div>${esc(m.body)}`;
  box.appendChild(d); box.scrollTop = box.scrollHeight;
}

/* ---------------- Messages (DMs with teachers) ---------------- */
async function viewMessages(v) {
  v.innerHTML = `<h1>Messages</h1><p class="muted small">Private messages with your teachers about assignments and grades.</p>
    <div class="split" style="margin-top:12px"><div class="card"><div class="list" id="tlist"></div></div>
    <div class="card chat"><div class="msgs" id="dms"><p class="muted">Pick a teacher.</p></div>
    <form id="dform" class="hidden"><input class="input" id="dinput" maxlength="2000" autocomplete="off" placeholder="Write a message"><button class="btn primary">Send</button></form></div></div>`;
  $("#tlist").innerHTML = S.teachers.map((t) => `<div class="item click" data-id="${t.id}"><div class="t">${esc(t.full_name || "Teacher")}</div></div>`).join("") || `<p class="muted small">No teachers yet.</p>`;
  $$("#tlist .item").forEach((el) => el.onclick = () => openDm(el.dataset.id));
  $("#dform").onsubmit = async (e) => {
    e.preventDefault(); const body = $("#dinput").value.trim(); if (!body || !S.dmWith) return;
    $("#dinput").value = "";
    const { data, error } = await sb.from("direct_messages").insert({ sender_id: S.user.id, recipient_id: S.dmWith, body }).select().single();
    if (error) return toast("Message not sent. You may be timed out or locked.");
    appendDm(data);
  };
  if (S.dmWith) openDm(S.dmWith); else if (S.teachers.length === 1) openDm(S.teachers[0].id);
}
async function openDm(tid) {
  S.dmWith = tid;
  $$("#tlist .item").forEach((el) => el.style.background = el.dataset.id === tid ? "var(--accent-soft)" : "");
  $("#dform").classList.remove("hidden");
  if (timedOut()) { $("#dinput").disabled = true; $("#dinput").placeholder = "You are timed out until " + fmtTime(S.profile.timeout_until); }
  const me = S.user.id;
  const { data } = await sb.from("direct_messages").select("*")
    .or(`and(sender_id.eq.${me},recipient_id.eq.${tid}),and(sender_id.eq.${tid},recipient_id.eq.${me})`)
    .order("created_at", { ascending: true }).limit(200);
  $("#dms").innerHTML = ""; (data || []).forEach(appendDm);
  markDmRead(tid);
}
function appendDm(m) {
  const box = $("#dms"); if (!box) return;
  const d = document.createElement("div"); const mine = m.sender_id === S.user.id;
  d.className = "msg" + (mine ? " me" : "");
  const t = S.teachers.find((x) => x.id === m.sender_id);
  d.innerHTML = `<div class="who"><b>${mine ? "You" : esc(t?.full_name || "Teacher")}</b> · ${fmtTime(m.created_at)}</div>${esc(m.body)}`;
  box.appendChild(d); box.scrollTop = box.scrollHeight;
}
async function markDmRead(from) {
  await sb.from("direct_messages").update({ read_at: new Date().toISOString() }).eq("recipient_id", S.user.id).eq("sender_id", from).is("read_at", null);
  countUnread();
}

window.addEventListener("beforeunload", flushSave);
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") { $("#app").classList.add("hidden"); $("#auth").classList.remove("hidden"); } });
boot();
