// Metadaten-Editor (beta.28): eine Seite je Album mit fünf Reitern – Album (gilt für alle Editionen), Edition, Titel,
// Mitwirkende, Dateien (gelten nur für die gewählte Edition) – und eine Seite je Künstler. Jedes Feld zeigt, woher der
// Wert stammt (MusicBrainz, Tags, von Hand) und hat ein Schloss gegen das Überschreiben beim Abgleich. Änderungen sammeln
// sich in einer Leiste unten („3 Änderungen · Was ändert sich? · Verwerfen · Speichern“) und werden erst dann geschrieben;
// wenn gewünscht, gleich auch als Tags in die Dateien.
import { api, versuche } from './api.js';
import { h, icon, toast, bestaetigen, groesse, dauer, datumEingabe, datumZeit } from './ui.js';
import { t, tn, zahl } from './i18n.js';
import { TYP_NAMEN, ZUSATZ_NAMEN, KUENSTLER_TYP, land } from './bausteine.js';

const vw = (name) => (...a) => import('./verwaltung.js').then((m) => m[name](...a));
const coverHochladen = vw('coverHochladen'), editionLoeschen = vw('editionLoeschen'), editionenZusammenlegen = vw('editionenZusammenlegen'), flacUmwandeln = vw('flacUmwandeln');

const VERB = [' & ', ', ', ' feat. ', ' x ', ' vs. ', ' und ', ' with ', ' / '];
const LAENDER = ['XE', 'XW', 'DE', 'AT', 'CH', 'US', 'GB', 'FR', 'IT', 'ES', 'NL', 'BE', 'LU', 'SE', 'NO', 'DK', 'FI', 'IS', 'IE', 'PT', 'PL', 'CZ', 'HU', 'GR', 'RU', 'UA', 'TR', 'JP', 'KR', 'CN', 'TW', 'HK', 'AU', 'NZ', 'CA', 'MX', 'BR', 'AR', 'ZA', 'IN'];
const FORMATE = ['CD', 'Vinyl', '12″ Vinyl', '2×12″ Vinyl', '7″ Vinyl', 'Kassette', 'Digital Media', 'SACD', 'Hybrid SACD', 'Blu-ray', 'DVD', 'DVD-Audio', 'Enhanced CD', 'HDCD', 'MiniDisc'];
const ZUSATZ = ['compilation', 'soundtrack', 'live', 'remix', 'dj-mix', 'mixtape/street', 'demo', 'spokenword', 'interview', 'audiobook', 'audio drama', 'field recording'];
const SPERRBAR = {
  a: ['titel', 'kuenstler', 'typ', 'jahr', 'genres', 'beschreibung'],
  e: ['titel', 'kuenstler', 'datum', 'land', 'kommentar'],
  t: ['titel', 'kuenstler', 'nummer'],
  k: ['name', 'sortname', 'typ', 'unterscheidung', 'land', 'beginn', 'ende', 'bio'],
};
// Tag-Namen lesbar (Reiter „Dateien“)
const TAG_NAMEN = {
  ALBUM: t('Album'), ALBUMARTIST: t('Albumkünstler'), ALBUMARTISTS: t('Albumkünstler (einzeln)'), ALBUMARTISTSORT: t('Albumkünstler (sortiert)'), ARTIST: t('Künstler'), ARTISTS: t('Künstler (einzeln)'),
  ARTISTSORT: t('Künstler (sortiert)'), TITLE: t('Titel'), DATE: t('Datum'), ORIGINALDATE: t('Erstveröffentlichung'), ORIGINALYEAR: t('Erstveröffentlichung'), GENRE: t('Genres'), LABEL: 'Label',
  CATALOGNUMBER: t('Katalognummer'), BARCODE: t('Barcode'), RELEASECOUNTRY: t('Land'), TRACKNUMBER: t('Nummer'), TRACKTOTAL: t('Titelzahl'), DISCNUMBER: 'CD', DISCTOTAL: t('CD-Zahl'),
  RELEASETYPE: t('Art'), RELEASESTATUS: t('Status'), ISRC: 'ISRC', COMPOSER: t('Komposition'), LYRICIST: t('Text'), PRODUCER: t('Produktion'), AMBERWAVE_EDITION: t('Version'), MEDIA: t('Format'),
};
const tagName = (f) => TAG_NAMEN[f] || (f.startsWith('MUSICBRAINZ_') ? t('MusicBrainz-IDs') : f.startsWith('REPLAYGAIN_') ? 'ReplayGain' : f);

const kopie = (o) => JSON.parse(JSON.stringify(o ?? null));
const gleich = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const ini = (n) => String(n || '?').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const kreditText = (l) => (l || []).map((k) => k.name + (k.verbindung || '')).join('');
const featIm = (titel) => /\s*[([]\s*(?:feat\.?|ft\.|featuring)\s+([^)\]]+)[)\]]/i.exec(titel || '');

let S = null; // Zustand des offenen Editors

// ---------- Pfade im Arbeitsstand ----------
const teile = (p) => p.split('.').map((x) => (/^\d+$/.test(x) ? +x : x));
function holen(o, p) { return teile(p).reduce((a, k) => (a == null ? a : a[k]), o); }
function setzen(o, p, v) { const tl = teile(p); let a = o; for (let i = 0; i < tl.length - 1; i++) a = a[tl[i]]; a[tl[tl.length - 1]] = v; }

/** Welches Sperrfeld gehört zu diesem Pfad? → [Pfad der Sperrliste, Feld] oder null */
function sperrVon(p) {
  const m = p.match(/^(e)\.tracks\.(\d+)\.(\w+)$/);
  if (m) { const f = m[3] === 'pos' || m[3] === 'disc' ? 'nummer' : m[3]; return SPERRBAR.t.includes(f) ? [`e.tracks.${m[2]}.gesperrt`, f] : null; }
  const [art, f] = p.split('.');
  const feld = { kommentar: 'kommentar' }[f] || f;
  return SPERRBAR[art]?.includes(feld) && p.split('.').length === 2 ? [`${art}.gesperrt`, feld] : null;
}
const istGesperrt = (p) => { const s = sperrVon(p); return !!s && (holen(S.d, s[0]) || []).includes(s[1]); };

/** Woher stammt der Wert? 'mb' | 'tags' | 'hand' | 'leer' | Quelle als Text */
function herkunft(p) {
  if (S.hand.has(p)) return 'hand';
  const v = holen(S.d, p);
  if (v === '' || (Array.isArray(v) && !v.length)) return 'leer';
  if (S.art === 'kuenstler') {
    const f = p.slice(2);
    const k = S.roh;
    if (k.hand.includes(f) || k.gesperrt.includes(f)) return 'hand';
    if (f === 'bio') return k.bio_quelle === 'manuell' ? 'hand' : k.bio_quelle || (k.mbid ? 'mb' : 'tags');
    return k.mbid || k.quelle === 'musicbrainz' ? 'mb' : k.quelle === 'manuell' ? 'hand' : 'tags';
  }
  const m = p.match(/^e\.tracks\.(\d+)\.(\w+)$/);
  if (m) {
    const tr = S.e.tracks[+m[1]];
    const f = m[2] === 'pos' ? 'nummer' : m[2];
    if (tr.hand.includes(f) || tr.gesperrt.includes(f) || (f === 'explizit' && tr.explizit !== 'auto')) return 'hand';
    return S.e.quelle === 'musicbrainz' ? 'mb' : 'tags';
  }
  const [art, f] = p.split('.');
  if (art === 'a') {
    const a = S.a;
    if (f === 'genres') return a.genres_hand ? 'hand' : (a.quelle === 'musicbrainz' || a.mbid ? 'mb' : 'tags');
    if (f === 'beschreibung') return a.beschreibung_quelle === 'manuell' ? 'hand' : a.beschreibung_quelle || 'mb';
    if (a.hand.includes(f) || a.gesperrt.includes(f)) return 'hand';
    return a.quelle === 'musicbrainz' || a.mbid ? 'mb' : 'tags';
  }
  if (art === 'e') {
    const e = S.e;
    const ff = f === 'kommentar' ? 'kommentar' : f;
    if (e.hand.includes(ff) || e.gesperrt.includes(ff)) return 'hand';
    if (f === 'cover') return e.cover_quelle === 'manuell' ? 'hand' : e.cover_quelle === 'datei' ? 'tags' : 'mb';
    return e.quelle === 'musicbrainz' ? 'mb' : 'tags';
  }
  return 'tags';
}
const HER = { mb: ['mb', 'mbwuerfel', 'MusicBrainz'], tags: ['tags', 'ordner', t('aus Tags')], hand: ['hand', 'stift', t('von Hand')], leer: ['leer', 'warnung', t('fehlt')] };
const LEER_OK = /^(a\.zusatz|e\.kommentar|k\.aliase|k\.ende|k\.unterscheidung|e\.barcode)$/;

function marker(p) {
  const v = holen(S.d, p);
  let her = herkunft(p);
  if (her === 'leer' && LEER_OK.test(p)) her = '';
  const [k, i, tx] = HER[her] || ['tags', 'info', her ? String(her).replace(/^./, (c) => c.toUpperCase()) : ''];
  const geaendert = !gleich(v, holen(S.o, p));
  const sp = sperrVon(p);
  const zu = sp ? istGesperrt(p) : false;
  return `${geaendert ? `<span class="me-geaendert">${t('geändert')}</span>` : ''}${tx ? `<span class="me-her ${k}" title="${h(t('Woher der Wert stammt'))}">${icon(i, 12)} ${h(tx)}</span>` : ''}
    ${sp ? `<button type="button" class="me-lock" data-lock="${p}" aria-pressed="${zu}" title="${h(zu ? t('Geschützt – ein Abgleich mit MusicBrainz oder den Tags überschreibt dieses Feld nicht. Antippen zum Aufheben.') : t('Nicht geschützt – ein Abgleich darf das Feld ändern. Antippen zum Schützen.'))}" aria-label="${h(zu ? t('Schutz aufheben') : t('Schützen'))}">${icon(zu ? 'schloss' : 'schlossAuf', 15)}</button>` : ''}`;
}

function aendern(p, v, her = 'hand') {
  setzen(S.d, p, v);
  if (p.startsWith('tmp.')) return;
  if (her === 'hand') S.hand.add(p); else S.hand.delete(p);
  const sp = sperrVon(p);
  if (sp && her === 'hand' && !S.aufgemacht.has(p) && !gleich(v, holen(S.o, p))) {
    const l = holen(S.d, sp[0]) || [];
    if (!l.includes(sp[1])) setzen(S.d, sp[0], [...l, sp[1]]);
  }
  S.ge.add(p);
}

const lab = (p, text) => { S.lab[p] = text; return ''; };

function fmt(v, p) {
  if (v === null || v === undefined) return p?.endsWith('kuenstler') ? t('wie das Album') : '–';
  if (typeof v === 'boolean') return v ? t('ja') : t('nein');
  if (Array.isArray(v)) {
    if (!v.length) return '–';
    if (typeof v[0] === 'string') return v.join(', ');
    if ('verbindung' in v[0]) return v.some((k) => k.roh) ? t('„{text}“ (nur Text)', { text: kreditText(v) }) : kreditText(v);
    if ('kat' in v[0]) return v.map((l) => [l.name, l.kat].filter(Boolean).join(' ')).join(', ');
    if ('rolle' in v[0]) return tn(v.length, '1 Eintrag', '{n} Einträge');
  }
  if (p?.endsWith('.land')) return v ? land(v) : '–';
  if (p === 'a.typ') return TYP_NAMEN[v] || v;
  if (p?.endsWith('explizit')) return v === 'auto' ? t('automatisch') : v === 1 ? t('ja') : t('nein');
  return String(v) === '' ? '–' : String(v);
}

/** Alle Änderungen gegenüber dem Stand beim Laden: [{p, lab, alt, neu, schutz?}] */
function aenderungen() {
  const liste = [];
  const sperrlisten = new Set();
  for (const p of S.ge) {
    if (p.startsWith('tmp.')) continue;
    if (/gesperrt$/.test(p)) { sperrlisten.add(p); continue; }
    if (!gleich(holen(S.d, p), holen(S.o, p))) liste.push({ p, lab: S.lab[p] || p, alt: fmt(holen(S.o, p), p), neu: fmt(holen(S.d, p), p) });
  }
  // Schutz: nur dort eigens aufführen, wo sich nicht ohnehin der Wert geändert hat
  const geaenderteFelder = new Set(liste.map((x) => { const s = sperrVon(x.p); return s ? s[0] + ':' + s[1] : ''; }));
  for (const sp of new Set([...sperrlisten, ...[...S.ge].map((p) => sperrVon(p)?.[0]).filter(Boolean)])) {
    const neu = holen(S.d, sp) || [], alt = holen(S.o, sp) || [];
    const basis = sp.replace(/\.gesperrt$/, '');
    for (const f of new Set([...neu, ...alt])) {
      if (neu.includes(f) === alt.includes(f) || geaenderteFelder.has(sp + ':' + f)) continue;
      const feldPfad = `${basis}.${f === 'nummer' ? 'pos' : f}`;
      liste.push({ p: sp + ':' + f, lab: S.lab[feldPfad] || f, alt: '', neu: neu.includes(f) ? t('vor Abgleich geschützt') : t('Schutz aufgehoben'), schutz: true });
    }
  }
  return liste;
}
const hatAenderungen = () => S && aenderungen().length > 0;

// ---------- Bausteine ----------
function feld(p, label, art = 'text', o = {}) {
  lab(p, o.lab || label);
  const v = holen(S.d, p) ?? '';
  const id = 'me-' + p.replace(/\W/g, '-');
  const pr = o.pruefen ? o.pruefen(v) : null;
  const falsch = pr && pr !== true;
  let c;
  if (art === 'select') c = `<select id="${id}" data-p="${p}">${o.optionen.map(([w, n]) => `<option value="${h(w)}" ${String(w) === String(v) ? 'selected' : ''}>${h(n)}</option>`).join('')}</select>`;
  else if (art === 'textarea') c = `<textarea id="${id}" data-p="${p}" rows="${o.zeilen || 4}">${h(v)}</textarea>`;
  else c = `<input id="${id}" type="text" data-p="${p}" value="${h(v)}" ${o.liste ? `list="${o.liste}"` : ''} ${o.platz ? `placeholder="${h(o.platz)}"` : ''} ${o.attr || ''} ${falsch ? 'class="falsch"' : ''} autocomplete="off">`;
  const hilfe = falsch ? `<small class="me-hilfe me-f" data-hilfe="${p}">${h(pr)}</small>` : pr === true && o.gut ? `<small class="me-hilfe me-ok" data-hilfe="${p}">${h(o.gut)}</small>`
    : `<small class="me-hilfe" data-hilfe="${p}" ${o.hilfe ? '' : 'hidden'}>${o.hilfe ? h(o.hilfe) : ''}</small>`;
  return `<div class="me-feld ${o.breit ? 'breit' : ''}" data-feld="${p}"><div class="me-lab"><label for="${id}">${h(label)}</label><span class="me-mk">${marker(p)}</span></div>${c}${hilfe}</div>`;
}
const feldKopf = (p, label) => `<div class="me-lab"><label>${h(label)}</label><span class="me-mk">${marker(p)}</span></div>`;

function chip(k, i, p) {
  if (k.roh) return `<span class="me-chip roh" title="${h(t('Ein Text aus den Tags – noch nicht in einzelne Künstler aufgeteilt'))}">${icon('warnung', 14)} <span class="nm-roh">${h(k.name)}</span> <button type="button" class="auf" data-aufteilen="${p}|${i}">${t('aufteilen')}</button><button type="button" class="x" data-cred-weg="${p}|${i}" aria-label="${h(t('Entfernen'))}">${icon('zu', 13)}</button></span>`;
  return `<span class="me-chip ${k.id ? '' : 'neu'}"><span class="av">${h(ini(k.name))}</span>${k.id ? `<a class="nm" href="/verwaltung/kuenstler/${k.id}" data-link title="${h(t('Künstler bearbeiten'))}">${h(k.name)}</a>` : `<span class="nm">${h(k.name)}</span><em>${t('neu')}</em>`}<button type="button" class="x" data-cred-weg="${p}|${i}" aria-label="${h(t('{name} entfernen', { name: k.name }))}">${icon('zu', 13)}</button></span>`;
}
function credEditor(p, platz = t('Künstler hinzufügen …')) {
  const l = holen(S.d, p) || [];
  return `<div class="me-cred" data-cred="${p}">${l.map((k, i) => chip(k, i, p) + (i < l.length - 1 ? `<select class="me-verb" data-verb="${p}|${i}" aria-label="${h(t('Verbindung'))}">${[...new Set([...VERB, k.verbindung || ' & '])].map((v) => `<option value="${h(v)}" ${v === k.verbindung ? 'selected' : ''}>${h(v.trim())}</option>`).join('')}</select>` : '')).join('')}
    <span class="me-cred-ein"><input type="text" data-cred-in="${p}" placeholder="${h(l.length ? t('+ weiterer Künstler') : platz)}" autocomplete="off" aria-label="${h(t('Künstler hinzufügen'))}"><div class="me-vorschl" hidden></div></span></div>`;
}
const credKurz = (l) => h(kreditText(l));
const sc = (art) => art === 'alle' ? `<span class="me-sc alle">${icon('alben', 13)} ${t('alle Editionen')}</span>` : `<span class="me-sc ed">${icon('editionen', 13)} ${t('nur diese Edition')}</span>`;

function datumPruefen(s) {
  if (!s) return null;
  return /^(\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}\.\d{4}|\d{4}|\d{4}-\d{2}(-\d{2})?)$/.test(String(s).trim()) ? true : t('Bitte TT.MM.JJJJ, MM.JJJJ oder JJJJ.');
}
function eanPruefen(s) {
  if (!s) return null;
  if (!/^\d{8}$|^\d{12,14}$/.test(s)) return t('Ein Barcode hat 8, 12 oder 13 Ziffern.');
  const z = s.split('').map(Number); const pruef = z.pop();
  const summe = z.reverse().reduce((a, d, i) => a + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (summe % 10)) % 10 === pruef ? true : t('Die Prüfziffer stimmt nicht – vermutlich ein Tippfehler.');
}

// ---------- Laden ----------
function albumDaten(a) {
  return {
    titel: a.titel, kuenstler: a.kuenstler.map((k) => ({ id: k.id, name: k.name, verbindung: k.verbindung || '' })), typ: a.typ, jahr: a.jahr ? String(a.jahr) : '',
    zusatz: [...a.zusatz], genres: [...a.genres], beschreibung: a.beschreibung || '', gesperrt: [...a.gesperrt], anzeige: a.edition_wahl_id || 0, einzeln: !!a.einzeln,
  };
}
function mitwGruppen(m) {
  const auf = new Map(m.tracks.filter((x) => x.aufnahme_id).map((x) => [x.aufnahme_id, x]));
  const gr = new Map();
  for (const x of m.eintraege) {
    const key = `${x.kuenstler.id}|${x.schluessel}|${x.instrumente || ''}`;
    if (!gr.has(key)) gr.set(key, { key, kid: x.kuenstler.id, name: x.kuenstler.name, schluessel: x.schluessel, rolle: x.rolle, instr: x.instrumente || '', ganz: false, auf: [], bez: [], quelle: x.quelle });
    const g = gr.get(key);
    g.bez.push(x.id);
    if (x.zu_art === 'edition') g.ganz = true; else if (auf.has(x.zu_id)) g.auf.push(x.zu_id);
  }
  for (const g of gr.values()) g.auf.sort((a, b) => (auf.get(a)?.id || 0) - (auf.get(b)?.id || 0));
  return [...gr.values()];
}
function editionDaten(e) {
  return {
    titel: e.titel, kommentar: e.kommentar || '', datum: datumEingabe(e.datum || ''), land: e.land || '', format: e.format || '', barcode: e.barcode || '',
    labels: (e.labels || []).map((l) => ({ name: l.name || '', kat: l.katalognummer || '' })), gesperrt: [...e.gesperrt],
    tracks: e.tracks.map((x) => ({ id: x.id, disc: x.disc, pos: x.pos, titel: x.titel, kuenstler: x.kuenstler ? x.kuenstler.map((k) => ({ id: k.id, name: k.name, verbindung: k.verbindung || '', roh: !!k.roh })) : null, explizit: x.explizit, gesperrt: [...x.gesperrt] })),
    mitw: mitwGruppen(e.mitwirkende),
  };
}

async function editionLaden(id, signal) {
  const e = await api.get(`/admin/editionen/${id}/editor`, { signal });
  S.e = e;
  S.edId = id;
  S.d.e = editionDaten(e);
  S.o.e = kopie(S.d.e);
  for (const p of [...S.ge]) if (p.startsWith('e.')) S.ge.delete(p);
  for (const p of [...S.hand]) if (p.startsWith('e.')) S.hand.delete(p);
  S.sel.clear(); S.bulk = false; S.auf = null; S.mwOffen = null; S.dat = null;
}

export async function albumEditorAnsicht({ app, ziel, param, query, signal }) {
  const id = Number(param[0]);
  const a = await api.get(`/admin/alben/${id}`, { signal });
  let wunsch = Number(query?.get('edition')) || 0;
  if (!wunsch && Number(query?.get('titel'))) { try { wunsch = (await api.get(`/admin/tracks/${Number(query.get('titel'))}`, { signal })).edition_id; } catch { /* dann die angezeigte Edition */ } }
  const ed = a.editionen.find((x) => x.id === wunsch) || a.editionen.find((x) => x.angezeigt) || a.editionen[0];
  if (!ed) throw new Error(t('Dieses Album hat keine Edition.'));
  S = { art: 'album', app, ziel, id, a, tab: ['album', 'edition', 'titel', 'mitw', 'dateien'].includes(param[1]) ? param[1] : 'album', d: { a: albumDaten(a) }, o: {}, ge: new Set(), hand: new Set(), aufgemacht: new Set(), lab: {}, sel: new Set(), tmp: {} };
  S.o.a = kopie(S.d.a);
  await editionLaden(ed.id, signal);
  const titel = Number(query?.get('titel')) || 0;
  if (titel) { const i = S.d.e.tracks.findIndex((x) => x.id === titel); if (i >= 0) { S.auf = i; S.tab = 'titel'; } }
  verlassenSichern(app);
  zeichnen();
  if (S.tab === 'dateien') dateienLaden();
  if (S.auf !== null) setTimeout(() => ziel.querySelector(`[data-zeile="${S.auf}"]`)?.scrollIntoView({ block: 'center' }), 50);
}

function verlassenSichern(app) {
  const mein = S;
  app.wegPruefen = async () => {
    if (S !== mein || !hatAenderungen()) { if (S === mein) S = null; return true; }
    const n = aenderungen().length;
    const ok = await bestaetigen(t('Änderungen verwerfen?'), tn(n, '1 Änderung ist noch nicht gespeichert.', '{n} Änderungen sind noch nicht gespeichert.'), t('Verwerfen'), true);
    if (ok) { S = null; document.querySelector('[data-me-leiste]')?.remove(); document.body.classList.remove('me-ungespeichert'); }
    return ok;
  };
}
window.addEventListener('beforeunload', (e) => { if (hatAenderungen()) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Album-Seite ----------
const TABS = () => [['album', t('Album'), 'alben'], ['edition', t('Edition'), 'editionen'], ['titel', t('Titel'), 'warteschlange'], ['mitw', t('Mitwirkende'), 'kuenstler'], ['dateien', t('Dateien'), 'ordner']];
function albumSeite() {
  const a = S.d.a, e = S.e;
  const edScope = S.tab !== 'album';
  const cover = e.cover || S.a.editionen.find((x) => x.angezeigt)?.cover;
  return `<div class="me-seite">
    <a class="me-zurueck" href="/alben/${S.id}" data-link>${icon('zurueckPfeil', 16)} ${t('Zur Album-Seite')}</a>
    <div class="me-kopf"><div class="me-cover">${cover ? `<img src="${h(cover)}" alt="">` : h(ini(a.titel))}</div><div class="me-kopf-tx"><small>${t('Album bearbeiten')}</small><h1 data-live="a.titel">${h(a.titel)}</h1>
      <div class="k">${credKurz(a.kuenstler)}${a.jahr ? ' · ' + h(a.jahr) : ''}</div>
      <div class="meta"><span class="marke">${tn(S.a.editionen.length, '1 Edition', '{n} Editionen')}</span>${S.a.mbid ? '<span class="marke marke-akzent">MusicBrainz</span>' : `<span class="marke">${t('aus Tags')}</span>`}</div></div></div>
    <div class="me-tabs" role="tablist">${TABS().map(([k, n, i]) => `<button class="me-tab" role="tab" data-tab="${k}" aria-selected="${S.tab === k}">${icon(i, 16)} ${n}${k === 'titel' ? ` <span class="zahl">${S.d.e.tracks.length}</span>` : ''}${k === 'dateien' && S.dat?.tags ? ` <span class="warnpunkt" title="${h(t('Tags in Dateien nicht aktuell'))}"></span>` : ''}${tabGeaendert(k) ? ' <span class="geaendert-punkt"></span>' : ''}</button>`).join('')}</div>
    ${edScope ? edWahl() : ''}
    <div class="me-gilt">${edScope ? `${sc('ed')} ${t('Änderungen hier gelten nur für <b>{ed}</b>.', { ed: h(edKurz(S.a.editionen.find((x) => x.id === S.edId))) })}` : `${sc('alle')} ${t('Gilt für das Album als Ganzes – für alle Editionen.')}`}</div>
    <div data-tab-inhalt>${({ album: tabAlbum, edition: tabEdition, titel: tabTitel, mitw: tabMitw, dateien: tabDateien })[S.tab]()}</div>
  </div>`;
}
function tabGeaendert(k) {
  const pre = { album: /^a\./, edition: /^e\.(?!tracks|mitw)/, titel: /^e\.tracks/, mitw: /^e\.mitw/ }[k];
  return pre ? aenderungen().some((x) => pre.test(x.p)) : false;
}
function edKurz(x) {
  if (!x) return '';
  return [x.kommentar, x.format, x.datum ? String(x.datum).slice(0, 4) : '', x.land ? land(x.land) : ''].filter(Boolean).join(' · ') || x.titel;
}
function edWahl() {
  if (S.a.editionen.length < 2) return '';
  return `<div class="me-edwahl" role="group" aria-label="${h(t('Edition wählen'))}">${S.a.editionen.map((x) => `<button class="me-ed" data-ed="${x.id}" aria-pressed="${S.edId === x.id}">
    <b>${h(edKurz(x))}</b><small>${x.dateien ? t('{a}/{b} Dateien · {q}', { a: x.dateien, b: x.tracks, q: (x.qualitaet || '').split(' ')[0] }) : t('keine Dateien')}${x.quelle === 'musicbrainz' ? '' : ' · ' + t('nicht abgeglichen')}</small>${x.angezeigt ? `<span class="stern">★ ${t('wird angezeigt')}</span>` : ''}</button>`).join('')}</div>`;
}

function tabAlbum() {
  const a = S.d.a;
  const ed = S.a.editionen;
  return `<div class="me-karten">
  <section class="me-karte"><div class="me-raster">
    ${feld('a.titel', t('Titel'), 'text', { breit: true, attr: 'maxlength="500"' })}
    <div class="me-feld breit" data-feld="a.kuenstler">${lab('a.kuenstler', t('Albumkünstler'))}${feldKopf('a.kuenstler', t('Albumkünstler'))}${credEditor('a.kuenstler')}
      <small class="me-hilfe">${t('Jeder Künstler einzeln – so steht das Album bei allen auf der Künstlerseite.')}</small></div>
    ${feld('a.typ', t('Art'), 'select', { optionen: Object.entries(TYP_NAMEN) })}
    ${feld('a.jahr', t('Erstveröffentlichung'), 'text', { platz: t('JJJJ'), attr: 'inputmode="numeric" maxlength="4"', hilfe: t('Jahr der ersten Edition. Das genaue Datum steht bei der Edition.') })}
    <div class="me-feld breit" data-feld="a.zusatz">${lab('a.zusatz', t('Zusätzlich'))}${feldKopf('a.zusatz', t('Zusätzlich'))}<div class="me-pillen">${ZUSATZ.map((w) => `<button type="button" class="me-pille" data-zusatz="${w}" aria-pressed="${a.zusatz.includes(w)}">${h(ZUSATZ_NAMEN[w] || w)}</button>`).join('')}</div></div>
    <div class="me-feld breit" data-feld="a.genres">${lab('a.genres', t('Genres'))}${feldKopf('a.genres', t('Genres'))}
      <div class="me-cred">${a.genres.map((g, i) => `<span class="me-chip me-genre">${h(g)}<button type="button" class="x" data-genre-weg="${i}" aria-label="${h(t('{name} entfernen', { name: g }))}">${icon('zu', 13)}</button></span>`).join('')}
      <span class="me-cred-ein"><input type="text" data-genre-in placeholder="${h(t('+ Genre (Enter)'))}" autocomplete="off" aria-label="${h(t('Genre hinzufügen'))}"></span></div></div>
    ${feld('a.beschreibung', t('Beschreibung'), 'textarea', { breit: true, zeilen: 5 })}
  </div></section>
  ${ed.length > 1 ? `<section class="me-karte"><h2>${t('Anzeige in der Familie')} <span class="rechts">${sc('alle')}</span></h2>${lab('a.anzeige', t('Angezeigte Edition'))}${lab('a.einzeln', t('Jede Edition als eigenes Album'))}
    <p class="hinweis">${t('Welche Edition die anderen sehen, wenn sie das Album öffnen.')}</p>
    <div class="me-pillen" style="margin:8px 0 14px">${[[0, t('Automatisch (meiste Titel)')], ...ed.map((x) => [x.id, edKurz(x)])].map(([w, n]) => `<button type="button" class="me-pille" data-anzeige="${w}" aria-pressed="${a.anzeige === w}">${h(n)}</button>`).join('')}</div>
    <label class="me-schalter"><input type="checkbox" data-einzeln ${a.einzeln ? 'checked' : ''} ${ed.filter((x) => x.dateien).length < 2 ? 'disabled' : ''}><span class="tx">${t('Jede Edition als eigenes Album zeigen')}<small>${t('z. B. Original und Remaster nebeneinander, ohne Umschalten. Braucht mindestens zwei Editionen mit Dateien.')}</small></span></label>
  </section>` : ''}
  <section class="me-karte"><h2>${t('Künstler dieses Albums')}</h2><p class="hinweis">${t('Alle, die auf dem Album vorkommen – zum Bearbeiten antippen.')}</p><div data-alle-kuenstler>${alleKuenstler()}</div></section></div>`;
}
function alleKuenstler() {
  const m = new Map();
  for (const k of S.d.a.kuenstler) if (k.id) m.set(k.id, [k.name, t('Albumkünstler')]);
  for (const tr of S.d.e.tracks) for (const k of tr.kuenstler || []) if (k.id && !m.has(k.id)) m.set(k.id, [k.name, t('auf einzelnen Titeln')]);
  for (const g of S.d.e.mitw) if (g.kid && !m.has(g.kid)) m.set(g.kid, [g.name, g.rolle]);
  return [...m].map(([id, [n, rolle]]) => `<div class="me-person"><span class="av">${h(ini(n))}</span><span class="tx"><b>${h(n)}</b><small>${h(rolle)}</small></span><a class="btn btn-zweit btn-klein" href="/verwaltung/kuenstler/${id}" data-link>${icon('bearbeiten', 14)} ${t('Bearbeiten')}</a></div>`).join('');
}

function tabEdition() {
  const e = S.e, p = 'e';
  const mb = e.quelle === 'musicbrainz';
  return `<div class="me-karten">
  <section class="me-karte"><h2>MusicBrainz</h2><div class="me-mbstatus">
    <span class="ic ${mb ? '' : 'aus'}">${icon('mbwuerfel', 22)}</span>
    <span class="tx">${mb ? `<b>${t('Verknüpft mit einem MusicBrainz-Release')}</b><small>${e.abgleich_am ? t('Zuletzt abgeglichen {zeit}', { zeit: datumZeit(e.abgleich_am) }) + ' · ' : ''}${t('geschützte Felder bleiben beim Abgleich unberührt')}</small>` : `<b>${t('Noch nicht mit MusicBrainz verknüpft')}</b><small>${t('Die Werte stammen aus den Tags der Dateien. Ein Abgleich füllt Lücken und verknüpft die Künstler.')}</small>`}</span>
    <a class="btn ${mb ? 'btn-zweit' : ''}" href="/verwaltung/abgleich/${S.edId}" data-link data-abgleich>${icon('suche', 16)} ${mb ? t('Erneut abgleichen') : t('Mit MusicBrainz abgleichen')}</a></div></section>
  <section class="me-karte"><h2>${t('Veröffentlichung')}</h2><div class="me-raster">
    ${feld(p + '.titel', t('Titel dieser Edition'), 'text', { breit: true, hilfe: t('Meist wie das Album. Nur ändern, wenn die Edition anders heißt.') })}
    ${feld(p + '.kommentar', t('Name der Version'), 'text', { platz: t('z. B. Remaster, Deluxe Edition'), hilfe: t('Erscheint hinter dem Albumtitel, auch in den Dateien. Leer = keine besondere Version.'), breit: true, attr: 'maxlength="255"' })}
    ${feld(p + '.datum', t('Datum'), 'text', { platz: t('TT.MM.JJJJ'), pruefen: datumPruefen, hilfe: t('TT.MM.JJJJ, MM.JJJJ oder nur JJJJ') })}
    ${feld(p + '.land', t('Land'), 'select', { optionen: [['', t('– unbekannt –')], ...[...new Set([...LAENDER, S.d.e.land].filter(Boolean))].map((c) => [c, land(c)]).sort((x, y) => (['XE', 'XW'].includes(x[0]) ? -1 : 0) - (['XE', 'XW'].includes(y[0]) ? -1 : 0) || x[1].localeCompare(y[1]))] })}
    ${feld(p + '.format', t('Format'), 'text', { liste: 'me-formate', platz: t('auswählen oder eintippen'), hilfe: t('Vorschläge oder eigener Text') })}
    ${feld(p + '.barcode', t('Barcode'), 'text', { attr: 'inputmode="numeric" maxlength="14"', pruefen: eanPruefen, gut: t('Prüfziffer stimmt.') })}
    <div class="me-feld breit" data-feld="${p}.labels">${lab(p + '.labels', t('Label und Katalognummer'))}${feldKopf(p + '.labels', t('Label und Katalognummer'))}
      ${S.d.e.labels.map((l, i) => `<div class="me-labelzeile"><input type="text" data-label="${i}|name" value="${h(l.name)}" placeholder="${h(t('Label'))}" aria-label="${h(t('Label'))}"><input type="text" data-label="${i}|kat" value="${h(l.kat)}" placeholder="${h(l.kat ? '' : t('Katalognummer – fehlt'))}" aria-label="${h(t('Katalognummer'))}"><button type="button" class="btn-ico" data-label-weg="${i}" aria-label="${h(t('Entfernen'))}">${icon('zu', 16)}</button></div>`).join('')}
      <button type="button" class="pille" data-label-neu>${icon('plus', 14)} ${t('Label')}</button></div>
  </div><datalist id="me-formate">${FORMATE.map((f) => `<option value="${h(f)}">`).join('')}</datalist></section>
  <section class="me-karte"><h2>${t('Cover')}</h2><div class="me-cover-zeile"><div class="me-cover">${e.cover ? `<img src="${h(e.cover)}" alt="">` : h(ini(S.d.a.titel))}</div>
    <div class="me-cover-knoepfe">${e.cover ? `<span class="me-her ${herkunft('e.cover') === 'hand' ? 'hand' : herkunft('e.cover') === 'tags' ? 'tags' : 'mb'}">${h({ manuell: t('hochgeladen'), datei: t('aus den Dateien'), musicbrainz: 'Cover Art Archive' }[e.cover_quelle] || e.cover_quelle || '')}</span>` : `<span class="me-her leer">${icon('warnung', 12)} ${t('kein Cover')}</span>`}
      <div class="me-knopfreihe"><button class="btn btn-zweit btn-klein" data-cover="hoch">${icon('hoch', 14)} ${t('Bild hochladen')}</button>${e.mbid ? `<button class="btn btn-zweit btn-klein" data-cover="musicbrainz">${icon('mbwuerfel', 14)} ${t('Von MusicBrainz')}</button>` : ''}${e.dateien ? `<button class="btn btn-zweit btn-klein" data-cover="datei">${icon('ordner', 14)} ${t('Aus den Dateien')}</button>` : ''}</div>
      <small class="me-hilfe">${t('Wird sofort übernommen.')}</small></div></div></section>
  <details class="me-erw"><summary>${icon('editionen', 18)} ${t('Edition verwalten')} <small>${t('Erweitert')}</small></summary>
    ${S.a.editionen.length > 1 && !S.a.editionen.find((x) => x.id === S.edId)?.angezeigt ? `<div class="me-erw-zeile"><span class="tx"><b>${t('Diese Edition in der Familie anzeigen')}</b><small>${t('Statt der bisher angezeigten.')}</small></span><button class="btn btn-zweit btn-klein" data-ed-zeigen>${t('Anzeigen')}</button></div>` : ''}
    <div class="me-erw-zeile"><span class="tx"><b>${t('Mit anderer Edition zusammenlegen')}</b><small>${t('Wenn zwei Einträge in Wahrheit dieselbe Veröffentlichung sind.')}</small></span><button class="btn btn-zweit btn-klein" data-ed-zusammen>${t('Zusammenlegen …')}</button></div>
    ${mb ? `<div class="me-erw-zeile"><span class="tx"><b>${t('Verknüpfung mit MusicBrainz lösen')}</b><small>${t('Die Edition wird beim nächsten Einlesen wieder aus den Tags aufgebaut.')}</small></span><button class="btn btn-zweit btn-klein" data-ed-loesen>${t('Lösen …')}</button></div>` : ''}
    <div class="me-erw-zeile"><span class="tx"><b>${t('Edition löschen')}</b><small>${e.dateien ? tn(e.dateien, 'Die Datei kommt in den Papierkorb.', 'Die {n} Dateien kommen in den Papierkorb.') : t('Nur der Eintrag – es gibt keine Dateien.')}</small></span><button class="btn btn-zweit btn-klein btn-rot-text" data-ed-loeschen>${icon('muell', 14)} ${t('Löschen …')}</button></div>
  </details></div>`;
}

function tabTitel() {
  const tr = S.d.e.tracks;
  const featN = tr.filter((x) => featIm(x.titel)).length;
  const rohN = tr.filter((x) => (x.kuenstler || []).some((k) => k.roh)).length;
  const discs = [...new Set(tr.map((x) => x.disc))].sort((a, b) => a - b);
  const vinyl = /vinyl|12″|7″/i.test(S.d.e.format);
  let z = '';
  discs.forEach((d) => {
    if (discs.length > 1) z += `<div class="me-tz disc">${vinyl ? t('Platte {n}', { n: d }) : t('CD {n}', { n: d })}</div>`;
    tr.forEach((x, i) => { if (x.disc === d) z += titelZeile(x, i); });
  });
  const alle = tr.length && S.sel.size === tr.length;
  if (!S.sel.size) S.sammelDa = false;
  return `${S.sel.size ? sammelLeiste() : ''}
  <div class="me-tabwerk">
    ${featN ? `<button class="me-warn" data-feat-alle>${icon('warnung', 13)} ${tn(featN, '1 × „feat.“ im Titel – herauslösen', '{n} × „feat.“ im Titel – herauslösen')}</button>` : ''}
    ${rohN ? `<button class="me-warn" data-roh-alle>${icon('warnung', 13)} ${tn(rohN, '1 × Künstler als Text – aufteilen', '{n} × Künstler als Text – aufteilen')}</button>` : ''}
    <span class="rechts"><button class="btn btn-zweit btn-klein" data-durchzaehlen>${t('Nummern neu zählen')}</button></span>
  </div>
  <div class="me-tabelle" role="table">
    <div class="me-tz kopf" role="row"><input type="checkbox" data-sel-alle ${alle ? 'checked' : ''} aria-label="${h(t('Alle auswählen'))}"><span>${t('Nr.')}</span><span>${t('Titel')}</span><span>${t('Künstler')}</span><span class="r">${t('Dauer')}</span><span></span><span></span></div>
    ${z}
  </div>
  <p class="hinweis me-legende">${t('Titel direkt in der Zeile ändern. Mehrere Zeilen anhaken, um sie gemeinsam zu ändern. Pfeil rechts: Künstler, Explizit, ISRC, Datei.')} <span class="hp mb"></span> MusicBrainz · <span class="hp tags"></span> ${t('aus Tags')} · <span class="hp hand"></span> ${t('von Hand')}</p>`;
}
function titelZeile(x, i) {
  const pp = `e.tracks.${i}`;
  lab(pp + '.titel', t('Titel {n} · Titel', { n: x.pos })); lab(pp + '.kuenstler', t('Titel {n} · Künstler', { n: x.pos })); lab(pp + '.pos', t('Titel {n} · Nummer', { n: x.pos })); lab(pp + '.explizit', t('Titel {n} · Explizit', { n: x.pos }));
  const ft = featIm(x.titel);
  const roh = (x.kuenstler || []).some((k) => k.roh);
  const geaendert = ['titel', 'kuenstler', 'pos', 'disc', 'explizit', 'gesperrt'].some((f) => !gleich(holen(S.d, `${pp}.${f}`), holen(S.o, `${pp}.${f}`)));
  const her = ['titel', 'kuenstler'].map((f) => herkunft(`${pp}.${f}`));
  const hp = her.includes('hand') ? 'hand' : her.includes('tags') ? 'tags' : 'mb';
  const offen = S.auf === i;
  const orig = S.e.tracks[i];
  const kz = !x.kuenstler ? `<button class="kz wie" data-tr-auf="${i}"><span>${t('wie das Album')}</span></button>`
    : `<button class="kz ${roh ? 'roh' : ''}" data-tr-auf="${i}">${roh ? icon('warnung', 13) : ''}<span>${credKurz(x.kuenstler)}</span></button>`;
  return `<div class="me-tz ${S.sel.has(i) ? 'sel' : ''} ${offen ? 'offen' : ''} ${geaendert ? 'geaendert' : ''}" data-zeile="${i}" role="row">
    <input type="checkbox" data-tr-sel="${i}" ${S.sel.has(i) ? 'checked' : ''} aria-label="${h(t('Titel {n} auswählen', { n: x.pos }))}">
    <span class="nr"><input type="number" class="me-zelle me-nr" data-p="${pp}.pos" value="${x.pos}" min="1" max="999" aria-label="${h(t('Nummer'))}"></span>
    <div class="me-titel-zelle"><input type="text" class="me-zelle" data-p="${pp}.titel" value="${h(x.titel)}" aria-label="${h(t('Titel {n}', { n: x.pos }))}">${ft ? `<button class="me-warn" data-feat="${i}">${icon('warnung', 12)} ${t('„feat. {name}“ in den Künstler verschieben', { name: h(ft[1]) })}</button>` : ''}</div>
    <div class="kzz">${kz}</div>
    <span class="dauer">${orig?.laenge_ms ? dauer(orig.laenge_ms) : ''}${x.explizit === 1 || (x.explizit === 'auto' && orig?.explizit_wert === 1) ? '<span class="e-badge">E</span>' : ''}</span>
    <span class="hp ${hp}" title="${h(HER[hp][2])}"></span>
    <button class="auf" data-tr-auf="${i}" aria-label="${h(t('Details'))}" aria-expanded="${offen}">${icon('runter', 18)}</button>
  </div>${offen ? titelDetail(x, i, pp, orig) : ''}`;
}
function titelDetail(x, i, pp, orig) {
  const albumK = kreditText(S.d.a.kuenstler);
  const auf = S.e.mitwirkende.tracks.find((y) => y.id === x.id)?.aufnahme_id;
  const mitw = S.d.e.mitw.filter((g) => !g.ganz && auf && g.auf.includes(auf)).map((g) => `${g.name} (${g.instr || g.rolle})`);
  const lt = orig?.liedtext;
  return `<div class="me-detail${S.aufNeu === i ? ' neu' : ''}" data-detail="${i}">
    <div class="me-feld" data-feld="${pp}.kuenstler">${feldKopf(pp + '.kuenstler', t('Künstler dieses Titels'))}
      <label class="me-check"><input type="checkbox" data-wie="${i}" ${x.kuenstler ? '' : 'checked'}> ${t('Wie das Album ({name})', { name: h(albumK || '–') })}</label>
      ${x.kuenstler ? credEditor(pp + '.kuenstler') : ''}</div>
    <div>
      <div class="me-feld" data-feld="${pp}.explizit">${feldKopf(pp + '.explizit', t('Explizit'))}<select data-p="${pp}.explizit" data-zahl>${[['auto', t('Automatisch (Tags/Deezer)')], [1, t('Ja')], [0, t('Nein')], [2, t('Entschärfte Fassung')]].map(([w, n]) => `<option value="${w}" ${String(x.explizit) === String(w) ? 'selected' : ''}>${h(n)}</option>`).join('')}</select></div>
      <dl class="me-info"><dt>ISRC</dt><dd>${h(orig?.isrc || '–')}</dd>
      <dt>${t('Liedtext')}</dt><dd>${lt === 'sync' ? t('synchron') : lt === 'text' ? t('ohne Zeiten') : lt === 'aus' ? t('abgeschaltet') : t('keiner')}${orig?.liedtext_quelle ? ' · ' + h(orig.liedtext_quelle) : ''}</dd>
      <dt>${t('Datei')}</dt><dd>${orig?.pfad ? h(orig.pfad.split('/').pop()) : t('– (keine Datei)')}</dd>
      <dt>${t('Mitwirkende')}</dt><dd>${mitw.length ? h(mitw.join(', ')) : t('nur die der ganzen Edition')} · <button class="me-link" data-tab="mitw">${t('ändern')}</button></dd></dl>
    </div></div>`;
}
function sammelLeiste() {
  const n = S.sel.size;
  const neu = !S.sammelDa; S.sammelDa = true;
  return `<div class="me-sammel${neu ? ' neu' : ''}"><b>${tn(n, '1 Titel ausgewählt', '{n} Titel ausgewählt')}</b>
    <button class="btn btn-klein" data-bulk="kuenstler">${icon('kuenstler', 14)} ${t('Künstler setzen …')}</button>
    <button class="btn btn-zweit btn-klein" data-bulk="wie">${t('Wie das Album')}</button>
    <button class="btn btn-zweit btn-klein" data-bulk="ex-1">${t('Explizit: ja')}</button>
    <button class="btn btn-zweit btn-klein" data-bulk="ex-auto">${t('Explizit: automatisch')}</button>
    <button class="btn-ico" data-bulk="leeren" aria-label="${h(t('Auswahl aufheben'))}" style="margin-left:auto">${icon('zu', 18)}</button>
    ${S.bulk ? `<div class="me-sammel-panel"><small>${tn(n, 'Diese Künstler bekommt der Titel:', 'Diese Künstler bekommen alle {n} Titel:')}</small>${credEditor('tmp.bulk')}
      <div class="me-knopfreihe"><button class="btn btn-klein" data-bulk="anwenden">${tn(n, 'Für 1 Titel übernehmen', 'Für {n} Titel übernehmen')}</button><button class="btn btn-zweit btn-klein" data-bulk="zu">${t('Abbrechen')}</button></div></div>` : ''}
  </div>`;
}

function tabMitw() {
  const m = S.d.e.mitw, p = 'e.mitw';
  lab(p, t('Mitwirkende'));
  const tr = S.e.mitwirkende.tracks.filter((x) => x.aufnahme_id);
  const posVon = new Map(tr.map((x) => [x.aufnahme_id, x.label.replace(/^1-/, '')]));
  const rollen = [...new Set(m.map((g) => g.rolle))];
  return `<section class="me-karte"><h2>${t('Mitwirkende')} <span class="rechts" data-feld="${p}"><span class="me-mk">${marker(p)}</span></span></h2>
    <p class="hinweis">${m.length ? t('Nach Rolle sortiert. „Gilt für“ antippen, um einzelne Titel zu wählen.') : t('Für diese Edition sind noch keine Mitwirkenden eingetragen.')}</p>
    ${!m.length && S.a.editionen.length > 1 ? `<div class="me-knopfreihe" style="margin:10px 0"><button class="btn btn-zweit btn-klein" data-mw-kopie>${icon('tauschen', 15)} ${t('Von einer anderen Edition übernehmen …')}</button></div>` : ''}
    ${rollen.map((r) => `<div class="me-rolle"><h3>${h(r)}</h3>${m.map((g, i) => g.rolle !== r ? '' : `<div class="me-person"><span class="av">${h(ini(g.name))}</span>
      <span class="tx"><b>${h(g.name)}</b>${g.instr ? `<small>${h(g.instr)}</small>` : ''}</span>
      <button class="gilt" data-mw-titel="${i}" aria-expanded="${S.mwOffen === i}">${g.ganz || !g.auf.length ? t('Ganze Edition') : t('Titel {liste}', { liste: g.auf.map((a) => posVon.get(a) || '?').sort((x, y) => parseInt(x, 10) - parseInt(y, 10)).join(', ') })} ${icon('runter', 12)}</button>
      <button class="btn-ico" data-mw-weg="${i}" aria-label="${h(t('Entfernen'))}">${icon('zu', 16)}</button></div>
      ${S.mwOffen === i ? `<div class="me-trwahl"><button data-mw-tr="${i}|alle" aria-pressed="${g.ganz || !g.auf.length}">${t('Alle')}</button>${tr.map((x) => `<button data-mw-tr="${i}|${x.aufnahme_id}" aria-pressed="${!g.ganz && g.auf.includes(x.aufnahme_id)}" title="${h(x.titel)}">${h(x.label.replace(/^1-/, ''))}</button>`).join('')}</div>` : ''}`).join('')}</div>`).join('')}
    <div class="me-neu-zeile"><div><label for="me-mw-name">${t('Name')}</label><input id="me-mw-name" type="text" data-mw-name list="me-mw-liste" placeholder="${h(t('Person suchen …'))}" autocomplete="off"></div>
      <div><label for="me-mw-rolle">${t('Rolle')}</label><select id="me-mw-rolle" data-mw-rolle>${S.e.mitwirkende.typen.map((x) => `<option value="${h(x.schluessel)}">${h(x.name)}</option>`).join('')}</select></div>
      <div><label for="me-mw-instr">${t('Instrument')} <small>${t('(optional)')}</small></label><input id="me-mw-instr" type="text" data-mw-instr placeholder="${h(t('z. B. Gitarre'))}"></div>
      <button class="btn" data-mw-neu>${icon('plus', 16)} ${t('Hinzufügen')}</button></div>
    <datalist id="me-mw-liste"></datalist></section>`;
}

function tabDateien() {
  const e = S.e, d = S.dat;
  if (!e.dateien) return `<section class="me-karte"><div class="me-stand"><span class="ic aus">${icon('ordner', 22)}</span><span class="tx"><b>${t('Diese Edition hat keine Dateien')}</b><p>${t('Sie steht nur als Eintrag in der Sammlung – z. B. die Platte im Regal.')}</p></span></div></section>`;
  if (!d) return `<section class="me-karte"><div class="lade"></div></section>`;
  const schreibbar = d.schreiben?.musik;
  let stand;
  if (S.schreibt) stand = `<span class="ic warn">${icon('verlauf', 22)}</span><span class="tx"><b>${t('Schreibe Tags …')}</b><p>${t('Die Musik selbst bleibt bitgenau – nur Tags und Cover ändern sich.')}</p><div class="me-balken"><i class="laeuft"></i></div></span>`;
  else if (d.fehler) stand = `<span class="ic warn">${icon('warnung', 22)}</span><span class="tx"><b>${t('Vorschau nicht möglich')}</b><p>${h(d.fehler)}</p></span>`;
  else if (d.tags || d.cover) {
    const felder = Object.keys(d.felder || {}).map(tagName);
    stand = `<span class="ic warn">${icon('warnung', 22)}</span><span class="tx"><b>${tn(d.tags || d.cover, 'Tags in 1 von {gesamt} Dateien weichen ab', 'Tags in {n} von {gesamt} Dateien weichen ab', { gesamt: d.dateien })}</b>
      <p>${felder.length ? t('Anders als in Amberwave: {liste}', { liste: h([...new Set(felder)].slice(0, 8).join(', ')) }) : ''}${d.cover ? (felder.length ? ' · ' : '') + tn(d.cover, 'Cover fehlt oder ist anders in 1 Datei', 'Cover fehlt oder ist anders in {n} Dateien') : ''}</p>
      ${d.beispiel ? `<details class="me-bsp"><summary>${t('Beispiel: {datei}', { datei: h(d.beispiel.datei) })}</summary><dl class="me-info">${d.beispiel.unterschiede.map(([f, alt, neu]) => `<dt>${h(tagName(f))}</dt><dd><s>${h(alt || '–')}</s> → <b>${h(neu || '–')}</b></dd>`).join('')}</dl></details>` : ''}
      ${schreibbar ? `<div class="me-knopfreihe" style="margin-top:12px"><button class="btn" data-schreiben>${icon('download', 16)} ${tn(d.tags || d.cover, 'Jetzt in 1 Datei schreiben', 'Jetzt in {n} Dateien schreiben')}</button></div>` : ''}</span>`;
  } else stand = `<span class="ic gut">${icon('haken', 22)}</span><span class="tx"><b>${t('Dateien sind aktuell')}</b><p>${tn(d.dateien, 'Die Datei hat dieselben Tags und dasselbe Cover wie Amberwave.', 'Alle {n} Dateien haben dieselben Tags und dasselbe Cover wie Amberwave.')}</p></span>`;
  if (!schreibbar) stand += `<p class="me-nurlesen">${icon('schloss', 14)} ${t('Der Musikordner steht auf „nur lesen“ – Änderungen bleiben in Amberwave, die Dateien bleiben, wie sie sind.')} <a href="/einstellungen/bibliothek" data-link>${t('Ändern unter Einstellungen › Bibliothek')}</a></p>`;
  const flac = (S.e.qualitaet || '').match(/^(WAV|AIFF|ALAC|APE|WV|WavPack)/i);
  return `<div class="me-karten">
  <section class="me-karte"><div class="me-stand">${stand}</div></section>
  <section class="me-karte"><label class="me-schalter"><input type="checkbox" data-auto ${d.schreiben?.auto ? 'checked' : ''} ${schreibbar ? '' : 'disabled'}><span class="tx"><b>${t('Beim Speichern gleich in die Dateien schreiben')}</b><small>${t('Gilt für alle Alben – auch unter Einstellungen › Bibliothek. Aus: Dateien hier von Hand aktualisieren.')}</small></span></label></section>
  <section class="me-karte"><h2>${t('Ordner und Dateinamen')}</h2><p class="hinweis me-umbruch">${h(d.ordner)} · ${tn(d.dateien, '1 Datei', '{n} Dateien')} · ${h(S.e.qualitaet || '')}${S.e.groesse ? ' · ' + groesse(S.e.groesse) : ''}</p>
    ${d.umbenennen_zahl ? `<div class="me-umben">${d.ordner_neu !== d.ordner ? `<div><s>${h(d.ordner)}/</s><br><b>${h(d.ordner_neu)}/</b></div>` : ''}${d.umbenennen.slice(0, 4).map((u) => `<div><s>${h(u.von.split('/').pop())}</s><br><b>${h(u.nach.split('/').pop())}</b></div>`).join('')}${d.umbenennen_zahl > 4 ? `<small>${tn(d.umbenennen_zahl - 4, '… und 1 weitere', '… und {n} weitere')}</small>` : ''}</div>
      <div class="me-knopfreihe"><button class="btn btn-zweit" data-aufraeumen ${schreibbar ? '' : 'disabled'}>${icon('ordner', 16)} ${t('Umbenennen & einsortieren')}</button><small class="me-hilfe" style="margin:0">${t('Nach dem Schema unter Verwaltung › Bibliothek › Dateien aufräumen. Schreibt dabei auch die Tags.')}</small></div>`
    : `<p class="hinweis">${t('Ordner und Dateinamen passen schon zum Schema.')}</p>`}</section>
  ${flac ? `<section class="me-karte"><h2>${t('Format')}</h2><p class="hinweis">${t('Verlustfreie Dateien lassen sich ohne Qualitätsverlust in FLAC umwandeln – kleiner und vollständig taggbar.')}</p><div class="me-knopfreihe"><button class="btn btn-zweit" data-flac>${t('In FLAC umwandeln …')}</button></div></section>` : ''}
  </div>`;
}
async function dateienLaden(neu = false) {
  if (!S || S.art !== 'album' || !S.e.dateien) return;
  const mein = S, ed = S.edId;
  try {
    const d = await api.get(`/admin/editionen/${ed}/dateien${neu ? '?neu=1' : ''}`);
    if (S !== mein || S.edId !== ed) return;
    S.dat = d;
    if (S.tab === 'dateien') teilNeu();
    else S.ziel.querySelector('[data-tab="dateien"]')?.insertAdjacentHTML('beforeend', d.tags && !S.ziel.querySelector('[data-tab="dateien"] .warnpunkt') ? ` <span class="warnpunkt"></span>` : '');
  } catch (e) { if (S === mein) { S.dat = { fehler: e.message, dateien: S.e.dateien, schreiben: S.a.schreiben }; if (S.tab === 'dateien') teilNeu(); } }
}

// ---------- Künstler-Seite ----------
const KTABS = () => [['stamm', t('Stammdaten'), 'profil'], ['bild', t('Bild'), 'bild'], ['mb', 'MusicBrainz', 'mbwuerfel'], ['auftritte', t('Alben & Auftritte'), 'alben'], ['dubl', t('Zusammenführen'), 'tauschen']];
function kDaten(k) {
  return { name: k.name, sortname: k.sortname || '', typ: k.typ || '', land: k.land || '', beginn: datumEingabe(k.beginn || ''), ende: datumEingabe(k.ende || ''), unterscheidung: k.unterscheidung || '', bio: k.bio || '', aliase: [...(k.aliase || [])], gesperrt: [...k.gesperrt] };
}
export async function kuenstlerEditorAnsicht({ app, ziel, param, signal }) {
  const id = Number(param[0]);
  const k = await api.get(`/admin/kuenstler/${id}`, { signal });
  S = { art: 'kuenstler', app, ziel, id, roh: k, tab: ['stamm', 'bild', 'mb', 'auftritte', 'dubl'].includes(param[1]) ? param[1] : 'stamm', d: { k: kDaten(k) }, o: {}, ge: new Set(), hand: new Set(), aufgemacht: new Set(), lab: {}, sel: new Set(), tmp: {}, dubl: null, auftritte: null };
  S.o.k = kopie(S.d.k);
  verlassenSichern(app);
  zeichnen();
  api.get(`/admin/kuenstler/${id}/doppelte`).then((r) => { if (S?.id === id && S.art === 'kuenstler') { S.dubl = r.kandidaten; if (S.tab === 'dubl') teilNeu(); else kTabsNeu(); } }).catch(() => {});
  if (S.tab === 'auftritte') auftritteLaden();
}
function kTabsNeu() { const z = S.ziel.querySelector('.me-tabs'); if (z) z.outerHTML = kTabsHtml(); }
const kTabsHtml = () => `<div class="me-tabs" role="tablist">${KTABS().map(([x, n, i]) => `<button class="me-tab" role="tab" data-tab="${x}" aria-selected="${S.tab === x}">${icon(i, 16)} ${n}${x === 'dubl' && S.dubl?.length ? ` <span class="zahl">${S.dubl.length}</span>` : ''}</button>`).join('')}</div>`;
function kuenstlerSeite() {
  const k = S.d.k, r = S.roh;
  return `<div class="me-seite">
    <a class="me-zurueck" href="/kuenstler/${S.id}" data-link>${icon('zurueckPfeil', 16)} ${t('Zur Künstlerseite')}</a>
    <div class="me-kopf"><div class="me-cover rund">${r.bild ? `<img src="${h(r.bild)}" alt="">` : h(ini(k.name))}</div><div class="me-kopf-tx"><small>${t('Künstler bearbeiten')}</small><h1 data-live="k.name">${h(k.name)}</h1>
      <div class="k">${[KUENSTLER_TYP[k.typ] || '', k.land ? land(k.land) : '', [k.beginn.slice(-4), k.ende.slice(-4)].filter(Boolean).join('–')].filter(Boolean).map(h).join(' · ')}</div>
      <div class="meta">${r.mbid ? '<span class="marke marke-akzent">MusicBrainz</span>' : `<span class="marke">${t('nicht abgeglichen')}</span>`}</div></div></div>
    ${kTabsHtml()}
    <div class="me-gilt"><span class="me-sc alle">${icon('kuenstler', 13)} ${t('überall')}</span> ${t('Gilt für jedes Album und jeden Titel, auf dem {name} vorkommt.', { name: h(k.name) })}</div>
    <div data-tab-inhalt>${({ stamm: kStamm, bild: kBild, mb: kMb, auftritte: kAuftritte, dubl: kDubl })[S.tab]()}</div>
  </div>`;
}
function kStamm() {
  const k = S.d.k;
  const person = k.typ === 'person';
  return `<div class="me-karten"><section class="me-karte"><div class="me-raster">
    ${feld('k.name', t('Name'))}
    ${feld('k.sortname', t('Sortiername'), 'text', { hilfe: t('Für die A–Z-Liste, z. B. „Beatles, The“.') })}
    ${feld('k.typ', t('Typ'), 'select', { optionen: [['', '–'], ...Object.entries(KUENSTLER_TYP)] })}
    ${feld('k.land', t('Land'), 'select', { optionen: [['', t('– unbekannt –')], ...[...new Set([...LAENDER.filter((c) => !['XE', 'XW'].includes(c)), k.land].filter(Boolean))].map((c) => [c, land(c)]).sort((x, y) => x[1].localeCompare(y[1]))] })}
    ${feld('k.beginn', person ? t('Geboren') : t('Gegründet'), 'text', { platz: t('TT.MM.JJJJ'), pruefen: datumPruefen })}
    ${feld('k.ende', person ? t('Gestorben') : t('Aufgelöst'), 'text', { platz: t('leer = aktiv'), pruefen: datumPruefen })}
    ${feld('k.unterscheidung', t('Unterscheidung'), 'text', { breit: true, hilfe: t('Nur bei Namensgleichheit nötig, z. B. „US-Rockband“.') })}
    <div class="me-feld breit" data-feld="k.aliase">${lab('k.aliase', t('Andere Schreibweisen'))}${feldKopf('k.aliase', t('Andere Schreibweisen'))}
      <div class="me-cred">${k.aliase.map((g, i) => `<span class="me-chip me-genre">${h(g)}<button type="button" class="x" data-alias-weg="${i}" aria-label="${h(t('{name} entfernen', { name: g }))}">${icon('zu', 13)}</button></span>`).join('')}<span class="me-cred-ein"><input type="text" data-alias-in placeholder="${h(t('+ Schreibweise (Enter)'))}" autocomplete="off" aria-label="${h(t('Schreibweise hinzufügen'))}"></span></div>
      <small class="me-hilfe">${t('Titel mit diesen Namen in den Tags landen beim Einlesen gleich hier.')}${S.roh.aliase_mb?.length ? ' ' + t('Von MusicBrainz: {liste}', { liste: h(S.roh.aliase_mb.slice(0, 8).join(', ')) }) : ''}</small></div>
    ${feld('k.bio', t('Biografie'), 'textarea', { breit: true, zeilen: 6 })}
  </div></section></div>`;
}
function kBild() {
  const r = S.roh;
  return `<div class="me-karten"><section class="me-karte"><h2>${t('Künstlerbild')}</h2><div class="me-bildfeld"><div class="me-cover rund gross">${r.bild ? `<img src="${h(r.bild)}" alt="">` : h(ini(S.d.k.name))}</div>
    <div class="me-cover-knoepfe"><div class="me-knopfreihe"><label class="btn btn-zweit btn-klein" for="me-k-bild">${icon('hoch', 14)} ${t('Hochladen')}</label><input id="me-k-bild" type="file" accept="image/jpeg,image/png,image/webp" hidden data-k-bild>
    ${r.mbid ? `<button class="btn btn-zweit btn-klein" data-k-fanart>${icon('download', 14)} ${t('Von fanart.tv holen')}</button>` : ''}${r.bild ? `<button class="btn btn-zweit btn-klein btn-rot-text" data-k-bild-weg>${icon('muell', 14)} ${t('Entfernen')}</button>` : ''}</div>
    <small class="me-hilfe">${t('JPG, PNG oder WebP. Wird sofort übernommen.')}</small></div></div></section></div>`;
}
function kMb() {
  const r = S.roh;
  return `<div class="me-karten"><section class="me-karte"><div class="me-mbstatus"><span class="ic ${r.mbid ? '' : 'aus'}">${icon('mbwuerfel', 22)}</span>
    <span class="tx">${r.mbid ? `<b>${t('Verknüpft mit MusicBrainz')}</b><small>${r.abgleich_am ? t('Zuletzt abgeglichen {zeit}', { zeit: datumZeit(r.abgleich_am) }) + ' · ' : ''}${t('geschützte Felder bleiben unberührt')}</small>` : `<b>${t('Noch nicht verknüpft')}</b><small>${t('Unten suchen und den richtigen Eintrag wählen.')}</small>`}</span>
    ${r.mbid ? `<button class="btn" data-k-mb="">${icon('suche', 16)} ${t('Erneut abgleichen')}</button>` : ''}</div></section>
    <section class="me-karte"><h2>${r.mbid ? t('Falscher Eintrag?') : t('Bei MusicBrainz suchen')}</h2><p class="hinweis">${t('Bei Namensgleichheit kann der Abgleich danebenliegen. Hier einen anderen Eintrag wählen.')}</p>
    <div class="me-knopfreihe" style="margin:6px 0 4px"><input type="search" data-k-mb-q value="${h(S.d.k.name)}" aria-label="${h(t('Bei MusicBrainz suchen'))}" style="flex:1;min-width:200px"><button class="btn btn-zweit" data-k-mb-suchen>${icon('suche', 16)} ${t('Suchen')}</button></div>
    <div data-k-mb-treffer></div></section></div>`;
}
function kAuftritte() {
  const a = S.auftritte;
  if (!a) return '<section class="me-karte"><div class="lade"></div></section>';
  const zeile = (x, unter) => `<div class="me-auftritt">${x.cover ? `<img class="mini" src="${h(x.cover)}" alt="">` : '<span class="mini"></span>'}<span class="tx"><b>${h(x.titel)}</b><small>${h(unter)}</small></span><a class="btn btn-zweit btn-klein" href="/verwaltung/album/${x.id}" data-link>${icon('bearbeiten', 14)} ${t('Bearbeiten')}</a></div>`;
  const rollen = (a.rollen || []).flatMap((r) => r.alben.map((x) => [x, r.titel]));
  return `<div class="me-karten"><section class="me-karte"><h2>${t('Als Albumkünstler')} <span class="marke rechts">${(a.alben || []).length}</span></h2>
    ${(a.alben || []).map((x) => zeile(x, [x.jahr, (x.kuenstler || []).map((y) => y.name).join(', ')].filter(Boolean).join(' · '))).join('') || `<p class="hinweis">${t('Keine eigenen Alben.')}</p>`}</section>
    ${(a.gast || []).length ? `<section class="me-karte"><h2>${t('Gast auf Titeln anderer')} <span class="marke rechts">${a.gast.length}</span></h2>${a.gast.map((x) => zeile(x, [(x.kuenstler || []).map((y) => y.name).join(', '), x.jahr].filter(Boolean).join(' · '))).join('')}</section>` : ''}
    ${rollen.length ? `<section class="me-karte"><h2>${t('Mitgewirkt')} <span class="marke rechts">${rollen.length}</span></h2>${rollen.slice(0, 60).map(([x, r]) => zeile(x, [r, (x.kuenstler || []).map((y) => y.name).join(', ')].filter(Boolean).join(' · '))).join('')}</section>` : ''}</div>`;
}
async function auftritteLaden() {
  const mein = S;
  try { const r = await api.get(`/kuenstler/${S.id}`); if (S === mein) { S.auftritte = r; if (S.tab === 'auftritte') teilNeu(); } } catch (e) { if (S === mein) { S.auftritte = { alben: [] }; toast(e.message, 'fehler'); } }
}
function kDubl() {
  const l = S.dubl;
  if (!l) return '<section class="me-karte"><div class="lade"></div></section>';
  const vork = (v) => [v.alben ? tn(v.alben, '1 Album', '{n} Alben') : '', v.titel ? tn(v.titel, '1 Titel', '{n} Titel') : '', v.mitwirkend ? tn(v.mitwirkend, '1 Mitwirkung', '{n} Mitwirkungen') : ''].filter(Boolean).join(' · ') || t('kommt nirgends vor');
  return `<div class="me-karten"><section class="me-karte"><h2>${t('Mögliche Doppelte')}</h2><p class="hinweis">${t('Einträge, die wahrscheinlich {name} sind. Nichts passiert ohne deinen Klick.', { name: h(S.d.k.name) })}</p>
    ${l.length ? l.map((d) => `<div class="me-dublette"><span class="av">${h(ini(d.name))}</span><span class="tx"><b>${h(d.name)}</b><small>${h(d.grund)} · ${h(vork(d.vorkommen))}${d.mb ? ' · MusicBrainz' : ` · ${t('nicht abgeglichen')}`}</small>
      ${d.vorkommen.beispiele?.length ? `<small>${t('z. B. {liste}', { liste: h(d.vorkommen.beispiele.map((x) => `„${x}“`).join(', ')) })}</small>` : ''}
      ${S.dublOffen === d.id ? `<div class="vorschau">${d.art === 'merge' ? t('Alles von „{a}“ wandert zu {b}. „{a}“ bleibt als andere Schreibweise gespeichert – beim nächsten Einlesen landet es gleich hier.', { a: h(d.name), b: h(S.d.k.name) }) : t('Wird zu {liste} – einzelne Künstler. Der Titel erscheint dann auch auf deren Seiten.', { liste: h(kreditText(d.teile)) })}
        <div class="me-knopfreihe" style="margin-top:10px"><button class="btn btn-klein" data-dubl-ok="${d.id}">${d.art === 'merge' ? t('Zusammenführen') : t('Aufteilen')}</button><button class="btn btn-zweit btn-klein" data-dubl="">${t('Abbrechen')}</button></div></div>` : ''}</span>
      ${S.dublOffen === d.id ? '' : `<span class="me-knopfreihe"><button class="btn btn-zweit btn-klein" data-dubl="${d.id}">${d.art === 'merge' ? t('Zusammenführen …') : t('Aufteilen …')}</button><button class="btn-ico" data-dubl-nein="${d.id}" title="${h(t('Ist jemand anderes'))}" aria-label="${h(t('Ist jemand anderes'))}">${icon('zu', 16)}</button></span>`}</div>`).join('')
    : `<div class="me-stand" style="margin-top:8px"><span class="ic gut">${icon('haken', 22)}</span><span class="tx"><b>${t('Keine Doppelten gefunden')}</b><p>${t('Kein anderer Eintrag sieht nach diesem Künstler aus.')}</p></span></div>`}</section>
    <section class="me-karte"><h2>${t('Anderen Künstler hier hineinführen')}</h2><p class="hinweis">${t('Wenn du selbst einen Doppelten kennst, den Amberwave nicht gefunden hat.')}</p>
    <div class="me-cred" style="margin-top:6px"><span class="me-cred-ein"><input type="text" data-merge-in placeholder="${h(t('Künstler suchen …'))}" autocomplete="off" aria-label="${h(t('Künstler suchen'))}"><div class="me-vorschl" hidden></div></span></div></section></div>`;
}

// ---------- Zeichnen ----------
function zeichnen(fokus) {
  if (!S) return;
  const y = window.scrollY;
  S.lab = {};
  S.ziel.innerHTML = (S.art === 'album' ? albumSeite() : kuenstlerSeite());
  leisteNeu();
  window.scrollTo(0, y);
  if (fokus) { const el = S.ziel.querySelector(fokus); if (el) el.focus({ preventScroll: true }); }
}
/** Inhalt des Reiters gleitet herein (Reiter- oder Editionswechsel) */
function reinGleiten() {
  const box = S?.ziel.querySelector('[data-tab-inhalt]');
  if (!box) return;
  box.classList.remove('me-rein'); void box.offsetWidth; box.classList.add('me-rein');
  setTimeout(() => box.classList.remove('me-rein'), 500);
}
/** Nur den Inhalt des Reiters neu (Kopf und Reiter bleiben) */
function teilNeu(fokus) {
  if (!S) return;
  const box = S.ziel.querySelector('[data-tab-inhalt]');
  if (!box) return zeichnen(fokus);
  const y = window.scrollY;
  box.innerHTML = S.art === 'album' ? ({ album: tabAlbum, edition: tabEdition, titel: tabTitel, mitw: tabMitw, dateien: tabDateien })[S.tab]() : ({ stamm: kStamm, bild: kBild, mb: kMb, auftritte: kAuftritte, dubl: kDubl })[S.tab]();
  if (S.art === 'album') S.ziel.querySelectorAll('.me-tab').forEach((b) => { const g = tabGeaendert(b.dataset.tab); const pkt = b.querySelector('.geaendert-punkt'); if (g && !pkt) b.insertAdjacentHTML('beforeend', ' <span class="geaendert-punkt"></span>'); if (!g && pkt) pkt.remove(); });
  leisteNeu();
  window.scrollTo(0, y);
  if (fokus) { const el = S.ziel.querySelector(fokus); if (el) el.focus({ preventScroll: true }); }
}
function markerNeu(p) {
  S.ziel.querySelectorAll(`[data-feld="${CSS.escape(p)}"] .me-mk`).forEach((m) => { m.innerHTML = marker(p); });
  const z = p.match(/^e\.tracks\.(\d+)\./);
  if (z) {
    const zeile = S.ziel.querySelector(`[data-zeile="${z[1]}"]`);
    const pp = `e.tracks.${z[1]}`;
    zeile?.classList.toggle('geaendert', ['titel', 'kuenstler', 'pos', 'disc', 'explizit', 'gesperrt'].some((f) => !gleich(holen(S.d, `${pp}.${f}`), holen(S.o, `${pp}.${f}`))));
    const hp = zeile?.querySelector('.hp'); if (hp) hp.className = 'hp hand';
  }
}

// ---------- Speicherleiste ----------
function leisteNeu() {
  let l = document.querySelector('[data-me-leiste]');
  if (!S || !document.body.contains(S.ziel)) { l?.remove(); return; }
  if (!l) { l = document.createElement('div'); l.className = 'me-leiste'; l.setAttribute('data-me-leiste', ''); l.setAttribute('role', 'region'); l.setAttribute('aria-label', t('Änderungen')); document.body.appendChild(l); }
  const ae = aenderungen();
  const n = ae.length;
  if (S.schreibt) { l.className = 'me-leiste'; l.innerHTML = `<div class="me-leiste-z"><span class="tx"><b>${t('Speichere …')}</b><small>${h(S.schreibt)}</small><div class="me-balken"><i class="laeuft"></i></div></span></div>`; return; }
  if (!n) { if (!l.classList.contains('raus')) { l.classList.add('raus'); setTimeout(() => l.remove(), 200); } document.body.classList.remove('me-ungespeichert'); return; }
  if (l.classList.contains('raus')) { l.remove(); return leisteNeu(); }
  document.body.classList.add('me-ungespeichert');
  const sw = S.art === 'album' ? (S.a.schreiben || {}) : {};
  const datei = S.art !== 'album' ? t('Gilt überall, wo der Künstler vorkommt.') : !sw.musik ? t('Nur in Amberwave – der Musikordner ist schreibgeschützt.') : sw.auto ? t('Wird beim Speichern auch in die Dateien geschrieben.') : t('Die Dateien aktualisierst du danach unter „Dateien“.');
  l.className = 'me-leiste offen';
  l.innerHTML = `<div class="me-leiste-z"><span class="tx"><span class="punkt"></span><b>${tn(n, '1 Änderung', '{n} Änderungen')}</b><small>${h(datei)}</small></span>
    <button class="btn btn-zweit btn-klein" data-me-was aria-expanded="${!!S.wasOffen}">${S.wasOffen ? t('Liste zu') : t('Was ändert sich?')}</button>
    <button class="btn btn-zweit btn-klein" data-me-verwerfen>${t('Verwerfen')}</button><button class="btn btn-klein" data-me-speichern>${t('Speichern')}</button></div>
    ${S.wasOffen ? `<ul class="me-was">${ae.map((a) => `<li><span class="w">${h(a.lab)}</span><span>${a.schutz ? `<b>${h(a.neu)}</b>` : `<s>${h(a.alt)}</s> → <b>${h(a.neu)}</b>`}</span></li>`).join('')}</ul>` : ''}`;
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-me-leiste] button');
  if (!b || !S) return;
  if ('meWas' in b.dataset) { S.wasOffen = !S.wasOffen; leisteNeu(); }
  else if ('meVerwerfen' in b.dataset) verwerfen();
  else if ('meSpeichern' in b.dataset) speichern();
});
function verwerfen() {
  S.d = kopie(S.o); S.ge.clear(); S.hand.clear(); S.aufgemacht.clear(); S.wasOffen = false; S.sel.clear(); S.bulk = false;
  zeichnen();
  toast(t('Änderungen verworfen'));
}

/** Kreditliste für den Server: [{name, verbindung, id}] */
const kreditAus = (l) => l.map((k, i) => ({ name: k.name, verbindung: i === l.length - 1 ? '' : (k.verbindung || ' & '), id: k.id || null }));

async function speichern() {
  if (!S || S.schreibt) return;
  const ae = aenderungen();
  if (!ae.length) return;
  const mein = S;
  const geaendert = (re) => [...S.ge].some((p) => re.test(p) && !gleich(holen(S.d, p), holen(S.o, p)));
  S.schreibt = t('Werte werden gespeichert');
  leisteNeu();
  try {
    if (S.art === 'kuenstler') {
      const k = S.d.k;
      await api.put(`/admin/kuenstler/${S.id}`, { name: k.name, sortname: k.sortname, typ: k.typ, land: k.land, beginn: k.beginn, ende: k.ende, unterscheidung: k.unterscheidung, bio: k.bio, aliase: k.aliase, gesperrt: k.gesperrt });
      S.schreibt = null;
      toast(tn(ae.length, '1 Änderung gespeichert', '{n} Änderungen gespeichert'), 'gut');
      return neuLaden();
    }
    const a = S.d.a, e = S.d.e;
    const tagsBetroffen = new Set();
    if (geaendert(/^a\.(?!anzeige|einzeln|gesperrt)/) || !gleich(a.gesperrt, S.o.a.gesperrt)) {
      const daten = { titel: a.titel, typ: a.typ, jahr: a.jahr || null, zusatz: a.zusatz, genres: a.genres, beschreibung: a.beschreibung, gesperrt: a.gesperrt };
      if (!gleich(a.kuenstler, S.o.a.kuenstler)) daten.kuenstler = kreditAus(a.kuenstler);
      await api.put(`/admin/alben/${S.id}`, daten);
      if (geaendert(/^a\.(titel|kuenstler|typ|jahr|zusatz|genres)$/)) S.a.editionen.forEach((x) => { if (x.dateien) tagsBetroffen.add(x.id); });
    }
    if (a.anzeige !== S.o.a.anzeige || a.einzeln !== S.o.a.einzeln) await api.put(`/admin/alben/${S.id}/edition`, { edition_id: a.anzeige || 0, einzeln: a.einzeln });
    if (geaendert(/^e\.(titel|kommentar|datum|land|format|barcode|labels)$/) || !gleich(e.gesperrt, S.o.e.gesperrt)) {
      await api.put(`/admin/editionen/${S.edId}`, { titel: e.titel, kommentar: e.kommentar, datum: e.datum, land: e.land, format: e.format, barcode: e.barcode, labels: e.labels.map((l) => ({ name: l.name, katalognummer: l.kat })), gesperrt: e.gesperrt });
      if (geaendert(/^e\.(titel|kommentar|datum|land|format|barcode|labels)$/)) tagsBetroffen.add(S.edId);
    }
    const tracks = [];
    e.tracks.forEach((x, i) => {
      const o = S.o.e.tracks[i];
      if (gleich(x, o)) return;
      const z = { id: x.id };
      if (x.titel !== o.titel) z.titel = x.titel;
      if (x.pos !== o.pos || x.disc !== o.disc) { z.pos = x.pos; z.disc = x.disc; }
      if (!gleich(x.kuenstler, o.kuenstler)) { if (x.kuenstler) z.kuenstler = kreditAus(x.kuenstler); else z.wie_album = true; }
      if (x.explizit !== o.explizit) z.explizit = x.explizit;
      z.gesperrt = x.gesperrt;
      tracks.push(z);
    });
    if (tracks.length) {
      await api.put(`/admin/editionen/${S.edId}/titel`, { tracks });
      if (tracks.some((z) => z.titel !== undefined || z.pos !== undefined || z.kuenstler || z.wie_album)) tagsBetroffen.add(S.edId);
    }
    if (!gleich(e.mitw, S.o.e.mitw)) {
      const alt = new Map(S.o.e.mitw.map((g) => [g.key, g]));
      const neu = new Map(e.mitw.map((g) => [g.key, g]));
      for (const [key, g] of alt) if (!neu.has(key) || !gleich(neu.get(key), g)) for (const b of g.bez) await api.del(`/admin/editionen/${S.edId}/mitwirkende/${b}`);
      for (const [key, g] of neu) if (!alt.has(key) || !gleich(alt.get(key), g)) await api.post(`/admin/editionen/${S.edId}/mitwirkende`, { name: g.name, kuenstler_id: g.kid || 0, rolle: g.schluessel, instrumente: g.instr, aufnahmen: g.ganz ? [] : g.auf });
    }
    // Gleich in die Dateien – nur, wenn erlaubt und gewünscht
    const sw = S.a.schreiben || {};
    let geschrieben = 0, fehler = 0, spaeter = 0;
    if (sw.musik && sw.auto && tagsBetroffen.size) {
      for (const id of tagsBetroffen) {
        const x = S.a.editionen.find((y) => y.id === id);
        if (!x?.dateien) continue;
        S.schreibt = t('Tags werden in die Dateien geschrieben: {ed}', { ed: edKurz(x) });
        leisteNeu();
        try { const r = await api.post(`/admin/editionen/${id}/tags-schreiben`, {}); geschrieben += r.geschrieben; fehler += r.fehler; spaeter += r.spaeter; } catch (err) { fehler++; toast(err.message, 'fehler'); }
      }
    }
    if (S !== mein) return;
    S.schreibt = null;
    toast([tn(ae.length, '1 Änderung gespeichert', '{n} Änderungen gespeichert'), geschrieben ? tn(geschrieben, 'Tags in 1 Datei geschrieben', 'Tags in {n} Dateien geschrieben') : '', spaeter ? tn(spaeter, '1 Datei wird gerade gespielt – später', '{n} Dateien werden gerade gespielt – später') : '', fehler ? tn(fehler, '1 Fehler', '{n} Fehler') : ''].filter(Boolean).join(' · '), fehler ? 'fehler' : 'gut', 6000);
    await neuLaden();
  } catch (err) {
    if (S === mein) { S.schreibt = null; leisteNeu(); }
    toast(err.message, 'fehler', 8000);
  }
}
/** Nach dem Speichern: frisch vom Server, Reiter und gewählte Edition bleiben */
async function neuLaden() {
  const s = S;
  if (s.art === 'kuenstler') {
    const k = await api.get(`/admin/kuenstler/${s.id}`);
    s.roh = k; s.d = { k: kDaten(k) }; s.o = { k: kopie(s.d.k) }; s.ge.clear(); s.hand.clear(); s.aufgemacht.clear(); s.wasOffen = false;
    zeichnen();
    return;
  }
  const a = await api.get(`/admin/alben/${s.id}`);
  s.a = a; s.d.a = albumDaten(a); s.o.a = kopie(s.d.a);
  for (const p of [...s.ge]) if (p.startsWith('a.')) s.ge.delete(p);
  s.hand.clear(); s.aufgemacht.clear(); s.wasOffen = false;
  await editionLaden(s.a.editionen.some((x) => x.id === s.edId) ? s.edId : s.a.editionen[0].id);
  s.ge.clear();
  zeichnen();
  dateienLaden(true);
}

// ---------- Eingaben ----------
function credSetzen(p, l, fokus = true) {
  l.forEach((k, i) => { if (i === l.length - 1) k.verbindung = ''; else if (!k.verbindung) k.verbindung = ' & '; });
  aendern(p, l);
  teilNeu(fokus ? `[data-cred-in="${p}"]` : null);
}
async function kuenstlerSuchen(q, n = 6) {
  try { const r = await api.get(`/kuenstler?alle=1&pro_seite=${n}&q=${encodeURIComponent(q)}`); return r.kuenstler || []; } catch { return []; }
}
/** „Daft Punk feat. Julian Casablancas“ → zwei Künstler (bekannte mit ID) */
async function rohZerlegen(text) {
  const m = String(text).split(/\s+(?:feat\.?|ft\.|featuring)\s+/i);
  const namen = [{ name: m[0].trim(), verbindung: m.length > 1 ? ' feat. ' : '' }];
  if (m.length > 1) m.slice(1).join(' feat. ').split(/\s+&\s+|,\s+/).forEach((n, i, arr) => namen.push({ name: n.trim(), verbindung: i < arr.length - 1 ? ' & ' : '' }));
  for (const k of namen) {
    const treffer = await kuenstlerSuchen(k.name, 3);
    const genau = treffer.find((x) => x.name.toLowerCase() === k.name.toLowerCase());
    if (genau) k.id = genau.id;
  }
  return namen.filter((k) => k.name);
}
async function rohAufteilen(p, i) {
  const l = kopie(holen(S.d, p));
  const neu = await rohZerlegen(l[i].name);
  neu[neu.length - 1].verbindung = l[i].verbindung;
  l.splice(i, 1, ...neu);
  aendern(p, l);
}
async function featHerausloesen(i) {
  const p = `e.tracks.${i}`;
  const x = holen(S.d, p);
  const m = featIm(x.titel);
  if (!m) return;
  const basis = kopie(x.kuenstler || S.d.a.kuenstler).map((k) => ({ ...k, roh: false }));
  const gaeste = await rohZerlegen('x feat. ' + m[1]);
  basis[basis.length - 1].verbindung = ' feat. ';
  aendern(p + '.titel', x.titel.replace(m[0], '').trim());
  aendern(p + '.kuenstler', [...basis, ...gaeste.slice(1)].map((k, j, arr) => ({ ...k, verbindung: j === arr.length - 1 ? '' : k.verbindung || ' & ' })));
}
let vorschlagTimer = null;
function vorschlaege(input, nurBekannte = false) {
  const box = input.nextElementSibling;
  const q = input.value.trim();
  clearTimeout(vorschlagTimer);
  if (!q) { box.hidden = true; return; }
  vorschlagTimer = setTimeout(async () => {
    const treffer = (await kuenstlerSuchen(q)).filter((k) => !(S.art === 'kuenstler' && k.id === S.id));
    if (input.value.trim() !== q) return;
    const exakt = treffer.some((k) => k.name.toLowerCase() === q.toLowerCase());
    box.innerHTML = treffer.map((k, i) => `<button type="button" class="${i === 0 ? 'an' : ''}" data-vorschlag="${k.id}" data-name="${h(k.name)}"><span class="av">${h(ini(k.name))}</span>${h(k.name)}<small>${h([KUENSTLER_TYP[k.typ] || '', k.unterscheidung || ''].filter(Boolean).join(' · '))}</small></button>`).join('')
      + (exakt || nurBekannte ? '' : `<button type="button" class="${treffer.length ? '' : 'an'}" data-vorschlag="" data-name="${h(q)}"><span class="av neu">+</span>${t('„{name}“ neu anlegen', { name: h(q) })}<small>${t('neuer Künstler')}</small></button>`);
    box.hidden = !box.innerHTML;
  }, 180);
}
function vorschlagNehmen(input, btn) {
  if (input.dataset.mergeIn !== undefined) return mergeFragen(Number(btn.dataset.vorschlag), btn.dataset.name);
  const p = input.dataset.credIn;
  const l = kopie(holen(S.d, p) || []);
  l.push({ id: Number(btn.dataset.vorschlag) || null, name: btn.dataset.name, verbindung: '' });
  credSetzen(p, l);
}
async function mergeFragen(id, name) {
  if (!id) return;
  if (!(await bestaetigen(t('„{a}“ in {b} aufgehen lassen?', { a: name, b: S.d.k.name }), t('Alle Alben, Titel und Mitwirkungen von „{a}“ gehören danach zu {b}. „{a}“ bleibt als andere Schreibweise gespeichert.', { a: name, b: S.d.k.name }), t('Zusammenführen')))) return;
  const r = await versuche(() => api.post(`/admin/kuenstler/${S.id}/zusammenfuehren`, { von: id }));
  if (r) { toast(t('„{name}“ zusammengeführt', { name }), 'gut'); S.dubl = (await api.get(`/admin/kuenstler/${S.id}/doppelte`).catch(() => ({ kandidaten: [] }))).kandidaten; S.auftritte = null; neuLaden(); }
}

async function klick(ev) {
  if (!S || !S.ziel.contains(ev.target)) return;
  const tg = ev.target.closest('button, input[type=checkbox], a[data-abgleich]');
  if (!tg) return;
  const d = tg.dataset;
  if (d.tab) {
    if (S.art === 'album' && S.tab === d.tab) return;
    S.tab = d.tab; S.auf = null; S.bulk = false;
    history.replaceState(history.state, '', S.art === 'album' ? `/verwaltung/album/${S.id}${d.tab === 'album' ? '' : '/' + d.tab}${S.edId && S.a.editionen.length > 1 ? `?edition=${S.edId}` : ''}` : `/verwaltung/kuenstler/${S.id}${d.tab === 'stamm' ? '' : '/' + d.tab}`);
    zeichnen();
    reinGleiten();
    if (S.art === 'album' && S.tab === 'dateien' && !S.dat) dateienLaden(true);
    if (S.art === 'kuenstler' && S.tab === 'auftritte' && !S.auftritte) auftritteLaden();
    return;
  }
  if (d.ed !== undefined) {
    const id = Number(d.ed);
    if (id === S.edId) return;
    const offen = aenderungen().filter((x) => x.p.startsWith('e.'));
    if (offen.length && !(await bestaetigen(t('Änderungen an dieser Edition verwerfen?'), tn(offen.length, '1 Änderung an der Edition ist noch nicht gespeichert.', '{n} Änderungen an der Edition sind noch nicht gespeichert.'), t('Verwerfen'), true))) return;
    await editionLaden(id);
    history.replaceState(history.state, '', `/verwaltung/album/${S.id}${S.tab === 'album' ? '' : '/' + S.tab}?edition=${id}`);
    zeichnen();
    reinGleiten();
    if (S.tab === 'dateien') dateienLaden(true);
    return;
  }
  if (d.lock) {
    const p = d.lock, sp = sperrVon(p);
    const l = holen(S.d, sp[0]) || [];
    const zu = l.includes(sp[1]);
    setzen(S.d, sp[0], zu ? l.filter((x) => x !== sp[1]) : [...l, sp[1]]);
    if (zu) S.aufgemacht.add(p);
    S.ge.add(sp[0]);
    markerNeu(p);
    return leisteNeu();
  }
  if (d.credWeg) {
    const [p, i] = d.credWeg.split('|');
    const l = kopie(holen(S.d, p)); l.splice(+i, 1);
    if (!l.length && /^e\.tracks\.\d+\.kuenstler$/.test(p)) { aendern(p, null); return teilNeu(); }
    if (!l.length && p === 'a.kuenstler') return toast(t('Ein Album braucht mindestens einen Künstler.'), 'fehler');
    return credSetzen(p, l, false);
  }
  if (d.aufteilen) { const [p, i] = d.aufteilen.split('|'); await rohAufteilen(p, +i); return teilNeu(); }
  if (d.vorschlag !== undefined) { const input = tg.closest('.me-cred-ein').querySelector('input'); return vorschlagNehmen(input, tg); }
  if (d.zusatz) { const l = [...S.d.a.zusatz]; const i = l.indexOf(d.zusatz); if (i < 0) l.push(d.zusatz); else l.splice(i, 1); aendern('a.zusatz', l); return teilNeu(); }
  if (d.anzeige !== undefined) { aendern('a.anzeige', Number(d.anzeige)); return teilNeu(); }
  if (d.genreWeg !== undefined) { const l = [...S.d.a.genres]; l.splice(+d.genreWeg, 1); aendern('a.genres', l); return teilNeu('[data-genre-in]'); }
  if (d.aliasWeg !== undefined) { const l = [...S.d.k.aliase]; l.splice(+d.aliasWeg, 1); aendern('k.aliase', l); return teilNeu('[data-alias-in]'); }
  if ('labelNeu' in d) { aendern('e.labels', [...kopie(S.d.e.labels), { name: '', kat: '' }]); return teilNeu(); }
  if (d.labelWeg !== undefined) { const l = kopie(S.d.e.labels); l.splice(+d.labelWeg, 1); aendern('e.labels', l); return teilNeu(); }
  if (d.cover) {
    if (d.cover === 'hoch') return coverHochladen(S.app, { id: S.edId, titel: S.d.e.titel }, () => neuLaden());
    if (await versuche(() => api.post(`/admin/editionen/${S.edId}/cover`, { quelle: d.cover }), d.cover === 'datei' ? t('Cover neu gelesen') : t('Cover übernommen'))) neuLaden();
    return;
  }
  if ('edZeigen' in d) { if (await versuche(() => api.put(`/admin/alben/${S.id}/edition`, { edition_id: S.edId }), t('Wird jetzt angezeigt'))) neuLaden(); return; }
  if ('edZusammen' in d) return editionenZusammenlegen(S.app, { edition_id: S.edId }, () => S.app.navigieren(location.pathname + location.search, false, true));
  if ('edLoesen' in d) {
    if (!(await bestaetigen(t('Verknüpfung lösen?'), t('Die Edition wird beim nächsten Einlesen wieder aus den Tags aufgebaut. Von Hand geschützte Felder bleiben.'), t('Lösen')))) return;
    if (await versuche(() => api.post(`/admin/editionen/${S.edId}/mb-loesen`, {}), t('Verknüpfung gelöst'))) neuLaden();
    return;
  }
  if ('edLoeschen' in d) return editionLoeschen(S.app, { id: S.edId }, () => S.app.navigieren(S.a.editionen.length > 1 ? `/verwaltung/album/${S.id}/edition` : '/verwaltung/bibliothek'));
  if (d.trAuf !== undefined) { const i = +d.trAuf; S.auf = S.auf === i ? null : i; S.aufNeu = S.auf; teilNeu(); S.aufNeu = null; return; }
  if (d.trSel !== undefined) { const i = +d.trSel; if (tg.checked) S.sel.add(i); else S.sel.delete(i); if (!S.sel.size) S.bulk = false; return teilNeu(); }
  if ('selAlle' in d) { if (tg.checked) S.d.e.tracks.forEach((x, i) => S.sel.add(i)); else { S.sel.clear(); S.bulk = false; } return teilNeu(); }
  if (d.wie !== undefined) { const p = `e.tracks.${d.wie}.kuenstler`; aendern(p, tg.checked ? null : kopie(S.d.a.kuenstler)); return teilNeu(tg.checked ? null : `[data-cred-in="${p}"]`); }
  if (d.feat !== undefined) { await featHerausloesen(+d.feat); return teilNeu(); }
  if ('featAlle' in d) { for (const [i, x] of S.d.e.tracks.entries()) if (featIm(x.titel)) await featHerausloesen(i); return teilNeu(); }
  if ('rohAlle' in d) { for (const [i, x] of S.d.e.tracks.entries()) { const p = `e.tracks.${i}.kuenstler`; let j; while ((j = (holen(S.d, p) || []).findIndex((k) => k.roh)) >= 0) await rohAufteilen(p, j); } return teilNeu(); }
  if ('durchzaehlen' in d) {
    const z = {};
    let n = 0;
    S.d.e.tracks.map((x, i) => [x, i]).sort((a, b) => a[0].disc - b[0].disc || a[0].pos - b[0].pos).forEach(([x, i]) => { z[x.disc] = (z[x.disc] || 0) + 1; if (x.pos !== z[x.disc]) { aendern(`e.tracks.${i}.pos`, z[x.disc]); n++; } });
    teilNeu();
    return toast(n ? tn(n, '1 Nummer angepasst', '{n} Nummern angepasst') : t('Nummern sind schon fortlaufend'));
  }
  if (d.bulk) {
    const sel = [...S.sel];
    const pf = (i, f) => `e.tracks.${i}.${f}`;
    if (d.bulk === 'kuenstler') { S.bulk = true; S.d.tmp = { bulk: kopie(S.d.a.kuenstler) }; return teilNeu('[data-cred-in="tmp.bulk"]'); }
    if (d.bulk === 'zu') { S.bulk = false; return teilNeu(); }
    if (d.bulk === 'leeren') { S.sel.clear(); S.bulk = false; return teilNeu(); }
    if (d.bulk === 'anwenden') { const l = S.d.tmp?.bulk || []; if (!l.length) return; sel.forEach((i) => aendern(pf(i, 'kuenstler'), gleich(l.map((k) => k.id), S.d.a.kuenstler.map((k) => k.id)) ? null : kopie(l))); S.bulk = false; teilNeu(); return toast(tn(sel.length, 'Künstler für 1 Titel gesetzt', 'Künstler für {n} Titel gesetzt')); }
    if (d.bulk === 'wie') { sel.forEach((i) => aendern(pf(i, 'kuenstler'), null)); return teilNeu(); }
    if (d.bulk.startsWith('ex-')) { const w = d.bulk === 'ex-auto' ? 'auto' : 1; sel.forEach((i) => aendern(pf(i, 'explizit'), w)); return teilNeu(); }
  }
  if (d.mwTitel !== undefined) { S.mwOffen = S.mwOffen === +d.mwTitel ? null : +d.mwTitel; return teilNeu(); }
  if (d.mwTr) {
    const [i, a] = d.mwTr.split('|'); const l = kopie(S.d.e.mitw); const g = l[+i];
    if (a === 'alle') { g.ganz = true; g.auf = []; } else { const s = new Set(g.ganz ? [] : g.auf); s.has(+a) ? s.delete(+a) : s.add(+a); g.auf = [...s]; g.ganz = !g.auf.length; }
    aendern('e.mitw', l); return teilNeu();
  }
  if (d.mwWeg !== undefined) { const l = kopie(S.d.e.mitw); l.splice(+d.mwWeg, 1); S.mwOffen = null; aendern('e.mitw', l); return teilNeu(); }
  if ('mwNeu' in d) {
    const nameEl = S.ziel.querySelector('[data-mw-name]');
    const name = nameEl.value.trim();
    if (!name) return nameEl.focus();
    const treffer = (await kuenstlerSuchen(name, 3)).find((k) => k.name.toLowerCase() === name.toLowerCase());
    const sel = S.ziel.querySelector('[data-mw-rolle]');
    const instr = S.ziel.querySelector('[data-mw-instr]').value.trim();
    const g = { key: `neu|${Date.now()}`, kid: treffer?.id || 0, name: treffer?.name || name, schluessel: sel.value, rolle: sel.selectedOptions[0].textContent, instr, ganz: true, auf: [], bez: [], quelle: 'manuell' };
    aendern('e.mitw', [...kopie(S.d.e.mitw), g]);
    return teilNeu('[data-mw-name]');
  }
  if ('mwKopie' in d) {
    const andere = S.a.editionen.filter((x) => x.id !== S.edId);
    const quelle = andere.find((x) => x.angezeigt) || andere[0];
    const m = await versuche(() => api.get(`/admin/editionen/${quelle.id}/mitwirkende`));
    if (!m) return;
    const gr = mitwGruppen(m).map((g) => ({ ...g, key: 'neu|' + g.key, bez: [], ganz: true, auf: [] }));
    if (!gr.length) return toast(t('Dort sind auch keine eingetragen.'));
    aendern('e.mitw', gr);
    teilNeu();
    return toast(tn(gr.length, '1 Eintrag übernommen – für die ganze Edition', '{n} Einträge übernommen – für die ganze Edition'));
  }
  if ('schreiben' in d) {
    tg.disabled = true;
    S.schreibt = t('Tags werden in die Dateien geschrieben');
    teilNeu(); leisteNeu();
    try {
      const r = await api.post(`/admin/editionen/${S.edId}/tags-schreiben`, {});
      S.dat = r.stand;
      toast([tn(r.geschrieben, 'Tags in 1 Datei geschrieben', 'Tags in {n} Dateien geschrieben'), r.spaeter ? tn(r.spaeter, '1 Datei wird gerade gespielt – später', '{n} Dateien werden gerade gespielt – später') : '', r.fehler ? tn(r.fehler, '1 Fehler', '{n} Fehler') : ''].filter(Boolean).join(' · '), r.fehler ? 'fehler' : 'gut', 6000);
    } catch (err) { toast(err.message, 'fehler', 8000); }
    S.schreibt = null;
    teilNeu(); leisteNeu();
    const dt = S.ziel.querySelector('[data-tab="dateien"] .warnpunkt'); if (dt && !S.dat?.tags) dt.remove();
    return;
  }
  if ('aufraeumen' in d) {
    if (!(await bestaetigen(t('Umbenennen und einsortieren?'), t('Schreibt die Tags, benennt Ordner und Dateien nach dem Schema und räumt Beifang in den Papierkorb. Läuft im Hintergrund; alte Tags und Gelöschtes bleiben im Papierkorb.'), t('Los')))) return;
    const r = await versuche(() => api.post('/admin/aufraeumen/freigeben', { edition_ids: [S.edId] }));
    if (r) { toast(t('Läuft im Hintergrund – Stand unter Verwaltung › Bibliothek › Dateien aufräumen.'), 'gut', 6000); setTimeout(() => dateienLaden(true), 8000); }
    return;
  }
  if ('flac' in d) return flacUmwandeln(S.app, S.edId, () => neuLaden());
  if ('kFanart' in d) { const r = await versuche(() => api.post(`/admin/kuenstler/${S.id}/fanart`, {})); if (r) { toast(r.meldung, r.ok ? 'gut' : 'info'); neuLaden(); } return; }
  if ('kBildWeg' in d) { if (await versuche(() => api.post(`/admin/kuenstler/${S.id}/bild`, { entfernen: true }), t('Bild entfernt'))) neuLaden(); return; }
  if (d.kMb !== undefined) {
    if (hatAenderungen()) return toast(t('Erst speichern oder verwerfen – der Abgleich lädt die Seite neu.'), 'fehler');
    tg.disabled = true;
    const r = await versuche(() => api.post(`/admin/kuenstler/${S.id}/mb-uebernehmen`, d.kMb ? { mbid: d.kMb } : {}));
    tg.disabled = false;
    if (r) { toast(t('Von MusicBrainz übernommen'), 'gut'); neuLaden(); }
    return;
  }
  if ('kMbSuchen' in d) {
    const q = S.ziel.querySelector('[data-k-mb-q]').value.trim();
    const box = S.ziel.querySelector('[data-k-mb-treffer]');
    box.innerHTML = '<div class="lade"></div>';
    const r = await versuche(() => api.get(`/admin/kuenstler/${S.id}/mb-suche?name=${encodeURIComponent(q)}`));
    box.innerHTML = r?.treffer?.length ? r.treffer.map((x) => `<button class="me-kand" data-k-mb="${h(x.mbid || x.id)}"><span class="tx"><b>${h(x.name)}</b><small>${h([x.typ, x.land ? land(x.land) : '', x.beginn ? String(x.beginn).slice(0, 4) + (x.ende ? '–' + String(x.ende).slice(0, 4) : '') : '', x.unterscheidung].filter(Boolean).join(' · '))}</small></span><span class="pass ${(x.mbid || x.id) === S.roh.mbid ? '' : 'mittel'}">${(x.mbid || x.id) === S.roh.mbid ? t('verknüpft') : t('wählen')}</span></button>`).join('') : `<p class="hinweis">${t('Nichts gefunden.')}</p>`;
    return;
  }
  if (d.dubl !== undefined) { S.dublOffen = d.dubl ? Number(d.dubl) : null; return teilNeu(); }
  if (d.dublNein) {
    if (await versuche(() => api.post(`/admin/kuenstler/${S.id}/nicht-doppelt`, { andere: Number(d.dublNein) }))) { S.dubl = S.dubl.filter((x) => x.id !== Number(d.dublNein)); teilNeu(); kTabsNeu(); toast(t('Wird nicht mehr vorgeschlagen')); }
    return;
  }
  if (d.dublOk) {
    if (hatAenderungen()) return toast(t('Erst speichern oder verwerfen.'), 'fehler');
    const x = S.dubl.find((y) => y.id === Number(d.dublOk));
    const r = await versuche(() => x.art === 'merge' ? api.post(`/admin/kuenstler/${S.id}/zusammenfuehren`, { von: x.id }) : api.post(`/admin/kuenstler/${x.id}/aufteilen`, { teile: x.teile }));
    if (!r) return;
    S.dubl = S.dubl.filter((y) => y.id !== x.id); S.dublOffen = null; S.auftritte = null;
    toast(x.art === 'merge' ? t('„{name}“ zusammengeführt', { name: x.name }) : t('In {liste} aufgeteilt', { liste: kreditText(x.teile) }), 'gut');
    return neuLaden();
  }
}

function eingabe(ev) {
  if (!S || !S.ziel.contains(ev.target)) return;
  const tg = ev.target, d = tg.dataset;
  if (d.p) {
    let v = tg.value;
    if (/\.pos$/.test(d.p)) v = Math.max(1, Number(v) || 1);
    if ('zahl' in d && v !== 'auto') v = Number(v);
    aendern(d.p, v);
    markerNeu(d.p); leisteNeu();
    S.ziel.querySelectorAll(`[data-live="${d.p}"]`).forEach((x) => { x.textContent = v; });
    const hilfe = S.ziel.querySelector(`[data-hilfe="${CSS.escape(d.p)}"]`);
    const pr = /\.(datum|beginn|ende)$/.test(d.p) ? datumPruefen(v) : /barcode$/.test(d.p) ? eanPruefen(v) : undefined;
    if (hilfe && pr !== undefined) {
      tg.classList.toggle('falsch', !!pr && pr !== true);
      if (pr === true && /barcode$/.test(d.p)) { hilfe.hidden = false; hilfe.className = 'me-hilfe me-ok'; hilfe.textContent = t('Prüfziffer stimmt.'); }
      else if (pr && pr !== true) { hilfe.hidden = false; hilfe.className = 'me-hilfe me-f'; hilfe.textContent = pr; }
      else { hilfe.className = 'me-hilfe'; hilfe.textContent = /barcode$/.test(d.p) ? '' : t('TT.MM.JJJJ, MM.JJJJ oder nur JJJJ'); hilfe.hidden = !hilfe.textContent; }
    }
    return;
  }
  if (d.label) { const [i, f] = d.label.split('|'); const l = kopie(S.d.e.labels); l[+i][f] = tg.value; aendern('e.labels', l); markerNeu('e.labels'); return leisteNeu(); }
  if (d.credIn !== undefined) return vorschlaege(tg);
  if (d.mergeIn !== undefined) return vorschlaege(tg, true);
  if (d.mwName !== undefined) {
    const q = tg.value.trim();
    if (q.length < 2) return;
    clearTimeout(vorschlagTimer);
    vorschlagTimer = setTimeout(async () => { const dl = S?.ziel.querySelector('#me-mw-liste'); if (dl) dl.innerHTML = (await kuenstlerSuchen(q, 8)).map((k) => `<option value="${h(k.name)}">`).join(''); }, 200);
  }
}
async function aenderung(ev) {
  if (!S || !S.ziel.contains(ev.target)) return;
  const tg = ev.target, d = tg.dataset;
  if (d.verb) { const [p, i] = d.verb.split('|'); const l = kopie(holen(S.d, p)); l[+i].verbindung = tg.value; aendern(p, l); markerNeu(p); return leisteNeu(); }
  if ('einzeln' in d) { aendern('a.einzeln', tg.checked); markerNeu('a.einzeln'); return leisteNeu(); }
  if ('auto' in d) {
    const an = tg.checked;
    if (await versuche(() => api.put('/admin/einstellungen', { einstellungen: { tags_auto_schreiben: an ? '1' : '0' } }), an ? t('Wird beim Speichern gleich geschrieben') : t('Dateien von Hand aktualisieren'))) {
      S.a.schreiben = { ...S.a.schreiben, auto: an };
      if (S.dat) S.dat.schreiben = { ...S.dat.schreiben, auto: an };
      leisteNeu();
    } else tg.checked = !an;
    return;
  }
  if ('kBild' in d && tg.files[0]) {
    const fd = new FormData(); fd.append('bild', tg.files[0]);
    if (await versuche(() => api.post(`/admin/kuenstler/${S.id}/bild`, fd), t('Bild gespeichert'))) neuLaden();
  }
}
function taste(ev) {
  if (!S) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key === 's' && document.body.contains(S.ziel)) { ev.preventDefault(); if (hatAenderungen()) speichern(); return; }
  if (!S.ziel.contains(ev.target)) return;
  const tg = ev.target, d = tg.dataset || {};
  if (d.credIn !== undefined || d.mergeIn !== undefined) {
    const box = tg.nextElementSibling;
    if (ev.key === 'Enter') { ev.preventDefault(); const b = box.querySelector('button.an') || box.querySelector('button'); if (b && !box.hidden) vorschlagNehmen(tg, b); }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault(); const bs = [...box.querySelectorAll('button')]; if (!bs.length) return;
      let i = bs.findIndex((b) => b.classList.contains('an')); bs.forEach((b) => b.classList.remove('an'));
      i = (i + (ev.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length; bs[i].classList.add('an');
    } else if (ev.key === 'Escape') box.hidden = true;
    else if (ev.key === 'Backspace' && !tg.value && d.credIn) { const l = kopie(holen(S.d, d.credIn) || []); if (l.length > 1) { l.pop(); credSetzen(d.credIn, l); } }
    return;
  }
  if ((d.genreIn !== undefined || d.aliasIn !== undefined) && (ev.key === 'Enter' || ev.key === ',')) {
    ev.preventDefault();
    const v = tg.value.trim().replace(/,$/, '');
    if (!v) return;
    const p = d.genreIn !== undefined ? 'a.genres' : 'k.aliase';
    const l = [...holen(S.d, p)];
    if (!l.some((x) => x.toLowerCase() === v.toLowerCase())) l.push(v);
    aendern(p, l);
    return teilNeu(d.genreIn !== undefined ? '[data-genre-in]' : '[data-alias-in]');
  }
  if (d.mwName !== undefined && ev.key === 'Enter') { ev.preventDefault(); S.ziel.querySelector('[data-mw-neu]')?.click(); }
}
document.addEventListener('click', (ev) => { klick(ev).catch((e) => toast(e.message, 'fehler')); });
document.addEventListener('input', eingabe);
document.addEventListener('change', (ev) => { aenderung(ev).catch((e) => toast(e.message, 'fehler')); });
document.addEventListener('keydown', taste);
document.addEventListener('focusout', (ev) => {
  if (ev.target.dataset?.credIn !== undefined || ev.target.dataset?.mergeIn !== undefined) setTimeout(() => { const b = ev.target.nextElementSibling; if (b && !b.contains(document.activeElement)) b.hidden = true; }, 160);
});
document.addEventListener('mousedown', (ev) => { if (ev.target.closest('.me-vorschl')) ev.preventDefault(); });
