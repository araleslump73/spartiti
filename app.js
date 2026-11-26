/* Spartiti: Google Drive per un tablet vecchio (Firefox 68, Android 4.4).
   Niente framework, niente build. Sintassi limitata a ciò che Firefox 68 supporta
   (niente ?. e ??; Blob.arrayBuffer non esiste: si usa new Response(blob)). */
"use strict";

var CFG = window.SPARTITI_CONFIG || {};
var SCOPE = "https://www.googleapis.com/auth/drive";
var API = "https://www.googleapis.com/drive/v3/files";
var UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
var FOLDER = "application/vnd.google-apps.folder";
var DOC = "application/vnd.google-apps.document";
var SHORTCUT = "application/vnd.google-apps.shortcut";
var GAPPS = "application/vnd.google-apps.";
var FIELDS = "id,name,mimeType,parents,modifiedTime,size,shortcutDetails(targetId,targetMimeType)";
var MAX_FILE = 80 * 1024 * 1024;          // file più grandi non vengono scaricati offline
var REDIRECT = location.origin + location.pathname.replace(/index\.html$/, "");

function $(s) { return document.querySelector(s); }
function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
var LS = {
  get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
};

// ------------------------------------------------------------------ errori
// Errori imprevisti: mostrati in alto invece di sparire in silenzio
window.addEventListener("error", function (e) {
  var b = document.getElementById("info");
  if (b) b.innerHTML = '<span class="err">Errore: ' + esc(e.message || "sconosciuto") + "</span>";
});
window.addEventListener("unhandledrejection", function (e) {
  var b = document.getElementById("info"), r = e.reason;
  if (b && !(r && r.kind)) b.innerHTML = '<span class="err">Errore: ' + esc((r && (r.message || r)) || "sconosciuto") + "</span>";
});
function AppError(msg, kind) { this.message = msg; this.kind = kind; }
AppError.prototype = Object.create(Error.prototype);
function isNetErr(e) { return e instanceof TypeError || (e && e.kind === "offline"); }

// ------------------------------------------------------------------ login Google (OAuth implicito, redirect)
var token = LS.get("tok", ""), tokenExp = +LS.get("tokExp", "0");
function haveToken() { return !!token && Date.now() < tokenExp - 60000; }

function login(silent) {
  var state = Math.random().toString(36).slice(2) + Date.now();
  LS.set("oauthState", state);   // localStorage: condiviso fra l'app installata e la scheda di login di Google
  LS.set("ret", location.hash || "#/");
  if (silent) LS.set("silentAt", String(Date.now()));
  var p = new URLSearchParams({
    client_id: CFG.clientId, redirect_uri: REDIRECT, response_type: "token",
    scope: SCOPE, include_granted_scopes: "true", state: state
  });
  if (silent) p.set("prompt", "none");
  location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + p.toString();
}

var authError = "";
function handleOAuthReturn() {
  var h = location.hash;
  if (!/(^#|&)(access_token|error)=/.test(h)) return;
  var p = new URLSearchParams(h.slice(1));
  var ret = LS.get("ret", "#/");
  if (p.get("state") && p.get("state") === LS.get("oauthState", "")) {
    if (p.get("access_token")) {
      token = p.get("access_token");
      tokenExp = Date.now() + (parseInt(p.get("expires_in"), 10) || 3600) * 1000;
      LS.set("tok", token); LS.set("tokExp", String(tokenExp));
    } else {
      authError = p.get("error") || "errore";
    }
  }
  LS.del("oauthState");
  history.replaceState(null, "", REDIRECT + ret);
}

function logout() { token = ""; tokenExp = 0; LS.del("tok"); LS.del("tokExp"); }

// Serve un token: se possibile rinnovo silenzioso (la pagina viene ricaricata).
function clientOk() { return !!CFG.clientId && !/INCOLLA/.test(CFG.clientId); }
function needToken() {
  if (navigator.onLine === false) return Promise.reject(new AppError("Sei offline", "offline"));
  if (!clientOk()) return Promise.reject(new AppError("Client ID mancante", "login"));
  var last = +LS.get("silentAt", "0");
  if (!authError && Date.now() - last > 60000) { login(true); return new Promise(function () {}); }
  return Promise.reject(new AppError("Serve l'accesso a Google", "login"));
}

// ------------------------------------------------------------------ Drive API
async function api(url, opts) {
  opts = opts || {};
  if (!haveToken()) await needToken();
  var headers = Object.assign({}, opts.headers || {}, { Authorization: "Bearer " + token });
  var r = await fetch(url, Object.assign({}, opts, { headers: headers }));
  if (r.status === 401) { logout(); await needToken(); }
  if (!r.ok) {
    var t = ""; try { t = await r.text(); } catch (e) {}
    var msg = "Drive " + r.status;
    try { msg += ": " + JSON.parse(t).error.message; } catch (e) { msg += " " + t.slice(0, 150); }
    throw new AppError(msg, "http" + r.status);
  }
  return r;
}
async function dMeta(id) {
  var r = await api(API + "/" + encodeURIComponent(id) + "?supportsAllDrives=true&fields=" + encodeURIComponent(FIELDS));
  var m = await r.json();
  if (id === "root" || (!m.parents && m.mimeType === FOLDER && m.name === "My Drive")) m.name = "Il mio Drive";
  return m;
}
async function dChildren(id) {
  var out = [], pageToken = "";
  do {
    var p = new URLSearchParams({
      pageSize: "300", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
      orderBy: "folder,name_natural", q: "'" + id + "' in parents and trashed=false",
      fields: "nextPageToken,files(" + FIELDS + ")"
    });
    if (pageToken) p.set("pageToken", pageToken);
    var j = await (await api(API + "?" + p.toString())).json();
    out = out.concat(j.files || []);
    pageToken = j.nextPageToken || "";
  } while (pageToken);
  return out;
}
async function dSearch(q) {
  var p = new URLSearchParams({
    pageSize: "100", supportsAllDrives: "true", includeItemsFromAllDrives: "true", orderBy: "folder,name_natural",
    q: "name contains '" + q.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "' and trashed=false",
    fields: "files(" + FIELDS + ")"
  });
  return (await (await api(API + "?" + p.toString())).json()).files || [];
}
async function dExportHtml(id) {
  return (await api(API + "/" + encodeURIComponent(id) + "/export?mimeType=text%2Fhtml")).text();
}
async function dBlob(m) {
  if (m.mimeType.indexOf(GAPPS) === 0)   // Fogli, Presentazioni...: come PDF
    return (await api(API + "/" + encodeURIComponent(m.id) + "/export?mimeType=application%2Fpdf")).blob();
  return (await api(API + "/" + encodeURIComponent(m.id) + "?alt=media&supportsAllDrives=true")).blob();
}
async function dUpdateHtml(id, html) {
  await api(UPLOAD + "/" + encodeURIComponent(id) + "?uploadType=media&supportsAllDrives=true",
    { method: "PATCH", headers: { "Content-Type": "text/html; charset=UTF-8" }, body: html });
}
function dUpload(folderId, file, onProgress) {
  return new Promise(function (resolve, reject) {
    var b = "spartiti" + Date.now();
    var meta = { name: file.name, parents: [folderId] };
    var body = new Blob(["--" + b + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(meta) +
      "\r\n--" + b + "\r\nContent-Type: " + (file.type || "application/octet-stream") + "\r\n\r\n", file, "\r\n--" + b + "--"]);
    var x = new XMLHttpRequest();
    x.open("POST", UPLOAD + "?uploadType=multipart&supportsAllDrives=true&fields=id,name");
    x.setRequestHeader("Authorization", "Bearer " + token);
    x.setRequestHeader("Content-Type", "multipart/related; boundary=" + b);
    x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = function () { x.status < 300 ? resolve() : reject(new AppError("Upload fallito (" + x.status + ")")); };
    x.onerror = function () { reject(new AppError("Errore di rete durante l'upload", "offline")); };
    x.send(body);
  });
}
function target(m) {   // segue le scorciatoie di Drive
  if (m.mimeType === SHORTCUT && m.shortcutDetails)
    return { id: m.shortcutDetails.targetId, mimeType: m.shortcutDetails.targetMimeType };
  return { id: m.id, mimeType: m.mimeType };
}

// ------------------------------------------------------------------ archivio offline (IndexedDB)
var DB = {
  db: null,
  open: function () {
    if (DB.db) return Promise.resolve(DB.db);
    return new Promise(function (res, rej) {
      var r = indexedDB.open("spartiti", 2);
      r.onupgradeneeded = function () {
        var d = r.result;
        ["files",    // {id, meta, html|blob, pins[], savedAt}
         "folders",  // {id, meta, children[], pins[], savedAt}      (scaricate per l'offline)
         "pins",     // {id, name, mimeType, savedAt, count}
         "lists"     // {id, meta, children[], t}                    (elenchi visti: aprono subito)
        ].forEach(function (n) { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n, { keyPath: "id" }); });
      };
      r.onsuccess = function () { DB.db = r.result; res(DB.db); };
      r.onerror = function () { rej(r.error); };
    });
  },
  req: function (store, mode, fn) {
    return DB.open().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction(store, mode), out;
        var q = fn(tx.objectStore(store));
        if (q) q.onsuccess = function () { out = q.result; };
        tx.oncomplete = function () { res(out); };
        tx.onerror = function () { rej(tx.error); };
        tx.onabort = function () { rej(tx.error || new AppError("Spazio esaurito?")); };
      });
    });
  },
  get: function (s, k) { return DB.req(s, "readonly", function (o) { return o.get(k); }); },
  put: function (s, v) { return DB.req(s, "readwrite", function (o) { return o.put(v); }); },
  del: function (s, k) { return DB.req(s, "readwrite", function (o) { return o.delete(k); }); },
  all: function (s) { return DB.req(s, "readonly", function (o) { return o.getAll(); }); },
  keys: function (s) { return DB.req(s, "readonly", function (o) { return o.getAllKeys(); }); }
};

// ------------------------------------------------------------------ link nei documenti
function mapLink(u) {
  var m = u.match(/^https?:\/\/(?:www\.)?google\.com\/url\?(?:[^#]*&)?q=([^&]+)/);
  if (m) { try { u = decodeURIComponent(m[1]); } catch (e) {} }
  m = u.match(/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/);
  if (m) return { t: "d", id: m[1], url: u };
  m = u.match(/(?:drive|docs)\.google\.com\/(?:file|document|presentation|spreadsheets)\/(?:u\/\d+\/)?d\/([\w-]+)/) ||
      u.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([\w-]+)/);
  if (m) return { t: "f", id: m[1], url: u };
  return { t: "x", url: u };
}
function parseDoc(html) {
  var d = new DOMParser().parseFromString(html, "text/html");
  Array.prototype.forEach.call(d.querySelectorAll("script"), function (s) { s.remove(); });
  var css = Array.prototype.map.call(d.querySelectorAll("style"), function (s) { return s.textContent; }).join("\n");
  return { d: d, css: css, cls: d.body.className, body: d.body };
}
function docLinks(html) {   // link del Doc: Drive (t "f"/"d") oppure esterni (t "x"), senza ripetizioni
  var out = [], seen = {};
  Array.prototype.forEach.call(parseDoc(html).body.querySelectorAll("a[href]"), function (a) {
    var l = mapLink(a.getAttribute("href"));
    var k = l.t + ":" + (l.t === "x" ? l.url : l.id);
    if (seen[k]) return;
    seen[k] = 1;
    l.text = (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
    out.push(l);
  });
  return out;
}

// Link esterni a spartiti (PDF o immagini fuori da Drive): si salvano per l'offline solo se il sito
// permette di leggerli da un'altra pagina (CORS); altrimenti restano link da aprire online.
// L'id locale è ricavato dall'indirizzo, così lo stesso link non viene mai salvato due volte.
var EXT = "ext:";
var extIdx = {};                     // url -> id locale: dentro un Doc il link porta al file scaricato
try { extIdx = JSON.parse(LS.get("extIdx", "{}")) || {}; } catch (e) { extIdx = {}; }
function extMime(u) {                // "" per le pagine web, che offline non si possono consultare
  var m = /\.(pdf|png|jpe?g|gif|webp)(?=[?#]|$)/i.exec(u);
  if (!m) return "";
  var x = m[1].toLowerCase();
  return x === "pdf" ? "application/pdf" : "image/" + (x === "jpg" ? "jpeg" : x);
}
function extId(u) {
  var h = 5381;
  for (var i = 0; i < u.length; i++) h = ((h << 5) + h + u.charCodeAt(i)) | 0;
  return EXT + (h >>> 0).toString(36) + "-" + u.length.toString(36);
}
function extRemember(u, id) {
  if (extIdx[u] === id) return;
  extIdx[u] = id;
  try { LS.set("extIdx", JSON.stringify(extIdx)); } catch (e) {}
}
function extForget(u) {
  if (!(u in extIdx)) return;
  delete extIdx[u];
  try { LS.set("extIdx", JSON.stringify(extIdx)); } catch (e) {}
}
function linkName(u) {               // nome leggibile di un link, per i messaggi ("saltati: ...")
  var p = u.split("#")[0].split("?")[0], n = p.slice(p.lastIndexOf("/") + 1);
  try { n = decodeURIComponent(n); } catch (e) {}
  return n || u;
}
function viewerUrl(u) {              // alcuni Doc linkano l'anteprima: .../viewer?url=<indirizzo vero>
  var m = /(?:\/viewer|\/gview)\?[^#]*\burl=([^&]+)/.exec(u);
  if (!m) return u;
  try { return decodeURIComponent(m[1]); } catch (e) { return u; }
}
// L'export reale di Google scrive font-size:11pt dentro ogni tag (style="..."), non solo nelle classi:
// qui pt -> rem (11pt = 1rem) così A-/A+ e il pinch scalano tutto. Al salvataggio si torna ai pt.
function ptToRemHtml(h) {
  return h.replace(/font-size:\s*([\d.]+)pt/g, function (a, n) { return "font-size:" + (n / 11).toFixed(3) + "rem"; });
}
function remToPtHtml(h) {
  return h.replace(/font-size:\s*([\d.]+)rem/g, function (a, n) { return "font-size:" + (Math.round(n * 11 * 100) / 100) + "pt"; });
}
// Tema scuro: i colori dei Doc (testo colorato, evidenziature, bordi) si ADATTANO invece di essere cancellati,
// sempre in modo che restino ben leggibili: ogni colore del testo viene schiarito (mantenendo la tinta) finché il
// contrasto col fondo nero è almeno 7:1 (nero -> bianco, blu scuro -> azzurro, rosso -> rosso chiaro...).
// Le evidenziature restano e il testo sopra è nero o bianco, quello che si legge meglio.
// Solo per la visualizzazione: la modifica usa sempre i colori originali e non salva mai quelli adattati.
function hexRgb(x) {
  x = x.replace("#", "");
  if (x.length === 3) x = x.charAt(0) + x.charAt(0) + x.charAt(1) + x.charAt(1) + x.charAt(2) + x.charAt(2);
  return [parseInt(x.substr(0, 2), 16), parseInt(x.substr(2, 2), 16), parseInt(x.substr(4, 2), 16)];
}
function rgbHex(c) {
  return "#" + c.map(function (v) { v = Math.max(0, Math.min(255, Math.round(v))); return (v < 16 ? "0" : "") + v.toString(16); }).join("");
}
function relLum(c) {                                           // luminanza relativa (WCAG)
  function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
function contrast(a, b) {
  var la = relLum(a), lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function rgbToHsl(c) {
  var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  var l = (mx + mn) / 2, s = 0, hu = 0, d = mx - mn;
  if (d) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    hu = mx === r ? ((g - b) / d + (g < b ? 6 : 0)) : mx === g ? ((b - r) / d + 2) : ((r - g) / d + 4);
    hu /= 6;
  }
  return [hu, s, l];
}
function hslToRgb(x) {
  var hu = x[0], s = x[1], l = x[2];
  if (!s) return [l * 255, l * 255, l * 255];
  function f(p, q, t) {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
  }
  var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return [f(p, q, hu + 1 / 3) * 255, f(p, q, hu) * 255, f(p, q, hu - 1 / 3) * 255];
}
var BLACK = [0, 0, 0];
function flipHex(x) {                                          // per i bordi: scuro -> chiaro, stessa tinta
  var hsl = rgbToHsl(hexRgb(x));
  if (hsl[2] < 0.5) hsl[2] = 1 - hsl[2];
  return rgbHex(hslToRgb(hsl));
}
function textOnDark(x) {                                       // per il testo: sempre ben leggibile su nero
  var hsl = rgbToHsl(hexRgb(x));
  if (hsl[2] < 0.5) hsl[2] = 1 - hsl[2];
  var rgb = hslToRgb(hsl), n = 0;
  while (contrast(rgb, BLACK) < 7 && hsl[2] < 1 && n++ < 60) { hsl[2] = Math.min(1, hsl[2] + 0.02); rgb = hslToRgb(hsl); }
  return rgbHex(rgb);
}
var HEXRE = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g;
function adaptStyle(style) {
  var decls = style.split(";"), out = [], bg = null, origColor = null, colorAt = -1;
  for (var i = 0; i < decls.length; i++) {
    var d = decls[i], k = d.indexOf(":");
    if (k < 0) { if (d.trim()) out.push(d.trim()); continue; }
    var prop = d.slice(0, k).trim().toLowerCase(), val = d.slice(k + 1).trim();
    if (prop === "background-color") {
      var m = val.match(HEXRE);
      if (m && Math.min.apply(null, hexRgb(m[0])) >= 245) continue;   // solo il bianco (o quasi) della pagina: via; giallo, rosa... restano
      if (m) bg = hexRgb(m[0]);
      out.push(prop + ":" + val);
    } else if (prop === "color") {
      var mc = val.match(HEXRE);
      origColor = mc ? hexRgb(mc[0]) : null;
      colorAt = out.length;
      out.push("color:" + val.replace(HEXRE, textOnDark));
    } else if (prop.indexOf("border") === 0 || prop === "text-decoration-color" || prop === "outline-color") {
      out.push(prop + ":" + val.replace(HEXRE, flipHex));
    } else out.push(d.trim());
  }
  if (bg) {                                                      // evidenziatura: testo che si legge bene sul suo colore
    var txt = (origColor && contrast(origColor, bg) >= 7) ? rgbHex(origColor)
            : (contrast(BLACK, bg) >= contrast([255, 255, 255], bg) ? "#000000" : "#ffffff");
    if (colorAt >= 0) out[colorAt] = "color:" + txt; else out.push("color:" + txt);
  }
  return out.join(";");
}
function adaptDark(html) {
  // gli attributi contengono entità (&quot;Arial&quot;): si decodificano prima di dividere per ";", poi si ricodificano
  return html.replace(/style="([^"]*)"/g, function (a, s) {
    var r = adaptStyle(s.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    return 'style="' + r.replace(/&/g, "&amp;").replace(/"/g, "&quot;") + '"';
  });
}
function isDarkTheme() { return document.documentElement.classList.contains("dark"); }

// CSS dei Doc: confinato dentro #doc, pt -> rem (così A-/A+ ingrandisce tutto)
function docCss(css) {
  css = css.replace(/@import[^;]*;/g, "")
           .replace(/font-size:\s*([\d.]+)pt/g, function (a, n) { return "font-size:" + (n / 11).toFixed(3) + "rem"; });
  return css.replace(/([^{}]+)\{([^{}]*)\}/g, function (all, sel, body) {
    sel = sel.trim();
    if (!sel || sel.charAt(0) === "@") return "";
    return sel.split(",").map(function (s) {
      s = s.trim();
      return /^(html|body)\b/.test(s) ? s.replace(/^(html|body)/, "#doc") : "#doc " + s;
    }).join(",") + "{" + body + "}";
  });
}

// ------------------------------------------------------------------ preferenze: zoom, tema, schermo intero
var zoom = parseFloat(LS.get("zoom", "1.5")) || 1.5;   // testo di Doc ed elenchi (1.5 = comodo da leggere)
function applyZoom() { document.documentElement.style.fontSize = (16 * zoom) + "px"; }
function clampZ(z, lo, hi) { return Math.max(lo, Math.min(hi, z)); }
function setZoom(d) {
  if (cur.zstep) return cur.zstep(d);        // PDF: ha il suo zoom (larghezza pagina)
  zoom = clampZ(Math.round((zoom + d) * 10) / 10, 0.6, 3.5);
  LS.set("zoom", String(zoom)); applyZoom();
}
function toggleTheme() {
  var dark = document.documentElement.classList.toggle("dark");
  LS.set("theme", dark ? "dark" : "light");
  if (cur.theme) cur.theme();
}
// Schermo intero a 3 stati: 0 normale, 1 intero (barra dell'app visibile), 2 intero senza barra.
// Firefox permette il fullscreen solo dopo un tocco: se è l'impostazione salvata (predefinita: sì),
// parte automaticamente al primo tocco dopo l'apertura.
var fsMode = 0;
function fsEl() { return document.fullscreenElement || document.mozFullScreenElement; }
function enterFs() { var e = document.documentElement; (e.requestFullscreen || e.mozRequestFullScreen).call(e); }
function exitFs() { var d = document; if (fsEl()) (d.exitFullscreen || d.mozCancelFullScreen).call(d); }
function setBar() { document.body.classList.toggle("nobar", fsMode === 2); }
function toggleFs() {
  if (fsMode === 0) { fsMode = 1; enterFs(); }
  else if (fsMode === 1) { fsMode = 2; }
  else { fsMode = 0; exitFs(); }
  LS.set("fs", fsMode ? "1" : "0");
  setBar();
}
function onFsChange() {
  if (!fsEl() && fsMode) { fsMode = 0; setBar(); }   // uscito con il tasto indietro di Android
}
function armAutoFs() {
  if (LS.get("fs", "1") !== "1" || fsEl()) return;
  function go() {
    document.removeEventListener("click", go, true);
    document.removeEventListener("touchend", go, true);
    if (!fsEl() && LS.get("fs", "1") === "1") { fsMode = 1; try { enterFs(); } catch (e) { fsMode = 0; } setBar(); }
  }
  document.addEventListener("click", go, true);
  document.addEventListener("touchend", go, true);
}

// ------------------------------------------------------------------ interfaccia
var view = $("#view"), cur = {};
var BTN = ["bMinus", "bPlus", "bUpload", "bEdit", "bSave", "bOffline"];
function chrome(title, buttons) {
  $("#title").textContent = title || "Spartiti";   // document.title resta fisso: è il nome del collegamento sulla Home
  BTN.forEach(function (b) { $("#" + b).hidden = (buttons || []).indexOf(b) < 0; });
}
function info(html) { $("#info").innerHTML = html || ""; }
function crumbs(html) { $("#crumbs").innerHTML = html || ""; }
function msg(html, isErr) { view.innerHTML = '<div class="msg' + (isErr ? " err" : "") + '">' + html + "</div>"; }
function go(h) { if (location.hash === h) route(); else location.hash = h; }
function icon(mt) {
  if (mt === FOLDER) return "📁";
  if (mt === DOC) return "📄";
  if (mt === "application/pdf") return "📕";
  if (/^image\//.test(mt)) return "🖼";
  if (/^audio\//.test(mt)) return "🎵";
  return "📃";
}
function fmtDate(t) { var d = new Date(t); return d.toLocaleDateString() + " " + d.toLocaleTimeString().slice(0, 5); }
// Indicatore online/offline nella barra (nessun banner: non occupa spazio)
function updateNet() {
  var off = navigator.onLine === false || !!cur.stale;
  var n = $("#net");
  n.textContent = off ? "offline" : "online";
  n.className = off ? "off" : "on";
}
// Se sei online ma senza accesso a Google, un banner discreto propone il login
function staleNote(savedAt) {
  cur.stale = true; updateNet();
  if (navigator.onLine === false) return "";
  return (!haveToken() ? "Non collegato a Google" : "Drive non raggiungibile") +
    ": copia del " + fmtDate(savedAt) + ' <button onclick="login(false)">Accedi</button>';
}

function showLogin(note) {
  chrome("Spartiti", []); crumbs("");
  var bad = !clientOk();
  msg((note ? "<p>" + esc(note) + "</p>" : "") +
    (bad ? '<p class="err">Manca il Client ID in config.js (vedi README).</p>'
         : '<p><button onclick="authError=\'\';login(false)">Accedi con Google</button></p>') +
    '<p><a href="#/off">Apri i file scaricati per l\'offline</a></p>');
}

function showError(e) {
  if (e && e.kind === "login") return showLogin(authError ? "Accesso non riuscito (" + authError + ")." : "");
  msg(esc(e && e.message || e) + '<p><a href="#/off">File scaricati per l\'offline</a></p>', true);
}

// ------------------------------------------------------------------ dati: rete con ripiego sulla copia offline
function canTryNet() { return navigator.onLine !== false; }

async function cachedFolder(id) { return (await DB.get("folders", id)) || (await DB.get("lists", id)); }

async function loadFolder(id) {
  var cached = await cachedFolder(id);
  if (canTryNet() && (haveToken() || !cached)) {
    try {
      var r = await Promise.all([dMeta(id), dChildren(id)]);
      var pinned = await DB.get("folders", id);
      if (pinned) { pinned.meta = r[0]; pinned.children = r[1]; pinned.savedAt = Date.now(); DB.put("folders", pinned); }
      DB.put("lists", { id: id, meta: r[0], children: r[1], t: Date.now() });
      return { meta: r[0], children: r[1], live: true };
    } catch (e) {
      if (!cached) throw isNetErr(e) ? new AppError("Questa cartella non è stata scaricata per l'offline.") : e;
      if (!isNetErr(e)) throw e;
    }
  }
  if (cached) return { meta: cached.meta, children: cached.children, live: false, savedAt: cached.savedAt || cached.t };
  throw new AppError("Questa cartella non è stata scaricata per l'offline.");
}

async function loadFile(id) {
  if (id.indexOf(EXT) === 0) {                 // spartito scaricato da un link esterno: solo la copia locale
    var e = await DB.get("files", id);
    if (e) { e.live = false; return e; }
    throw new AppError("Questo file esterno non è stato scaricato per l'offline.");
  }
  var cached = await DB.get("files", id);
  if (canTryNet() && (haveToken() || !cached)) {
    try {
      var m = await dMeta(id);
      var t = target(m);
      if (t.id !== m.id || t.mimeType === FOLDER) return { redirect: (t.mimeType === FOLDER ? "#/d/" : "#/f/") + t.id };
      var rec = { id: id, meta: m, savedAt: Date.now(), pins: cached ? cached.pins : [] };
      if (m.mimeType === DOC) rec.html = await dExportHtml(id);
      else if (cached && cached.blob && cached.meta.modifiedTime === m.modifiedTime) rec.blob = cached.blob;
      else rec.blob = await dBlob(m);
      if (cached) DB.put("files", rec);            // tiene aggiornata la copia offline
      rec.live = true;
      return rec;
    } catch (e) {
      if (!cached) throw isNetErr(e) ? new AppError("Questo file non è stato scaricato per l'offline: apri il documento online e premi ⬇.") : e;
      if (!isNetErr(e)) throw e;
    }
  }
  if (cached) { cached.live = false; return cached; }
  throw new AppError("Questo file non è stato scaricato per l'offline.");
}

async function metaAny(id) {
  var c = await DB.get("folders", id) || await DB.get("files", id);
  if (c) return c.meta;
  if (canTryNet() && haveToken()) return dMeta(id);
  return null;
}
var crumbCache = {};
// Riga del percorso: solo le cartelle PRECEDENTI (per risalire). La cartella corrente è già il titolo
// nella barra in alto, quindi non si ripete; alla radice la riga non compare.
async function renderCrumbs(id, seq) {
  var key = "cr2:" + id;
  var saved = LS.get(key, "");
  if (saved) crumbs(saved);                   // percorso già noto: appare subito, poi si aggiorna
  var chain = [], n = 0;
  while (id && n++ < 12) {
    var m = crumbCache[id] || await metaAny(id).catch(function () { return null; });
    if (!m) break;
    crumbCache[id] = m;
    chain.unshift(m);
    id = m.parents && m.parents[0];
  }
  if (seq !== navSeq) return;
  chain.pop();                                // via la cartella corrente (è nel titolo)
  var html = chain.map(function (m) { return '<a href="#/d/' + m.id + '">' + esc(m.name) + "</a>"; }).join(" &#8250; ");
  LS.set(key, html);
  crumbs(html);
}

// ------------------------------------------------------------------ viste
var navSeq = 0;
// Posizione di scorrimento per ogni pagina: tornando indietro (da un link, dal PDF...) si riparte dalla stessa riga.
try { history.scrollRestoration = "manual"; } catch (e) {}
var scrollPos = {}, shownHash = null, shownReady = false, pendingY = 0;
try { scrollPos = JSON.parse(sessionStorage.getItem("sp") || "{}") || {}; } catch (e) {}
function saveScroll() {
  if (shownHash === null || !shownReady) return;      // la pagina precedente non era ancora disegnata: non sovrascrivere
  scrollPos[shownHash] = Math.round(window.pageYOffset);
  try { sessionStorage.setItem("sp", JSON.stringify(scrollPos)); } catch (e) {}
}
function applyPending() {                              // da chiamare appena il contenuto è disegnato
  shownReady = true;
  if (pendingY > 0) { lastY = pendingY; window.scrollTo(0, pendingY); }   // lastY: la barra non si nasconde per questo salto
  pendingY = 0;
}
async function route() {
  var seq = ++navSeq;
  if (cur.cleanup) cur.cleanup();
  saveScroll();
  var h = location.hash || "#/";
  shownHash = h; shownReady = false; pendingY = scrollPos[h] || 0;
  cur = {}; info(""); crumbs(""); updateNet();
  $("#bar").classList.remove("hid"); barHid = false; lastY = 0; window.scrollTo(0, 0);   // nuova pagina: barra visibile, in cima
  var m = h.match(/^#\/(d|f|e|s|off)?\/?(.*)$/) || [];
  var kind = m[1], arg = decodeURIComponent(m[2] || "");
  try {
    if (!kind) {
      if (!canTryNet()) return go("#/off");
      if (!haveToken() && authError) return showLogin(authError === "interaction_required" || authError === "consent_required" ? "" : "Accesso non riuscito (" + authError + ").");
      return go("#/d/root");
    }
    if (kind === "off") await showOffline(seq);
    else if (kind === "d") await showFolder(arg, seq);
    else if (kind === "f") await showFile(arg, seq);
    else if (kind === "e") await showEdit(arg, seq);
    else if (kind === "s") await showSearch(arg, seq);
    if (seq === navSeq) applyPending();                // per le viste che non l'hanno già fatto
  } catch (e) {
    if (seq === navSeq) showError(e);
  }
}

function rowsHtml(items, offKeys) {
  return items.map(function (f) {
    var t = target(f);
    var off = offKeys && offKeys.indexOf(t.id) >= 0 ? '<span class="off">&#9679; offline</span>' : "";
    return '<a class="row" href="#/' + (t.mimeType === FOLDER ? "d" : "f") + "/" + t.id + '"><span class="ic">' +
      icon(t.mimeType) + '</span><span class="nm">' + esc(f.name) + "</span>" + off + "</a>";
  }).join("");
}

// Ordinamento (nome / data / tipo): scelta ricordata. Le cartelle restano sempre in cima.
// Data: prima le più recenti; toccando di nuovo lo stesso criterio si inverte l'ordine.
var sortKey = LS.get("sortKey", "name"), sortDesc = LS.get("sortDesc", sortKey === "date" ? "1" : "0") === "1";
function typeKey(f) {
  var t = target(f);
  var ext = (/\.([A-Za-z0-9]+)$/.exec(f.name) || [])[1];
  return (t.mimeType || "") + "|" + (ext ? ext.toLowerCase() : "");
}
function sortItems(items) {
  var nat = function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }); };
  var dir = sortDesc ? -1 : 1;
  return items.slice().sort(function (a, b) {
    var fa = target(a).mimeType === FOLDER, fb = target(b).mimeType === FOLDER;
    if (fa !== fb) return fa ? -1 : 1;
    var c = 0;
    if (sortKey === "date") c = (a.modifiedTime || "") < (b.modifiedTime || "") ? -1 : (a.modifiedTime || "") > (b.modifiedTime || "") ? 1 : 0;
    else if (sortKey === "type") { var ka = typeKey(a), kb = typeKey(b); c = ka < kb ? -1 : ka > kb ? 1 : 0; }
    return (c * dir) || nat(a, b);
  });
}
function sortBarHtml() {
  return '<div class="sortbar">Ordina:' + [["name", "Nome"], ["date", "Data"], ["type", "Tipo"]].map(function (k) {
    var on = sortKey === k[0];
    return '<button type="button" class="act' + (on ? " on" : "") + '" data-sort="' + k[0] + '">' + k[1] + (on ? (sortDesc ? " ↓" : " ↑") : "") + "</button>";
  }).join("") + "</div>";
}
function bindSort(redraw) {
  Array.prototype.forEach.call(view.querySelectorAll("[data-sort]"), function (b) {
    b.onclick = function () {
      var k = b.dataset.sort;
      if (k === sortKey) sortDesc = !sortDesc; else { sortKey = k; sortDesc = k === "date"; }
      LS.set("sortKey", sortKey); LS.set("sortDesc", sortDesc ? "1" : "0");
      redraw();
    };
  });
}

function folderSig(ch) { return ch.map(function (f) { return f.id + "|" + f.name; }).join("\n"); }

async function paintFolder(id, seq, r) {
  var keys = await Promise.all([DB.keys("files"), DB.keys("folders")]);
  if (seq !== navSeq) return;
  cur = { kind: "folder", id: id, meta: r.meta, sig: folderSig(r.children) };
  chrome(r.meta.name, r.live ? ["bMinus", "bPlus", "bUpload", "bOffline"] : ["bMinus", "bPlus"]);
  info(r.live ? "" : staleNote(r.savedAt));
  var top = id === "root" || !(r.meta.parents) ?
    '<a class="row" href="#/off"><span class="ic">📥</span><span class="nm">Scaricati per l\'offline</span></a>' +
    '<form class="row" id="sf"><input id="q" type="search" placeholder="Cerca nel Drive…"> <button class="act">Cerca</button></form>' : "";
  var y = window.pageYOffset;                  // un ridisegno (aggiornamento dalla rete, cambio ordine) non sposta la lettura
  view.innerHTML = top + (r.children.length ? sortBarHtml() + rowsHtml(sortItems(r.children), keys[0].concat(keys[1])) : '<div class="msg">Cartella vuota.</div>');
  bindSort(function () { paintFolder(id, seq, r); });
  var sf = $("#sf");
  if (sf) sf.onsubmit = function (e) { e.preventDefault(); var q = $("#q").value.trim(); if (q) go("#/s/" + encodeURIComponent(q)); };
  if (shownReady) { lastY = y; window.scrollTo(0, y); } else applyPending();
  renderCrumbs(id, seq);
}

async function showFolder(id, seq) {
  chrome("…", ["bMinus", "bPlus"]);
  // apre subito l'ultimo elenco visto (se c'è), poi aggiorna dalla rete senza far aspettare
  var cached = await cachedFolder(id);
  if (seq !== navSeq) return;
  if (cached) await paintFolder(id, seq, { meta: cached.meta, children: cached.children, live: canTryNet() });
  else msg("Carico…");
  var r = await loadFolder(id);
  if (seq !== navSeq) return;
  if (cached && r.live && cur.sig === folderSig(r.children)) return;   // nessuna novità: non ridisegnare
  await paintFolder(id, seq, r);
}

async function showSearch(q, seq) {
  chrome("Ricerca: " + q, ["bMinus", "bPlus"]); msg("Cerco…");
  if (!canTryNet()) throw new AppError("La ricerca funziona solo online.");
  var items = await dSearch(q);
  if (seq !== navSeq) return;
  var keys = await DB.keys("files");
  function paint() {
    var y = window.pageYOffset;
    view.innerHTML = items.length ? sortBarHtml() + rowsHtml(sortItems(items), keys) : '<div class="msg">Nessun risultato.</div>';
    bindSort(paint);
    if (shownReady) { lastY = y; window.scrollTo(0, y); }
  }
  paint();
}

async function showFile(id, seq) {
  chrome("…", []); msg("Apro…");
  var r = await loadFile(id);
  if (seq !== navSeq) return;
  if (r.redirect) return location.replace(r.redirect);
  var m = r.meta;
  cur = { kind: "file", id: id, meta: m };
  if (!r.live && !r.ext) info(staleNote(r.savedAt));
  // nei documenti niente barra del percorso: serve spazio per leggere (c'è il tasto indietro)
  if (r.html !== undefined) {
    chrome(m.name, ["bMinus", "bPlus"].concat(r.live ? ["bEdit", "bOffline"] : []));
    renderDoc(r.html);
    if (!r.live) warnMissing(seq);                    // copia offline: segna cosa c'è e cosa manca
    return;
  }
  chrome(m.name, ["bMinus", "bPlus"].concat(r.live ? ["bOffline"] : []));
  var type = r.blob.type && r.blob.type !== "application/octet-stream" ? r.blob.type : m.mimeType;
  if (type === "application/pdf" || m.mimeType.indexOf(GAPPS) === 0) return renderPdf(r.blob, seq);
  var url = URL.createObjectURL(r.blob);
  cur.cleanup = function () { URL.revokeObjectURL(url); };
  if (/^image\//.test(type)) view.innerHTML = '<div style="text-align:center"><img src="' + url + '" style="max-width:100%"></div>';
  else if (/^audio\//.test(type)) view.innerHTML = '<div class="msg"><audio controls src="' + url + '" style="width:100%"></audio></div>';
  else if (/^text\//.test(type)) view.innerHTML = '<pre class="msg" style="white-space:pre-wrap">' + esc(await new Response(r.blob).text()) + "</pre>";
  else msg('Formato non visualizzabile qui. <a class="act" href="' + url + '" download="' + esc(m.name) + '">Scarica</a>');
}

// Apertura rapida: l'export di Google è regolare, quindi stili/corpo/link si ricavano da stringhe senza
// costruire l'albero DOM di una pagina da centinaia di KB (conta molto su un tablet lento).
function fastDoc(html) {
  var bm = html.match(/<body([^>]*)>([\s\S]*)<\/body>/i);
  if (!bm) return null;
  var css = "", re = /<style[^>]*>([\s\S]*?)<\/style>/gi, m;
  while ((m = re.exec(html))) css += m[1] + "\n";
  var cm = bm[1].match(/class="([^"]*)"/);
  var inner = bm[2].replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<a\s([^>]*?)href="([^"]*)"([^>]*)>/g, function (all, pre, href, post) {
      var l = mapLink(href.replace(/&amp;/g, "&"));
      if (l.t !== "x") return "<a " + pre + 'href="#/' + l.t + "/" + l.id + '"' + post + ">";
      if (extIdx[l.url]) return "<a " + pre + 'href="#/f/' + extIdx[l.url] + '"' + post + ">";
      return "<a " + pre + 'href="' + l.url.replace(/&/g, "&amp;").replace(/"/g, "&quot;") + '"' + post + ' target="_blank" rel="noopener">';
    });
  return { css: css, cls: cm ? cm[1] : "", body: inner };
}

function renderDoc(html) {
  var f = fastDoc(html);
  if (!f) {                                   // formato inatteso: strada lenta ma generale
    var p = parseDoc(html);
    Array.prototype.forEach.call(p.body.querySelectorAll("a[href]"), function (a) {
      var l = mapLink(a.getAttribute("href"));
      if (l.t === "x") {
        if (extIdx[l.url]) a.setAttribute("href", "#/f/" + extIdx[l.url]);
        else { a.setAttribute("href", l.url); a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener"); }
      } else a.setAttribute("href", "#/" + l.t + "/" + l.id);
    });
    f = { css: p.css, cls: p.cls, body: p.body.innerHTML };
  }
  var body = ptToRemHtml(f.body);
  if (isDarkTheme()) body = adaptDark(body);
  view.innerHTML = "<style>" + docCss(f.css) + '</style><div id="doc"><div class="' + esc(f.cls) + '">' + body + "</div></div>";
  applyPending();
  cur.theme = function () {                    // cambio tema: si ridisegna il Doc mantenendo la posizione
    var y = window.pageYOffset; renderDoc(html); window.scrollTo(0, y);
  };
  // i Doc di spartiti rimandano quasi sempre a PDF: si precarica pdf.js a riposo, così il primo PDF si apre prima
  setTimeout(function () { loadPdfjs().catch(function () {}); }, 1500);
}

// ---- PDF con pdf.js (caricato solo quando serve; resta in cache per l'offline)
var pdfjsReady = null;
function loadPdfjs() {
  if (!pdfjsReady) pdfjsReady = new Promise(function (res, rej) {
    var s = document.createElement("script");
    s.src = "pdfjs/pdf.min.js";
    s.onload = function () { window.pdfjsLib.GlobalWorkerOptions.workerSrc = "pdfjs/pdf.worker.min.js"; res(window.pdfjsLib); };
    s.onerror = function () { pdfjsReady = null; rej(new AppError("pdf.js non caricato")); };
    document.head.appendChild(s);
  });
  return pdfjsReady;
}
async function renderPdf(blob, seq) {
  var lib = await loadPdfjs();
  var data = new Uint8Array(await new Response(blob).arrayBuffer());
  // isEvalSupported:false chiude una vulnerabilità nota delle versioni vecchie di pdf.js
  // nessun accesso alla rete: i dati sono già qui, quindi si spegne tutto ciò che serve a scaricare a pezzi
  var pdf = await lib.getDocument({ data: data, isEvalSupported: false, disableRange: true, disableStream: true, disableAutoFetch: true }).promise;
  if (seq !== navSeq) { pdf.destroy(); return; }
  view.innerHTML = '<div id="pdf"></div>';
  var box = $("#pdf"), pages = [], timer = 0, obs;
  var MAXPX = 2000;                                  // lato massimo di una pagina disegnata (memoria del tablet)
  var pz = parseFloat(LS.get("pzoom", "1")) || 1;    // 1 = pagina larga come lo schermo
  var first = await pdf.getPage(1), base = first.getViewport({ scale: 1 });
  if (seq !== navSeq) { pdf.destroy(); return; }
  function cssWidth() { return Math.round(view.clientWidth * pz); }
  for (var i = 1; i <= pdf.numPages; i++) {
    var c = document.createElement("canvas");
    c.className = "pg"; c.dataset.n = i;
    box.appendChild(c);
    pages.push({ n: i, c: c, done: 0, gen: 0, vis: false, task: null, ar: 0 });
  }
  function size() {                                  // solo dimensioni CSS: immediato, la pagina si "stira"
    var w = cssWidth();
    pages.forEach(function (p) {
      p.c.style.width = w + "px";
      p.c.style.height = Math.round(w * (p.ar || base.height / base.width)) + "px";
    });
  }
  function release(p) {                              // pagina lontana: libera la memoria
    p.gen++;
    if (p.task) { try { p.task.cancel(); } catch (e) {} p.task = null; }
    if (p.done) { p.c.width = 1; p.c.height = 1; p.done = 0; }
  }
  function isDark() { return document.documentElement.classList.contains("dark"); }
  function draw(p) {
    var w = cssWidth(), dark = isDark(), key = w + (dark ? "d" : "l");
    if (p.done === key) return;
    var gen = ++p.gen;                               // un nuovo disegno rende obsoleto quello in corso
    if (p.task) { try { p.task.cancel(); } catch (e) {} p.task = null; }
    pdf.getPage(p.n).then(function (pg) {
      if (gen !== p.gen) return;
      var vp1 = pg.getViewport({ scale: 1 });
      var scale = w / vp1.width * Math.min(window.devicePixelRatio || 1, 1.5);
      scale = Math.min(scale, MAXPX / Math.max(vp1.width, vp1.height));
      var vp = pg.getViewport({ scale: scale });
      // si disegna su una tela nascosta: quella visibile resta intatta (mai nera) finché il disegno non è pronto
      var off = document.createElement("canvas");
      off.width = Math.ceil(vp.width); off.height = Math.ceil(vp.height);
      var octx = off.getContext("2d");
      var t = pg.render({ canvasContext: octx, viewport: vp });
      p.task = t;
      return t.promise.then(function () {
        if (gen !== p.gen) return;
        p.task = null;
        // sfondo bianco (pdf.js lascia la pagina trasparente); nel tema scuro i colori si invertono UNA volta qui,
        // invece di un filtro CSS che peserebbe a ogni fotogramma
        octx.globalCompositeOperation = "destination-over"; octx.fillStyle = "#fff";
        octx.fillRect(0, 0, off.width, off.height);
        if (dark) { octx.globalCompositeOperation = "difference"; octx.fillRect(0, 0, off.width, off.height); }
        octx.globalCompositeOperation = "source-over";
        var c = p.c;
        c.width = off.width; c.height = off.height;
        c.getContext("2d").drawImage(off, 0, 0);
        off.width = off.height = 1;
        p.ar = vp1.height / vp1.width;
        p.done = key;
        size();
      });
    }).catch(function (e) {
      if (e && e.name === "RenderingCancelledException") return;
      info('<span class="err">PDF pagina ' + p.n + ": " + esc(e && e.message || e) + "</span>");
    });
  }
  function redraw() { pages.forEach(function (p) { if (p.vis) draw(p); }); }
  size();
  obs = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var p = pages[e.target.dataset.n - 1];
      p.vis = e.isIntersecting;
      if (p.vis) draw(p); else release(p);
    });
  }, { rootMargin: "1000px 0px" });
  pages.forEach(function (p) { obs.observe(p.c); });
  applyPending();
  // zoom del PDF: A-/A+ e pinch. Durante il pinch cambia solo la dimensione; a fine gesto ridisegna nitido.
  cur.zlim = [0.5, 4];
  cur.theme = function () { pages.forEach(function (p) { p.done = 0; }); redraw(); };   // cambio tema: ridisegna
  cur.zget = function () { return pz; };
  cur.zset = function (z, commit) {
    pz = clampZ(z, 0.5, 4);
    if (commit) pz = Math.round(pz * 20) / 20;
    size();
    if (commit) { LS.set("pzoom", String(pz)); clearTimeout(timer); timer = setTimeout(redraw, 150); }
  };
  cur.zstep = function (d) { cur.zset(pz * (d > 0 ? 1.2 : 1 / 1.2), true); };
  cur.cleanup = function () { clearTimeout(timer); obs.disconnect(); pages.forEach(release); pdf.destroy(); };
}

// ---- modifica di un Google Doc (solo online)
async function showEdit(id, seq) {
  chrome("…", []); msg("Apro per la modifica…");
  if (!canTryNet()) throw new AppError("La modifica richiede la connessione.");
  var m = await dMeta(id);
  if (m.mimeType !== DOC) throw new AppError("Si possono modificare solo i Google Docs.");
  var html = await dExportHtml(id);
  if (seq !== navSeq) return;
  var p = parseDoc(html);
  chrome("Modifica: " + m.name, ["bMinus", "bPlus", "bSave"]);
  info("Modifica il testo e poi tocca <b>Salva</b>. Drive conserva la cronologia delle versioni.");
  view.innerHTML = "<style>" + docCss(p.css) + '</style><div id="doc" class="paper"><div class="' + esc(p.cls) + '" contenteditable="true">'  + ptToRemHtml(p.body.innerHTML) + "</div></div>";
  var ed = view.querySelector("[contenteditable]");
  var dirty = false;
  ed.addEventListener("input", function () { dirty = true; });
  ed.addEventListener("click", function (e) { if (e.target.closest("a")) e.preventDefault(); });
  window.onbeforeunload = function () { return dirty ? "Modifiche non salvate" : undefined; };
  cur = { kind: "edit", id: id, meta: m,
    cleanup: function () { window.onbeforeunload = null; },
    save: async function () {
      info("Salvo…");
      var fresh = parseDoc(await dExportHtml(id));          // parte da un export fresco: stili e intestazione intatti
      fresh.body.innerHTML = remToPtHtml(ed.innerHTML);   // dimensioni di nuovo in pt, come in origine
      var out = "<!DOCTYPE html>" + fresh.d.documentElement.outerHTML;
      await dUpdateHtml(id, out);
      dirty = false;
      var c = await DB.get("files", id);
      if (c) { c.html = await dExportHtml(id); c.savedAt = Date.now(); await DB.put("files", c); }
      info("Salvato ✔ <a href=\"#/f/" + id + "\">Torna al documento</a>");
    } };
}

// ---- upload nella cartella corrente
function startUpload() { $("#file").value = ""; $("#file").click(); }
$("#file").onchange = async function () {
  var files = Array.prototype.slice.call(this.files);
  if (!files.length || cur.kind !== "folder") return;
  var folder = cur.id;
  try {
    if (!haveToken()) await needToken();
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      progress("Carico " + (i + 1) + "/" + files.length + ": " + f.name);
      await dUpload(folder, f, function (x) { progress("Carico " + (i + 1) + "/" + files.length + ": " + f.name + " " + Math.round(x * 100) + "%"); });
    }
    progress(""); route();
  } catch (e) { progress(""); showError(e); }
};

// ------------------------------------------------------------------ download per l'offline
var stopReq = false;
function progress(t) { $("#prog").style.display = t ? "block" : "none"; $("#progTxt").textContent = t; }
$("#progStop").onclick = function () { stopReq = true; };

function addPin(rec, pin) { rec.pins = rec.pins || []; if (rec.pins.indexOf(pin) < 0) rec.pins.push(pin); return rec; }

async function cacheImages(html) {
  var c;
  try { c = await caches.open("spartiti-img"); } catch (e) { return; }   // Cache API: solo su HTTPS
  var imgs = parseDoc(html).body.querySelectorAll("img[src^='http']");
  for (var i = 0; i < imgs.length; i++) {
    var src = imgs[i].getAttribute("src");
    try { if (!(await c.match(src))) await c.put(src, await fetch(src, { mode: "no-cors" })); } catch (e) {}
  }
}

async function makeOffline(rootId) {
  if (navigator.storage && navigator.storage.persist) { try { await navigator.storage.persist(); } catch (e) {} }
  stopReq = false;
  var seen = {}, n = 0, skipped = [], saved = [];
  var pin = rootId;
  function tick(name) { if (stopReq) throw new AppError("Download interrotto"); progress("Scarico (" + (++n) + "): " + name); }
  function done(name) { saved.push(name); }
  function skip(msg) { if (skipped.indexOf(msg) < 0) skipped.push(msg); }

  async function saveFile(m, linkDepth) {
    if (seen[m.id]) return; seen[m.id] = 1;
    tick(m.name);
    var old = await DB.get("files", m.id);
    var rec = addPin(old || { id: m.id }, pin);
    rec.meta = m; rec.savedAt = Date.now();
    if (m.mimeType === DOC) {
      rec.html = await dExportHtml(m.id);
      await DB.put("files", rec);
      done(m.name);
      await cacheImages(rec.html);
      if (linkDepth < 3) {
        var links = docLinks(rec.html);
        for (var i = 0; i < links.length; i++) {
          var l = links[i], label = l.text || linkName(l.url);
          try {
            if (l.t === "x") { await saveExt(l); continue; }
            if (seen[l.id]) continue;
            var lm = await dMeta(l.id);
            var t = target(lm);
            if (t.id !== lm.id) lm = await dMeta(t.id);      // scorciatoia di Drive: si scarica il bersaglio
            if (seen[lm.id]) continue;
            if (lm.mimeType === FOLDER) await saveFolder(lm, 0);   // cartella linkata: solo il primo livello
            else await saveFile(lm, linkDepth + 1);
          } catch (e) {
            if (isNetErr(e)) throw e;                        // rete assente: meglio fermarsi che salvare a metà
            skip(label + " (" + ((e && (e.kind || e.message)) || "errore") + ")");
          }
        }
      }
    } else {
      if (m.size && +m.size > MAX_FILE) { skip(m.name + " (troppo grande)"); return; }
      if (!(old && old.blob && old.meta && old.meta.modifiedTime === m.modifiedTime)) rec.blob = await dBlob(m);
      await DB.put("files", rec);
      done(m.name);
    }
  }
  // Link esterno a uno spartito (PDF/immagine fuori da Drive): si salva se il sito lo permette.
  // Se l'indirizzo non ha estensione si guarda il tipo dichiarato dal sito (spesso è comunque un PDF).
  // L'id viene dall'indirizzo: lo stesso link non si salva mai due volte.
  async function saveExt(l) {
    var id = extId(l.url), name = l.text || linkName(l.url), url = viewerUrl(l.url);
    if (seen[id]) return; seen[id] = 1;
    var old = await DB.get("files", id);
    if (old && old.blob && old.ext === l.url) {                  // già scaricato: solo il segnaposto
      await DB.put("files", addPin(old, pin));
      done(name);
      return;
    }
    tick(name);
    var r;
    try { r = await fetch(url, { credentials: "omit" }); }
    catch (e) { skip(name + (extMime(url) ? " (sito non scaricabile)" : " (è una pagina web: serve un PDF)")); return; }
    if (!r.ok) { skip(name + " (errore " + r.status + ")"); return; }
    var ct = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    var mime = extMime(url) || extMime(l.url);
    if (ct === "text/html") { skip(name + " (è una pagina web: serve un PDF)"); return; }
    if (!mime) {
      if (ct === "application/pdf" || /^image\//.test(ct)) mime = ct;
      else return;                                              // non è uno spartito: niente da salvare
    }
    var len = +(r.headers.get("content-length") || 0);
    if (len > MAX_FILE) { skip(name + " (troppo grande)"); return; }
    var blob = await r.blob();
    if (blob.size > MAX_FILE) { skip(name + " (troppo grande)"); return; }
    var rec = addPin(old || { id: id }, pin);
    rec.ext = l.url; rec.savedAt = Date.now();
    rec.meta = { id: id, name: name, mimeType: mime };
    rec.blob = blob;
    await DB.put("files", rec);
    extRemember(l.url, id);
    done(name);
  }
  async function saveFolder(m, depthLeft) {
    if (seen["d:" + m.id]) return; seen["d:" + m.id] = 1;
    tick(m.name);
    var kids = await dChildren(m.id);
    var old = await DB.get("folders", m.id);
    var rec = addPin(old || { id: m.id }, pin);
    rec.meta = m; rec.children = kids; rec.savedAt = Date.now();
    await DB.put("folders", rec);
    done(m.name);
    var subs = 0;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], t = target(k);
      var km = t.id === k.id ? k : await dMeta(t.id).catch(function () { return null; });
      if (!km) continue;
      if (km.mimeType === FOLDER) { if (depthLeft > 0) await saveFolder(km, depthLeft - 1); else { seen["d:" + km.id] = 1; subs++; } }
      else await saveFile(km, 0);
    }
    if (subs) skip("«" + m.name + "»: " + subs + " sottocartelle non scaricate");
  }

  var root = await dMeta(rootId);
  // il "segnaposto" viene registrato subito: se il download si interrompe resta eliminabile
  var old = await DB.get("pins", rootId);
  if (!old) await DB.put("pins", { id: rootId, name: root.name + " (incompleto)", mimeType: root.mimeType, savedAt: Date.now(), count: 0 });
  if (root.mimeType === FOLDER) await saveFolder(root, 8); else await saveFile(root, 0);
  await DB.put("pins", { id: rootId, name: root.name, mimeType: root.mimeType, savedAt: Date.now(), count: n });
  progress("");
  return { n: n, skipped: skipped, saved: saved };
}

async function removePin(pin) {
  for (var s of ["files", "folders"]) {
    var all = await DB.all(s);
    for (var i = 0; i < all.length; i++) {
      var r = all[i], k = (r.pins || []).indexOf(pin);
      if (k < 0) continue;
      r.pins.splice(k, 1);
      if (r.pins.length) await DB.put(s, r);
      else { await DB.del(s, r.id); if (r.ext) extForget(r.ext); }
    }
  }
  await DB.del("pins", pin);
}

async function doOffline(id) {
  try {
    var r = await makeOffline(id);
    var msg = "Disponibile offline ✔ (" + r.saved.length + "): " + esc(r.saved.slice(0, 8).join(", ")) + (r.saved.length > 8 ? ", …" : "");
    if (r.skipped.length)                                  // nomi e motivo: si capisce subito cosa manca e perché
      msg += '<br><span class="err">Non scaricati (' + r.skipped.length + "): " +
        esc(r.skipped.slice(0, 10).join(", ")) + (r.skipped.length > 10 ? " …" : "") + "</span>";
    if (cur.kind === "file") await route();                // ridisegna il Doc: i link ora puntano alle copie locali
    info(msg);
  } catch (e) { progress(""); info('<span class="err">' + esc(e.message || e) + "</span>"); }
}

// Copia offline di un Doc: segna i link che hanno una copia locale (●) ed elenca quelli che non ce l'hanno
async function warnMissing(seq) {
  var okCache = {}, missing = [];
  var as = Array.prototype.slice.call(view.querySelectorAll("#doc a[href]"));
  for (var i = 0; i < as.length; i++) {
    var a = as[i], h = a.getAttribute("href") || "", m = h.match(/^#\/([fd])\/(.+)$/), local = false;
    if (m) {
      var key = m[1] + m[2];
      if (!(key in okCache)) okCache[key] = !!(await DB.get(m[1] === "d" ? "folders" : "files", m[2]));
      local = okCache[key];
    }
    if (local) {
      var s = document.createElement("span");
      s.className = "off"; s.textContent = " \u25CF";
      a.parentNode.insertBefore(s, a.nextSibling);
    } else if (m || extMime(viewerUrl(h))) {
      var t = (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) || linkName(h);
      if (missing.indexOf(t) < 0) missing.push(t);
    }
  }
  if (seq !== navSeq || !missing.length) return;
  var b = $("#info");
  info((b.innerHTML ? b.innerHTML + "<br>" : "") + '<span class="err">Non disponibili offline (' + missing.length + "): " +
    esc(missing.slice(0, 6).join(", ")) + (missing.length > 6 ? " …" : "") + "</span>");
}

async function showOffline(seq) {
  chrome("Scaricati per l'offline", ["bMinus", "bPlus"]);
  var pins = await DB.all("pins");
  if (seq !== navSeq) return;
  var est = "";
  if (navigator.storage && navigator.storage.estimate) {
    try { var q = await navigator.storage.estimate(); est = "Spazio usato: " + Math.round(q.usage / 1048576) + " MB"; } catch (e) {}
  }
  pins.sort(function (a, b) { return a.name.localeCompare(b.name); });
  view.innerHTML = (pins.length ? pins.map(function (p) {
    return '<div class="row"><a class="nm" style="color:inherit;text-decoration:none" href="#/' + (p.mimeType === FOLDER ? "d" : "f") + "/" + p.id + '"><span class="ic">' +
      icon(p.mimeType) + "</span> " + esc(p.name) + '<br><small style="opacity:.6">' + fmtDate(p.savedAt) + "</small></a>" +
      '<button class="act x" data-up="' + p.id + '">Aggiorna</button><button class="act x" data-rm="' + p.id + '">Elimina</button></div>';
  }).join("") : '<div class="msg">Niente ancora. Apri una cartella o un documento online e tocca &#11015;.</div>') +
    '<div class="msg"><small>' + est + "</small></div>";
  view.onclick = async function (e) {
    var b = e.target.closest("button"); if (!b) return;
    if (b.dataset.up) { if (!canTryNet()) return info("Serve la connessione per aggiornare."); await doOffline(b.dataset.up); route(); }
    if (b.dataset.rm && confirm("Eliminare la copia offline?")) { await removePin(b.dataset.rm); route(); }
  };
  cur.cleanup = function () { view.onclick = null; };
}

// ------------------------------------------------------------------ pulsanti ed eventi
$("#bBack").onclick = function () { history.length > 1 ? history.back() : go("#/"); };
$("#bHome").onclick = function () { go("#/"); };
$("#bMinus").onclick = function () { setZoom(-0.1); };
$("#bPlus").onclick = function () { setZoom(0.1); };
$("#bTheme").onclick = toggleTheme;
$("#bFs").onclick = toggleFs;
$("#fab").onclick = function () { fsMode = 1; setBar(); };
$("#bUpload").onclick = startUpload;
$("#bEdit").onclick = function () { go("#/e/" + cur.id); };
$("#bSave").onclick = function () { if (cur.save) cur.save().catch(function (e) { info('<span class="err">Non salvato: ' + esc(e.message || e) + "</span>"); }); };
$("#bOffline").onclick = function () { if (cur.id) doOffline(cur.id); };
// Pinch zoom con due dita (come A+/A−): scala il testo (Doc, elenchi) o la larghezza della pagina (PDF).
// Durante il gesto si applica solo una trasformazione grafica (fluida, nessun ricalcolo della pagina);
// a gesto finito si imposta lo zoom vero in un colpo solo, tenendo fermo il punto sotto le dita.
// Gli ascoltatori sono "passive": non rallentano mai lo scorrimento.
var pinch = null, pinchRaf = 0;
function touchInfo(t) {
  var dx = t[0].clientX - t[1].clientX, dy = t[0].clientY - t[1].clientY;
  return { d: Math.sqrt(dx * dx + dy * dy), x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 };
}
function zLimits() { return cur.zlim || [0.6, 3.5]; }
function pinchApply(z, commit) {
  if (cur.zset) return cur.zset(z, commit);
  zoom = clampZ(commit ? Math.round(z * 20) / 20 : z, 0.6, 3.5);
  applyZoom();
  if (commit) LS.set("zoom", String(zoom));
}
document.addEventListener("touchstart", function (e) {
  if (e.touches.length !== 2) return;
  var ti = touchInfo(e.touches), rect = view.getBoundingClientRect();
  pinch = { d: ti.d, z: cur.zget ? cur.zget() : zoom, r: 1, cx: ti.x, cy: ti.y, ox: ti.x - rect.left, oy: ti.y - rect.top };
  view.style.transformOrigin = pinch.ox + "px " + pinch.oy + "px";
  view.style.willChange = "transform";
}, { passive: true });
document.addEventListener("touchmove", function (e) {
  if (!pinch || e.touches.length !== 2) return;
  pinch.r = touchInfo(e.touches).d / pinch.d;
  if (pinchRaf) return;
  pinchRaf = requestAnimationFrame(function () {          // al massimo un aggiornamento per fotogramma
    pinchRaf = 0;
    if (!pinch) return;
    var lim = zLimits();
    view.style.transform = "scale(" + (clampZ(pinch.z * pinch.r, lim[0], lim[1]) / pinch.z) + ")";
  });
}, { passive: true });
function endPinch(e) {
  if (!pinch || e.touches.length >= 2) return;
  var p = pinch; pinch = null;
  if (pinchRaf) { cancelAnimationFrame(pinchRaf); pinchRaf = 0; }
  var lim = zLimits(), newZ = clampZ(p.z * p.r, lim[0], lim[1]);
  view.style.transform = ""; view.style.willChange = ""; view.style.transformOrigin = "";
  pinchApply(newZ, true);
  var eff = (cur.zget ? cur.zget() : zoom) / p.z;           // fattore realmente applicato
  window.scrollTo(p.ox * eff - p.cx, view.offsetTop + p.oy * eff - p.cy);
}
document.addEventListener("touchend", endPinch, { passive: true });
document.addEventListener("touchcancel", endPinch, { passive: true });
// La barra in alto si nasconde scorrendo verso il basso e riappare scorrendo verso l'alto: più spazio per leggere.
var lastY = 0, barHid = false;
window.addEventListener("scroll", function () {
  var y = window.pageYOffset, dy = y - lastY;
  if (Math.abs(dy) < 10) return;
  var hide = dy > 0 && y > 80;
  if (hide !== barHid) { barHid = hide; $("#bar").classList.toggle("hid", hide); }
  lastY = y;
}, { passive: true });
document.addEventListener("fullscreenchange", onFsChange);
document.addEventListener("mozfullscreenchange", onFsChange);
window.addEventListener("hashchange", route);
window.addEventListener("online", function () { updateNet(); if (/^#\/(off)?$/.test(location.hash)) route(); });
window.addEventListener("offline", updateNet);

if (window.SPARTITI_MOCK) window.SPARTITI_MOCK();   // solo per i test locali (mock.js non viene pubblicato)
applyZoom();
armAutoFs();
handleOAuthReturn();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
route();
