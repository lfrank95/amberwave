// Amberwave OS: Musik von einem USB-Stick übernehmen, der am Gerät steckt.
// Der Gerätedienst zählt den Stick (nur lesend eingehängt) und kopiert die Musik in den Musikordner; danach liest
// Amberwave ein (Erkennung über Tags, ohne Anhaltspunkt am Klang) – oder bei Durcheinander: Sortier-Assistent.
//  • usbPanel: Karte oben in Verwaltung › Bibliothek
//  • usbBeobachten: Hinweis für Admins irgendwo in der App, sobald ein Stick mit Musik steckt
import { api, versuche } from './api.js';
import { h, icon, groesse, zahl, toast, bestaetigen } from './ui.js';
import { t, tn } from './i18n.js';

const GEZEIGT = 'aw-usb-gezeigt';

function stickName(s) {
  return s.label || s.modell || t('USB-Stick');
}

export function usbPanel(app, box, signal) {
  if (!box || !app.ich.app?.os) return;
  let stand = null;
  let timer = null;
  let ende = null;   // Meldung nach der Kopie
  signal?.addEventListener('abort', () => clearTimeout(timer));

  const laden = async () => {
    clearTimeout(timer);
    const r = await api.get('/admin/geraet/usb', { signal }).catch(() => null);
    if (signal?.aborted) return;
    if (r) {
      const vorher = stand?.kopie?.stand;
      stand = r;
      if (vorher === 'laeuft' && r.kopie?.stand !== 'laeuft') ende = r.kopie;
    }
    zeichnen();
    timer = setTimeout(laden, stand?.kopie?.stand === 'laeuft' ? 1500 : 6000);
  };

  const zeichnen = () => {
    const k = stand?.kopie || {};
    // ein gerade übernommener Stick steckt meist noch – nicht gleich wieder zum Übernehmen anbieten
    const sticks = (stand?.sticks || []).filter((s) => s.lesbar && s.dateien > 0 && !(k.stand === 'fertig' && k.uuid === s.uuid));
    let html = '';
    if (k.stand === 'laeuft') {
      const p = Math.min(100, Math.round(((k.bytes || 0) / Math.max(1, k.bytes_gesamt || 1)) * 100));
      html = `<div class="usb-karte">
        <div class="usb-kopf">${icon('download', 20)}<div><b>${t('Kopiere vom USB-Stick „{name}“', { name: h(k.label || t('USB-Stick')) })}</b>
          <small>${t('{n} von {gesamt} Musikdateien · {kopiert} von {alles}', { n: zahl(k.dateien || 0), gesamt: zahl(k.gesamt || 0), kopiert: groesse(k.bytes || 0), alles: groesse(k.bytes_gesamt || 0) })}</small></div>
          <button type="button" class="btn btn-zweit btn-klein" data-usb-abbrechen>${t('Abbrechen')}</button></div>
        <div class="usb-balken"><i style="width:${Math.max(2, p)}%"></i></div>
        <small class="usb-datei" title="${h(k.aktuell || '')}">${h(k.aktuell || '')}</small>
        <p class="hinweis">${t('Stick bitte nicht abziehen. Danach liest Amberwave die Musik ein und erkennt sie.')}</p></div>`;
    } else if (ende) {
      const gut = ende.stand === 'fertig';
      const danach = ende.danach || stand?.kopie?.danach;
      const text = !gut ? (ende.stand === 'abgebrochen' ? t('Abgebrochen – die Teilkopie wurde wieder entfernt.') : t('Kopieren hat nicht geklappt ({grund}).', { grund: h(ende.fehler || '?') }))
        : ende.art === 'sortieren'
          ? (danach === 'analyse' ? t('Die Dateien liegen im Eingang des Sortier-Assistenten, die Analyse am Klang läuft (Bereich „Unsortiert“).') : t('Die Dateien liegen im Eingang des Sortier-Assistenten (Bereich „Unsortiert“).'))
          : t('Liegt jetzt in „{ordner}“ und wird eingelesen. Erkannt wird über die Tags, ohne Anhaltspunkt am Klang (AcoustID).', { ordner: h(ende.ordner || '') });
      html = `<div class="usb-karte ${gut ? 'usb-gut' : 'usb-fehler'}">
        <div class="usb-kopf">${icon(gut ? 'haken' : 'warnung', 20)}<div><b>${gut ? tn(ende.dateien || 0, '1 Musikdatei vom Stick übernommen', '{n} Musikdateien vom Stick übernommen') : t('USB-Stick')}</b>
          <small>${text}${ende.sicher_entfernen ? ' ' + t('Der Stick kann jetzt abgezogen werden.') : ''}</small></div>
          <button type="button" class="btn-ico" data-usb-zu aria-label="${t('Schließen')}">${icon('zu', 16)}</button></div></div>`;
    }
    if (k.stand !== 'laeuft') {
      html += sticks.map((s) => `<div class="usb-karte">
        <div class="usb-kopf">${icon('ordner', 20)}<div><b>${t('USB-Stick „{name}“ steckt am Gerät', { name: h(stickName(s)) })}</b>
          <small>${tn(s.dateien, '1 Musikdatei', '{n} Musikdateien')} · ${tn(s.ordner, 'in 1 Ordner', 'in {n} Ordnern')} · ${groesse(s.bytes)}</small></div></div>
        <div class="usb-knoepfe">
          <button type="button" class="btn btn-klein" data-usb-los="${h(s.uuid)}" data-art="bibliothek">${t('In die Bibliothek übernehmen')}</button>
          <button type="button" class="btn btn-zweit btn-klein" data-usb-los="${h(s.uuid)}" data-art="sortieren" title="${h(t('Für einen Haufen loser Dateien ohne Ordnung: jede Datei wird am Klang erkannt und zu Alben sortiert'))}">${t('Durcheinander – erst sortieren')}</button>
        </div>
        <p class="hinweis">${t('Kopiert wird – der Stick bleibt unverändert. Ordner mit Alben: „In die Bibliothek übernehmen“ (Tags, zur Not AcoustID). Lose Dateien ohne Ordnung: „erst sortieren“.')}</p></div>`).join('');
    }
    box.innerHTML = html;
    box.hidden = !html;
  };

  box.addEventListener('click', async (e) => {
    const los = e.target.closest('[data-usb-los]');
    if (los) {
      const s = (stand?.sticks || []).find((x) => x.uuid === los.dataset.usbLos);
      if (los.dataset.art === 'sortieren' && !stand?.erkennung) {
        toast(t('Für die Erkennung am Klang wird ein AcoustID-Schlüssel gebraucht (Einstellungen → Dienste, kostenlos bei acoustid.org).'), 'fehler', 7000);
        return;
      }
      los.disabled = true;
      ende = null;
      const r = await versuche(() => api.post('/admin/geraet/usb-uebernehmen', { uuid: los.dataset.usbLos, art: los.dataset.art }));
      if (r) toast(t('Kopiere {n} vom Stick …', { n: tn(s?.dateien || 0, '1 Musikdatei', '{n} Musikdateien') }));
      laden();
      return;
    }
    if (e.target.closest('[data-usb-abbrechen]')) {
      if (!(await bestaetigen(t('Kopieren abbrechen?'), t('Was schon kopiert ist, wird wieder entfernt. Der Stick bleibt unverändert.'), t('Kopieren abbrechen'), true))) return;
      await versuche(() => api.post('/admin/geraet/usb-abbrechen', {}));
      laden();
      return;
    }
    if (e.target.closest('[data-usb-zu]')) { ende = null; zeichnen(); }
  });

  laden();
}

/** Admins auf Amberwave OS: kurzer Hinweis, wenn ein Stick mit Musik eingesteckt wird (einmal je Stick und Sitzung) */
export function usbBeobachten(app) {
  if (!app.ich.app?.os || app.ich.user?.rolle !== 'admin') return;
  let gezeigt;
  try { gezeigt = new Set(JSON.parse(sessionStorage.getItem(GEZEIGT) || '[]')); } catch (e) { gezeigt = new Set(); }
  const pruefen = async () => {
    if (document.visibilityState === 'visible' && !location.pathname.startsWith('/verwaltung/bibliothek')) {
      const r = await api.get('/admin/geraet/usb').catch(() => null);
      for (const s of r?.sticks || []) {
        if (!s.lesbar || !s.dateien || gezeigt.has(s.uuid) || r.kopie?.stand === 'laeuft') continue;
        gezeigt.add(s.uuid);
        try { sessionStorage.setItem(GEZEIGT, JSON.stringify([...gezeigt])); } catch (e) { /* egal */ }
        toast(t('USB-Stick „{name}“ mit Musik erkannt', { name: stickName(s) }), 'info', 12000, {
          unter: `${tn(s.dateien, '1 Musikdatei', '{n} Musikdateien')} · ${groesse(s.bytes)}`,
          knopf: { text: t('Übernehmen …'), aktion: () => app.navigieren('/verwaltung/bibliothek') },
        });
      }
    }
    setTimeout(pruefen, 15000);
  };
  setTimeout(pruefen, 5000);
}
