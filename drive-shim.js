/* Wanderlust: puente con Google Drive.
   Sustituye el almacenamiento de Claude (db, assets) por una carpeta "Wanderlust" en el Drive del usuario.
   Datos: Wanderlust/wanderlust-datos.json  ·  Adjuntos: Wanderlust/Adjuntos/  */
(() => {
  "use strict";
  const CLIENT_ID = "1001663742263-c8898sk2hg3pnrd967un6ed4sednge6a.apps.googleusercontent.com";
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const HINT = "perezdelemalaura@gmail.com";
  const API = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
  const DATA_NAME = "wanderlust-datos.json";
  const NS = k => k.replace(/^wl\./, "wl2.");
  const LS = { get(k){ try { return localStorage.getItem(NS(k)); } catch(e){ return null; } }, set(k,v){ try { localStorage.setItem(NS(k),v); } catch(e){} }, del(k){ try { localStorage.removeItem(NS(k)); } catch(e){} } };

  let token = null, tokenExp = 0, tokenClient = null, pendingAuth = [];
  let folderId = LS.get("wl.folder"), filesFolderId = LS.get("wl.files"), dataId = LS.get("wl.data");
  let state = { trips: {}, weather: {}, togo: {}, settings: {} }, version = null, ready = false;
  const listeners = { trips: [], weather: [], togo: [] };
  let queue = Promise.resolve();

  /* ---------- copia en el dispositivo (para ver la app sin conexión) ----------
     IndexedDB "wanderlust-offline": "kv" = viajes, "files" = adjuntos de los viajes que no han terminado. Solo lectura sin conexión. */
  let local = false, idbP = null;
  const idb = () => idbP || (idbP = new Promise((res, rej) => {
    const r = indexedDB.open("wanderlust-offline", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("files"); };
    r.onsuccess = () => res(r.result); r.onerror = () => { idbP = null; rej(r.error); };
  }));
  const idbDo = async (store, mode, fn) => { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const q = fn(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = t.onabort = () => rej(t.error); }); };
  const off = {
    get: (st, k) => idbDo(st, "readonly", o => o.get(k)), put: (st, k, v) => idbDo(st, "readwrite", o => o.put(v, k)),
    del: (st, k) => idbDo(st, "readwrite", o => o.delete(k)), keys: st => idbDo(st, "readonly", o => o.getAllKeys()), clear: st => idbDo(st, "readwrite", o => o.clear())
  };
  /* settings (Gemini key, mail list) are left out on purpose */
  const saveLocal = () => off.put("kv", "data", { at: Date.now(), trips: state.trips, weather: state.weather, togo: state.togo }).catch(e => console.warn("copia local", e));
  const localCopy = () => off.get("kv", "data").catch(() => null);
  const wantedFiles = () => {
    const D = new Date(), today = `${D.getFullYear()}-${String(D.getMonth() + 1).padStart(2, "0")}-${String(D.getDate()).padStart(2, "0")}`, ids = new Set();
    const walk = o => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") for (const k of Object.keys(o)){ if ((k === "asset" || k === "cover" || k === "doc") && typeof o[k] === "string" && /^[\w-]{20,}$/.test(o[k]) && !/^[0-9a-f]{32}$/.test(o[k])) ids.add(o[k]); else walk(o[k]); } };
    Object.values(state.trips).forEach(t => { if (t && !t.past && (t.end || t.start || "9") >= today) walk(t); });
    return ids;
  };
  let syncing = false;
  async function syncFiles(){
    if (syncing || local || !ready) return; syncing = true;
    try {
      const want = wantedFiles(), have = new Set(await off.keys("files"));
      for (const id of have) if (!want.has(id)) await off.del("files", id);
      for (const id of want){
        if (have.has(id)) continue;
        if (!tokenOk()) break;
        let b; try { b = await api(`${API}/files/${id}?alt=media`).then(r => r.blob()); } catch(e){ if (e && e.status) continue; break; }
        await off.put("files", id, { type: b.type, buf: await b.arrayBuffer() }); /* bytes, not Blob: safer on iPhone */
      }
    } catch(e){ console.warn("adjuntos sin conexión", e); }
    finally { syncing = false; }
  }
  const savedBlob = async id => { const f = await off.get("files", id).catch(() => null); return f ? new Blob([f.buf], { type: f.type }) : null; };

  /* ---------- token ---------- */
  const saved = (() => { try { return JSON.parse(LS.get("wl.tok") || "null"); } catch(e){ return null; } })();
  if (saved && saved.exp > Date.now() + 60000){ token = saved.t; tokenExp = saved.exp; }
  const tokenOk = () => token && tokenExp > Date.now() + 30000;

  /* iPhone, abierta desde el icono de la pantalla de inicio: la ventana emergente de Google no puede devolver
     el acceso a la app, así que ahí se entra yendo a Google y volviendo (requiere esta dirección en
     "URIs de redireccionamiento autorizados" del cliente OAuth). */
  const RETURN_URL = location.origin + location.pathname.replace(/index\.html$/, "");
  const standalone = () => navigator.standalone === true || (window.matchMedia && matchMedia("(display-mode: standalone)").matches);
  (() => {
    if (!/access_token=|error=/.test(location.hash)) return;
    const p = new URLSearchParams(location.hash.slice(1)), st = LS.get("wl.oauthState");
    try { history.replaceState(null, "", location.pathname + location.search); } catch(e){}
    LS.del("wl.oauthState");
    if (p.get("access_token") && st && p.get("state") === st){
      token = p.get("access_token"); tokenExp = Date.now() + (Number(p.get("expires_in")) || 3600) * 1000;
      LS.set("wl.tok", JSON.stringify({ t: token, exp: tokenExp })); LS.set("wl.consented", "1");
    } else if (p.get("error")) console.warn("Google", p.get("error"));
  })();
  function signInByRedirect(){
    const st = Math.random().toString(36).slice(2) + Date.now().toString(36); LS.set("wl.oauthState", st);
    const q = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: RETURN_URL, response_type: "token", scope: SCOPE,
      login_hint: HINT, include_granted_scopes: "true", state: st, prompt: LS.get("wl.consented") ? "select_account" : "select_account consent" });
    location.assign("https://accounts.google.com/o/oauth2/v2/auth?" + q);
  }

  function loadGis(){
    return new Promise((res, rej) => {
      if (window.google && google.accounts && google.accounts.oauth2) return res();
      const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.async = true;
      s.onload = () => res(); s.onerror = () => rej(new Error("gis")); document.head.append(s);
    });
  }
  async function initClient(){
    await loadGis();
    if (tokenClient) return;
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPE, login_hint: HINT,
      callback: r => {
        if (r && r.access_token){
          token = r.access_token; tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
          LS.set("wl.tok", JSON.stringify({ t: token, exp: tokenExp }));
          hideBanner(); const p = pendingAuth; pendingAuth = []; p.forEach(f => f.res());
        } else { const p = pendingAuth; pendingAuth = []; p.forEach(f => f.rej(new Error("auth"))); }
      },
      error_callback: e => { const p = pendingAuth; pendingAuth = []; p.forEach(f => f.rej(new Error((e && e.type) || "auth"))); }
    });
  }
  /* Must be called from a click (browsers block the Google popup otherwise). */
  function signIn(){
    if (standalone()){ signInByRedirect(); return new Promise(() => {}); }
    return new Promise(async (res, rej) => {
      try { await initClient(); } catch(e){ return rej(e); }
      pendingAuth.push({ res, rej });
      tokenClient.requestAccessToken({ prompt: LS.get("wl.consented") ? "" : "select_account consent" });
    }).then(() => LS.set("wl.consented", "1"));
  }
  function waitForToken(){
    if (tokenOk()) return Promise.resolve();
    showBanner();
    return new Promise((res, rej) => pendingAuth.push({ res, rej }));
  }

  /* ---------- Drive REST ---------- */
  async function api(url, opts = {}, retry = true){
    await waitForToken();
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: "Bearer " + token } });
    if (r.status === 401 && retry){ token = null; LS.del("wl.tok"); return api(url, opts, false); }
    if (!r.ok){
      const e = new Error("drive " + r.status); e.status = r.status;
      try { const b = await r.json(); e.reason = b.error && b.error.errors && b.error.errors[0] && b.error.errors[0].reason; } catch(_){}
      if (e.reason === "storageQuotaExceeded") quotaWarn();
      throw e;
    }
    return r;
  }
  const j = r => r.json();
  const q = s => encodeURIComponent(s);

  async function findOne(query){
    const r = await api(`${API}/files?q=${q(query + " and trashed=false")}&fields=files(id,name,version)&spaces=drive&pageSize=10`).then(j);
    return r.files && r.files[0] || null;
  }
  async function createFolder(name, parent){
    const r = await api(`${API}/files?fields=id`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: parent ? [parent] : undefined }) }).then(j);
    return r.id;
  }
  async function stillThere(id){
    if (!id) return false;
    try { const r = await api(`${API}/files/${id}?fields=id,trashed`).then(j); return !r.trashed; } catch(e){ return false; }
  }
  async function ensureLayout(){
    if (!(await stillThere(folderId))){
      const f = await findOne(`name='Wanderlust' and mimeType='application/vnd.google-apps.folder' and 'root' in parents`);
      folderId = f ? f.id : await createFolder("Wanderlust"); LS.set("wl.folder", folderId); filesFolderId = null; dataId = null;
    }
    if (!(await stillThere(filesFolderId))){
      const f = await findOne(`name='Adjuntos' and mimeType='application/vnd.google-apps.folder' and '${folderId}' in parents`);
      filesFolderId = f ? f.id : await createFolder("Adjuntos", folderId); LS.set("wl.files", filesFolderId);
    }
    if (!(await stillThere(dataId))){
      const f = await findOne(`name='${DATA_NAME}' and '${folderId}' in parents`);
      if (f) dataId = f.id;
      else {
        const meta = { name: DATA_NAME, mimeType: "application/json", parents: [folderId] };
        dataId = (await multipart(meta, new Blob([JSON.stringify({ trips: {}, weather: {} })], { type: "application/json" }), "POST")).id;
      }
      LS.set("wl.data", dataId);
    }
  }
  async function multipart(meta, blob, method, fileId){
    const fd = new FormData();
    fd.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    fd.append("file", blob);
    const url = fileId ? `${UPLOAD}/files/${fileId}?uploadType=multipart&fields=id,version` : `${UPLOAD}/files?uploadType=multipart&fields=id,version`;
    return api(url, { method, body: fd }).then(j);
  }
  async function remoteVersion(){ return (await api(`${API}/files/${dataId}?fields=version`).then(j)).version; }
  async function readRemote(){
    const v = await remoteVersion();
    const txt = await api(`${API}/files/${dataId}?alt=media`).then(r => r.text());
    let d = {}; try { d = JSON.parse(txt || "{}"); } catch(e){ d = {}; }
    state = { trips: d.trips || {}, weather: d.weather || {}, togo: d.togo || {}, settings: d.settings || {} }; version = v;
    saveLocal();
  }
  async function writeRemote(){
    const blob = new Blob([JSON.stringify({ app: "Wanderlust", saved: new Date().toISOString(), trips: state.trips, weather: state.weather, togo: state.togo || {}, settings: state.settings || {} })], { type: "application/json" });
    const r = await api(`${UPLOAD}/files/${dataId}?uploadType=media&fields=id,version`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: blob }).then(j);
    version = r.version;
    saveLocal();
  }
  /* Apply a change on top of the latest copy in Drive (another device may have saved in between). */
  function mutate(fn){
    if (local) return Promise.reject(Object.assign(new Error("offline"), { code: "offline" }));
    const run = queue.then(async () => {
      const v = await remoteVersion();
      if (v !== version) await readRemote();
      fn(state);
      await writeRemote();
      emit();
    });
    queue = run.catch(() => {});
    return run;
  }

  /* ---------- snapshots ---------- */
  const snap = name => ({ docs: Object.keys(state[name] || {}).map(id => ({ id, data: () => clone(state[name][id]) })) });
  const clone = o => JSON.parse(JSON.stringify(o));
  function emit(){ for (const name of Object.keys(listeners)) listeners[name].forEach(l => { try { l.cb(snap(name)); } catch(e){ console.error(e); } }); }
  async function poll(){
    if (local || !ready || document.hidden || !tokenOk()) return;
    try { const v = await remoteVersion(); if (v !== version){ await queue; await readRemote(); emit(); } syncFiles(); } catch(e){}
  }
  setInterval(poll, 45000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });

  const split = path => { const i = path.indexOf("/"); return [path.slice(0, i), path.slice(i + 1)]; };
  const db = {
    collection(name){
      if (!state[name]) state[name] = {};
      if (!listeners[name]) listeners[name] = [];
      return { onSnapshot(cb, err){ const l = { cb, err }; listeners[name].push(l); if (ready) cb(snap(name)); return () => { listeners[name] = listeners[name].filter(x => x !== l); }; } };
    },
    doc(path){
      const [col, id] = split(path);
      return {
        set: data => mutate(s => { (s[col] = s[col] || {})[id] = clone(data); }),
        update: patch => mutate(s => { s[col] = s[col] || {}; if (!s[col][id]) throw Object.assign(new Error("not_found"), { code: "not_found" }); Object.assign(s[col][id], clone(patch)); }),
        delete: () => mutate(s => { if (s[col]) delete s[col][id]; }),
        get: async () => ({ id, exists: !!(state[col] && state[col][id]), data: () => clone((state[col] || {})[id]) })
      };
    }
  };
  const assets = {
    async upload(file){
      if (file.size > 25 * 1024 * 1024) throw Object.assign(new Error("too_large"), { code: "too_large" });
      const r = await multipart({ name: file.name || "archivo", parents: [filesFolderId] }, file, "POST");
      return { id: r.id };
    }
  };

  /* ---------- images and links to Drive files ---------- */
  const imgCache = {};
  window.__wlBlob = id => /^[0-9a-f]{32}$/.test(id) ? "#" : "https://drive.google.com/file/d/" + encodeURIComponent(id) + "/view";
  async function fillImg(img){
    const id = img.dataset.dimg; if (!id || img.dataset.done) return; img.dataset.done = "1";
    try {
      if (!imgCache[id]) imgCache[id] = savedBlob(id).then(b => { if (b) return b; if (local) throw new Error("offline"); return api(`${API}/files/${id}?alt=media`).then(r => r.blob()); }).then(b => URL.createObjectURL(b));
      img.src = await imgCache[id];
    } catch(e){ img.style.display = "none"; }
  }
  new MutationObserver(() => document.querySelectorAll("img[data-dimg]:not([data-done])").forEach(fillImg))
    .observe(document.documentElement, { childList: true, subtree: true });

  /* Without a connection the Drive links do not work: open the saved file inside the app. */
  const loadPdf = () => window.pdfjsLib ? Promise.resolve() : new Promise((res, rej) => { const s = document.createElement("script"); s.src = "lib/pdf-3.11.174.js"; s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf-worker-3.11.174.js"; res(); }; s.onerror = rej; document.head.append(s); });
  async function viewFile(id, title){
    const b = await savedBlob(id);
    if (!b){ note("Este documento no está guardado en el dispositivo"); return; }
    const el = document.createElement("div"); el.className = "wlview"; el.setAttribute("role", "dialog"); el.setAttribute("aria-label", title);
    el.innerHTML = `<div class="hd"><b></b><button class="wlbtn" type="button">Cerrar</button></div><div class="pg"><span class="spin"></span></div>`;
    el.querySelector("b").textContent = title; const pg = el.querySelector(".pg");
    const key = e => { if (e.key === "Escape") close(); }; const close = () => { el.remove(); document.removeEventListener("keydown", key); };
    el.querySelector("button").onclick = close; document.addEventListener("keydown", key);
    document.body.append(el); el.querySelector("button").focus();
    try {
      const head = new TextDecoder("latin1").decode(await b.slice(0, 1024).arrayBuffer());
      if (head.includes("%PDF")){
        await loadPdf(); const pdf = await pdfjsLib.getDocument({ data: await b.arrayBuffer(), isEvalSupported: false }).promise; pg.textContent = "";
        for (let i = 1; i <= pdf.numPages && el.isConnected; i++){
          const p = await pdf.getPage(i), w = Math.min(pg.clientWidth - 16, 900), v = p.getViewport({ scale: w * Math.min(window.devicePixelRatio || 1, 2) * 1.25 / p.getViewport({ scale: 1 }).width });
          const c = document.createElement("canvas"); c.width = v.width; c.height = v.height; pg.append(c);
          await p.render({ canvasContext: c.getContext("2d"), viewport: v }).promise;
        }
      } else if (/^image\/(?!svg)/.test(b.type)){ const u = URL.createObjectURL(b), im = new Image(); im.alt = title; im.onload = im.onerror = () => URL.revokeObjectURL(u); im.src = u; pg.textContent = ""; pg.append(im); }
      else pg.textContent = "Este tipo de archivo solo se puede abrir con conexión.";
    } catch(e){ console.error(e); pg.textContent = "No se ha podido abrir el documento."; }
  }
  document.addEventListener("click", e => {
    if (!local && navigator.onLine) return;
    const a = e.target.closest && e.target.closest('a[href^="https://drive.google.com/file/d/"]'); if (!a) return;
    e.preventDefault(); viewFile(decodeURIComponent(a.href.split("/d/")[1].split("/")[0]), a.title || (a.querySelector("b") || a).textContent.trim() || "Documento");
  }, true);

  function quotaWarn(){
    const msg = "Tu Google Drive está lleno. Libera espacio en one.google.com/storage para poder guardar en Wanderlust.";
    if (!ready) return;
    try { note(msg); } catch(_){}
  }

  /* ---------- sign-in banner + account menu ---------- */
  const css = document.createElement("style");
  css.textContent = `
  .wlgate{position:fixed;inset:0;z-index:60;display:grid;place-items:center;background:var(--hero);padding:24px}
  .wlgate .box{background:var(--surf);color:var(--ink);border-radius:16px;padding:28px 26px;max-width:380px;width:100%;display:grid;gap:14px;text-align:center;box-shadow:0 10px 40px rgba(60,10,40,.18)}
  .wlgate h2{font-family:var(--disp);font-weight:400;font-size:30px;letter-spacing:-.02em}
  .wlgate h2 .a{color:var(--sea)}.wlgate h2 .b{color:var(--green)}
  .wlgate p{margin:0;color:var(--ink2);font-size:14px}
  .wlbtn{border:0;border-radius:999px;background:var(--grad);color:#fff;font-weight:600;padding:12px 20px;font-size:15px;display:inline-flex;gap:10px;align-items:center;justify-content:center}
  .wlbtn.ghost{background:none;border:1px solid var(--line);color:var(--ink)}
  .wlbanner{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:70;display:flex;gap:10px;align-items:center;background:var(--surf);border:1px solid var(--line);border-radius:999px;padding:8px 8px 8px 16px;box-shadow:0 6px 24px rgba(0,0,0,.14);font-size:13.5px;max-width:calc(100% - 32px)}
  .wlbanner .wlbtn{padding:8px 14px;font-size:13px}
  .wlacct{border:1px solid var(--line);background:var(--surf);border-radius:999px;width:34px;height:34px;display:grid;place-items:center;color:var(--ink2);flex:none}
  .wlacct:hover{border-color:var(--sea)}
  .wlmenu{position:fixed;right:16px;top:calc(64px + env(safe-area-inset-top,0px));z-index:65;background:var(--surf);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.14);padding:6px;display:grid;min-width:230px}
  .wlmenu button,.wlmenu label{background:none;border:0;text-align:left;padding:10px 12px;border-radius:8px;font-size:14px;cursor:pointer}
  .wlmenu button:hover,.wlmenu label:hover{background:var(--soft)}
  .wlmenu small{color:var(--mute);padding:6px 12px 4px;font-size:11.5px}
  .wloff{display:flex;gap:6px 12px;align-items:center;justify-content:center;flex-wrap:wrap;background:#fff4d6;color:#5a4200;font-size:12.5px;padding:6px 16px;text-align:center}
  .wloff button{border:1px solid currentColor;background:none;color:inherit;border-radius:999px;padding:5px 12px;font-size:12.5px;font-weight:600}
  .wlview{position:fixed;inset:0;z-index:90;display:flex;flex-direction:column;background:var(--surf);color:var(--ink);padding-top:env(safe-area-inset-top,0px)}
  .wlview .hd{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--line)}
  .wlview .hd b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wlview .hd .wlbtn{padding:9px 16px;font-size:14px;flex:none}
  .wlview .pg{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:8px 8px 40px;text-align:center}
  .wlview canvas,.wlview img{display:block;width:100%;max-width:900px;height:auto;margin:0 auto 10px;background:#fff}
  .wlprog{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:rgba(0,0,0,.35)}
  .wlprog .box{background:var(--surf);border-radius:14px;padding:22px 24px;min-width:260px;display:grid;gap:10px;text-align:center}
  .wlprog .bar{height:6px;border-radius:3px;background:var(--line2);overflow:hidden}.wlprog .bar span{display:block;height:100%;background:var(--grad);width:0}
  `;
  document.head.append(css);

  let gate = null, banner = null;
  function showGate(msg){
    if (gate) return;
    gate = document.createElement("div"); gate.className = "wlgate";
    gate.innerHTML = `<div class="box"><h2><span class="a">Wander</span><span class="b">lust</span></h2>
      <p>${msg || "Tus viajes se guardan en tu Google Drive. Entra con tu cuenta de Google para verlos."}</p>
      <button class="wlbtn" type="button" id="wlin">Entrar con Google</button>
      <button class="wlbtn ghost" type="button" id="wloffb" hidden>Ver la copia guardada</button>
      <p style="font-size:12px" id="wlerr"></p></div>`;
    document.body.append(gate);
    const ob = gate.querySelector("#wloffb"); ob.onclick = () => startLocal();
    localCopy().then(c => { ob.hidden = !c; });
    gate.querySelector("#wlin").onclick = () => signIn().then(start).catch(e => {
      gate.querySelector("#wlerr").textContent = "No se ha podido entrar. Si se ha bloqueado la ventana de Google, permite las ventanas emergentes e inténtalo otra vez.";
    });
  }
  function showBanner(){
    if (!ready){ showGate(); return; }
    if (banner) return;
    banner = document.createElement("div"); banner.className = "wlbanner";
    banner.innerHTML = `<span>La sesión con Google ha caducado</span><button class="wlbtn" type="button">Continuar</button>`;
    banner.querySelector("button").onclick = () => signIn().catch(() => {});
    document.body.append(banner);
  }
  function hideBanner(){ if (banner){ banner.remove(); banner = null; } }

  function progress(title){
    const el = document.createElement("div"); el.className = "wlprog";
    el.innerHTML = `<div class="box"><b>${title}</b><div class="bar"><span></span></div><small class="muted"></small></div>`;
    document.body.append(el);
    return { set(i, n, txt){ el.querySelector(".bar span").style.width = Math.round(100 * i / Math.max(n, 1)) + "%"; el.querySelector("small").textContent = txt || ""; }, done(){ el.remove(); } };
  }
  function note(msg){
    let el = document.querySelector(".toast"); if (!el){ el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
    el.textContent = msg; el.hidden = false; clearTimeout(note.t); note.t = setTimeout(() => el.hidden = true, 3200);
  }

  /* Export: a copy of the data file (attachments stay in Drive). */
  function exportCopy(){
    const blob = new Blob([JSON.stringify({ app: "Wanderlust", exported: new Date().toISOString(), trips: state.trips, togo: state.togo }, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `wanderlust-copia-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  /* Import: a copy made by Claude or by "Exportar". Attachments embedded as base64 are uploaded to Drive and relinked. */
  /* Import the file from "⤓ Copia offline" in the Claude version: merge, do not replace (mezcla.js). */
  async function importClaude(d){
    const n = Object.keys(d.trips).length, pr = progress(`Trayendo ${n} viajes de Claude`);
    try {
      await queue; await readRemote();
      const D = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
      pr.set(0, 1, "Guardando una copia de seguridad en tu Drive…");
      await multipart({ name: `wanderlust-antes-de-importar-${D}.json`, parents: [folderId] }, new Blob([JSON.stringify({ app: "Wanderlust", trips: state.trips, weather: state.weather, togo: state.togo })], { type: "application/json" }), "POST");
      const need = Object.entries(window.__wlMerge.merge(d, state).need).filter(([id]) => d.files && d.files[id]), up = {};
      for (let i = 0; i < need.length; i++){
        const [id, title] = need[i], f = d.files[id]; pr.set(i, need.length, `Subiendo documentos a tu Drive (${i + 1} de ${need.length})`);
        const ext = { "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" }[f.type] || "";
        const name = String(title).replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80);
        up[id] = (await multipart({ name: name.toLowerCase().endsWith(ext) ? name : name + ext, parents: [filesFolderId] }, new Blob([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], { type: f.type }), "POST")).id;
      }
      pr.set(1, 1, "Guardando viajes…");
      let missing = 0;
      await mutate(s => { const m = window.__wlMerge.merge(d, s, up); s.trips = m.trips; s.togo = m.togo; s.settings = s.settings || {}; s.settings.wlSync = m.wlSync; s.settings.togoSeeds = ["togo-v1", "togo-v2", "togo-v3", "togo-v4"]; missing = Object.keys(m.need).length; });
      note(`${n} viajes al día${need.length ? `, ${need.length} documentos nuevos` : ""}`);
      if (missing) console.warn("documentos no incluidos en el archivo:", missing);
      setTimeout(syncFiles, 1000);
    } catch(e){ console.error(e); note("No se ha podido terminar la importación. Inténtalo de nuevo."); }
    finally { pr.done(); }
  }
  async function importCopy(file){
    const txt = await file.text(), fromClaude = window.__wlMerge && window.__wlMerge.parse(txt);
    if (fromClaude) return importClaude(fromClaude);
    let d; try { d = JSON.parse(txt); } catch(e){ note("Ese archivo no es una copia de Wanderlust"); return; }
    const trips = d.trips || {}; const files = d.files || {}; const patch = d.patch || {};
    const n = Object.keys(trips).length, np = Object.keys(patch).length;
    if (!n && !np){ note("La copia no tiene viajes"); return; }
    if (!n){ /* partial update: merge fields into existing trips, attachments untouched */
      try { await mutate(s => { for (const id of Object.keys(patch)){ if (s.trips[id]) Object.assign(s.trips[id], patch[id]); } });
        note(np === 1 ? "Viaje actualizado" : `${np} viajes actualizados`); }
      catch(e){ console.error(e); note("No se ha podido terminar la importación. Inténtalo de nuevo."); }
      return; }
    const ids = Object.keys(files); const map = {};
    const pr = progress(`Importando ${n} viajes`);
    try {
      for (let i = 0; i < ids.length; i++){
        const f = files[ids[i]]; pr.set(i, ids.length, `Subiendo documentos a tu Drive (${i + 1} de ${ids.length})`);
        const bin = Uint8Array.from(atob(f.b64), c => c.charCodeAt(0));
        const r = await multipart({ name: f.name, parents: [filesFolderId] }, new Blob([bin], { type: f.type }), "POST");
        map[ids[i]] = r.id;
      }
      const relink = o => { if (Array.isArray(o)) o.forEach(relink); else if (o && typeof o === "object") for (const k of Object.keys(o)){ if ((k === "asset" || k === "cover") && typeof o[k] === "string" && map[o[k]]) o[k] = map[o[k]]; else relink(o[k]); } };
      relink(trips);
      pr.set(1, 1, "Guardando viajes…");
      await mutate(s => { Object.assign(s.trips, trips); });
      note(`${n} viajes importados${ids.length ? ` con ${ids.length} documentos` : ""}`);
    } catch(e){ console.error(e); note("No se ha podido terminar la importación. Inténtalo de nuevo."); }
    finally { pr.done(); }
  }

  function mountAccount(){
    const bar = document.querySelector(".bar1"); if (!bar || bar.querySelector(".wlacct")) return;
    const b = document.createElement("button"); b.className = "wlacct"; b.type = "button"; b.setAttribute("aria-label", "Cuenta y copias");
    b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.2-3.8 4.2-5.6 7.5-5.6s6.3 1.8 7.5 5.6"/></svg>`;
    bar.append(b);
    let menu = null;
    const close = () => { if (menu){ menu.remove(); menu = null; } };
    b.onclick = e => {
      e.stopPropagation(); if (menu) return close();
      menu = document.createElement("div"); menu.className = "wlmenu";
      menu.innerHTML = `<small>Guardado en tu Google Drive, carpeta Wanderlust</small>
        <button type="button" data-a="drive">Abrir la carpeta en Drive</button>
        <button type="button" data-a="export">Descargar copia de seguridad</button>
        <label>Importar copia…<input type="file" accept="application/json,.json,text/html,.html" hidden></label>
        ${(window.__wlMenu || []).map((m, i) => `<button type="button" data-x="${i}">${m[0]}</button>`).join("")}
        <button type="button" data-a="out">Cerrar sesión</button>`;
      document.body.append(menu);
      menu.onclick = ev => ev.stopPropagation();
      menu.querySelector("[data-a=drive]").onclick = () => { window.open("https://drive.google.com/drive/folders/" + folderId, "_blank", "noopener"); close(); };
      menu.querySelector("[data-a=export]").onclick = () => { exportCopy(); close(); };
      menu.querySelectorAll("[data-x]").forEach(b2 => b2.onclick = () => { close(); try { window.__wlMenu[+b2.dataset.x][1](); } catch(e){ console.error(e); } });
      menu.querySelector("input").onchange = ev => { const f = ev.target.files[0]; close(); if (f) importCopy(f); };
      menu.querySelector("[data-a=out]").onclick = () => {
        try { if (token && window.google) google.accounts.oauth2.revoke(token, () => {}); } catch(e){}
        ["wl.tok", "wl.consented"].forEach(LS.del); local = true; /* stops background saving */
        Promise.race([Promise.all([off.clear("kv"), off.clear("files")]).catch(() => {}), new Promise(r => setTimeout(r, 2000))]).then(() => location.reload());
      };
    };
    document.addEventListener("click", close);
  }
  function emptyHint(){
    if (Object.keys(state.trips).length) return;
    const main = document.getElementById("main"); if (!main || main.querySelector(".wlempty")) return;
    const c = document.createElement("section"); c.className = "card wlempty";
    c.innerHTML = `<div class="sh"><h2>Tu Drive todavía no tiene viajes</h2></div>
      <p class="muted" style="margin:0 0 12px">Si tienes una copia de Wanderlust (un archivo .json), impórtala y aparecerán todos tus viajes con sus documentos.</p>
      <label class="wlbtn" style="cursor:pointer">Importar copia<input type="file" accept="application/json,.json,text/html,.html" hidden></label>`;
    c.querySelector("input").onchange = ev => { const f = ev.target.files[0]; if (f) importCopy(f); };
    main.prepend(c);
  }
  new MutationObserver(() => { if (ready) emptyHint(); }).observe(document.documentElement, { childList: true, subtree: true });

  /* ---------- start ---------- */
  let started = null, resolveReady;
  const readyP = new Promise(r => resolveReady = r);
  /* Open the copy kept on this device: read only, no Google session needed. */
  async function startLocal(){
    if (ready) return true;
    const c = await localCopy(); if (!c || ready) return ready;
    local = true; state = { trips: c.trips || {}, weather: c.weather || {}, togo: c.togo || {}, settings: {} }; ready = true;
    if (gate){ gate.remove(); gate = null; }
    const top = document.querySelector(".top"), d = new Date(c.at), bar = document.createElement("div"); bar.className = "wloff";
    bar.innerHTML = `<span>Copia guardada el ${d.toLocaleDateString("es-ES", { day: "numeric", month: "long" })} a las ${d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })} · solo lectura</span><button type="button">Conectar</button>`;
    bar.querySelector("button").onclick = () => { if (navigator.onLine) location.reload(); else note("Sigues sin conexión"); };
    if (top) top.append(bar); else document.body.prepend(bar);
    resolveReady(); emit(); return true;
  }
  async function start(){
    if (started) return started;
    started = (async () => {
      if (gate){ gate.querySelector(".box").innerHTML = `<p><span class="spin"></span> Abriendo tu Drive…</p>`; }
      await ensureLayout(); await readRemote();
      if (local) return;
      ready = true; if (gate){ gate.remove(); gate = null; }
      mountAccount(); resolveReady(); emit();
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch(_){}
      setTimeout(syncFiles, 3000);
    })().catch(async e => { started = null; console.error(e); if (local) return; if (!(e && e.status) && await startLocal()) return; if (gate){ gate.remove(); gate = null; }
      showGate(e && e.reason === "storageQuotaExceeded"
        ? "Tu Google Drive está lleno y no se puede guardar nada. Libera espacio en one.google.com/storage, o entra con otra cuenta de Google."
        : "No se ha podido abrir tu Drive. Vuelve a entrar con Google."); });
    return started;
  }
  const boot = async () => {
    if (!navigator.onLine && await startLocal()) return;
    if (!tokenOk()) return showGate();
    start();
    /* connected to a wifi without internet: do not wait for ever */
    setTimeout(() => { if (!ready && !gate) showGate("Tu Drive está tardando en responder."); }, 10000);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(e => console.warn("sw", e)));
  initClient().catch(() => {});

  const user = { can: () => !local };
  /* settings kept in the Drive data file (synced across devices), plus helpers for the add-on modules */
  window.__wlMenu = window.__wlMenu || [];
  window.__wlStore = {
    ready: readyP,
    get: k => (state.settings || {})[k],
    set: (k, v) => mutate(s => { s.settings = s.settings || {}; if (v === undefined) delete s.settings[k]; else s.settings[k] = v; }),
    trips: () => state.trips,
    updateTrip: (id, fn) => mutate(s => { if (s.trips[id]) fn(s.trips[id]); }),
    note: m => note(m), progress: m => progress(m), clientId: CLIENT_ID, hint: HINT,
    uploadBlob: async (blob, name) => (await multipart({ name: name || "archivo", parents: [filesFolderId] }, blob, "POST")).id
  };
  /* "To go" list: the places that come with the page are added once, in a single save (so deleted ones do not come back) */
  window.__wlSeedTogo = async lists => {
    const done = () => (state.settings && state.settings.togoSeeds) || [];
    if (Object.keys(lists).every(k => done().includes(k))) return;
    await mutate(s => { s.togo = s.togo || {}; s.settings = s.settings || {}; const d = done();
      for (const k of Object.keys(lists)) if (!d.includes(k)) for (const p of lists[k]) if (!s.togo[p.id]) s.togo[p.id] = clone(p);
      s.settings.togoSeeds = [...new Set([...d, ...Object.keys(lists)])]; });
  };
  window.claude = {
    use(name){
      if (name === "db") return readyP.then(() => db);
      if (name === "assets") return readyP.then(() => assets);
      if (name === "user") return Promise.resolve(user);
      if (name === "sample") return readyP.then(() => (window.__wlMakeSample && window.__wlMakeSample()) || null);
      return Promise.reject(Object.assign(new Error("unavailable"), { code: "unavailable" }));
    }
  };
})();
