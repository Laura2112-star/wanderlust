/* Wanderlust: pasa a esta app lo que hay en la versión de Claude, a partir del archivo de "⤓ Copia offline".
   Mismas reglas que claude/wanderlust/merge.js: manda la versión de Claude; lo que solo está aquí (reservas del correo, viajes
   añadidos aquí) se queda; una cancelación o un "hecho" de aquí se respeta. settings.wlSync recuerda qué venía de Claude,
   para borrar aquí lo que se haya borrado allí. Sin ese registro no se borra nada. */
(() => {
  "use strict";
  const HEX = /^[0-9a-f]{32}$/, ATT = ["asset", "cover", "doc"];
  const clone = o => JSON.parse(JSON.stringify(o)), isObj = o => o && typeof o === "object" && !Array.isArray(o);
  const empty = v => v == null || v === "" || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
  const idArray = a => Array.isArray(a) && a.length > 0 && a.every(x => isObj(x) && typeof x.id === "string");
  const noDocf = v => Array.isArray(v) ? v.filter(x => !(isObj(x) && x.id === "__docf")) : v;

  /* a booking that came by email here and was also added in Claude: same booking number */
  const refs = x => String(x.ref || "").replace(/PIN\s*\w+/gi, "").toUpperCase().split(/[^A-Z0-9]+/).filter(r => r.length >= 6 && /\d/.test(r) || /^[A-Z0-9]{6}$/.test(r));
  const twin = (a, x) => x.src === "correo" && a.find(y => isObj(y) && refs(x).some(r => refs(y).includes(r)));
  function itemIds(o, out){ if (Array.isArray(o)){ if (idArray(o)) o.forEach(x => out.add(x.id)); o.forEach(x => itemIds(x, out)); } else if (isObj(o)) Object.values(o).forEach(x => itemIds(x, out)); return out; }
  function mergeVal(a, p, known){
    if (a === undefined) return clone(noDocf(p));
    if (p === undefined) return clone(a);
    if (Array.isArray(a) && Array.isArray(p) && (idArray(a) || idArray(p))){
      const pm = new Map(p.filter(isObj).map(x => [x.id, x])), am = new Set(a.filter(isObj).map(x => x.id));
      const own = p.filter(x => isObj(x) && !am.has(x.id) && x.id !== "__docf" && !known.has(x.id)), gone = own.filter(x => twin(a, x));
      const out = a.map(x => isObj(x) && pm.has(x.id) ? mergeObj(x, pm.get(x.id), known) : clone(x));
      for (const x of gone){ known.add(x.id); known.add("h-" + x.id); if (x.status === "cancel") out.find(y => y.id === twin(a, x).id).status = "cancel"; }
      return out.concat(own.filter(x => !gone.includes(x)).map(clone));
    }
    if (isObj(a) && isObj(p)) return mergeObj(a, p, known);
    return empty(a) && !empty(p) ? clone(p) : clone(a);
  }
  function mergeObj(a, p, known){
    const out = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(p)])){
      if (k === "status" && p.status === "cancel") out.status = "cancel";
      else if (k === "done" && p.done === true) out.done = true;
      else if (ATT.includes(k)) out[k] = clone(a[k] !== undefined ? a[k] : p[k]);
      else { const v = mergeVal(a[k], p[k], known); if (a[k] === undefined && Array.isArray(v) && !v.length && p[k].length) continue; out[k] = v; }
    }
    return out;
  }
  /* bookings first, so the map point of a repeated one goes too */
  const mergeTrip = (a, p, known) => { const k = new Set(known); for (const f of ["stays", "tickets", "excursions"]) if (a[f] && p[f]) mergeVal(a[f], p[f], k); return mergeObj(a, p, k); };
  /* Claude's file id → Drive id, learnt from the same element on both sides */
  function pair(a, p, map){
    if (Array.isArray(a) && Array.isArray(p)){ const pm = new Map(p.filter(isObj).map(x => [x.id, x])); a.forEach(x => isObj(x) && x.id && pm.has(x.id) && pair(x, pm.get(x.id), map)); return; }
    if (!isObj(a) || !isObj(p)) return;
    for (const k of Object.keys(a)){
      if (ATT.includes(k) && typeof a[k] === "string" && HEX.test(a[k])){
        if (typeof p[k] === "string" && p[k] && !HEX.test(p[k])) map[a[k]] = p[k];
        const f = k === "doc" && (p.files || []).find(f => f && f.id === "__docf" && f.asset && !HEX.test(f.asset)); if (f) map[a[k]] = f.asset;
      } else if (k in p) pair(a[k], p[k], map);
    }
  }
  /* Drive ids where known; "doc" becomes an entry in files */
  function toApp(o, map, need){
    if (Array.isArray(o)) return o.map(x => toApp(x, map, need));
    if (!isObj(o)) return o;
    const r = {};
    for (const [k, v] of Object.entries(o)){
      if (ATT.includes(k) && typeof v === "string" && HEX.test(v)){ if (!map[v]) need[v] = need[v] || o.title || (k === "cover" ? "portada" : "documento"); r[k] = map[v] || v; }
      else r[k] = toApp(v, map, need);
    }
    if (typeof r.doc === "string"){ const d = r.doc; delete r.doc; r.files = [{ id: "__docf", asset: d, title: "Copia de la reserva", type: "application/pdf" }, ...(r.files || []).filter(f => !(f && f.id === "__docf"))]; }
    return r;
  }
  /* art = data in the file; state = this app; uploaded = {Claude id: Drive id} */
  function merge(art, state, uploaded){
    const sync = (state.settings || {}).wlSync || {}, known = new Set(sync.items || []), knownTrips = new Set(sync.trips || []);
    const A = art.trips || {}, P = state.trips || {}, map = {}, need = {}, trips = {}; let removed = 0;
    for (const id of Object.keys(A)) if (P[id]) pair(A[id], P[id], map);
    Object.assign(map, uploaded || {});
    for (const id of new Set([...Object.keys(A), ...Object.keys(P)])){
      if (!A[id]){ if (knownTrips.has(id)) removed++; else trips[id] = P[id]; continue; }
      trips[id] = toApp(P[id] ? mergeTrip(A[id], P[id], known) : A[id], map, need);
    }
    const togo = clone(art.togo || {}); for (const [id, x] of Object.entries(state.togo || {})) if (!togo[id] && x && x.src === "laura") togo[id] = x;
    return { trips, togo, need, removed, wlSync: { at: new Date().toISOString(), trips: Object.keys(A), items: [...itemIds(A, new Set())] } };
  }
  /* only the JSON block is read; nothing in the file is ever run */
  function parse(html){
    const m = String(html).match(/<script id="wl-offline-data" type="application\/json">([\s\S]*?)<\/script>/); if (!m) return null;
    try { const d = JSON.parse(m[1]); return d && isObj(d.trips) && Object.keys(d.trips).length ? d : null; } catch(e){ return null; }
  }
  const api = { merge, parse };
  if (typeof module !== "undefined") module.exports = api; else window.__wlMerge = api;
})();
