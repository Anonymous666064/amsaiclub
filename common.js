/* AI Club - shared code: Supabase client, helpers, IDE + Code Helper */
(function () {
  const C = window.AICLUB_CONFIG || {};
  window.sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true }
  });
})();

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const GRADES = [6, 7, 8];
const TOPICS = ["general", "html", "css", "javascript", "ai", "help"];

function toast(msg, ms = 3500) {
  let box = $(".toast");
  if (!box) { box = document.createElement("div"); box.className = "toast"; document.body.appendChild(box); }
  const d = document.createElement("div"); d.textContent = msg; box.appendChild(d);
  setTimeout(() => d.remove(), ms);
}
function fmtTime(t) {
  if (!t) return "";
  const d = new Date(t), now = new Date();
  const same = d.toDateString() === now.toDateString();
  return same ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
              : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function fmtDate(t) { return t ? new Date(t).toLocaleDateString([], { month: "short", day: "numeric" }) : ""; }
function ordinal(g) { return g + "th"; }
function err(e) { console.error(e); toast(e?.message || String(e)); }
function modal(html, onMount) {
  const bg = document.createElement("div"); bg.className = "modal-bg";
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener("mousedown", (e) => { if (e.target === bg) bg.remove(); });
  document.body.appendChild(bg);
  const close = () => bg.remove();
  if (onMount) onMount(bg.firstElementChild, close);
  return close;
}
function statusChip(sub, assignment) {
  if (!sub || sub.status === "in_progress") {
    if (assignment?.due_at && new Date(assignment.due_at) < new Date()) return `<span class="chip bad">Missing</span>`;
    return sub ? `<span class="chip">In progress</span>` : `<span class="chip">Not started</span>`;
  }
  if (sub.status === "turned_in") return `<span class="chip info">Turned in</span>`;
  if (sub.status === "returned") return `<span class="chip warn">Returned</span>`;
  if (sub.status === "graded") return `<span class="chip ok">Graded ${sub.score ?? ""}${assignment ? "/" + assignment.points : ""}</span>`;
  return "";
}
function kindLabel(k) { return k === "doc" ? "Google Doc" : k === "slides" ? "Google Slides" : "Code"; }

/* ------------------------------------------------------------------
   Preview document. Rendered with iframe srcdoc: the page is built in
   the browser from the student's own code, so nothing is loaded from a
   website address and school web filters have nothing to block.
------------------------------------------------------------------- */
function buildDoc(html, css, js) {
  const bridge = `(function(){var P=function(t,m,l){try{parent.postMessage({__aiclub:t,msg:String(m),line:l||0},"*")}catch(e){}};
window.onerror=function(m,s,l){P("error",m,l);return true};
window.addEventListener("unhandledrejection",function(e){P("error",e.reason)});
["log","warn","error","info"].forEach(function(k){var o=console[k];console[k]=function(){P(k==="error"?"error":"log",Array.prototype.map.call(arguments,function(a){try{return typeof a==="object"?JSON.stringify(a):String(a)}catch(e){return String(a)}}).join(" "));o&&o.apply(console,arguments)}});})();`;
  const safeJs = String(js || "").replace(/<\/script/gi, "<\\/script");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script>${bridge}<\/script><style>${css || ""}</style></head><body>${html || ""}<script>\n${safeJs}\n<\/script></body></html>`;
}

/* ------------------------------------------------------------------
   Code Helper: checks the student's code and explains mistakes
------------------------------------------------------------------- */
const KNOWN_TAGS = new Set(("a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr svg path circle rect line polyline polygon g text ellipse defs center font marquee").split(" "));
const VOID_TAGS = new Set("area base br col embed hr img input link meta param source track wbr path circle rect line polyline polygon ellipse".split(" "));
const JS_TYPOS = { "getElementByID": "getElementById", "getElementbyId": "getElementById", "getelementbyid": "getElementById", "queryselector": "querySelector", "querySelecter": "querySelector", "addEventlistener": "addEventListener", "addeventlistener": "addEventListener", "innerHtml": "innerHTML", "innerhtml": "innerHTML", "textcontent": "textContent", "TextContent": "textContent", "consle": "console", "cosole": "console", "documnet": "document", "docment": "document", "fucntion": "function", "funtion": "function", "retrun": "return", "lenght": "length", "Console": "console", "Document": "document", "alret": "alert" };

function levenshtein(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) m[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return m[a.length][b.length];
}
function closest(word, list) {
  let best = null, score = 99;
  for (const w of list) { const d = levenshtein(word, w); if (d < score) { score = d; best = w; } }
  return score <= Math.max(2, Math.floor(word.length / 3)) ? best : null;
}
function lineOf(text, index) { return text.slice(0, index).split("\n").length; }

function lintCode({ html = "", css = "", js = "" }) {
  const out = [];
  const add = (level, where, msg) => out.push({ level, where, msg });

  // HTML: collect ids / classes, unknown tags, unclosed tags
  const ids = new Set(), classes = new Set(), idCount = {};
  html.replace(/\sid\s*=\s*["']([^"']+)["']/gi, (_, v) => { ids.add(v); idCount[v] = (idCount[v] || 0) + 1; return _; });
  html.replace(/\sclass\s*=\s*["']([^"']+)["']/gi, (_, v) => { v.split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); return _; });
  Object.entries(idCount).forEach(([id, n]) => { if (n > 1) add("warn", "HTML", `The id "${id}" is used ${n} times. Each id should be used only once.`); });

  const clean = html.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  const stack = [];
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(clean))) {
    const closing = !!m[1], name = m[2], lower = name.toLowerCase(), line = lineOf(clean, m.index);
    if (!KNOWN_TAGS.has(lower) && !lower.includes("-")) {
      const sug = closest(lower, KNOWN_TAGS);
      add("error", "HTML", `Line ${line}: Incorrect tag name <${name}>.${sug ? ` Did you mean <${sug}>?` : ""} Please try again.`);
      continue;
    }
    if (VOID_TAGS.has(lower) || /\/\s*$/.test(m[3])) continue;
    if (lower === "script" || lower === "style") {
      if (!closing) { const end = clean.toLowerCase().indexOf("</" + lower, tagRe.lastIndex); if (end > -1) tagRe.lastIndex = end; }
    }
    if (!closing) stack.push({ name: lower, line });
    else {
      const idx = stack.map((s) => s.name).lastIndexOf(lower);
      if (idx === -1) add("error", "HTML", `Line ${line}: </${name}> closes a tag that was never opened. Please try again.`);
      else {
        for (let k = stack.length - 1; k > idx; k--) if (!["p", "li", "td", "tr", "th", "option"].includes(stack[k].name))
          add("warn", "HTML", `Line ${stack[k].line}: <${stack[k].name}> was not closed. Add </${stack[k].name}>.`);
        stack.length = idx;
      }
    }
  }
  stack.forEach((s) => { if (!["p", "li", "td", "tr", "th", "option", "html", "body", "head"].includes(s.name)) add("warn", "HTML", `Line ${s.line}: <${s.name}> was not closed. Add </${s.name}> at the end.`); });
  if (/<img(?![^>]*\salt=)[^>]*>/i.test(clean)) add("tip", "HTML", "Tip: give every <img> an alt=\"...\" description so screen readers can describe it.");
  const badAttr = clean.match(/\s(scr|herf|clas|calss|idd)\s*=/i);
  if (badAttr) add("error", "HTML", `Incorrect attribute name "${badAttr[1]}". Did you mean "${{ scr: "src", herf: "href", clas: "class", calss: "class", idd: "id" }[badAttr[1].toLowerCase()]}"? Please try again.`);

  // CSS: properties + selectors that don't match anything
  const cssClean = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const opens = (cssClean.match(/{/g) || []).length, closes = (cssClean.match(/}/g) || []).length;
  if (opens !== closes) add("error", "CSS", `Your CSS has ${opens} "{" and ${closes} "}". Every { needs a matching }. Please try again.`);
  const ruleRe = /([^{}]+){([^{}]*)}/g;
  while ((m = ruleRe.exec(cssClean))) {
    const sel = m[1].trim(), body = m[2], line = lineOf(cssClean, m.index + m[0].indexOf(sel));
    if (sel.startsWith("@")) continue;
    (sel.match(/#([\w-]+)/g) || []).forEach((h) => {
      const id = h.slice(1);
      if (!/^[0-9a-f]{3,8}$/i.test(id) && !ids.has(id)) { const s = closest(id, ids); add("error", "CSS", `Line ${line}: Incorrect id "#${id}". No element has id="${id}".${s ? ` Did you mean "#${s}"?` : ""} Please try again.`); }
    });
    (sel.match(/\.([a-zA-Z_][\w-]*)/g) || []).forEach((h) => {
      const c = h.slice(1);
      if (!classes.has(c)) { const s = closest(c, classes); add("warn", "CSS", `Line ${line}: Incorrect class ".${c}". No element has class="${c}".${s ? ` Did you mean ".${s}"?` : ""}`); }
    });
    body.split(";").forEach((decl) => {
      const i = decl.indexOf(":"); if (i < 0) { if (decl.trim()) add("error", "CSS", `Line ${line}: "${decl.trim()}" is missing a colon. Write it like  color: red;`); return; }
      const prop = decl.slice(0, i).trim(); if (!prop || prop.startsWith("--")) return;
      if (window.CSS && CSS.supports && !CSS.supports(prop, "initial")) add("error", "CSS", `Line ${line}: Incorrect property name "${prop}". Please try again.`);
    });
  }

  // JS: syntax, typos, ids used in getElementById / querySelector
  const jsClean = js.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  try { new Function(js); } catch (e) { add("error", "JavaScript", `Syntax error: ${e.message}. Check for a missing ) } ] or quote. Please try again.`); }
  Object.entries(JS_TYPOS).forEach(([bad, good]) => {
    const re = new RegExp("\\b" + bad + "\\b");
    const hit = re.exec(jsClean);
    if (hit) add("error", "JavaScript", `Line ${lineOf(jsClean, hit.index)}: Incorrect name "${bad}". It should be "${good}". Please try again.`);
  });
  const idRe = /getElementById\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  while ((m = idRe.exec(jsClean))) {
    const id = m[1];
    if (!ids.has(id)) {
      const s = closest(id, ids);
      add("error", "JavaScript", `Line ${lineOf(jsClean, m.index)}: Incorrect id "${id}". There is no element with id="${id}" in your HTML.${s ? ` Did you mean "${s}"?` : ""} Please try again.`);
    }
  }
  const qsRe = /querySelector(All)?\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  while ((m = qsRe.exec(jsClean))) {
    const sel = m[2], line = lineOf(jsClean, m.index);
    (sel.match(/#([\w-]+)/g) || []).forEach((h) => { const id = h.slice(1); if (!ids.has(id)) { const s = closest(id, ids); add("error", "JavaScript", `Line ${line}: Incorrect id "#${id}".${s ? ` Did you mean "#${s}"?` : ""} Please try again.`); } });
    (sel.match(/\.([a-zA-Z_][\w-]*)/g) || []).forEach((h) => { const c = h.slice(1); if (!classes.has(c)) { const s = closest(c, classes); add("error", "JavaScript", `Line ${line}: Incorrect class ".${c}".${s ? ` Did you mean ".${s}"?` : ""} Please try again.`); } });
    const tag = sel.match(/^([a-zA-Z][\w-]*)/); if (tag && !KNOWN_TAGS.has(tag[1].toLowerCase())) add("error", "JavaScript", `Line ${line}: Incorrect tag name "${tag[1]}" in querySelector. Please try again.`);
  }
  if (/addEventListener\(\s*["']onclick["']/.test(jsClean)) add("error", "JavaScript", `Use "click", not "onclick", inside addEventListener. Please try again.`);
  if (/\bif\s*\([^)]*[^=!<>]=[^=][^)]*\)/.test(jsClean)) add("warn", "JavaScript", "An if (...) uses a single =. To compare values use === (three equals).");
  return out;
}

/* Friendly explanation for runtime errors from the preview */
function explainRuntime(msg) {
  const s = String(msg);
  let m;
  if ((m = s.match(/Cannot read propert(?:y|ies) of null(?: \(reading '(\w+)'\))?/i)))
    return `Your code tried to use an element that doesn't exist (null). Usually the id in getElementById is spelled wrong or missing from the HTML. Incorrect id or name. Please try again.`;
  if ((m = s.match(/(\w+) is not defined/))) return `"${m[1]}" is not defined. Check the spelling, or create it with let/const first. Incorrect name. Please try again.`;
  if ((m = s.match(/(\S+) is not a function/))) return `"${m[1]}" is not a function. Check the spelling and capital letters. Incorrect name. Please try again.`;
  return null;
}

/* ------------------------------------------------------------------
   IDE component
   new IDE(container, { code, readOnly, onChange(code), title })
------------------------------------------------------------------- */
class IDE {
  constructor(root, opts = {}) {
    this.root = root; this.opts = opts;
    this.code = { html: "", css: "", js: "", ...(opts.code || {}) };
    this.tab = "html"; this.auto = true; this.logs = []; this.lint = [];
    root.innerHTML = `
      <div class="ide ${opts.full ? "full" : ""}">
        <div class="ide-bar">
          <div class="ide-tabs">
            <button data-t="html" class="on">HTML</button><button data-t="css">CSS</button><button data-t="js">JS</button>
          </div>
          <span class="spacer"></span>
          <label class="small muted row" style="gap:4px"><input type="checkbox" class="auto" checked> Auto-run</label>
          <button class="btn sm run">Run</button>
          <button class="btn sm help">Code Helper</button>
          <span class="extra row"></span>
        </div>
        <div class="ide-body">
          <div class="ide-edit"><textarea spellcheck="false" autocapitalize="off" autocomplete="off"></textarea></div>
          <div class="ide-prev">
            <div class="ptitle"><span class="dot"></span> Live preview <span class="spacer"></span><button class="btn sm newwin" title="Open bigger">Expand</button></div>
            <iframe sandbox="allow-scripts allow-modals allow-forms" title="Live preview"></iframe>
          </div>
        </div>
        <div class="ide-help"></div>
      </div>`;
    this.ta = $("textarea", root); this.frame = $("iframe", root); this.help = $(".ide-help", root);
    this.extra = $(".extra", root);
    if (opts.readOnly) this.ta.readOnly = true;
    $$(".ide-tabs button", root).forEach((b) => b.onclick = () => this.setTab(b.dataset.t));
    $(".auto", root).onchange = (e) => { this.auto = e.target.checked; };
    $(".run", root).onclick = () => this.run();
    $(".help", root).onclick = () => this.showHelp(true);
    $(".newwin", root).onclick = () => this.expand();
    this.ta.addEventListener("input", () => {
      this.code[this.tab] = this.ta.value;
      this.opts.onChange && this.opts.onChange(this.getCode());
      if (this.auto) { clearTimeout(this._t); this._t = setTimeout(() => this.run(), 450); }
    });
    this.ta.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const s = this.ta.selectionStart, en = this.ta.selectionEnd;
        this.ta.setRangeText("  ", s, en, "end"); this.ta.dispatchEvent(new Event("input"));
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); this.run(); }
    });
    this._onMsg = (e) => {
      if (e.source !== this.frame.contentWindow || !e.data || !e.data.__aiclub) return;
      this.logs.push({ type: e.data.__aiclub, msg: e.data.msg, line: e.data.line });
      if (this.logs.length > 50) this.logs.shift();
      this.renderHelp();
    };
    window.addEventListener("message", this._onMsg);
    this.setTab("html");
    this.run();
  }
  setTab(t) {
    this.tab = t; this.ta.value = this.code[t] || "";
    $$(".ide-tabs button", this.root).forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  }
  getCode() { return { html: this.code.html, css: this.code.css, js: this.code.js }; }
  setCode(code, { keepCursor = true } = {}) {
    this.code = { html: code.html || "", css: code.css || "", js: code.js || "" };
    const pos = this.ta.selectionStart;
    this.ta.value = this.code[this.tab];
    if (keepCursor) try { this.ta.selectionStart = this.ta.selectionEnd = Math.min(pos, this.ta.value.length); } catch (e) {}
    this.run();
  }
  setReadOnly(v) { this.ta.readOnly = v; }
  run() {
    this.logs = [];
    this.lint = lintCode(this.code);
    this.frame.srcdoc = buildDoc(this.code.html, this.code.css, this.code.js);
    this.renderHelp();
  }
  renderHelp() {
    const rows = [];
    this.lint.filter((l) => l.level !== "tip").forEach((l) => rows.push(`<div class="h ${l.level}"><b>${esc(l.where)}</b><span>${esc(l.msg)}</span></div>`));
    this.logs.forEach((l) => {
      if (l.type === "error") {
        const why = explainRuntime(l.msg);
        rows.push(`<div class="h error"><b>Error</b><span>${esc(l.msg)}${why ? "<br>" + esc(why) : ""}</span></div>`);
      } else rows.push(`<div class="h log"><b>console</b><span>${esc(l.msg)}</span></div>`);
    });
    if (this._showTips) {
      this.lint.filter((l) => l.level === "tip").forEach((l) => rows.push(`<div class="h tip"><b>Tip</b><span>${esc(l.msg)}</span></div>`));
      helperTips(this.code).forEach((t) => rows.push(`<div class="h tip"><b>Tip</b><span>${esc(t)}</span></div>`));
    }
    if (!rows.length) rows.push(`<div class="h good">No problems found. Nice work!</div>`);
    this.help.innerHTML = rows.join("");
  }
  showHelp(v) { this._showTips = v; this.renderHelp(); }
  expand() {
    const doc = buildDoc(this.code.html, this.code.css, this.code.js);
    modal(`<div class="row"><b>Preview</b><span class="spacer"></span><button class="btn sm x">Close</button></div>
      <iframe sandbox="allow-scripts allow-modals allow-forms" style="width:100%;height:70vh;border:1px solid var(--line);border-radius:8px;margin-top:10px"></iframe>`,
      (el, close) => { $("iframe", el).srcdoc = doc; $(".x", el).onclick = close; el.style.maxWidth = "1000px"; });
  }
  destroy() { window.removeEventListener("message", this._onMsg); }
}

/* Simple teaching tips based on what is (or isn't) in the code */
function helperTips(code) {
  const t = [];
  const { html, css, js } = code;
  if (!html.trim()) t.push("Start in the HTML tab. Try: <h1>My Page</h1>");
  if (html && !/<h[1-6]/i.test(html)) t.push("Add a heading with <h1>Title</h1> so people know what your page is about.");
  if (/<button/i.test(html) && !/addEventListener|onclick/i.test(js + html)) t.push('Your button does nothing yet. In JS: document.getElementById("myBtn").addEventListener("click", () => { ... });');
  if (js && /getElementById/.test(js) && !/id=/.test(html)) t.push('getElementById needs an element with a matching id, like <p id="answer"></p>.');
  if (css && !/[{]/.test(css)) t.push("CSS rules look like:  h1 { color: blue; }");
  if (js && !/const|let/.test(js) && /=/.test(js)) t.push("Use const or let to create variables:  let score = 0;");
  if (!t.length) t.push("Use console.log(something) in JS to print values below and see what your code is doing.");
  return t;
}
