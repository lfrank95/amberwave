// Amberwave Windows Client: Hülle um die Amberwave-Web-App des eigenen Servers, abgespielt wird in der Amberwave-Engine
// (bitgenau über WASAPI exklusiv, lückenlos). Verwaltung, Bibliothek und Konten bleiben auf dem Server.
//
// Ablauf beim Start: gemerkten Server anpingen (zuerst im Heimnetz, dann die öffentliche Adresse). Antwortet keiner,
// wird das Heimnetz durchsucht (anderer Server-IP? derselbe Server wird an seinem Ausweis erkannt – ein Schlüssel, den
// der Server mit einer Unterschrift belegt; ältere Server ohne Ausweis am Namen bzw. der öffentlichen Adresse).
// Sonst: Einrichtungsseite (Suche, Liste, Adresse von Hand).
const { app, BrowserWindow, ipcMain, session, globalShortcut, Tray, Menu, shell, nativeImage, dialog, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { suchen, pingen, adresseNormal, ausweisPruefen } = require('./suche');
const log = require('./log');
const { Vst, VstSlots } = require('./vst');
const i18n = require('./i18n');
const { t, tm, tmMeldung } = i18n;

const VERSION = require('./package.json').version;
// Kennung für den Server (Verwaltung → Aktivität, Profil → Geräte): Client-Version und Windows-Computername
const RECHNER = String(require('os').hostname() || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);
app.userAgentFallback = `${app.userAgentFallback} AmberwaveClient/${VERSION}${RECHNER ? ` (${RECHNER})` : ''}`;
const STANDARD_PORT = 9950;
// Schnittstellen-Stand zwischen Client und Server: der Server meldet in /api/v1/ping „client_protokoll“. Weicht er ab,
// sagt der Client, wer aktualisiert werden muss (ältere Server ohne Angabe gelten als passend).
const PROTOKOLL = 1;
// Neue Versionen: Releases des Projekts auf GitHub (Platzhalter = keine Abfrage)
const RELEASES_URL = 'https://api.github.com/repos/lfrank95/amberwave/releases';
const RELEASES_SEITE = 'https://github.com/lfrank95/amberwave/releases';

// Medientasten selbst abfangen (Chromium würde sie sonst an eine nicht vorhandene Browser-Wiedergabe geben)
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService');
app.setAppUserModelId('de.amberwave.client');

if (process.env.AW_DATEN) app.setPath('userData', process.env.AW_DATEN); // für Tests
log.starten(app.getPath('userData'));
log.schreiben('INFO', `=== Amberwave Windows Client ${require('./package.json').version} gestartet (Electron ${process.versions.electron}, ${process.platform} ${process.arch})`);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

/* ---------- Einstellungen (pro Windows-Benutzer) ---------- */
const EINST_DATEI = path.join(app.getPath('userData'), 'einstellungen.json');
let einst = { server: null, port: STANDARD_PORT, ausgabe: { geraet: '', exklusiv: false, rate: 0, aufschlag_je: {} }, fenster: null };
const RATEN = [0, -1, 44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000];   // 0 = folgt der Datei, −1 = beste des Geräts
const rateNormal = (r) => (RATEN.includes(Number(r)) ? Number(r) : 0);
// „Beste des Geräts“: die höchste Rate bis 192 kHz, die der ASIO-Treiber kann (darüber verlieren viele Interfaces Kanäle)
const BESTE_BIS = 192000;
// Stille nach einem Ratenwechsel, sobald das Gerät stabil läuft (ms, 0–5000) – je Ausgabegerät gemerkt (ein RME braucht
// nichts, manches USB-Interface schaltet seinen Ausgang erst nach Sekunden frei)
const aufschlagNormal = (a) => { const n = Number(a); return Number.isFinite(n) ? Math.max(0, Math.min(5000, Math.round(n))) : 250; };
// Standard: ASIO-Interfaces schalten beim Ratenwechsel oft spürbar langsamer frei (wie ein CD-Wechsel) → 2 s; Windows-Geräte 250 ms
// Gemerkt je Treiber (ein ASIO-Ausgang „asio:{…}#bus“ zählt zu seinem Treiber)
const treiberVon = (geraet) => String(geraet || '').split('#')[0];
const aufschlagFuer = (geraet) => {
  const je = einst.ausgabe.aufschlag_je?.[treiberVon(geraet)];
  if (je != null) return aufschlagNormal(je);
  return String(geraet || '').startsWith('asio:') ? 2000 : aufschlagNormal(einst.ausgabe.aufschlag ?? 250);
};

// Abtastrate am Gerät – je Treiber gemerkt wie die Pause (vorher galt eine für alle: die bleibt Vorgabe für die übrigen)
const rateFuer = (geraet) => {
  const je = einst.ausgabe.rate_je?.[treiberVon(geraet)];
  return rateNormal(je != null ? je : einst.ausgabe.rate ?? 0);
};
/** Raten, die ein ASIO-Treiber kann (aus der letzten Abfrage, gemerkt) */
const ratenVon = (geraet) => (einst.asio_raten?.[treiberVon(geraet)] || []).filter((r) => RATEN.includes(r) && r > 0);
const besteRate = (geraet) => { const l = ratenVon(geraet).filter((r) => r <= BESTE_BIS); return l.length ? Math.max(...l) : 0; };
let ratenFrage = '';
/** Rate, die die Engine fest einstellt (0 = folgt der Datei). „Beste“ ohne bekannte Raten: Treiber fragen, bis dahin der Datei folgen */
function engineRate(geraet) {
  const r = rateFuer(geraet);
  if (r !== -1) return r;
  if (!String(geraet || '').startsWith('asio:')) return 0;
  const b = besteRate(geraet);
  if (!b && ratenFrage !== treiberVon(geraet)) { ratenFrage = treiberVon(geraet); setTimeout(() => engineSenden({ c: 'asio_kanaele', geraet: ratenFrage }), 300); }
  return b;
}
/** Antwort des Treibers: Raten merken; ändert sich dadurch „Beste“ des gewählten Geräts, gleich an die Engine */
function ratenMerken(treiber, raten) {
  if (!Array.isArray(raten) || !raten.length) return;
  const vorher = engineRate(einst.ausgabe.geraet);
  const l = raten.map(Number).filter((r) => RATEN.includes(r) && r > 0);
  einst.asio_raten = { ...(einst.asio_raten || {}), [treiber]: l };
  einstSpeichern();
  if (treiberVon(einst.ausgabe.geraet) === treiber && engineRate(einst.ausgabe.geraet) !== vorher) ausgabeAnEngine();
}

/* ---------- ASIO-Ausgänge (Busse): je Treiber eine Liste, mindestens „Stereo · Kanal 1/2“ ---------- */
// Engine-Kanalfolge je Layout: Stereo L R, Quadro L R Ls Rs, 5.1 L R C LFE Ls Rs
const LAYOUT_KANAELE = { stereo: 2, quadro: 4, '51': 6 };
const SYMBOLE = ['auto', 'paar', 'monitore', 'kopfhoerer', 'quadro', 'surround', 'sofa'];
const STANDARD_AUSGANG = () => ({ id: 'std', name: '', symbol: 'auto', layout: 'stereo', sub: false, karte: [0, 1] });
function ausgangPruefen(a) {
  if (!a || typeof a !== 'object') return null;
  const layout = LAYOUT_KANAELE[a.layout] ? a.layout : 'stereo';
  const sub = !!a.sub;
  const n = LAYOUT_KANAELE[layout] + (sub && layout !== '51' ? 1 : 0);   // Stereo/Quadro + Sub: LFE hinten an
  const karte = Array.isArray(a.karte) ? a.karte.slice(0, n).map((k) => Math.max(0, Math.min(255, Math.round(Number(k) || 0)))) : [];
  while (karte.length < n) karte.push(karte.length);
  return {
    id: /^[a-z0-9]{1,20}$/.test(String(a.id || '')) ? a.id : Math.random().toString(36).slice(2, 10),
    name: String(a.name || '').trim().slice(0, 60),
    symbol: SYMBOLE.includes(a.symbol) ? a.symbol : 'auto',
    layout, sub, karte,
    // Subwoofer: Trennfrequenz 50–200 Hz (10er-Schritte), Delay in ms (+ = Sub später, − = Hauptlautsprecher später)
    trenn: Math.max(50, Math.min(200, Math.round((Number(a.trenn) || 80) / 10) * 10)),
    delay: Math.max(-30, Math.min(30, Math.round((Number(a.delay) || 0) * 1000) / 1000)),
    einheit: ['ms', 'm', 'in'].includes(a.einheit) ? a.einheit : 'ms',
    phase: !!a.phase,   // Sub um 180° gedreht
    lfe: Number(a.lfe) === 0 ? 0 : 10,   // LFE der Quelle: +10 dB (Kinonorm) oder 0 dB, wenn Amberwave den Sub speist
    ...lsUndKh(a, karte),
  };
}
/* Lautsprecher-Manager: Art (Lautsprecher/Kopfhörer), Abstände → Delay, Pegel je Lautsprecher; Kopfhörer mit eigener
 * Kanalwahl, Balance, Crossfeed und Pegel. Beide Arten bleiben gespeichert, damit ein Wechsel hin und zurück nichts verliert. */
const LS_ALLE = ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'];
const CROSSFEED = ['aus', 'leicht', 'mittel', 'stark'];
const zahlIn = (v, lo, hi, std) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : std; };
function lsUndKh(a, karte) {
  const dist = {}, pegel = {}, delayHand = {};
  for (const k of LS_ALLE) {
    dist[k] = Math.round(zahlIn(a.dist?.[k], 0.3, 15, 2.5) * 100) / 100;
    pegel[k] = Math.round(zahlIn(a.pegel?.[k], -12, 6, 0) * 2) / 2;
    if (a.delay_hand?.[k] != null) delayHand[k] = Math.round(zahlIn(a.delay_hand[k], 0, 30, 0) * 1000) / 1000;
  }
  // ältere Einstellung: ein Sub-Delay (± ms) → von Hand gesetztes Delay am Sub bzw. an allen Hauptlautsprechern
  if (!a.dist && Number(a.delay)) {
    const d = zahlIn(a.delay, -30, 30, 0);
    if (d > 0) delayHand.LFE = d; else for (const k of LS_ALLE) if (k !== 'LFE') delayHand[k] = -d;
  }
  const kk = Array.isArray(a.kh?.karte) && a.kh.karte.length === 2 ? a.kh.karte : [karte[0] ?? 0, karte[1] ?? 1];
  const kh = {
    karte: kk.map((k) => Math.max(0, Math.min(255, Math.round(Number(k) || 0)))),
    balance: Math.round(zahlIn(a.kh?.balance, -100, 100, 0) / 5) * 5,
    crossfeed: CROSSFEED.includes(a.kh?.crossfeed) ? a.kh.crossfeed : 'aus',
    pegel: Math.round(zahlIn(a.kh?.pegel, -18, 0, 0) * 2) / 2,
  };
  if (kh.karte[0] === kh.karte[1]) kh.karte[1] = kh.karte[0] + 1;
  return { art: a.art === 'kh' ? 'kh' : 'ls', dist, pegel, delay_hand: delayHand, kh, fertig: a.fertig !== false, ...eqPruefen(a) };
}
/* Kanal-EQ je Lautsprecher: 8 Bänder (Bell, Low-/High-Shelf, Hoch-/Tiefpass), Kanalpaare lassen sich koppeln (gleiche Werte) */
const EQ_BAENDER = 8, EQ_TYPEN = 5, EQ_FLANKEN = [6, 12, 18, 24, 36, 48];
const EQ_STD_F = [50, 120, 300, 700, 1500, 3500, 8000, 14000];
const EQ_LINKS = ['LR', 'LsRs'];
function eqBand(b, i) {
  const f = Math.round(zahlIn(b?.f, 10, 24000, EQ_STD_F[i] || 1000) * 100) / 100;
  const fl = Number(b?.flanke);
  return {
    an: !!b?.an, typ: Math.round(zahlIn(b?.typ, 0, EQ_TYPEN - 1, 0)), f,
    g: Math.round(zahlIn(b?.g, -24, 24, 0) * 10) / 10, q: Math.round(zahlIn(b?.q, 0.1, 18, 1) * 100) / 100,
    flanke: EQ_FLANKEN.includes(fl) ? fl : 12,
  };
}
function eqPruefen(a) {
  const eq = {};
  for (const k of LS_ALLE) {
    const e = a.eq?.[k];
    eq[k] = { an: e ? e.an !== false : true, baender: Array.from({ length: EQ_BAENDER }, (_, i) => eqBand(e?.baender?.[i], i)) };
  }
  const link = {};
  for (const k of EQ_LINKS) link[k] = !!a.eq_link?.[k];
  return { eq, eq_link: link, eq_reserve: Math.round(zahlIn(a.eq_reserve, 0, 24, 0) * 10) / 10 };
}
/** Engine-Liste eines Kanal-EQs: [Kanal an, 8 × (an, Typ, Hz, dB, Q, Flanke)] */
const eqListe = (e) => [e && e.an ? 1 : 0, ...(e ? e.baender : Array.from({ length: EQ_BAENDER }, (_, i) => eqBand(null, i))).flatMap((b) => [b.an ? 1 : 0, b.typ, b.f, b.g, b.q, b.flanke])];
/** Lautsprecher eines Ausgangs in Engine-Reihenfolge (mit separatem Sub hinten LFE) */
const LS_LAYOUT = { stereo: ['L', 'R'], quadro: ['L', 'R', 'Ls', 'Rs'], '51': ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] };
const lsVon = (a) => { const l = LS_LAYOUT[a.layout] || LS_LAYOUT.stereo; return a.sub && a.layout !== '51' ? [...l, 'LFE'] : l; };
/** Delay je Lautsprecher: von Hand gesetzt oder aus den Abständen (der weiteste 0 ms) */
function delaysVon(a) {
  const ls = lsVon(a), weit = Math.max(...ls.map((k) => a.dist[k]));
  return ls.map((k) => (a.delay_hand[k] != null ? a.delay_hand[k] : (weit - a.dist[k]) / 343 * 1000));
}
/** Korrektur für die Engine: Kanäle in Engine-Reihenfolge; Pegel so gesenkt, dass keiner über 0 dB liegt */
function korrekturVon(a) {
  if (!a) return { an: false, delays: [], gains: [], cf: 0 };
  if (a.art === 'kh') {
    const b = a.kh.balance, db = (x) => (x <= 0 ? -60 : 20 * Math.log10(x));
    const gains = [a.kh.pegel + (b > 0 ? db(1 - b / 100) : 0), a.kh.pegel + (b < 0 ? db(1 + b / 100) : 0)];
    const cf = CROSSFEED.indexOf(a.kh.crossfeed);
    return { an: cf > 0 || gains.some((g) => g !== 0), delays: [0, 0], gains, cf };
  }
  const ls = lsVon(a);
  const delays = delaysVon(a).map((d) => Math.round(d * 1000) / 1000);
  const hoch = Math.max(0, ...ls.map((k) => a.pegel[k]));
  const reserve = eqAktiv(a) ? a.eq_reserve || 0 : 0;   // EQ-Anhebungen: alles so weit absenken, dass nichts übersteuert
  const gains = ls.map((k) => a.pegel[k] - hoch - reserve);
  return { an: delays.some((d) => d > 0.004) || gains.some((g) => g !== 0), delays, gains, cf: 0 };
}
function ausgaengeFuer(treiber) {
  const l = (einst.asio_ausgaenge?.[treiber] || []).map(ausgangPruefen).filter(Boolean);
  return l.length ? l : [ausgangPruefen(STANDARD_AUSGANG())];
}
/** Auswahl → Geräte-ID für die Engine: ASIO-Ausgang „asio:{…}#bus“ → „asio:{…}#0,1,…“ (Kanalkarte) */
function engineGeraet(geraet) {
  const g = String(geraet || '');
  if (!g.startsWith('asio:')) return g;
  const [treiber, bus] = g.split('#');
  const l = ausgaengeFuer(treiber);
  const a = l.find((x) => x.id === bus) || l[0];
  return `${treiber}#${(a.art === 'kh' ? a.kh.karte : a.karte).join(',')}`;
}
function ausgangVon(geraet) {
  const g = String(geraet || '');
  if (!g.startsWith('asio:')) return null;
  const [treiber, bus] = g.split('#');
  const l = ausgaengeFuer(treiber);
  return l.find((x) => x.id === bus) || l[0];
}
/** Delay/Pegel je Lautsprecher bzw. Kopfhörer-Klang des gewählten Ausgangs an die Engine (sonst neutral) */
function korrAnEngine(geraet) {
  const a = ausgangVon(geraet);
  korrSenden(a, false);
}
/** Ist an diesem Ausgang mindestens ein EQ-Band aktiv? (nur Lautsprecher) */
const eqAktiv = (a) => !!a && a.art !== 'kh' && lsVon(a).some((k) => a.eq?.[k]?.an && a.eq[k].baender.some((b) => b.an));
/** Korrektur (Delay, Pegel, Crossfeed) und Kanal-EQ an die Engine; neutral = alles aus (A/B-Vergleich „Original“) */
function korrSenden(a, neutral) {
  const k = neutral ? { an: false, delays: [], gains: [], cf: 0 } : korrekturVon(a);
  engineSenden({ c: 'korrektur', 'w.an': k.an ? 1 : 0, 'w.delays': k.delays, 'w.gains': k.gains, 'w.cf': k.cf });
  const ls = a && a.art !== 'kh' && !neutral ? lsVon(a) : [];
  for (let i = 0; i < 8; i++) engineSenden({ c: 'kanal_eq', 'w.k': i, 'w.p': ls[i] ? eqListe(a.eq[ls[i]]) : [0] });
}
/** Subwoofer/Bassmanagement des gewählten ASIO-Ausgangs an die Engine (sonst aus) */
function bassAnEngine(geraet) {
  const g = String(geraet || '');
  let a = null;
  if (g.startsWith('asio:')) { const [treiber, bus] = g.split('#'); const l = ausgaengeFuer(treiber); a = l.find((x) => x.id === bus) || l[0]; }
  const an = !!a?.sub && a.art !== 'kh';
  // Delay des Subs steckt jetzt in der Korrektur (Abstände je Lautsprecher)
  engineSenden({ c: 'bass', 'w.an': an ? 1 : 0, 'w.hz': a?.trenn || 80, 'w.delay': 0, 'w.layout': a ? LAYOUT_KANAELE[a.layout] : 2, 'w.phase': an && a.phase ? 1 : 0, 'w.lfe': a?.lfe === 0 ? 0 : 10 });
  korrAnEngine(geraet);
}
function ausgabeAnEngine() {
  bassAnEngine(einst.ausgabe.geraet);
  engineSenden({ c: 'ausgabe', geraet: engineGeraet(einst.ausgabe.geraet), exklusiv: einst.ausgabe.exklusiv === true, 'w.rate': engineRate(einst.ausgabe.geraet), 'w.aufschlag': aufschlagFuer(einst.ausgabe.geraet) });
}
// Antworten der Engine, auf die jemand wartet (Kanalnamen, Testton)
let antwortWarter = [];
function engineFragen(befehl, passt, ms) {
  return new Promise((r) => {
    const w = { passt, r };
    antwortWarter.push(w);
    engineSenden(befehl);
    setTimeout(() => { if (antwortWarter.includes(w)) { antwortWarter = antwortWarter.filter((x) => x !== w); r(null); } }, ms);
  });
}
try { einst = { ...einst, ...JSON.parse(fs.readFileSync(EINST_DATEI, 'utf8')) }; } catch (e) { /* erster Start */ }
function einstSpeichern() {
  try {
    fs.mkdirSync(path.dirname(EINST_DATEI), { recursive: true });
    fs.writeFileSync(EINST_DATEI, JSON.stringify(einst, null, 2));
  } catch (e) { console.error('Einstellungen nicht gespeichert', e); }
}
// Feste Kennung dieses Clients für den Server („aw-geraet/…“ in der Kennzeile): eine neue Anmeldung – auch unter einer anderen
// Serveradresse oder nach gelöschten Cookies – bleibt dasselbe Gerät in der Geräteliste statt eines neuen
if (!/^[a-f0-9]{32}$/.test(String(einst.geraet_id || ''))) { einst.geraet_id = require('crypto').randomBytes(16).toString('hex'); einstSpeichern(); }
app.userAgentFallback = `${app.userAgentFallback} aw-geraet/${einst.geraet_id}`;
// Sprache: einst.sprache = 'de' | 'en' | 'auto' (auto: Windows-Sprache). Chromium-eigene Menüs (Kopieren/Einfügen …) folgen
// der gewählten Sprache nach einem Neustart des Clients.
i18n.init({ gespeichert: () => einst.sprache, system: () => app.getLocale() });
if (einst.sprache === 'en' || einst.sprache === 'de') app.commandLine.appendSwitch('lang', einst.sprache === 'en' ? 'en-US' : 'de');   // Chromium-Menüs (muss vor ready stehen)
const spracheSetzen = (w) => {
  if (!['de', 'en', 'auto'].includes(w) || w === (einst.sprache || 'auto')) return;
  einst.sprache = w;
  einstSpeichern();
  i18n.neuBestimmen();
  trayAktualisieren();
  // Einrichtungsfenster steht in der Sprache des Clients: neu laden. Die Web-App im Fenster hat ihre eigene Kontosprache.
  if (fenster && !fenster.isDestroyed() && fenster.webContents.getURL().startsWith('file:')) fenster.loadFile(path.join(__dirname, 'einrichtung.html'));
};
const ports = () => [...new Set([Number(einst.port) || STANDARD_PORT, STANDARD_PORT])];

let fenster = null;
let fensterGezeigt = false;
let tray = null;
let basis = '';          // geladene Server-Adresse (Origin)
let beenden = false;

/** darf diese Seite die Engine benutzen? Nur der eingerichtete Server */
function erlaubt(url) {
  try {
    const o = new URL(url).origin;
    const s = einst.server;
    if (!s) return false;
    return [s.lan, s.url].filter(Boolean).some((a) => new URL(a).origin === o);
  } catch (e) { return false; }
}

/* ---------- Engine ---------- */
let engine = null;
let engineStarts = [];
let geraeteWarter = [];
let spielt = false;
let titelText = '';

function engineSenden(b) {
  if (!engine || !engine.stdin.writable) return;
  engine.stdin.write(JSON.stringify(b) + '\n');
}

function engineStarten() {
  const exe = process.env.AW_ENGINE || path.join(__dirname, 'engine', process.platform === 'win32' ? 'amberwave-engine.exe' : 'amberwave-engine');
  engineStarts = engineStarts.filter((t) => Date.now() - t < 60000);
  engineStarts.push(Date.now());
  try {
    engine = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (e) {
    console.error('Engine startet nicht', e);
    engine = null;
    return;
  }
  let rest = '';
  engine.stdout.setEncoding('utf8');
  engine.stdout.on('data', (d) => {
    rest += d;
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const z = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (z) engineMeldung(z);
    }
  });
  engine.stderr.on('data', (d) => console.error('[engine]', String(d).trim()));
  log.schreiben('INFO', `Engine gestartet (pid ${engine.pid})`);
  setTimeout(() => vstSlots.engineNeu(), 500);
  const dieses = engine;
  engine.on('error', (e) => console.error('Engine-Fehler', e));
  engine.on('exit', (code) => {
    if (engine === dieses) engine = null;
    if (beenden) return;
    console.error('Engine beendet mit', code);
    if (engineStarts.length >= 5) {
      senden('engine', { e: 'fehler', id: '', text: t('Die Audio-Engine stürzt wiederholt ab – bitte Amberwave neu starten.') });
      return;
    }
    setTimeout(() => { engineStarten(); senden('engine', { e: 'neustart' }); }, 400);
  });
  ausgabeAnEngine();
}

function engineMeldung(z) {
  let m;
  try { m = JSON.parse(z); } catch (e) { return; }
  if (m.e === 'geraete') { for (const r of geraeteWarter) r(m.liste || []); geraeteWarter = []; return; }
  for (const w of antwortWarter) if (w.passt(m)) { antwortWarter = antwortWarter.filter((x) => x !== w); w.r(m); break; }
  // Audio-Ereignisse ins Log (für Fehlersuche: Aussetzer, Formatwechsel, Anlauf, Plug-in-Ausfälle)
  if (['aussetzer', 'format', 'formatwechsel', 'anlauf', 'vstfehler', 'fehler'].includes(m.e)) log.schreiben(m.e === 'fehler' || m.e === 'aussetzer' ? 'WARN' : 'INFO', `Engine: ${z.length > 600 ? z.slice(0, 600) + '…' : z}`);
  if (m.e === 'asio_kanaele' && m.raten) ratenMerken(treiberVon(m.geraet), m.raten);
  if (m.e === 'zeit') spielt = true;
  if (m.e === 'ende') spielt = false;
  senden('engine', tmMeldung(m));
}

function senden(kanal, daten) {
  if (fenster && !fenster.isDestroyed()) fenster.webContents.send(kanal, daten);
}

/** Cookie-Kopfzeile für eine Stream-Adresse (Anmeldung der Web-App gilt auch für die Engine) */
async function cookieKopf(url) {
  try {
    const cs = await session.defaultSession.cookies.get({ url });
    return cs.length ? `Cookie: ${cs.map((c) => `${c.name}=${c.value}`).join('; ')}\r\n` : '';
  } catch (e) { return ''; }
}

// Was die Seite der Engine schicken darf: nur Wiedergabe und Klangkette. Ausgabegerät, Korrektur, Kanal-EQ, Bass, Testton
// und die VST-Anbindung (vst_an/vst_ab) setzt allein der Hauptprozess – über eigene, geprüfte Wege.
const SEITEN_BEFEHLE = new Set(['laden', 'vormerken', 'spielen', 'pause', 'springen', 'lautstaerke', 'gain', 'stopp', 'fx', 'kette', 'delta', 'messen',
  'abgriffe', 'asio_einstellungen', 'raum', 'raum_ir', 'raum_p', 'raum_m']);
const SEITEN_FELDER = { id: 'text', url: 'text', art: 'text', reihe: 'text', stufen: 'text', liste: 'text', pos: 'zahl', gain: 'zahl', wert: 'zahl', spielen: 'ja', an: 'ja' };
const TEXT_MAX = 64 * 1024 * 1024;   // Impulsantworten (raum_ir) kommen als Text
/** Befehl der Seite auf die erlaubten Befehle und Felder zurechtstutzen; null = verwerfen */
function seitenBefehl(b) {
  if (!b || typeof b !== 'object' || typeof b.c !== 'string' || !SEITEN_BEFEHLE.has(b.c)) return null;
  const aus = { c: b.c };
  for (const k of Object.keys(b)) {
    const v = b[k];
    const art = SEITEN_FELDER[k] || (/^w\.[a-z0-9_@.]{1,40}$/i.test(k) ? 'wert' : '');
    if (!art || v == null) continue;
    if (art === 'text') { if (typeof v === 'string' && v.length <= 4096) aus[k] = v; }
    else if (art === 'zahl') { if (typeof v === 'number' && Number.isFinite(v)) aus[k] = v; }
    else if (art === 'ja') { if (typeof v === 'boolean' || v === 0 || v === 1) aus[k] = !!v; }
    else if (typeof v === 'number') { if (Number.isFinite(v)) aus[k] = v; }
    else if (typeof v === 'boolean') aus[k] = v ? 1 : 0;
    else if (typeof v === 'string') { if (v.length <= TEXT_MAX) aus[k] = v; }
    else if (Array.isArray(v) && v.length <= 512 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) aus[k] = v;
  }
  // VST-Plätze schaltet nur der Hauptprozess (fx mit art „vstN“ wäre ohnehin wirkungslos)
  if (aus.c === 'fx' && !/^[a-z]{1,12}$/.test(aus.art || '')) return null;
  return aus;
}

/** Stream-Adresse über den Direktzugang des Servers: https, nur der Stream-Pfad, mit Direkt-Schlüssel */
function direktStream(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && u.searchParams.has('st')
      && /^\/api\/v1\/(stream\/\d+|connect\/server\/[\w-]+\/stream\/[\w-]+)$/.test(u.pathname);
  } catch (e) { return false; }
}

// Befehle in Reihenfolge weitergeben (das Nachschlagen der Cookies ist asynchron)
let kette = Promise.resolve();
ipcMain.on('engine-senden', (e, b) => {
  if (!erlaubt(e.senderFrame?.url || '')) return;
  const befehl = seitenBefehl(b);
  if (!befehl) return;
  kette = kette.then(async () => {
    if ((befehl.c === 'laden' || befehl.c === 'vormerken') && befehl.url) {
      // Titel kommen vom eingerichteten Server (dann mit dessen Anmeldung) oder über seinen Direktzugang: der hat eine
      // eigene Adresse, die der Client nicht kennt – erlaubt sind dort nur Stream-Adressen mit Schlüssel (st=), ohne Cookies
      if (!/^https?:\/\//i.test(befehl.url)) return;
      if (erlaubt(befehl.url)) befehl.kopf = await cookieKopf(befehl.url);
      else if (direktStream(befehl.url)) befehl.kopf = '';
      else return;
    }
    if (befehl.c === 'pause' || befehl.c === 'stopp') spielt = false;
    if (befehl.c === 'spielen' || befehl.c === 'laden') spielt = true;
    engineSenden(befehl);
    trayAktualisieren();
  }).catch((x) => console.error(x));
});

ipcMain.on('client-info', (e) => {
  const url = e.senderFrame?.url || '';
  e.returnValue = { erlaubt: erlaubt(url), einrichtung: url.startsWith('file:') && url.endsWith('/einrichtung.html'), version: VERSION, plattform: process.platform, sprache: i18n.sprache() };
});
ipcMain.handle('geraete', (e) => {
  if (!erlaubt(e.senderFrame?.url || '')) return [];
  // Liste der Engine plus, was dieser PC je Gerät gemerkt hat: eigener Name, ausgeblendet
  const merk = einst.geraete || {};
  return new Promise((r) => {
    // ASIO: je Treiber seine Ausgänge als eigene Geräte („asio:{…}#bus“, treiber = der Treiber, ausgang = Einstellung)
    const fertig = (liste) => r((liste || []).flatMap((g) => {
      const basis = { ...g, eigener_name: merk[g.id]?.name || '', aus: !!merk[g.id]?.aus };
      if (!g.asio) return [basis];
      return ausgaengeFuer(g.id).map((a) => ({ ...basis, id: `${g.id}#${a.id}`, treiber: g.id, ausgang: a, kanaele: a.art === 'kh' ? 2 : LAYOUT_KANAELE[a.layout] }));
    }));
    geraeteWarter.push(fertig);
    engineSenden({ c: 'geraete' });
    setTimeout(() => { geraeteWarter = geraeteWarter.filter((x) => x !== fertig); r([]); }, 4000);
  });
});
// Gerät benennen oder ausblenden (nur auf diesem PC; leerer Name = wieder der erkannte)
ipcMain.on('geraet-merken', (e, w) => {
  if (!erlaubt(e.senderFrame?.url || '') || !w || typeof w.id !== 'string' || !w.id || w.id.length > 300 || /^(__proto__|constructor|prototype)$/.test(treiberVon(w.id))) return;
  w = { ...w, id: treiberVon(w.id) };   // Name und Ausblenden gelten für den ganzen Treiber
  const alle = { ...(einst.geraete || {}) };
  const g = { ...(alle[w.id] || {}) };
  if (typeof w.name === 'string') { const n = w.name.trim().slice(0, 80); if (n) g.name = n; else delete g.name; }
  if (typeof w.aus === 'boolean') { if (w.aus) g.aus = true; else delete g.aus; }
  if (Object.keys(g).length) alle[w.id] = g; else delete alle[w.id];
  einst.geraete = alle;
  einstSpeichern();
});
ipcMain.handle('ausgabe-lesen', () => {
  const { aufschlag_je, rate_je, ...rest } = einst.ausgabe;
  const g = einst.ausgabe.geraet;
  return { ...rest, rate: rateFuer(g), aufschlag: aufschlagFuer(g), raten: String(g || '').startsWith('asio:') ? ratenVon(g) : null, beste: besteRate(g) };
});
ipcMain.on('ausgabe-setzen', (e, w) => {
  if (!erlaubt(e.senderFrame?.url || '') || !w) return;
  const geraet = String(w.geraet || '');
  const je = { ...(einst.ausgabe.aufschlag_je || {}) };
  // Pause gilt je Gerät (Treiber): bei einem Gerätewechsel zählt der gemerkte Wert des neuen Geräts, nicht der mitgeschickte alte
  const gleich = treiberVon(geraet) === treiberVon(einst.ausgabe.geraet);
  if (w.aufschlag != null && gleich) je[treiberVon(geraet)] = aufschlagNormal(w.aufschlag);
  // Abtastrate ebenso je Gerät
  const rj = { ...(einst.ausgabe.rate_je || {}) };
  if (w.rate != null && gleich && !/^(__proto__|constructor|prototype)$/.test(treiberVon(geraet))) rj[treiberVon(geraet)] = rateNormal(w.rate);
  einst.ausgabe = { geraet, exklusiv: w.exklusiv === true, rate: einst.ausgabe.rate ?? 0, aufschlag_je: je, rate_je: rj };
  einstSpeichern();
  ausgabeAnEngine();
});
// Ausgänge eines ASIO-Treibers lesen/speichern (Fenster „Ausgänge & Lautsprecher“)
const treiberGueltig = (t) => typeof t === 'string' && /^asio:[^#]{1,120}$/.test(t);
ipcMain.handle('ausgaenge-lesen', (e, treiber) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber)) return null;
  return { ausgaenge: ausgaengeFuer(treiber), namen: einst.asio_namen?.[treiber] || [] };
});
ipcMain.handle('ausgaenge-setzen', (e, treiber, liste) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber) || !Array.isArray(liste)) return null;
  const neu = [];
  for (const a of liste.slice(0, 16)) { const x = ausgangPruefen(a); if (x && !neu.some((y) => y.id === x.id)) neu.push(x); }
  if (!neu.length) neu.push(ausgangPruefen(STANDARD_AUSGANG()));
  const g = String(einst.ausgabe.geraet || '');
  const vorher = engineGeraet(g);   // Kanalkarte vor dem Speichern
  einst.asio_ausgaenge = { ...(einst.asio_ausgaenge || {}), [treiber]: neu };
  // gewählter Ausgang dieses Treibers: neue Kanalkarte gleich an die Engine (gelöscht → erster Ausgang)
  if (treiberVon(g) === treiber) {
    const bus = g.split('#')[1];
    if (!neu.some((x) => x.id === bus)) einst.ausgabe = { ...einst.ausgabe, geraet: `${treiber}#${neu[0].id}` };
    einstSpeichern();
    // nur Sub-Werte geändert (gleiche Kanalkarte): Gerät nicht neu öffnen, nur die Weiche nachstellen
    if (engineGeraet(einst.ausgabe.geraet) === vorher) bassAnEngine(einst.ausgabe.geraet); else ausgabeAnEngine();
  } else einstSpeichern();
  return { ausgaenge: neu, geraet: einst.ausgabe.geraet };
});
// Subwoofer-Werte eines Ausgangs live ändern (Space-Menü im Player): Trennfrequenz, Delay, Phase – ohne Neuöffnen
ipcMain.handle('ausgang-bass', (e, treiber, id, werte) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber) || !werte || typeof werte !== 'object') return null;
  const l = ausgaengeFuer(treiber);
  const i = l.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const x = ausgangPruefen({ ...l[i], ...Object.fromEntries(['trenn', 'delay', 'phase', 'einheit'].filter((k) => k in werte).map((k) => [k, werte[k]])) });
  l[i] = x;
  einst.asio_ausgaenge = { ...(einst.asio_ausgaenge || {}), [treiber]: l };
  einstSpeichern();
  if (treiberVon(einst.ausgabe.geraet) === treiber) bassAnEngine(einst.ausgabe.geraet);
  return x;
});
// Vorschau aus dem Lautsprecher-Manager: Delay/Pegel/Kopfhörer-Klang des gerade bearbeiteten Ausgangs live hören, ohne zu
// speichern (nur wenn er gerade spielt). ausgang = null → wieder die gespeicherten Werte. neutral = A/B-Vergleich „Original“.
ipcMain.handle('ausgang-vorschau', (e, treiber, id, ausgang, neutral) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber)) return null;
  const g = String(einst.ausgabe.geraet || '');
  if (treiberVon(g) !== treiber || (g.split('#')[1] || ausgaengeFuer(treiber)[0]?.id) !== id) return { aktiv: false };
  if (!ausgang) { korrAnEngine(g); return { aktiv: true }; }
  const a = ausgangPruefen({ ...ausgang, id });
  // Kanalkarte oder Art geändert: das hört man erst nach dem Übernehmen (Gerät wird neu geöffnet)
  const gespeichert = ausgangVon(g);
  if (!a || !gespeichert || a.art !== gespeichert.art) return { aktiv: true, vorschau: false };
  korrSenden(a, !!neutral);
  return { aktiv: true, vorschau: true };
});
// EQ-Presets (Lautsprecher-Manager): Name → 8 Bänder, im Client gemerkt
ipcMain.handle('eq-presets', (e) => (erlaubt(e.senderFrame?.url || '') ? Object.entries(einst.eq_presets || {}).map(([name, baender]) => ({ name, baender })) : []));
ipcMain.handle('eq-preset-setzen', (e, name, baender) => {
  if (!erlaubt(e.senderFrame?.url || '') || typeof name !== 'string') return null;
  const n = name.trim().slice(0, 60);
  if (!n || /^(__proto__|constructor|prototype)$/.test(n)) return null;
  const p = { ...(einst.eq_presets || {}) };
  if (baender == null) delete p[n];
  else if (Array.isArray(baender)) { if (Object.keys(p).length >= 100 && !(n in p)) return null; p[n] = Array.from({ length: EQ_BAENDER }, (_, i) => eqBand(baender[i], i)); }
  else return null;
  einst.eq_presets = p;
  einstSpeichern();
  return Object.entries(p).map(([name2, b]) => ({ name: name2, baender: b }));
});
// Namen der Treiber-Ausgänge (Engine lädt den Treiber dafür kurz, wenn er nicht offen ist) – gemerkt für später
ipcMain.handle('asio-kanaele', async (e, treiber) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber)) return null;
  const m = await engineFragen({ c: 'asio_kanaele', geraet: treiber }, (x) => x.e === 'asio_kanaele' && treiberVon(x.geraet) === treiber, 8000);
  if (m?.namen?.length) {
    einst.asio_namen = { ...(einst.asio_namen || {}), [treiber]: m.namen.map((n) => String(n).slice(0, 40)) };
    einstSpeichern();
    return { namen: einst.asio_namen[treiber], raten: ratenVon(treiber) };
  }
  return { namen: einst.asio_namen?.[treiber] || [], raten: ratenVon(treiber), fehler: tm(m?.fehler) || t('Der Treiber hat nicht geantwortet') };
});
// Testton auf einem Treiber-Ausgang (0 = erster)
ipcMain.handle('testton', async (e, treiber, ausgang) => {
  if (!erlaubt(e.senderFrame?.url || '') || !treiberGueltig(treiber)) return null;
  const n = Math.max(0, Math.min(255, Math.round(Number(ausgang) || 0)));
  const geraet = `${treiber}#${n}`;
  const m = await engineFragen({ c: 'testton', geraet, 'w.ms': 2000 }, (x) => x.e === 'testton' && x.geraet === geraet, 15000);
  return m ? (m.ok ? { ok: true } : { fehler: tm(m.fehler) || t('Testton geht nicht') }) : { fehler: t('Keine Antwort von der Engine') };
});
ipcMain.on('server-wechseln', () => einrichtungZeigen());
ipcMain.on('sprache-setzen', (e, w) => { if (erlaubt(e.senderFrame?.url || '') || eigeneSeite(e)) spracheSetzen(String(w)); });

/* ---------- VST3-Plug-ins (Suchen, Probelauf, Editor zum Testen; Log und Diagnosedatei) ---------- */
const vst = new Vst(app.getPath('userData'), () => einst.vst || {});
const vstOk = (e) => erlaubt(e.senderFrame?.url || '');
const vstSlots = new VstSlots(app.getPath('userData'), (b) => engineSenden(b), (id, m) => senden('vst-ereignis', { id, ...m }));
ipcMain.handle('vst-slot-start', (e, id, pfad, cid) => (vstOk(e) ? vstSlots.starten(String(id), String(pfad), String(cid), vst) : null));
ipcMain.handle('vst-slot-weg', (e, id, loeschen) => { if (vstOk(e)) vstSlots.beenden(String(id), !!loeschen); return true; });
ipcMain.handle('vst-slot-editor', (e, id, auf) => (vstOk(e) ? (auf === false ? vstSlots.editorZu(String(id)) : vstSlots.editor(String(id))) : false));
ipcMain.handle('vst-slot-liste', (e) => (vstOk(e) ? vstSlots.liste() : []));
ipcMain.handle('vst-preset-liste', (e, cid) => (vstOk(e) ? vstSlots.presetListe(String(cid)) : []));
ipcMain.handle('vst-preset-speichern', (e, id, cid, name) => (vstOk(e) ? vstSlots.presetSpeichern(String(id), String(cid), String(name)) : null));
ipcMain.handle('vst-preset-laden', (e, id, cid, name) => (vstOk(e) ? vstSlots.presetLaden(String(id), String(cid), String(name)) : null));
ipcMain.handle('vst-preset-loeschen', (e, cid, name) => (vstOk(e) ? vstSlots.presetLoeschen(String(cid), String(name)) : false));
ipcMain.handle('vst-liste', (e) => (vstOk(e) ? vst.liste() : null));
ipcMain.handle('vst-scannen', async (e, komplett) => {
  if (!vstOk(e)) return null;
  const sender = e.sender;
  return vst.scannen(!!komplett, (f) => { if (!sender.isDestroyed()) sender.send('vst-fortschritt', f); });
});
ipcMain.handle('vst-probe', (e, pfad, cid) => (vstOk(e) ? vst.probe(String(pfad), String(cid)) : null));
ipcMain.handle('vst-editor', (e, pfad, cid) => (vstOk(e) ? vst.editor(String(pfad), String(cid)) : null));
// Zusätzliche Plug-in-Ordner: aus ihnen wird Programmcode geladen. Darum nur feste Laufwerkspfade (keine Netzwerkpfade),
// und jeden neuen Ordner bestätigt der Mensch am PC in einem Fenster des Clients – die Seite allein kann keinen eintragen.
const vstOrdnerGueltig = (o) => typeof o === 'string' && o.length < 400 && /^[a-z]:[\\/]/i.test(o) && !/[\0\r\n]/.test(o) && !o.split(/[\\/]/).includes('..');
ipcMain.handle('vst-ordner-setzen', async (e, liste) => {
  if (!vstOk(e) || !Array.isArray(liste)) return null;
  const gleich = (a, b) => path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
  const bisher = (einst.vst?.ordner || []).filter(vstOrdnerGueltig);
  const gewollt = [...new Set(liste.filter(vstOrdnerGueltig).map((o) => path.normalize(o)))].slice(0, 20);
  const neu = gewollt.filter((o) => !bisher.some((b) => gleich(b, o)));
  if (neu.length) {
    const r = await dialog.showMessageBox(fenster || undefined, {
      type: 'warning', title: 'Amberwave', noLink: true, defaultId: 1, cancelId: 1,
      message: t('Plug-ins aus diesen Ordnern laden?'),
      detail: `${neu.join('\n')}\n\n${t('Plug-ins sind Programme: Amberwave führt aus, was in diesen Ordnern liegt. Nur bestätigen, wenn du die Ordner selbst eingetragen hast.')}`,
      buttons: [t('Ordner übernehmen'), t('Abbrechen')],
    }).catch(() => ({ response: 1 }));
    if (r.response !== 0) return null;
  }
  einst.vst = { ...(einst.vst || {}), ordner: gewollt };
  einstSpeichern();
  return vst.liste();
});
ipcMain.handle('log-ordner-oeffnen', (e) => { if (vstOk(e)) shell.openPath(log.ordner()); return true; });
ipcMain.handle('diagnose-erstellen', (e) => {
  if (!vstOk(e)) return null;
  try {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const name = `${t('Amberwave-Diagnose')}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.txt`;
    const ziel = log.diagnose(path.join(app.getPath('desktop'), name), `Client ${VERSION} · Electron ${process.versions.electron}`);
    shell.showItemInFolder(ziel);
    return { ok: true, pfad: ziel };
  } catch (x) { log.schreiben('FEHLER', `Diagnosedatei: ${x.message}`); return { ok: false, text: x.message }; }
});
// Client-Einstellungen aus der Web-App: im Infobereich weiterlaufen, mit Windows starten
const clientEinst = () => {
  let autostart = false;
  try { autostart = !!app.getLoginItemSettings({ args: ['--versteckt'] }).openAtLogin; } catch (e) { /* Linux-Test */ }
  return { tray: einst.tray !== false, autostart, sprache: i18n.einstellung() };
};
ipcMain.handle('client-einst', (e) => (erlaubt(e.senderFrame?.url || '') ? clientEinst() : null));
ipcMain.handle('update-info', (e) => (erlaubt(e.senderFrame?.url || '') ? updateInfo() : null));
ipcMain.handle('update-installieren', async (e) => {
  if (!erlaubt(e.senderFrame?.url || '')) return false;
  // Aus der Web-Oberfläche (also vom Server) angestoßen: der Nutzer bestätigt am Client selbst, bevor sich dieser beendet
  const a = await dialog.showMessageBox(fenster || undefined, { type: 'question', title: 'Amberwave', message: t('Neue Version {version}', { version: neueVersion?.version || '' }),
    detail: t('Amberwave lädt die neue Version, schließt sich, installiert sie und startet von selbst wieder – deine Einstellungen bleiben.'),
    buttons: [t('Jetzt aktualisieren'), t('Später')], defaultId: 0, cancelId: 1 }).catch(() => ({ response: 1 }));
  return a.response === 0 ? updateInstallieren() : false;
});
ipcMain.handle('update-suchen', (e) => (erlaubt(e.senderFrame?.url || '') ? aufNeueVersionPruefen(true) : null));
ipcMain.handle('client-einst-setzen', (e, w) => {
  if (!erlaubt(e.senderFrame?.url || '') || !w || typeof w !== 'object') return null;
  if (typeof w.tray === 'boolean') { einst.tray = w.tray; einstSpeichern(); }
  if (typeof w.sprache === 'string') spracheSetzen(w.sprache);
  if (typeof w.autostart === 'boolean') {
    try { app.setLoginItemSettings({ openAtLogin: w.autostart, args: ['--versteckt'] }); } catch (x) { /* Linux-Test */ }
  }
  return clientEinst();
});

/* ---------- Einrichtung (Server finden) ---------- */
const eigeneSeite = (e) => (e.senderFrame?.url || '').startsWith('file:');
ipcMain.handle('einrichtung-info', () => ({ version: VERSION, server: einst.server, port: einst.port || STANDARD_PORT, meldung: einrichtungMeldung, sprache: i18n.sprache(), spracheEinst: i18n.einstellung(), woerterbuch: i18n.woerterbuch() }));
ipcMain.handle('einrichtung-suchen', async (e, port) => {
  if (!eigeneSeite(e)) return null;
  if (port) { einst.port = Number(port) || STANDARD_PORT; einstSpeichern(); }
  return suchen(ports());
});
ipcMain.handle('einrichtung-pruefen', async (e, adresse, port) => {
  if (!eigeneSeite(e)) return null;
  const a = adresseNormal(adresse, Number(port) || einst.port || STANDARD_PORT);
  if (!a) return { fehler: t('Bitte eine Adresse wie 192.168.1.10 oder https://musik.example.de eingeben.') };
  const j = await pingen(a, 4000);
  if (!j) return { fehler: t('Unter {adresse} antwortet kein Amberwave-Server.', { adresse: a }) };
  const host = new URL(a).hostname;
  const lokal = /^http:\/\//.test(a) && (/^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\./.test(host) || !host.includes('.') || /\.(local|lan|home\.arpa|fritz\.box|internal)$/i.test(host));
  return { server: { lan: lokal ? a : '', url: j.url || (lokal ? '' : a), name: j.name || 'Amberwave', version: j.version || '', schluessel: j.schluessel || '', kennung: j.kennung || '' } };
});
ipcMain.handle('einrichtung-verbinden', async (e, s) => {
  if (!eigeneSeite(e)) return null;
  if (!s || (!s.lan && !s.url)) return false;
  einst.server = { lan: s.lan || '', url: s.url || '', name: s.name || 'Amberwave', version: s.version || '', schluessel: /^[0-9a-f]{64}$/.test(s.schluessel || '') ? s.schluessel : '', kennung: s.kennung || '' };
  einstSpeichern();
  const ziel = await erreichbar(einst.server);
  if (!ziel) return false;
  serverLaden(ziel);
  return true;
});

let einrichtungMeldung = '';
function einrichtungZeigen(meldung = '') {
  einrichtungMeldung = meldung;
  basis = '';
  engineSenden({ c: 'stopp' });
  fensterSicherstellen();
  fenster.loadFile(path.join(__dirname, 'einrichtung.html'));
}

/**
 * Server erreichbar? Zuerst direkt im Heimnetz, dann über die öffentliche Adresse. Ist sein Ausweis gemerkt, muss er ihn
 * belegen – sonst ist es ein anderer Amberwave (z. B. hat ein anderes Gerät die alte IP bekommen). Ohne gemerkten
 * Ausweis wird er beim ersten Erfolg übernommen.
 */
async function erreichbar(s) {
  if (!s) return '';
  for (const [adresse, ms] of [[s.lan, 1500], [s.url, 3500]]) {
    if (!adresse) continue;
    const j = await pingen(adresse, ms);
    if (!j) continue;
    if (s.schluessel) {
      if (j.schluessel !== s.schluessel || !await ausweisPruefen(adresse, s.schluessel)) { log.schreiben('WARN', `Unter ${adresse} antwortet ein anderer Amberwave (${j.kennung || '?'})`); continue; }
    } else if (j.schluessel && await ausweisPruefen(adresse, j.schluessel)) {
      einst.server = { ...s, schluessel: j.schluessel, kennung: j.kennung || '' };
      einstSpeichern();
    }
    return adresse;
  }
  return '';
}

function serverLaden(adresse) {
  basis = new URL(adresse).origin;
  fensterSicherstellen();
  fenster.loadURL(`${basis}/`);
  passtZumServer(basis);
}

/* ---------- Passt der Server? Neue Version? ---------- */
let protokollGewarnt = '';
async function passtZumServer(adresse) {
  const j = await pingen(adresse, 4000).catch(() => null);
  const sp = Number(j?.client_protokoll || 0);
  if (!sp || sp === PROTOKOLL || protokollGewarnt === adresse) return;
  protokollGewarnt = adresse;
  const serverNeuer = sp > PROTOKOLL;
  log.schreiben('WARN', `Schnittstelle passt nicht: Server ${j.version || '?'} (Protokoll ${sp}), Client ${VERSION} (Protokoll ${PROTOKOLL})`);
  const r = await dialog.showMessageBox(fenster || undefined, {
    type: 'warning', title: 'Amberwave',
    message: serverNeuer ? t('Der Server ist neuer als dieser Client.') : t('Dieser Client ist neuer als der Server.'),
    detail: (serverNeuer ? t('Bitte den Windows-Client aktualisieren (Server {server}, Client {client}). Bis dahin kann manches nicht funktionieren.')
      : t('Bitte den Server aktualisieren (Server {server}, Client {client}). Bis dahin kann manches nicht funktionieren.')).replace('{server}', j.version || '?').replace('{client}', VERSION),
    buttons: serverNeuer ? [t('Herunterladen'), t('Später')] : [t('OK')], defaultId: 0, cancelId: serverNeuer ? 1 : 0,
  }).catch(() => ({ response: -1 }));
  if (serverNeuer && r.response === 0) shell.openExternal(RELEASES_SEITE);
}

/** Versionen vergleichen (1.2.3, 0.9.0-beta.2): >0 wenn a neuer ist */
function versionVergleich(a, b) {
  const teil = (v) => { const [kern, vor = ''] = String(v).replace(/^v/i, '').split('-'); return [kern.split('.').map((x) => Number(x) || 0), vor]; };
  const [ka, va] = teil(a), [kb, vb] = teil(b);
  for (let i = 0; i < 3; i++) if ((ka[i] || 0) !== (kb[i] || 0)) return (ka[i] || 0) - (kb[i] || 0);
  if (va === vb) return 0;
  if (!va) return 1;   // 1.0.0 ist neuer als 1.0.0-beta.3
  if (!vb) return -1;
  return va.localeCompare(vb, undefined, { numeric: true });
}

let neueVersion = null;   // { version, url }
/** Kennung der eigenen Laufzeit (erste 12 Stellen des SHA-256 von laufzeit.txt im Programmordner) – passt sie zum Update-Paket
 *  eines Releases, reicht dieses (wenige MB) statt des vollen Installers. Leer: unbekannt (Entwicklung, alte Installation) */
let laufzeitKennungWert = null;
function laufzeitKennung() {
  if (laufzeitKennungWert !== null) return laufzeitKennungWert;
  laufzeitKennungWert = '';
  try {
    if (app.isPackaged) laufzeitKennungWert = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(path.dirname(process.execPath), 'laufzeit.txt'))).digest('hex').slice(0, 12);
  } catch (e) { /* keine laufzeit.txt: volles Paket */ }
  return laufzeitKennungWert;
}
let zuletztGesucht = 0;
/** Bei GitHub nach einer neueren Version schauen. vonHand: auch wenn der Hinweis abgeschaltet ist; Ergebnis für die Anzeige */
async function aufNeueVersionPruefen(vonHand = false) {
  if (einst.update_hinweis === false && !vonHand) return null;
  try {
    const r = await fetch(`${RELEASES_URL}?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': `AmberwaveClient/${VERSION}` }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { ok: false, version: VERSION };
    zuletztGesucht = Date.now();
    const liste = await r.json();
    const vorab = VERSION.includes('-');
    let best = null;
    for (const x of Array.isArray(liste) ? liste : []) {
      if (!x || x.draft || (x.prerelease && !vorab)) continue;
      const v = String(x.tag_name || '').replace(/^v/i, '');
      // Die Versionsnummer streng prüfen (sie landet im Dateinamen)
      if (!/^\d+\.\d+\.\d+(-[A-Za-z0-9.]+)?$/.test(v)) continue;
      const anhaenge = Array.isArray(x.assets) ? x.assets : [];
      const summe = (d) => (/^sha256:[0-9a-f]{64}$/i.test(String(d?.digest || '')) ? String(d.digest).slice(7).toLowerCase() : '');
      // Direkt der Installer aus dem Release (sonst die Release-Seite); nur Releases mit Client-Installer zählen
      const exe = anhaenge.find((d) => String(d?.name || '') === `Amberwave-Windows-Client-${v}.exe`)
        || anhaenge.find((d) => /^Amberwave-Windows-Client-.*\.exe$/i.test(String(d?.name || '')));
      if (!exe) continue;
      // Update-Paket für genau diese Laufzeit (nur die Amberwave-Dateien) – sonst der volle Installer
      const k = laufzeitKennung();
      const teil = k ? anhaenge.find((d) => String(d?.name || '') === `Amberwave-Windows-Update-${v}-${k}.exe` && summe(d)) : null;
      const paket = teil || exe;
      if (!best || versionVergleich(v, best.version) > 0) best = { version: v, url: exe.browser_download_url, installer: paket.browser_download_url, pruefsumme: summe(paket), groesse: Number(paket.size) || 0, teil: !!teil, notizen: x.html_url || RELEASES_SEITE };
    }
    if (best && versionVergleich(best.version, VERSION) > 0 && best.version !== neueVersion?.version) {
      neueVersion = best;
      log.schreiben('INFO', `Neue Version verfügbar: ${best.version}`);
      trayAktualisieren();
      senden('update', updateInfo());   // Hinweis im Fenster (neuere Web-App)
      if (!vonHand) try { tray?.displayBalloon({ title: t('Neue Version {version}', { version: best.version }), content: t('Rechtsklick aufs Amberwave-Symbol → jetzt aktualisieren.'), iconType: 'info' }); } catch (e) { /* nur Windows */ }
    }
    return { ok: true, version: VERSION, gesucht: zuletztGesucht, update: updateInfo() };
  } catch (e) {
    return { ok: false, version: VERSION };   // offline – später nochmal
  }
}

/** Infobereich: „Nach Updates suchen“ – Ergebnis als kleines Fenster, bei neuer Version gleich mit „Jetzt aktualisieren“ */
async function updateSuchenVonHand() {
  const r = await aufNeueVersionPruefen(true);
  if (!r?.ok) {
    await dialog.showMessageBox(fenster || undefined, { type: 'warning', title: 'Amberwave', message: t('GitHub ist gerade nicht erreichbar.'), detail: t('Bitte später noch einmal versuchen.'), buttons: [t('OK')] }).catch(() => {});
    return;
  }
  if (!r.update) {
    await dialog.showMessageBox(fenster || undefined, { type: 'info', title: 'Amberwave', message: t('Amberwave ist auf dem neuesten Stand.'), detail: t('Installiert: {version}', { version: VERSION }), buttons: [t('OK')] }).catch(() => {});
    return;
  }
  const a = await dialog.showMessageBox(fenster || undefined, {
    type: 'info', title: 'Amberwave', message: t('Neue Version {version}', { version: r.update.version }),
    detail: t('Installiert: {version}. Amberwave lädt die neue Version, schließt sich, installiert sie und startet von selbst wieder – deine Einstellungen bleiben.', { version: VERSION }),
    buttons: r.update.installierbar ? [t('Jetzt aktualisieren'), t('Später')] : [t('Herunterladen'), t('Später')], defaultId: 0, cancelId: 1,
  }).catch(() => ({ response: 1 }));
  if (a.response === 0) {
    if (r.update.installierbar) updateInstallieren(); else shell.openExternal(neueVersion.url);
  }
}

/* ---------- Update in der App: laden, still installieren, in der neuen Version weiter ---------- */
let updateLaeuft = null;   // { stand: 'laedt'|'startet'|'fehler', prozent, fehler }
function updateInfo() {
  if (!neueVersion) return null;
  return { version: neueVersion.version, installierbar: !!neueVersion.installer, groesse: neueVersion.groesse || 0, teil: !!neueVersion.teil, notizen: neueVersion.notizen, ...(updateLaeuft || {}) };
}
function updateStand(w) {
  updateLaeuft = { ...(updateLaeuft || {}), ...w };
  senden('update', updateInfo());
}
async function updateInstallieren() {
  if (!neueVersion?.installer || updateLaeuft?.stand === 'laedt' || updateLaeuft?.stand === 'startet') return false;
  const v = neueVersion.version;
  const ziel = path.join(app.getPath('temp'), neueVersion.teil ? `Amberwave-Windows-Update-${v}.exe` : `Amberwave-Windows-Client-${v}.exe`);
  log.schreiben('INFO', `Update auf ${v}: lade ${neueVersion.teil ? 'Update-Paket' : 'Installer'} ${neueVersion.installer} (${Math.round((neueVersion.groesse || 0) / 1e6)} MB)`);
  updateStand({ stand: 'laedt', prozent: 0, fehler: '' });
  try {
    const u = new URL(neueVersion.installer);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || !u.pathname.startsWith('/lfrank95/amberwave/releases/download/')) throw new Error(t('Unerwartete Download-Adresse.'));
    const r = await fetch(u, { headers: { 'User-Agent': `AmberwaveClient/${VERSION}` }, signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!r.ok || !r.body) throw new Error(t('Download fehlgeschlagen (HTTP {status}).', { status: r.status }));
    const gesamt = Number(r.headers.get('content-length')) || neueVersion.groesse || 0;
    const datei = fs.createWriteStream(ziel);
    const hash = require('crypto').createHash('sha256');
    let geladen = 0, zuletzt = 0;
    for await (const stueck of r.body) {
      geladen += stueck.length;
      hash.update(stueck);
      if (!datei.write(stueck)) await new Promise((ok) => datei.once('drain', ok));
      const p = gesamt ? Math.floor((geladen / gesamt) * 100) : 0;
      if (p !== zuletzt) { zuletzt = p; updateStand({ prozent: p }); }
    }
    await new Promise((ok, f) => datei.end((e) => (e ? f(e) : ok())));
    const kopf = Buffer.alloc(2);
    const fd = fs.openSync(ziel, 'r'); fs.readSync(fd, kopf, 0, 2, 0); fs.closeSync(fd);
    if (kopf.toString('latin1') !== 'MZ' || (gesamt && geladen !== gesamt)) throw new Error(t('Die geladene Datei ist unvollständig.'));
    // Prüfsumme aus dem GitHub-Release muss stimmen – sonst wird nichts installiert
    const ist = hash.digest('hex');
    if (!neueVersion.pruefsumme) throw new Error(t('Für diese Version gibt es keine Prüfsumme – bitte von der Release-Seite installieren.'));
    if (ist !== neueVersion.pruefsumme) throw new Error(t('Die Prüfsumme der geladenen Datei stimmt nicht.'));
  } catch (e) {
    log.schreiben('WARN', `Update-Download fehlgeschlagen: ${e.message}`);
    updateStand({ stand: 'fehler', fehler: e.message || String(e) });
    try { fs.unlinkSync(ziel); } catch (x) { /* egal */ }
    return false;
  }
  // Installer still starten (/aktualisieren: ohne Klicks über die vorhandene Installation, danach startet Amberwave neu)
  updateStand({ stand: 'startet', prozent: 100 });
  log.schreiben('INFO', `Update auf ${v}: Installer startet, Client beendet sich`);
  try {
    // Der Installer läuft als eigenständiger Prozess außerhalb von Amberwave (über „start“ entkoppelt, aus dem Temp-Ordner):
    // er wartet, bis dieser Client samt Engine beendet ist, ersetzt dann den Programmordner und startet die neue Version.
    // Arbeitsordner ausdrücklich der Temp-Ordner (cwd und start /d): sonst erbt der Installer den Programmordner als
    // Arbeitsordner, hält ihn damit offen und kann ihn nie ersetzen
    const tmp = app.getPath('temp');
    spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `start "" /d "${tmp}" "${ziel}" /aktualisieren`],
      { cwd: tmp, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  } catch (e) {
    updateStand({ stand: 'fehler', fehler: e.message || String(e) });
    return false;
  }
  setTimeout(() => { beenden = true; app.quit(); }, 600);
  return true;
}

async function ueberZeigen() {
  const ordner = path.dirname(process.execPath);
  const r = await dialog.showMessageBox(fenster || undefined, {
    type: 'info', title: t('Über Amberwave'), message: `Amberwave Windows Client ${VERSION}`,
    detail: t('Lizenz: GNU AGPL-3.0. Enthält Electron/Chromium, dr_flac/dr_wav und die Schnittstellen des VST3-SDK – die Liste der Fremdkomponenten mit ihren Lizenzen liegt im Programmordner.') + `\n\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}`,
    buttons: [t('Lizenzen anzeigen'), t('Schließen')], defaultId: 1, cancelId: 1,
  }).catch(() => ({ response: 1 }));
  if (r.response === 0) {
    for (const datei of ['DRITTANBIETER.md', 'LIZENZ-Amberwave.txt']) {
      const p = path.join(ordner, datei);
      if (fs.existsSync(p)) shell.openPath(p);
    }
  }
}

/* ---------- Fenster ---------- */
const TITEL_FARBE = '#120d0a', TITEL_SYMBOL = '#f6efe7', TITEL_HOEHE = 40;
/** theme-color der Seite → Titelleiste (Fensterknöpfe); Symbolfarbe hell oder dunkel je nach Helligkeit */
function titelFarbe(farbe) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(farbe || '').trim());
  if (!m || !fenster || fenster.isDestroyed()) return;
  const n = parseInt(m[1], 16), hell = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 140;
  try { fenster.setTitleBarOverlay({ color: '#' + m[1], symbolColor: hell ? '#1a120c' : TITEL_SYMBOL, height: TITEL_HOEHE }); } catch (e) { /* ältere Systeme */ }
}

function fensterSicherstellen() {
  if (fenster && !fenster.isDestroyed()) return;
  const f = einst.fenster || {};
  fenster = new BrowserWindow({
    width: f.width || 1360, height: f.height || 860, x: f.x, y: f.y,
    minWidth: 420, minHeight: 520,
    backgroundColor: '#120d0a',
    title: 'Amberwave Client',
    icon: path.join(__dirname, 'bilder', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    // Titelleiste in der App-Farbe: die Kopfzeile der Web-App ist die Titelleiste, die Windows-Knöpfe bleiben nativ
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: TITEL_FARBE, symbolColor: TITEL_SYMBOL, height: TITEL_HOEHE },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  if (f.max) fenster.maximize();
  // Autostart mit Windows: unsichtbar im Infobereich starten
  const versteckt = process.argv.includes('--versteckt') && !fensterGezeigt && tray;
  fenster.once('ready-to-show', () => { if (!versteckt) { fenster.show(); fensterGezeigt = true; } });
  // neues Fenster: Taskleisten-Knöpfe und Vorschau neu setzen (beim Zeigen – erst dann hat es einen Taskleisten-Knopf)
  knoepfeKennung = null; clipKennung = null;
  fenster.on('show', () => { knoepfeKennung = null; clipKennung = null; setTimeout(() => { vorschauCover(); vorschauAktualisieren(); medienFenster(); }, 300); });
  fenster.on('hide', () => medienFenster());
  fenster.on('closed', () => medienSchreiben('fenster\t0'));
  fenster.on('resize', () => setTimeout(vorschauAktualisieren, 50));
  fenster.on('page-title-updated', (_e, t) => { titelText = String(t || '').slice(0, 120); trayAktualisieren(); });
  fenster.webContents.on('did-change-theme-color', (_e, farbe) => titelFarbe(farbe || TITEL_FARBE));
  fenster.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  fenster.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return;
    if (!erlaubt(url)) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); }
  });
  // Seite neu geladen (F5) oder verlassen: wie im Browser hört die Wiedergabe auf
  fenster.webContents.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) engineSenden({ c: 'stopp' });
  });
  fenster.webContents.on('did-fail-load', (_e, code, text, url, haupt) => {
    if (!haupt || code === -3 || url.startsWith('file:')) return;
    einrichtungZeigen(t('Der Server ist gerade nicht erreichbar ({grund}).', { grund: text }));
  });
  // Kein Zoom: die Oberfläche sitzt immer passend im Fenster (auch ein früher gemerkter Zoom wird zurückgesetzt)
  try { Promise.resolve(fenster.webContents.setVisualZoomLevelLimits(1, 1)).catch(() => {}); } catch { /* ältere Electron */ }
  fenster.webContents.on('did-finish-load', () => fenster.webContents.setZoomFactor(1));
  fenster.webContents.on('zoom-changed', () => fenster.webContents.setZoomFactor(1));
  fenster.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && !input.alt && ['+', '-', '=', '0'].includes(input.key)) { e.preventDefault(); return; }
    if (input.key === 'F5') { fenster.webContents.reload(); e.preventDefault(); }
    if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) { fenster.webContents.toggleDevTools(); e.preventDefault(); }
  });
  const merken = () => {
    if (!fenster || fenster.isDestroyed()) return;
    const max = fenster.isMaximized();
    einst.fenster = { ...(max ? einst.fenster || {} : fenster.getBounds()), max };
  };
  fenster.on('resize', merken);
  fenster.on('move', merken);
  fenster.on('close', (e) => {
    merken(); einstSpeichern();
    // Im Infobereich weiterlaufen: Fenster nur verstecken – Wiedergabe und Fernsteuerung laufen weiter
    if (!beenden && einst.tray !== false && tray) {
      e.preventDefault();
      fenster.hide();
      if (!einst.tray_hinweis) {
        einst.tray_hinweis = true; einstSpeichern();
        try { tray.displayBalloon({ title: t('Amberwave läuft weiter'), content: t('Im Infobereich – so bleibt der PC per Fernsteuerung erreichbar. Beenden: Rechtsklick aufs Symbol.'), iconType: 'info' }); } catch (x) { /* nur Windows */ }
      }
    }
  });
  fenster.on('closed', () => { fenster = null; });
}

/* ---------- Infobereich (Tray) und Medientasten ---------- */
let trayStand = '';
function trayAktualisieren() {
  if (!tray) return;
  // Nur neu bauen, wenn sich etwas Sichtbares geändert hat (wird bei jedem Engine-Befehl aufgerufen, z. B. 60× pro
  // Sekunde beim Ziehen des Lautstärkereglers – ein natives Menü jedes Mal neu zu bauen bremst den Hauptprozess)
  const stand = JSON.stringify([titelText, spielt, i18n.einstellung(), neueVersion?.version || '']);
  if (stand === trayStand) return;
  trayStand = stand;
  tray.setToolTip(titelText ? `Amberwave – ${titelText}` : 'Amberwave');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('Amberwave anzeigen'), click: () => { fensterSicherstellen(); fenster.show(); fenster.focus(); } },
    { type: 'separator' },
    { label: spielt ? t('Pause') : t('Abspielen'), click: () => senden('taste', 'playpause') },
    { label: t('Nächster Titel'), click: () => senden('taste', 'next') },
    { label: t('Vorheriger Titel'), click: () => senden('taste', 'prev') },
    { type: 'separator' },
    { label: t('Server wechseln …'), click: () => einrichtungZeigen() },
    {
      label: t('Sprache / Language'),
      submenu: [['auto', t('Automatisch')], ['de', 'Deutsch'], ['en', 'English']].map(([wert, label]) => ({
        label, type: 'radio', checked: i18n.einstellung() === wert, click: () => spracheSetzen(wert),
      })),
    },
    { label: t('Nach Updates suchen …'), click: () => updateSuchenVonHand() },
    ...(neueVersion ? [{ label: neueVersion.installer ? t('Neue Version {version} – jetzt aktualisieren', { version: neueVersion.version }) : t('Neue Version {version} – herunterladen', { version: neueVersion.version }),
      click: () => (neueVersion.installer ? updateInstallieren() : shell.openExternal(neueVersion.url)) }] : []),
    { label: t('Über Amberwave …'), click: () => ueberZeigen() },
    { label: t('Version {version}', { version: VERSION }), enabled: false },
    { label: t('Beenden'), click: () => { beenden = true; app.quit(); } },
  ]));
}

const MEDIENTASTEN = { MediaPlayPause: 'playpause', MediaNextTrack: 'next', MediaPreviousTrack: 'prev', MediaStop: 'stop' };
/** Medientasten als globale Tastenkürzel – nur solange das Windows-Medienfeld nicht läuft (das bringt die Tasten selbst mit) */
function medientasten() {
  for (const [taste, art] of Object.entries(MEDIENTASTEN)) {
    try { if (!globalShortcut.isRegistered(taste)) globalShortcut.register(taste, () => senden('taste', art)); } catch (e) { /* belegt */ }
  }
}
function medientastenFrei() {
  for (const taste of Object.keys(MEDIENTASTEN)) { try { globalShortcut.unregister(taste); } catch (e) { /* egal */ } }
}

/* ---------- Windows: Medienfeld (System Media Transport Controls) und Taskleisten-Vorschau ---------- */
// Das Medienfeld (Lautstärketasten, Schnelleinstellungen, Sperrbildschirm) bedient engine/amberwave-medien.exe; die Web-App
// meldet über „medien“, was läuft. Ist das Medienfeld da, laufen auch die Medientasten darüber (Amberwave hält sie dann nicht
// mehr fest, wenn es gar nicht spielt); fällt es aus, gelten wieder die globalen Tastenkürzel.
let medien = null, medienBereit = false, medienStarts = [];
let medienStand = { titel: '', kuenstler: '', album: '', cover: '', zustand: 'aus', pos: 0, dauer: 0, zurueck: false, weiter: false, rahmen: null };
let metaKennung = '', coverNr = 0, coverUrl = '', coverDatei = '', knoepfeKennung = null, clipKennung = null;
let vorschauNativ = false;
// Cover als Vorschaubild in der Taskleiste: kleines Modul im Client selbst (Windows erlaubt das nur dem Besitzer des Fensters)
let fensterModul = null;
if (process.platform === 'win32') {
  try { fensterModul = require(path.join(__dirname, 'engine', 'amberwave-fenster.node')); if (typeof fensterModul?.iconisch !== 'function') fensterModul = null; } catch (e) { fensterModul = null; }
}
let coverVorschau = '', fensterGehakt = null;
/** aktuelle Cover-Datei des laufenden Titels (oder '') */
const aktuellesCover = () => (medienStand.zustand !== 'aus' && medienStand.cover && coverUrl === medienStand.cover && coverDatei && fs.existsSync(coverDatei) ? coverDatei : '');
/** Taskleisten-Vorschau: mit Cover zeigt Windows das Cover (Fenster beim Drüberfahren), sonst wie gewohnt das Fenster */
function vorschauCover() {
  if (!fensterModul || !fenster || fenster.isDestroyed()) return;
  const hwnd = fenster.getNativeWindowHandle();
  if (fensterGehakt !== fenster) {
    fensterGehakt = fenster;
    coverVorschau = '';
    try {
      fenster.hookWindowMessage(0x0323, (w, l) => {   // WM_DWMSENDICONICTHUMBNAIL: lParam = Breite << 16 | Höhe
        const v = l.readUInt32LE(0);
        const hr = coverVorschau ? fensterModul.vorschaubild(hwnd, coverVorschau, (v >>> 16) & 0xffff, v & 0xffff) : -1;
        if (hr < 0) log.schreiben('WARN', `Taskleisten-Vorschau: Cover nicht gesetzt (0x${(hr >>> 0).toString(16)})`);
      });
      fenster.hookWindowMessage(0x0326, () => { fensterModul.livebild(hwnd); });   // WM_DWMSENDICONICLIVEPREVIEWBITMAP
    } catch (e) { log.schreiben('WARN', `Taskleisten-Vorschau: ${e.message}`); fensterModul = null; return; }
  }
  const neu = aktuellesCover();
  if (neu === coverVorschau) return;
  const vorher = coverVorschau;
  coverVorschau = neu;
  const hr = fensterModul.iconisch(hwnd, !!neu);
  if (hr < 0) { log.schreiben('WARN', `Taskleisten-Vorschau: Windows lehnt ab (0x${(hr >>> 0).toString(16)})`); coverVorschau = ''; return; }
  if (neu && vorher) fensterModul.neu(hwnd);
  clipKennung = null;
}   // die Taskleisten-Vorschau (Cover, Knöpfe) macht amberwave-medien.exe – Electrons eigene bleibt dann leer

/** Client-Fenster an amberwave-medien.exe melden (für die Taskleisten-Vorschau); versteckt/zu = 0 */
function medienFenster() {
  // Vorschau-Tab (Cover als Vorschaubild über amberwave-medien.exe) ist aus: Windows 11 zeigt den Tab nicht an, und die
  // Knöpfe unter der Vorschau gingen damit verloren. Electrons eigene Vorschau (Knöpfe, Ausschnitt) bleibt.
  if (!medienBereit || process.env.AW_VORSCHAU_TAB !== '1') return;
  let hwnd = '0';
  try {
    if (fenster && !fenster.isDestroyed() && fenster.isVisible()) {
      const b = fenster.getNativeWindowHandle();
      hwnd = (b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0))).toString();
    }
  } catch (e) { hwnd = '0'; }
  medienSchreiben(`fenster\t${hwnd}`);
}

function medienStarten() {
  if (process.platform !== 'win32' || beenden) return;
  const exe = path.join(__dirname, 'engine', 'amberwave-medien.exe');
  if (!fs.existsSync(exe)) return;
  medienStarts = medienStarts.filter((z) => Date.now() - z < 10 * 60000);
  if (medienStarts.length >= 3) return;
  medienStarts.push(Date.now());
  // Name und Symbol im Medienfeld kommen von der Startmenü-Verknüpfung (gleiche App-Kennung) – portabel gibt es keine
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Amberwave.lnk');
  let p;
  try { p = spawn(exe, fs.existsSync(lnk) ? ['de.amberwave.client'] : [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); } catch (e) { return; }
  medien = p;
  let rest = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    rest += d;
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const z = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (z) medienMeldung(z);
    }
  });
  p.on('error', () => {});
  p.stdin.on('error', () => {});
  p.on('exit', (code) => {
    if (medien !== p) return;
    medien = null;
    if (medienBereit) { medienBereit = false; medientasten(); }
    if (vorschauNativ) { vorschauNativ = false; knoepfeKennung = null; clipKennung = null; vorschauAktualisieren(); }
    if (!beenden && code !== 2) setTimeout(medienStarten, 3000);   // 2: Windows bietet das Medienfeld nicht an – nicht erneut
  });
}

function medienMeldung(z) {
  const [art, a] = z.split('\t');
  if (art === 'bereit') {
    medienBereit = true;
    medientastenFrei();
    log.schreiben('INFO', 'Windows-Medienfeld bereit');
    metaKennung = '';
    medienSchreiben(['texte', t('Vorheriger Titel'), t('Abspielen'), t('Pause'), t('Nächster Titel')].join('\t'));
    medienAnMedienfeld(medienStand, null);
    medienFenster();
  } else if (art === 'cover') {
    if (a === 'fehler') log.schreiben('WARN', 'Medienfeld: Cover-Datei ließ sich nicht an Windows übergeben');
  } else if (art === 'vorschau') {
    // „an“: Vorschau mit Cover übernimmt; „aus“/„fehler“: Electrons eigene Vorschau (Fensterausschnitt) wieder
    const an = a === 'an';
    if (a === 'fehler') log.schreiben('WARN', `Taskleisten-Vorschau nicht verfügbar: ${z.slice(9)}`);
    if (an !== vorschauNativ) {
      vorschauNativ = an;
      knoepfeKennung = null; clipKennung = null;
      if (an && fenster && !fenster.isDestroyed()) {
        try { fenster.setThumbarButtons([]); fenster.setThumbnailClip({ x: 0, y: 0, width: 0, height: 0 }); fenster.setThumbnailToolTip(''); } catch (e) { /* egal */ }
      } else vorschauAktualisieren();
    }
  } else if (art === 'fehler') log.schreiben('WARN', `Windows-Medienfeld nicht verfügbar: ${z.slice(7)}`);
  else if (art === 'taste') {
    // Wiedergabe/Pause einzeln: nur umschalten, wenn es passt (die Web-App kennt nur „umschalten“)
    if (a === 'play') { if (medienStand.zustand !== 'spielt') senden('taste', 'playpause'); }
    else if (a === 'pause') { if (medienStand.zustand === 'spielt') senden('taste', 'playpause'); }
    else if (['stop', 'next', 'prev'].includes(a)) senden('taste', a);
  } else if (art === 'springen' && /^\d+$/.test(a || '')) senden('taste', `springen:${a}`);
}

function medienSchreiben(zeile) {
  if (medien && medienBereit && medien.stdin.writable) medien.stdin.write(zeile + '\n');
}

/** Cover für das Medienfeld: mit der Anmeldung der Web-App vom eigenen Server holen und als Datei ablegen */
function coverHolen(url) {
  return new Promise((ok) => {
    if (!url || !erlaubt(url)) { log.schreiben('INFO', 'Medienfeld-Cover: Adresse nicht vom eingerichteten Server – Cover kommt von der Oberfläche'); ok(''); return; }
    let fertig = false;
    const ende = (w, grund) => { if (!fertig) { fertig = true; if (!w && grund) log.schreiben('WARN', `Medienfeld-Cover nicht geladen: ${grund}`); ok(w); } };
    try {
      const r = net.request({ url, session: session.defaultSession, useSessionCookies: true });
      r.setHeader('Accept', 'image/jpeg,image/png;q=0.9');   // kein WebP: Sperrbildschirm und Vorschau lesen es nicht sicher
      const teile = [];
      let groesse = 0;
      r.on('response', (antwort) => {
        const typ = String([].concat(antwort.headers['content-type'] || '')[0] || '');
        if (antwort.statusCode !== 200 || !/^image\/(jpeg|png)/.test(typ)) { ende('', `HTTP ${antwort.statusCode}, ${typ || 'ohne Typ'}`); return; }
        antwort.on('data', (d) => { groesse += d.length; if (groesse > 8 * 1024 * 1024) { ende(''); try { r.abort(); } catch (e) { /* egal */ } } else teile.push(d); });
        antwort.on('end', () => {
          if (fertig) return;
          const datei = path.join(app.getPath('userData'), `medien-cover-${coverNr % 2}.bild`);
          fs.writeFile(datei, Buffer.concat(teile), (e) => ende(e ? '' : datei, e?.message));
        });
        antwort.on('error', (e) => ende('', e?.message || 'Lesefehler'));
      });
      r.on('error', (e) => ende('', e?.message || 'Netzfehler'));
      setTimeout(() => { if (!fertig) { ende('', 'Zeitüberschreitung'); try { r.abort(); } catch (e) { /* egal */ } } }, 15000);
      r.end();
    } catch (e) { ende('', e?.message); }
  });
}

async function medienMeta(s) {
  const kennung = [s.titel, s.kuenstler, s.album, s.cover].join('\u0001');
  if (kennung === metaKennung) return;
  metaKennung = kennung;
  const nr = ++coverNr;
  const zeile = (datei) => medienSchreiben(['meta', s.titel, s.kuenstler, s.album, datei].join('\t'));
  if (!s.cover || (s.cover === coverUrl && coverDatei && fs.existsSync(coverDatei))) { zeile(s.cover ? coverDatei : ''); return; }
  // Titel sofort, das Cover hinterher – von der Oberfläche („medien-cover“, die hat die Anmeldung und jede Adresse) oder hier geholt
  zeile('');
  const datei = await coverHolen(s.cover);
  if (!datei || nr !== coverNr || coverUrl === s.cover) return;   // anderer Titel inzwischen, oder die Oberfläche war schneller
  coverUrl = s.cover; coverDatei = datei;
  zeile(datei);
  vorschauCover();
}

/** Cover von der Oberfläche (schon als JPEG umgerechnet): ablegen und, wenn es zum laufenden Titel gehört, ans Medienfeld */
ipcMain.on('medien-cover', (e, url, daten) => {
  if (!erlaubt(e.senderFrame?.url || '') || typeof url !== 'string' || url.length > 2000) return;
  const b = daten instanceof Uint8Array ? Buffer.from(daten.buffer, daten.byteOffset, daten.byteLength) : null;
  if (!b || b.length < 100 || b.length > 8 * 1024 * 1024 || b[0] !== 0xff || b[1] !== 0xd8) return;   // nur JPEG
  const datei = path.join(app.getPath('userData'), `medien-cover-o${coverNr % 2}.bild`);
  fs.writeFile(datei, b, (err) => {
    if (err) return;
    coverUrl = url; coverDatei = datei;
    vorschauCover();
    const s = medienStand;
    if (s.cover === url && s.zustand !== 'aus' && medienBereit) medienSchreiben(['meta', s.titel, s.kuenstler, s.album, datei].join('\t'));
  });
});

function medienAnMedienfeld(s, alt) {
  if (!medienBereit) return;
  if (s.zustand === 'aus') { if (!alt || alt.zustand !== 'aus') { metaKennung = ''; medienSchreiben('zustand\taus'); } return; }
  medienMeta(s);
  if (!alt || alt.zustand !== s.zustand) medienSchreiben(`zustand\t${s.zustand}`);
  if (!alt || alt.zurueck !== s.zurueck || alt.weiter !== s.weiter) medienSchreiben(`knoepfe\t${s.zurueck ? 1 : 0}\t${s.weiter ? 1 : 0}`);
  if (s.dauer > 0) medienSchreiben(`zeit\t${Math.round(s.pos)}\t${Math.round(s.dauer)}`);
}

/** Aero-Peek-Vorschau: Knöpfe ⏮ ⏯ ⏭ unter dem Vorschaubild, das Bild selbst nur Cover und Titel */
function vorschauAktualisieren() {
  if (process.platform !== 'win32' || !fenster || fenster.isDestroyed() || vorschauNativ) return;
  const s = medienStand;
  const k = s.zustand === 'aus' ? '' : [s.zustand === 'spielt', s.zurueck, s.weiter].join();
  if (k !== knoepfeKennung) {
    const bild = (n) => nativeImage.createFromPath(path.join(__dirname, 'bilder', `thumb-${n}.png`));
    try {
      const ok = fenster.setThumbarButtons(!k ? [] : [
        { tooltip: t('Vorheriger Titel'), icon: bild('zurueck'), flags: s.zurueck ? [] : ['disabled'], click: () => senden('taste', 'prev') },
        s.zustand === 'spielt'
          ? { tooltip: t('Pause'), icon: bild('pause'), click: () => senden('taste', 'playpause') }
          : { tooltip: t('Abspielen'), icon: bild('play'), click: () => senden('taste', 'playpause') },
        { tooltip: t('Nächster Titel'), icon: bild('weiter'), flags: s.weiter ? [] : ['disabled'], click: () => senden('taste', 'next') },
      ]);
      if (ok !== false) knoepfeKennung = k;
    } catch (e) { /* Taskleiste noch nicht bereit – beim nächsten Mal */ }
  }
  // Vorschaubild auf Cover und Titel der Player-Leiste zuschneiden (ohne Titel: das ganze Fenster)
  let clip = { x: 0, y: 0, width: 0, height: 0 };
  if (k && Array.isArray(s.rahmen) && !coverVorschau) {
    const z = fenster.webContents.getZoomFactor() || 1;
    const [b, h] = fenster.getContentSize();
    const x = Math.max(0, Math.floor((s.rahmen[0] - 8) * z)), y = Math.max(0, Math.floor((s.rahmen[1] - 8) * z));
    const w = Math.min(b - x, Math.ceil((s.rahmen[2] + 16) * z)), hh = Math.min(h - y, Math.ceil((s.rahmen[3] + 16) * z));
    if (w > 40 && hh > 20) clip = { x, y, width: w, height: hh };
  }
  const ck = JSON.stringify(clip) + (k ? `${s.titel}\u0001${s.kuenstler}` : '');
  if (ck !== clipKennung) {
    clipKennung = ck;
    try {
      fenster.setThumbnailClip(clip);
      fenster.setThumbnailToolTip(k && s.titel ? `${s.titel} – ${s.kuenstler}` : '');
    } catch (e) { /* egal */ }
  }
}

ipcMain.on('medien', (e, w) => {
  if (!erlaubt(e.senderFrame?.url || '') || !w || typeof w !== 'object') return;
  const txt = (v, n = 300) => String(v ?? '').replace(/[\t\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, n);
  const zahl = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 1e9) : 0);
  const neu = {
    titel: txt(w.titel), kuenstler: txt(w.kuenstler), album: txt(w.album),
    cover: /^https?:\/\//i.test(String(w.cover || '')) ? String(w.cover).slice(0, 2000) : '',
    zustand: ['spielt', 'pause', 'stopp', 'aus'].includes(w.zustand) ? w.zustand : 'aus',
    pos: zahl(w.pos), dauer: zahl(w.dauer), zurueck: !!w.zurueck, weiter: !!w.weiter,
    rahmen: Array.isArray(w.rahmen) && w.rahmen.length === 4 && w.rahmen.every((x) => typeof x === 'number' && Number.isFinite(x)) ? w.rahmen.map((x) => Math.max(-1e4, Math.min(x, 1e5))) : null,
  };
  if (!neu.titel) neu.zustand = 'aus';
  const alt = medienStand;
  medienStand = neu;
  medienAnMedienfeld(neu, alt);
  vorschauCover();
  vorschauAktualisieren();
});


/* ---------- Start ---------- */
app.on('second-instance', () => {
  if (fenster) { if (fenster.isMinimized()) fenster.restore(); fenster.show(); fenster.focus(); }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  // Die Web-App braucht im Client nur die Zwischenablage (Adressen kopieren) und Vollbild – Kamera, Mikrofon, Standort,
  // Benachrichtigungen usw. bekommt keine Seite, auch nicht die des eigenen Servers
  const RECHTE = new Set(['clipboard-sanitized-write', 'fullscreen']);
  session.defaultSession.setPermissionRequestHandler((wc, recht, antwort, details) => antwort(RECHTE.has(recht) && erlaubt(details?.requestingUrl || wc?.getURL() || '')));
  session.defaultSession.setPermissionCheckHandler((wc, recht, herkunft) => RECHTE.has(recht) && erlaubt(herkunft || wc?.getURL() || ''));
  engineStarten();
  medientasten();
  medienStarten();
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'bilder', 'tray.png')));
    tray.on('click', () => { fensterSicherstellen(); fenster.show(); fenster.focus(); });
    trayAktualisieren();
  } catch (e) { tray = null; }

  setTimeout(aufNeueVersionPruefen, 20000);
  setInterval(aufNeueVersionPruefen, 12 * 3600 * 1000);
  const s = einst.server;
  if (s) {
    const ziel = await erreichbar(s);
    if (ziel) { serverLaden(ziel); return; }
    // anderer Platz im Netz (neue IP)? Derselbe Server wird an seinem Ausweis erkannt (ältere ohne: Name / öffentliche Adresse)
    const funde = await suchen(ports());
    let gleich = null;
    if (s.schluessel) {
      for (const f of funde.filter((x) => x.schluessel === s.schluessel)) if (await ausweisPruefen(f.lan, s.schluessel)) { gleich = f; break; }
    } else gleich = funde.find((f) => (s.url && f.url === s.url) || (f.name && f.name === s.name));
    if (gleich) {
      einst.server = { ...s, lan: gleich.lan, version: gleich.version };
      einstSpeichern();
      serverLaden(gleich.lan);
      return;
    }
    einrichtungZeigen(t('„{name}“ ist gerade nicht erreichbar.', { name: s.name }));
    return;
  }
  einrichtungZeigen();
});

app.on('before-quit', () => { beenden = true; try { vstSlots.alleBeenden(); } catch (e) { /* egal */ } });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  beenden = true;
  globalShortcut.unregisterAll();
  try { medien?.stdin.end(); } catch (e) { /* egal */ }   // das Medienfeld räumt sich beim Ende von stdin selbst ab
  engineSenden({ c: 'beenden' });
  const e = engine;
  // Unter Windows überleben Kindprozesse den Client – endet er vor dem Zeitgeber, liefe die Engine weiter und hielte den
  // Programmordner fest (Update!). Deshalb beim Update sofort, sonst nach 1,5 s.
  if (e) {
    if (updateLaeuft?.stand === 'startet') { try { e.kill(); } catch (x) { /* schon weg */ } }
    else setTimeout(() => { try { e.kill(); } catch (x) { /* schon weg */ } }, 1500);
  }
});
