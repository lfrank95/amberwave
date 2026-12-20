// Liedtexte: Anzeige in „Läuft gerade“ (groß im Vollbild, in der rechten Spalte, im Blatt am Handy), mitlaufend bei
// synchronen Texten (aktuelle Zeile füllt sich, Antippen springt dorthin, selbst Blättern hält das Mitlaufen kurz an),
// Versatz, Mittippen der Zeiten, „Text stimmt nicht …“ und der Bearbeiten-Dialog mit Trefferauswahl bei LRCLIB.
// Die Verwaltungsseite /verwaltung/liedtexte steht unten.
import { api, versuche } from './api.js';
import { t, tn, zahl } from './i18n.js';
import { h, icon, kuenstlerText, toast, dialog, menue, dauer } from './ui.js';

const cache = new Map();   // track_id → Antwort von /liedtext/{id}
const lokalVersatz = new Map();   // Nicht-Admins: Versatz nur auf diesem Gerät, nur für diese Sitzung

/** Liedtext eines Titels (gemerkt); neu = am Server neu fragen */
export async function liedtextHolen(id, neu = false) {
  if (!neu && cache.has(id)) return cache.get(id);
  const p = api.get(`/liedtext/${id}`).then((r) => { cache.set(id, r); return r; }).catch((e) => { cache.delete(id); throw e; });
  cache.set(id, p);
  return p;
}
export const liedtextVergessen = (id) => cache.delete(id);

const QUELLE = { lrc: () => t('.lrc-Datei'), tag: () => t('aus der Datei'), lrclib: () => 'LRCLIB', hand: () => t('von Hand') };
const GRUND = { zu_lang: () => t('länger als der Titel'), endet_frueh: () => t('endet weit vor dem Schluss'), sehr_kurz: () => t('sehr kurz'), sehr_lang: () => t('ungewöhnlich lang') };

export class LiedtextAnsicht {
  /** box: Element; gross: Vollbild mit eigenem Kopf; admin: darf bearbeiten */
  constructor(box, { player, app, gross = false }) {
    this.box = box;
    this.p = player;
    this.app = app;
    this.gross = gross;
    this.admin = app?.ich?.user?.rolle === 'admin';
    this.id = null;
    this.daten = null;
    this.folgen = true;
    this.folgenAb = 0;
    this.akt = -2;
    this.tippen = null;   // Mittippen: { zeilen: [text…], zeiten: [ms…], i }
    this.lauf = 0;
    box.classList.add('lt');
    box.addEventListener('click', (e) => this.klick(e));
    box.addEventListener('wheel', () => this.selbstBlaettern(), { passive: true });
    box.addEventListener('touchmove', () => this.selbstBlaettern(), { passive: true });
    this.taste = (e) => {
      if (!this.tippen || !this.box.isConnected || e.repeat || e.target.closest?.('input, textarea')) return;
      if (e.code === 'Space') { e.preventDefault(); this.tippeZeile(); }
      if (e.key === 'Escape') { this.tippen = null; this.zeichnen(); }
    };
    document.addEventListener('keydown', this.taste);
  }

  zerstoeren() {
    cancelAnimationFrame(this.lauf);
    this.lauf = 0;
    document.removeEventListener('keydown', this.taste);
  }

  get versatz() { return this.admin ? (this.daten?.versatz_ms || 0) : (lokalVersatz.get(this.id) ?? this.daten?.versatz_ms ?? 0); }

  /** Titel wechseln (oder neu laden) */
  async laden(trk, neu = false) {
    const id = trk && !trk.connect && trk.id ? trk.id : null;
    if (id === this.id && !neu && this.daten) return;
    this.trk = trk;
    this.id = id;
    this.daten = null;
    this.tippen = null;
    this.akt = -2;
    this.folgen = true;
    if (!id) { this.zeichnen(); return; }
    this.box.innerHTML = `${this.kopfHtml()}<div class="lt-lade"><div class="lade"></div></div>`;
    try {
      const d = await liedtextHolen(id, neu);
      if (this.id !== id) return;
      this.daten = d;
    } catch (e) {
      if (this.id !== id) return;
      this.daten = { art: 'fehler', fehler: e.message };
    }
    this.zeichnen();
  }

  kopfHtml() {
    if (!this.gross || !this.trk) return '';
    const c = this.trk.album?.cover;
    return `<div class="lt-kopf"><span class="lt-cover">${c ? `<img src="${h(c)}" alt="">` : ''}</span><span class="lt-kopf-tx"><b>${h(this.trk.titel || '')}</b><small>${h(kuenstlerText(this.trk.kuenstler || []))}</small></span></div>`;
  }

  zeichnen() {
    cancelAnimationFrame(this.lauf);
    this.lauf = 0;
    const d = this.daten;
    let inhalt;
    if (!this.trk) inhalt = `<div class="lt-leer"><p>${t('Nichts läuft.')}</p></div>`;
    else if (!this.id) inhalt = `<div class="lt-leer"><p>${t('Für Titel von anderen Servern gibt es hier noch keine Liedtexte.')}</p></div>`;
    else if (!d) inhalt = '<div class="lt-lade"><div class="lade"></div></div>';
    else if (this.tippen) inhalt = this.tippenHtml();
    else if (d.art === 'sync' || d.art === 'text') inhalt = this.textHtml();
    else inhalt = this.leerHtml();
    this.box.innerHTML = this.kopfHtml() + inhalt;
    this.akt = -2;
    if (d?.art === 'sync' && !this.tippen) this.schritt();
    if (this.tippen) this.tippenRollen();
  }

  leerHtml() {
    const d = this.daten;
    if (d.art === 'fehler') return `<div class="lt-leer"><p>${h(d.fehler)}</p></div>`;
    if (d.art === 'ohne') return `<div class="lt-leer"><div class="lt-leer-ic">${icon('liedtext', 28)}</div><h3>${t('Ohne Gesang')}</h3><p>${t('Dieser Titel ist als instrumental markiert.')}</p>${this.admin ? `<div class="lt-leer-k"><button type="button" class="btn btn-zweit" data-lt="bearbeiten">${icon('stift', 16)}<span>${t('Doch einen Text eintragen')}</span></button></div>` : ''}</div>`;
    const aus = d.art === 'aus';
    return `<div class="lt-leer"><div class="lt-leer-ic">${icon('liedtext', 28)}</div>
      <h3>${aus ? t('Kein Liedtext') : t('Kein Liedtext gefunden')}</h3>
      <p>${aus ? (d.gesperrt ? t('Für diesen Titel ist bewusst kein Text eingetragen.') : t('Der bisherige Text wurde als falsch verworfen.'))
        : d.online === false ? t('Weder eine .lrc-Datei neben dem Titel noch ein Text in der Datei. LRCLIB ist in den Einstellungen ausgeschaltet.')
          : t('Weder eine .lrc-Datei neben dem Titel noch ein Text in der Datei – und LRCLIB kennt ihn (noch) nicht. Gesucht wird mit Künstler, Titel, Album und Dauer, damit die richtige Fassung passt.')}</p>
      ${this.admin ? `<div class="lt-leer-k"><button type="button" class="btn" data-lt="treffer">${icon('suche', 16)}<span>${t('Bei LRCLIB suchen')}</span></button>
        <button type="button" class="btn btn-zweit" data-lt="bearbeiten">${icon('plus', 16)}<span>${t('Text einfügen')}</span></button></div>
        ${aus ? '' : `<small>${t('Instrumental?')} <a href="#" data-lt="ohne">${t('Als „ohne Gesang“ markieren')}</a> – ${t('dann fragt Amberwave nicht mehr.')}</small>`}` : ''}</div>`;
  }

  quelleChip() {
    const d = this.daten;
    const q = (QUELLE[d.quelle] || (() => d.quelle))();
    if (d.unsicher) return `<span class="lt-chip warn" title="${h(d.gruende.map((g) => (GRUND[g] || (() => g))()).join(', '))}"><i></i>${t('vielleicht falsch')} · ${h(q)}</span>`;
    return `<span class="lt-chip${d.art === 'sync' ? ' gut' : ''}"><i></i>${d.art === 'sync' ? t('synchron') : t('ohne Zeiten')} · ${h(q)}</span>`;
  }

  textHtml() {
    const d = this.daten;
    const sync = d.art === 'sync';
    const v = this.versatz;
    const zeilen = sync ? d.zeilen.map(([ms, text], i) => text
      ? `<div class="lz kommt" data-i="${i}" data-ms="${ms}">${h(text)}</div>`
      : `<div class="lz kommt pause" data-i="${i}" data-ms="${ms}"><span class="lt-punkte"><i></i><i></i><i></i></span></div>`).join('')
      : d.text.split('\n').map((z) => (z.trim() ? `<div class="lz">${h(z)}</div>` : '<div class="lz pause"></div>')).join('');
    const versatz = sync ? `<span class="lt-versatz" title="${h(this.admin ? t('Läuft der Text zu früh oder zu spät? Gemerkt für diesen Titel.') : t('Läuft der Text zu früh oder zu spät? Gilt auf diesem Gerät.'))}"><button type="button" data-lt="v-">−</button><span>${v ? `${v > 0 ? '+' : '−'}${zahl(Math.abs(v) / 1000, 1)} s` : t('Versatz {s} s', { s: zahl(0, 1) })}</span><button type="button" data-lt="v+">+</button></span>` : '';
    return `<div class="lt-scroll${sync ? '' : ' plain'}${this.gross ? ' gross' : ''}" data-lt-scroll><div class="lt-zeilen">${sync ? '' : `<p class="lt-plain-hinweis">${t('Text ohne Zeitangaben – zum Mitlesen')}</p>`}${zeilen}</div></div>
      ${sync && !this.folgen ? `<button type="button" class="lt-zurueck" data-lt="folgen">${t('Zur aktuellen Zeile')}</button>` : ''}
      <div class="lt-fuss">${this.quelleChip()}${versatz}
        ${this.admin ? `<span class="lt-fuss-r">${!sync ? `<button type="button" class="lt-knopf" data-lt="tippen">${icon('mittippen', 15)}${t('Zeiten mittippen')}</button>` : ''}
          ${d.unsicher ? `<button type="button" class="lt-knopf" data-lt="passt">${icon('haken', 15)}${t('Passt')}</button>` : ''}
          <button type="button" class="lt-knopf" data-lt="falsch" data-menue-anker>${icon('warnung', 15)}${t('Stimmt nicht …')}</button>
          <button type="button" class="lt-knopf" data-lt="bearbeiten">${icon('stift', 15)}${t('Bearbeiten')}</button></span>` : ''}</div>`;
  }

  /** Mitlaufen: aktuelle Zeile, Füllstand, Scrollen – nur solange sichtbar */
  schritt() {
    const lauf = () => {
      if (!this.box.isConnected) { this.lauf = 0; return; }
      this.lauf = requestAnimationFrame(lauf);
      if (!this.box.offsetParent) return;
      this.aktualisieren();
    };
    this.lauf = requestAnimationFrame(lauf);
  }

  aktualisieren() {
    const d = this.daten;
    if (d?.art !== 'sync') return;
    const ms = (this.p.anzeigeZeit || 0) * 1000 + this.versatz;
    const z = d.zeilen;
    let a = -1;
    for (let i = 0; i < z.length && z[i][0] <= ms; i++) a = i;
    const sc = this.box.querySelector('[data-lt-scroll]');
    if (!sc) return;
    const el = sc.querySelectorAll('.lz');
    if (a !== this.akt) {
      el.forEach((x, i) => { x.classList.toggle('vorbei', i < a); x.classList.toggle('akt', i === a); x.classList.toggle('kommt', i > a); });
      const sprung = this.akt === -2;
      this.akt = a;
      if (this.folgen) this.rollen(sprung);
    }
    if (!this.folgen && performance.now() > this.folgenAb) { this.folgen = true; this.box.querySelector('[data-lt="folgen"]')?.remove(); this.rollen(false); }
    if (a >= 0) {
      const bis = z[a + 1]?.[0] ?? (this.p.dauer * 1000 || z[a][0] + 4000);
      el[a]?.style.setProperty('--f', `${Math.max(0, Math.min(100, ((ms - z[a][0]) / Math.max(1, bis - z[a][0])) * 100)).toFixed(1)}%`);
    }
  }

  rollen(sofort) {
    const sc = this.box.querySelector('[data-lt-scroll]');
    const el = sc?.querySelector('.lz.akt') || sc?.querySelector('.lz');
    if (!el) return;
    const ziel = sc.scrollTop + el.getBoundingClientRect().top - sc.getBoundingClientRect().top - sc.clientHeight * 0.36 + el.offsetHeight / 2;
    this.eigenesRollen = performance.now();
    sc.scrollTo({ top: Math.max(0, ziel), behavior: sofort ? 'auto' : 'smooth' });
  }

  selbstBlaettern() {
    if (this.daten?.art !== 'sync' || this.tippen) return;
    this.folgenAb = performance.now() + 5000;
    if (this.folgen) {
      this.folgen = false;
      const fuss = this.box.querySelector('.lt-fuss');
      if (fuss && !this.box.querySelector('[data-lt="folgen"]')) fuss.insertAdjacentHTML('beforebegin', `<button type="button" class="lt-zurueck" data-lt="folgen">${t('Zur aktuellen Zeile')}</button>`);
    }
  }

  async klick(e) {
    const zeile = e.target.closest('[data-lt-scroll]:not(.plain) .lz[data-ms]');
    if (zeile && !this.tippen) {
      this.p.springen(Math.max(0, (Number(zeile.dataset.ms) - this.versatz) / 1000));
      this.folgen = true;
      this.akt = -1;
      return;
    }
    const k = e.target.closest('[data-lt]');
    if (!k) return;
    e.preventDefault();
    const was = k.dataset.lt;
    if (was === 'folgen') { this.folgen = true; k.remove(); this.rollen(false); }
    else if (was === 'v-' || was === 'v+') this.versatzAendern(was === 'v+' ? 500 : -500);
    else if (was === 'bearbeiten') liedtextBearbeiten(this.app, this.id, () => this.laden(this.trk, true), this.trk);
    else if (was === 'treffer') liedtextBearbeiten(this.app, this.id, () => this.laden(this.trk, true), this.trk, true);
    else if (was === 'ohne') { if (await versuche(() => api.post(`/admin/liedtext/${this.id}/falsch`, { art: 'ohne' }), t('Als „ohne Gesang“ markiert'))) this.laden(this.trk, true); }
    else if (was === 'passt') { if (await versuche(() => api.post(`/admin/liedtext/${this.id}/einstellen`, { geprueft: true }), t('Als passend abgehakt'))) this.laden(this.trk, true); }
    else if (was === 'falsch') this.falschMenue(k);
    else if (was === 'tippen') this.tippenStarten();
    else if (was === 'tipp') this.tippeZeile();
    else if (was === 'tipp-zurueck') { if (this.tippen.i > 0) { this.tippen.i--; this.tippen.zeiten.pop(); this.zeichnen(); } }
    else if (was === 'tipp-ab') { this.tippen = null; this.zeichnen(); }
    else if (was === 'tipp-fertig') this.tippenSpeichern();
  }

  async versatzAendern(dms) {
    const neu = Math.max(-30000, Math.min(30000, this.versatz + dms));
    if (this.admin) {
      this.daten.versatz_ms = neu;
      api.post(`/admin/liedtext/${this.id}/einstellen`, { versatz_ms: neu }).catch((e) => toast(e.message, 'fehler'));
    } else lokalVersatz.set(this.id, neu);
    const s = this.box.querySelector('.lt-versatz span');
    if (s) s.textContent = neu ? `${neu > 0 ? '+' : '−'}${zahl(Math.abs(neu) / 1000, 1)} s` : t('Versatz {s} s', { s: zahl(0, 1) });
    this.akt = -1;
  }

  falschMenue(anker) {
    const sync = this.daten.art === 'sync';
    menue(anker, [
      { titel: t('Was stimmt nicht?') },
      { text: t('Falsches Lied oder falsche Fassung'), unter: t('Verwerfen, nie wieder holen – andere Treffer zeigen'), svg: icon('tauschen', 18), aktion: async () => {
        if (await versuche(() => api.post(`/admin/liedtext/${this.id}/falsch`, { art: 'falsch' }))) {
          liedtextVergessen(this.id);
          liedtextBearbeiten(this.app, this.id, () => this.laden(this.trk, true), this.trk, true);
          this.laden(this.trk, true);
        }
      } },
      { text: t('Text stimmt, Zeiten laufen daneben'), unter: sync ? t('Gleichmäßig: Versatz ±. Laufen sie auseinander: neu mittippen') : t('Zeiten mittippen'), svg: icon('mittippen', 18), aktion: () => this.tippenStarten() },
      { text: t('Ohne Gesang'), unter: t('Instrumental – nicht mehr suchen'), svg: icon('liedtext', 18), aktion: async () => { if (await versuche(() => api.post(`/admin/liedtext/${this.id}/falsch`, { art: 'ohne' }), t('Als „ohne Gesang“ markiert'))) this.laden(this.trk, true); } },
      { text: t('Lieber gar keinen Text'), unter: t('Entfernen und nicht mehr suchen'), svg: icon('zu', 18), aktion: async () => { if (await versuche(() => api.post(`/admin/liedtext/${this.id}/falsch`, { art: 'aus' }), t('Liedtext entfernt'))) this.laden(this.trk, true); } },
    ]);
  }

  // ---- Zeiten mittippen: Titel läuft, bei jedem Zeilenanfang Leertaste (oder „Jetzt“) ----
  tippenStarten() {
    const d = this.daten;
    const zeilen = (d.art === 'sync' ? d.zeilen.map((z) => z[1]) : d.text.split('\n')).map((z) => z.trim()).filter(Boolean);
    if (!zeilen.length) return;
    this.tippen = { zeilen, zeiten: [], i: 0 };
    this.p.springen(0);
    if (!this.p.spielt) this.p.umschalten?.();
    this.zeichnen();
  }

  tippenHtml() {
    const tp = this.tippen;
    const fertig = tp.i >= tp.zeilen.length;
    return `<div class="lt-tippen-kopf"><b>${t('Zeiten mittippen')}</b><span>${fertig ? t('Alle Zeilen getippt.') : t('Bei jedem Zeilenanfang Leertaste drücken oder „Jetzt“ tippen. Zeile {i} von {n}.', { i: tp.i + 1, n: tp.zeilen.length })}</span></div>
      <div class="lt-scroll${this.gross ? ' gross' : ''}" data-lt-scroll data-tippen><div class="lt-zeilen">${tp.zeilen.map((z, i) => `<div class="lz ${i < tp.i ? 'vorbei' : i === tp.i ? 'akt' : 'kommt'}" style="--f:0%">${i < tp.i ? `<small class="lt-zeit">${dauer(tp.zeiten[i])}</small>` : ''}${h(z)}</div>`).join('')}</div></div>
      <div class="lt-fuss lt-tippen-fuss"><button type="button" class="btn" data-lt="tipp" ${fertig ? 'disabled' : ''}>${icon('mittippen', 16)}<span>${t('Jetzt')}</span></button>
        <button type="button" class="btn btn-zweit" data-lt="tipp-zurueck" ${tp.i ? '' : 'disabled'}>${t('Eine zurück')}</button>
        <span class="lt-fuss-r"><button type="button" class="btn btn-zweit" data-lt="tipp-ab">${t('Abbrechen')}</button>
        <button type="button" class="btn" data-lt="tipp-fertig" ${fertig ? '' : 'disabled'}>${icon('haken', 16)}<span>${t('Speichern')}</span></button></span></div>`;
  }

  tippeZeile() {
    const tp = this.tippen;
    if (!tp || tp.i >= tp.zeilen.length) return;
    tp.zeiten.push(Math.max(0, Math.round((this.p.anzeigeZeit || 0) * 1000) - 150));   // Reaktionszeit grob abziehen
    document.activeElement?.blur?.();
    tp.i++;
    this.zeichnen();
  }

  tippenRollen() {
    const sc = this.box.querySelector('[data-lt-scroll]');
    const el = sc?.querySelector('.lz.akt');
    if (el) sc.scrollTop = el.offsetTop - sc.clientHeight * 0.36;
  }

  async tippenSpeichern() {
    const tp = this.tippen;
    const lrc = tp.zeilen.map((z, i) => { const ms = tp.zeiten[i]; return `[${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 10)).padStart(2, '0')}] ${z}`; }).join('\n');
    if (await versuche(() => api.put(`/admin/liedtext/${this.id}`, { text: lrc, gesperrt: false }), t('Zeiten gespeichert'))) {
      this.tippen = null;
      this.laden(this.trk, true);
    }
  }
}

/* ---------- Bearbeiten (Dialog) ---------- */

const lrcAus = (d) => (d.art === 'sync' ? d.zeilen.map(([ms, z]) => `[${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 10)).padStart(2, '0')}] ${z}`).join('\n') : d.text || '');

/** Liedtext bearbeiten: Text (LRC), Sperre, Treffer bei LRCLIB, vorige Fassung. treffer: gleich bei LRCLIB suchen */
export async function liedtextBearbeiten(app, id, nachher = () => {}, trk = null, treffer = false) {
  let d;
  try { d = await api.get(`/admin/liedtext/${id}`); } catch (e) { toast(e.message, 'fehler'); return; }
  const info = d.track || {};
  const r = await dialog({
    titel: t('Liedtext bearbeiten'),
    breit: true,
    inhalt: `<div class="lt-ed">
      <div class="lt-ed-kopf"><div><b>${h(info.titel || trk?.titel || '')}</b><small>${h([info.kuenstler, info.album, info.dauer_s ? dauer(info.dauer_s * 1000) : ''].filter(Boolean).join(' · '))}</small></div><span data-ed-chip></span></div>
      <textarea name="text" class="lt-ed-text" spellcheck="false" rows="12" placeholder="${h(t('[00:12.50] Erste Zeile …  – mit Zeitstempeln synchron, ohne als Text zum Mitlesen'))}"></textarea>
      <label class="lt-check"><input type="checkbox" name="gesperrt" ${d.gesperrt ? 'checked' : ''}><span><b>${t('Gesperrt')}</b> – ${t('kein Einlesen und kein Abruf überschreibt diesen Text')}</span></label>
      <div class="lt-ed-zeile">
        <button type="button" class="btn btn-zweit btn-klein" data-ed="suchen">${icon('suche', 15)}<span>${t('Andere bei LRCLIB suchen')}</span></button>
        <button type="button" class="btn btn-zweit btn-klein" data-ed="zurueck" ${d.vorher ? '' : 'hidden'}>${icon('verlauf', 15)}<span>${t('Vorige Fassung wiederherstellen')}</span></button>
        ${d.abgelehnt ? `<small class="lt-ed-abg">${tn(d.abgelehnt, '1 LRCLIB-Eintrag abgelehnt', '{n} LRCLIB-Einträge abgelehnt')}</small>` : ''}
      </div>
      <div class="lt-ed-treffer" data-ed-treffer hidden></div>
      <p class="hinweis lt-ed-hinweis">${t('Zeiten mittippen geht im Text-Bereich von „Läuft gerade“, während der Titel läuft.')}</p></div>`,
    knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: t('Speichern'), wert: 'ok' }],
    beimOeffnen: (dlg) => {
      const ta = dlg.querySelector('textarea');
      const chip = dlg.querySelector('[data-ed-chip]');
      const fuellen = (x) => {
        d = x;
        ta.value = x.roh && (x.art === 'sync' || x.art === 'text') ? x.roh : '';
        chip.innerHTML = x.art === 'sync' || x.art === 'text'
          ? `<span class="lt-chip ${x.unsicher ? 'warn' : x.art === 'sync' ? 'gut' : ''}"><i></i>${x.unsicher ? t('vielleicht falsch') : x.art === 'sync' ? t('synchron') : t('ohne Zeiten')} · ${h((QUELLE[x.quelle] || (() => x.quelle))())}</span>`
          : `<span class="lt-chip"><i></i>${x.art === 'ohne' ? t('ohne Gesang') : t('kein Text')}</span>`;
        dlg.querySelector('[data-ed="zurueck"]').hidden = !x.vorher;
      };
      fuellen(d);
      const box = dlg.querySelector('[data-ed-treffer]');
      const suchen = async (q = '') => {
        box.hidden = false;
        box.innerHTML = '<div class="lade" style="margin:10px auto"></div>';
        try {
          const r2 = await api.get(`/admin/liedtext/${id}/treffer${q ? `?q=${encodeURIComponent(q)}` : ''}`);
          box.innerHTML = `<div class="lt-ed-suche" data-ed-q><input type="search" class="einst-feld" placeholder="${h(t('Andere Suche, z. B. Künstler und Titel'))}" value="${h(q)}"><button type="button" class="btn btn-zweit btn-klein" data-ed-los>${t('Suchen')}</button></div>
            ${r2.treffer.length ? r2.treffer.map((x) => `<div class="lt-treffer">
              <div class="lt-treffer-tx"><b>${h(x.titel)}</b><small>${h([x.kuenstler, x.album].filter(Boolean).join(' · '))}</small>
                <span class="lt-treffer-meta">${x.synchron ? `<span class="lt-chip gut"><i></i>${t('synchron')}</span>` : x.instrumental ? `<span class="lt-chip"><i></i>${t('ohne Gesang')}</span>` : `<span class="lt-chip"><i></i>${t('ohne Zeiten')}</span>`}
                ${x.abweichung_s === null ? '' : `<span class="lt-abw${Math.abs(x.abweichung_s) <= 2 ? ' gut' : ''}">${x.abweichung_s === 0 ? t('Dauer passt') : t('Dauer {s} s', { s: `${x.abweichung_s > 0 ? '+' : '−'}${zahl(Math.abs(x.abweichung_s))}` })}</span>`}</span>
                ${x.vorschau ? `<q>${h(x.vorschau)}</q>` : ''}</div>
              <button type="button" class="btn btn-klein" data-nehmen="${x.id}">${t('Nehmen')}</button></div>`).join('') : `<p class="hinweis">${t('Keine (weiteren) Treffer bei LRCLIB.')}</p>`}`;
          const feld = box.querySelector('[data-ed-q] input');
          box.querySelector('[data-ed-los]').addEventListener('click', () => suchen(feld.value.trim()));
          feld.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); suchen(feld.value.trim()); } });
        } catch (e) { box.innerHTML = `<p class="hinweis">${h(e.message)}</p>`; }
      };
      dlg.querySelector('[data-ed="suchen"]').addEventListener('click', () => suchen());
      dlg.querySelector('[data-ed="zurueck"]').addEventListener('click', async () => { const x = await versuche(() => api.post(`/admin/liedtext/${id}/zurueck`), t('Vorige Fassung wiederhergestellt')); if (x && x !== true) { fuellen(x); liedtextVergessen(id); nachher(); } });
      box.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-nehmen]');
        if (!b) return;
        b.disabled = true;
        const x = await versuche(() => api.post(`/admin/liedtext/${id}/nehmen`, { lrclib_id: Number(b.dataset.nehmen) }), t('Liedtext übernommen'));
        if (x && x !== true) { fuellen(x); box.hidden = true; liedtextVergessen(id); nachher(); } else b.disabled = false;
      });
      if (treffer) suchen();
    },
  });
  if (!r || r.wert !== 'ok') return;
  const text = String(r.form.get('text') || '').trim();
  const gesperrt = r.form.get('gesperrt') === 'on';
  if (!text) return;
  if (text === (d.roh || '').trim() && gesperrt === !!d.gesperrt) return;
  if (text === (d.roh || '').trim()) await versuche(() => api.post(`/admin/liedtext/${id}/einstellen`, { gesperrt }), t('Gespeichert'));
  else await versuche(() => api.put(`/admin/liedtext/${id}`, { text, gesperrt }), t('Liedtext gespeichert'));
  liedtextVergessen(id);
  nachher();
}

/* ---------- Verwaltung › Liedtexte ---------- */

const FILTER = [['pruefen', () => t('Prüfen')], ['fehlt', () => t('Fehlen')], ['text', () => t('Ohne Zeiten')], ['sync', () => t('Synchron')], ['ohne', () => t('Ohne Gesang / keiner')]];

export async function liedtextVerwaltung({ app, ziel, signal }, tabs) {
  const q0 = new URLSearchParams(location.search);
  let filter = FILTER.some(([f]) => f === q0.get('filter')) ? q0.get('filter') : 'pruefen';
  let seite = 0;
  const zeichnen = async () => {
    let r;
    try { r = await api.get(`/admin/liedtexte?filter=${filter}&seite=${seite}`, { signal }); } catch (e) { if (e.name !== 'AbortError') ziel.innerHTML = tabs('/verwaltung') + `<p class="hinweis">${h(e.message)}</p>`; return; }
    const z = r.zahlen;
    const job = z.job || {};
    const balken = z.titel ? [['sync', z.sync], ['text', z.text], ['ohne', z.ohne], ['fehlt', z.fehlt]].map(([k, n]) => `<i class="${k}" style="flex:${n}"></i>`).join('') : '';
    const status = (x) => x.art === 'keiner' ? `<span class="lt-chip"><i></i>${x.gesucht ? t('nicht gefunden') : t('fehlt')}</span>`
      : x.unsicher ? `<span class="lt-chip warn" title="${h(x.gruende.map((g) => (GRUND[g] || (() => g))()).join(', '))}"><i></i>${t('vielleicht falsch')}</span>`
        : x.art === 'sync' ? `<span class="lt-chip gut"><i></i>${t('synchron')}</span>` : x.art === 'text' ? `<span class="lt-chip"><i></i>${t('ohne Zeiten')}</span>`
          : `<span class="lt-chip"><i></i>${x.art === 'ohne' ? t('ohne Gesang') : t('kein Text')}</span>`;
    ziel.innerHTML = tabs('/verwaltung') + `<div class="seiten-kopf"><div><h1>${t('Liedtexte')}</h1><div class="unter">${z.anteil === null ? '' : t('{p} % der Titel haben einen Text oder sind als „ohne Gesang“ markiert', { p: zahl(z.anteil) })}</div></div>
        <button type="button" class="btn" data-alle>${icon('suche', 17)}<span>${t('Fehlende jetzt suchen')}</span></button></div>
      <div class="lt-v-stand glass-panel"><div class="lt-v-balken">${balken}</div>
        <div class="lt-v-legende"><span><i class="sync"></i>${t('synchron')} ${zahl(z.sync)}</span><span><i class="text"></i>${t('ohne Zeiten')} ${zahl(z.text)}</span><span><i class="ohne"></i>${t('ohne Gesang / keiner')} ${zahl(z.ohne)}</span><span><i class="fehlt"></i>${t('fehlen')} ${zahl(z.fehlt)}</span></div>
        ${job.laeuft ? `<p class="hinweis">${icon('verlauf', 14)} ${t('Läuft gerade: {a} von {g} geprüft, {f} gefunden', { a: zahl(job.geprueft || 0), g: zahl(job.gesamt || 0), f: zahl(job.gefunden || 0) })}</p>` : job.hinweis ? `<p class="hinweis">${h(job.hinweis)}</p>` : ''}</div>
      <div class="filterleiste lt-v-filter">${FILTER.map(([f, n]) => `<button type="button" class="pille${f === filter ? ' an' : ''}" data-f="${f}">${n()}${f === 'pruefen' && z.pruefen ? ` <span class="vwu-zahl">${zahl(z.pruefen)}</span>` : ''}</button>`).join('')}</div>
      ${r.titel.length ? `<div class="lt-v-liste">${r.titel.map((x) => `<div class="lt-v-zeile" data-id="${x.id}">
          <div class="tx"><b>${h(x.titel)}</b><small>${h(x.kuenstler)} · <a href="/alben/${x.album_id}" data-link>${h(x.album)}</a></small></div>${status(x)}
          <span class="lt-v-k">${x.art === 'keiner' || x.art === 'aus' ? `<button type="button" class="btn btn-zweit btn-klein" data-holen="${x.id}">${t('Suchen')}</button>` : ''}
          ${x.unsicher ? `<button type="button" class="btn btn-zweit btn-klein" data-passt="${x.id}">${icon('haken', 14)}<span>${t('Passt')}</span></button>` : ''}
          <button type="button" class="btn btn-zweit btn-klein" data-bearb="${x.id}">${icon('stift', 14)}<span>${t('Bearbeiten')}</span></button></span></div>`).join('')}</div>
        <div class="lt-v-seiten">${seite ? `<button type="button" class="btn btn-zweit btn-klein" data-seite="-1">${t('‹ Zurück')}</button>` : ''}${r.titel.length === 100 ? `<button type="button" class="btn btn-zweit btn-klein" data-seite="1">${t('Weiter ›')}</button>` : ''}</div>`
        : `<p class="vwu-leer">${icon('haken', 16)} ${filter === 'pruefen' ? t('Nichts zu prüfen.') : t('Keine Titel in dieser Ansicht.')}</p>`}`;
    history.replaceState(history.state || {}, '', `/verwaltung/liedtexte${filter !== 'pruefen' ? `?filter=${filter}` : ''}`);
    if (job.laeuft) setTimeout(() => { if (!signal.aborted && ziel.isConnected) zeichnen(); }, 5000);
  };
  ziel.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-f]');
    if (f) { filter = f.dataset.f; seite = 0; zeichnen(); return; }
    const s = e.target.closest('[data-seite]');
    if (s) { seite = Math.max(0, seite + Number(s.dataset.seite)); zeichnen(); return; }
    if (e.target.closest('[data-alle]')) { if (await versuche(() => api.post('/admin/liedtexte/holen', { alle: true }), t('Suche läuft im Hintergrund'))) setTimeout(zeichnen, 1500); return; }
    const hl = e.target.closest('[data-holen]');
    if (hl) { hl.disabled = true; if (await versuche(() => api.post('/admin/liedtexte/holen', { track_ids: [Number(hl.dataset.holen)] }), t('Wird gesucht'))) setTimeout(zeichnen, 2500); return; }
    const p = e.target.closest('[data-passt]');
    if (p) { if (await versuche(() => api.post(`/admin/liedtext/${p.dataset.passt}/einstellen`, { geprueft: true }))) zeichnen(); return; }
    const b = e.target.closest('[data-bearb]');
    if (b) liedtextBearbeiten(app, Number(b.dataset.bearb), zeichnen);
  }, { signal });
  await zeichnen();
}
