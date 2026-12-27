// Amberwave OS: SABnzbd und Prowlarr auf dem Gerät (Einstellungen › Usenet & Indexer).
// Einschalten lädt beide Container; Amberwave richtet sich selbst darauf ein. Übrig bleiben zwei Dinge zum Eintragen:
// der Usenet-Zugang (geht an SABnzbd, wird vorher getestet) und die Indexer (aus der Liste von Prowlarr, nur Schlüssel).
import { api, versuche } from './api.js';
import { h, icon, dialog, bestaetigen, toast } from './ui.js';
import { t, tn } from './i18n.js';

/** Dialog, der erst schließt, wenn pruefen(FormData) geklappt hat (Fehler bleiben im Dialog stehen) */
function pruefDialog({ titel, inhalt, knopf, pruefen, beimOeffnen }) {
  let ergebnis = null;
  return dialog({
    titel, inhalt, breit: true,
    knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: knopf, wert: 'ok' }],
    beimOeffnen: (el) => {
      const form = el.querySelector('form');
      const meldung = el.querySelector('[data-osdl-meldung]');
      let frei = false;
      el.addEventListener('submit', async (e) => {
        if (frei || e.submitter?.value === 'abbrechen' || !form.reportValidity()) return;
        e.preventDefault();
        e.stopPropagation();
        const k = e.submitter || el.querySelector('[data-haupt]');
        if (k.disabled) return;
        k.disabled = true;
        const text = k.textContent;
        k.textContent = t('Prüfe …');
        meldung.hidden = true;
        try {
          ergebnis = await pruefen(new FormData(form));
          frei = true;
          form.requestSubmit(k);
        } catch (err) {
          meldung.textContent = err.message;
          meldung.hidden = false;
        } finally {
          k.disabled = false;
          k.textContent = text;
        }
      }, true);
      beimOeffnen?.(el);
    },
  }).then((r) => (r ? ergebnis : null));
}

export function osDownloadsPanel(app, box, signal, beiAenderung) {
  if (!box || !app.ich.app?.os) return;
  let s = null;
  let timer = null;
  signal?.addEventListener('abort', () => clearTimeout(timer));

  const laden = async () => {
    clearTimeout(timer);
    const r = await api.get('/admin/geraet/downloads', { signal }).catch((e) => ({ fehlerText: e.message }));
    if (signal?.aborted) return;
    const vorher = s?.stand;
    s = r;
    zeichnen();
    if (vorher && vorher !== 'laeuft' && s.stand === 'laeuft') beiAenderung?.();   // Standard-Client/-Suche zeigen jetzt aufs Gerät
    if (['laedt', 'startet'].includes(s.stand)) timer = setTimeout(laden, 2000);
  };

  const zeile = (titel, unter, knoepfe) => `<div class="dla-zeile"><div class="dla-text"><span class="dla-name">${titel}</span><small>${unter}</small></div><span></span><span class="dla-knoepfe">${knoepfe}</span></div>`;

  const zeichnen = () => {
    if (!box.isConnected) return;
    if (s?.fehlerText) { box.innerHTML = `<div class="einst-karte"><p class="dl-anbieter-fehler">${h(s.fehlerText)}</p></div>`; return; }
    const kopf = `<h2><span>${t('Downloads auf diesem Gerät')}</span>${s.stand === 'laeuft' ? `<span class="einst-chip gut">${t('läuft')}</span>` : ''}</h2>`;
    if (s.stand === 'veraltet') {
      box.innerHTML = `<div class="einst-karte osdl">${kopf}
        <p class="einst-karten-hinweis">${t('SABnzbd und Prowlarr lassen sich auf diesem Gerät zuschalten – dafür braucht das Gerät aber einmal eine Neuinstallation mit dem aktuellen USB-Ersteller. Dabei „Bibliothek, Konten und Einstellungen behalten“ angehakt lassen, dann bleibt alles da. Ältere Geräte können ihre Systemdateien noch nicht selbst aktualisieren; ab dann kommen solche Neuerungen mit dem normalen Update.')}</p></div>`;
      return;
    }
    if (s.stand === 'aus' || (s.stand === 'fehler' && !s.an)) {
      box.innerHTML = `<div class="einst-karte osdl" data-k="geraet_downloads">${kopf}
        <p class="einst-karten-hinweis">${t('Kein eigener Server mit SABnzbd und Prowlarr? Amberwave OS bringt beide mit – fertig eingerichtet und nur auf diesem Gerät erreichbar, nicht im Heimnetz. Danach trägst du nur noch deinen Usenet-Zugang und deine Indexer ein.')}</p>
        ${s.fehler ? `<p class="dl-anbieter-fehler">${h(t('Letzter Versuch ging schief: {grund}', { grund: s.fehler }))}</p>` : ''}
        <div class="osdl-los"><button type="button" class="btn" data-osdl-an>${icon('holen', 16)}<span>${t('SABnzbd und Prowlarr einschalten')}</span></button>
        <small>${t('Lädt einmalig etwa 300 MB aus dem Internet.')}</small></div></div>`;
      return;
    }
    if (s.stand === 'laedt' || s.stand === 'startet') {
      box.innerHTML = `<div class="einst-karte osdl">${kopf}
        <p class="einst-karten-hinweis">${s.stand === 'laedt' ? t('SABnzbd und Prowlarr werden geladen …') : t('SABnzbd und Prowlarr starten …')}</p>
        <div class="usb-balken osdl-balken"><i style="width:${Math.max(3, s.prozent || 0)}%"></i></div></div>`;
      return;
    }
    if (s.stand === 'fehler') {
      box.innerHTML = `<div class="einst-karte osdl">${kopf}
        <p class="dl-anbieter-fehler">${h(s.fehler === 'antwortet_nicht' ? t('SABnzbd oder Prowlarr antwortet nicht. Ein zweiter Versuch hilft oft – sonst Gerät neu starten.') : t('Einschalten ging schief: {grund}', { grund: s.fehler || '?' }))}</p>
        <div class="osdl-los"><button type="button" class="btn" data-osdl-an>${t('Noch einmal versuchen')}</button><button type="button" class="btn btn-zweit" data-osdl-aus>${t('Ausschalten')}</button></div></div>`;
      return;
    }
    const sv = s.server || [];
    const ix = s.indexer || [];
    const serverHtml = s.server_fehler ? `<p class="dl-anbieter-fehler">${h(s.server_fehler)}</p>` : sv.length
      ? sv.map((x) => zeile(h(x.host), [x.benutzer ? h(x.benutzer) : '', tn(x.verbindungen, '1 Verbindung', '{n} Verbindungen'), x.ssl ? 'SSL' : t('ohne SSL'), t('Port {port}', { port: x.port })].filter(Boolean).join(' · '),
        `<button type="button" class="btn btn-zweit btn-klein" data-osdl-server="${h(x.name)}">${t('Bearbeiten')}</button><button type="button" class="btn-ico" data-osdl-server-weg="${h(x.name)}" title="${h(t('Entfernen'))}" aria-label="${h(t('Entfernen'))}">${icon('muell', 16)}</button>`)).join('')
      : `<p class="osdl-leer">${t('Noch kein Zugang – ohne ihn lädt SABnzbd nichts.')}</p>`;
    const indexerHtml = s.indexer_fehler ? `<p class="dl-anbieter-fehler">${h(s.indexer_fehler)}</p>` : ix.length
      ? ix.map((x) => zeile(h(x.name), h(x.url || ''), `<button type="button" class="btn-ico" data-osdl-indexer-weg="${x.id}" title="${h(t('Entfernen'))}" aria-label="${h(t('Entfernen'))}">${icon('muell', 16)}</button>`)).join('')
      : `<p class="osdl-leer">${t('Noch kein Indexer – ohne ihn findet die Suche nichts.')}</p>`;
    const fertig = sv.length && ix.length;
    box.innerHTML = `<div class="einst-karte osdl" data-k="geraet_downloads">${kopf}
      <p class="einst-karten-hinweis">${fertig ? t('Alles eingerichtet: Suchen und Laden geht über SABnzbd und Prowlarr auf diesem Gerät.') : t('Zwei Dinge fehlen noch, dann ist alles eingerichtet:')}${s.verknuepft ? '' : ' ' + t('Achtung: Der Standard-Downloadclient zeigt gerade nicht auf dieses Gerät.')}</p>
      <div class="osdl-schritt"><h3><span class="osdl-nr ${sv.length ? 'ok' : ''}">${sv.length ? icon('haken', 14) : '1'}</span>${t('Usenet-Zugang')}${sv.length ? '' : `<button type="button" class="btn btn-klein" data-osdl-server="">${t('Eintragen')}</button>`}</h3>
        <p class="hinweis">${t('Die Zugangsdaten deines Usenet-Anbieters (Serveradresse, Benutzername, Passwort). Sie gehen direkt an SABnzbd auf diesem Gerät.')}</p>
        <div class="dla-liste">${serverHtml}</div></div>
      <div class="osdl-schritt"><h3><span class="osdl-nr ${ix.length ? 'ok' : ''}">${ix.length ? icon('haken', 14) : '2'}</span>${t('Indexer')}<button type="button" class="btn btn-klein ${ix.length ? 'btn-zweit' : ''}" data-osdl-indexer>${ix.length ? t('+ Indexer') : t('Hinzufügen')}</button></h3>
        <p class="hinweis">${t('Die Suchseiten, bei denen du ein Konto hast – aus der Liste von Prowlarr wählen, API-Schlüssel eintragen, fertig.')}</p>
        <div class="dla-liste">${indexerHtml}</div></div>
      <div class="osdl-fuss"><button type="button" class="btn btn-zweit btn-klein" data-osdl-aus>${t('SABnzbd und Prowlarr ausschalten')}</button></div></div>`;
  };

  const serverDialog = async (name) => {
    const x = (s.server || []).find((v) => v.name === name) || { host: '', port: 563, ssl: true, benutzer: '', verbindungen: 8 };
    const neu = !name;
    const inhalt = `<div class="osdl-form">
      <label>${t('Serveradresse')}<input name="host" type="text" required value="${h(x.host)}" placeholder="news.anbieter.de" autocomplete="off" spellcheck="false"></label>
      <div class="osdl-reihe"><label>${t('Port')}<input name="port" type="number" min="1" max="65535" required value="${x.port || 563}"></label>
        <label>${t('Verbindungen')}<input name="verbindungen" type="number" min="1" max="100" required value="${x.verbindungen || 8}"></label></div>
      <label class="checkbox-zeile"><input type="checkbox" name="ssl" value="1" ${x.ssl ? 'checked' : ''}><span>${t('Verschlüsselt (SSL/TLS, meist Port 563)')}</span></label>
      <label>${t('Benutzername')}<input name="benutzer" type="text" value="${h(x.benutzer)}" autocomplete="off" spellcheck="false"></label>
      <label>${t('Passwort')}<input name="passwort" type="password" autocomplete="new-password" ${neu ? 'required' : ''} placeholder="${neu ? '' : h(t('gespeichert – leer lassen, um es zu behalten'))}"></label>
      <p class="hinweis">${t('Verbindungen: höchstens so viele, wie dein Tarif erlaubt. Nutzt noch jemand denselben Zugang, teilt ihr euch diese Zahl.')}</p>
      <p class="dl-anbieter-fehler" data-osdl-meldung hidden></p></div>`;
    const r = await pruefDialog({
      titel: neu ? t('Usenet-Zugang eintragen') : t('Usenet-Zugang bearbeiten'), inhalt, knopf: t('Prüfen und speichern'),
      pruefen: (f) => api.post('/admin/geraet/downloads-server', {
        alt: name || '', host: f.get('host').trim(), port: Number(f.get('port')), ssl: f.get('ssl') === '1', benutzer: f.get('benutzer').trim(),
        passwort: f.get('passwort'), verbindungen: Number(f.get('verbindungen')),
      }),
      beimOeffnen: (el) => {
        const port = el.querySelector('[name=port]');
        el.querySelector('[name=ssl]').addEventListener('change', (e) => { if (['119', '563'].includes(port.value)) port.value = e.target.checked ? '563' : '119'; });
      },
    });
    if (!r) return;
    toast(t('Usenet-Zugang gespeichert – Verbindung klappt.'));
    s.server = r.server;
    zeichnen();
  };

  let vorlagen = null;
  const indexerDialog = async () => {
    if (!vorlagen) {
      const r = await versuche(() => api.get('/admin/geraet/downloads/vorlagen', { signal }));
      if (!r) return;
      vorlagen = r.vorlagen;
    }
    const opt = (v, i) => `<option value="${i}">${h(v.name)}${v.allgemein ? ` – ${h(t('eigene Adresse'))}` : ''}</option>`;
    const inhalt = `<div class="osdl-form">
      <div class="osdl-wahl"><span>${t('Indexer')}</span><input name="suche" type="search" placeholder="${h(t('Suchen …'))}" autocomplete="off" aria-label="${h(t('Indexer suchen'))}" data-osdl-suche>
        <select name="vorlage" size="8" required aria-label="${h(t('Indexer'))}" data-osdl-vorlage>${vorlagen.map(opt).join('')}</select></div>
      <div data-osdl-felder></div>
      <p class="dl-anbieter-fehler" data-osdl-meldung hidden></p></div>`;
    const r = await pruefDialog({
      titel: t('Indexer hinzufügen'), inhalt, knopf: t('Prüfen und hinzufügen'),
      pruefen: (f) => {
        const v = vorlagen[Number(f.get('vorlage'))];
        if (!v) throw new Error(t('Bitte einen Indexer auswählen.'));
        const werte = Object.fromEntries(v.felder.map((x) => [x.name, (f.get('f_' + x.name) || '').trim()]));
        return api.post('/admin/geraet/downloads-indexer', { vorlage: v.schluessel, werte, name: v.allgemein ? (f.get('name') || '').trim() : '' });
      },
      beimOeffnen: (el) => {
        const sel = el.querySelector('[data-osdl-vorlage]');
        const felder = el.querySelector('[data-osdl-felder]');
        el.querySelector('[data-osdl-suche]').addEventListener('input', (e) => {
          const q = e.target.value.trim().toLowerCase();
          [...sel.options].forEach((o) => { o.hidden = !!q && !o.textContent.toLowerCase().includes(q); });
        });
        sel.addEventListener('change', () => {
          const v = vorlagen[Number(sel.value)];
          felder.innerHTML = !v ? '' : `${v.url ? `<p class="hinweis">${h(v.url)}</p>` : ''}
            ${v.allgemein ? `<label>${t('Name')}<input name="name" type="text" maxlength="80" placeholder="${h(t('z. B. Name des Indexers'))}"></label>` : ''}
            ${v.felder.map((x) => `<label>${h(x.label)}<input name="f_${h(x.name)}" ${x.geheim ? 'type="password" autocomplete="new-password"' : x.adresse ? 'type="url" placeholder="https://"' : 'type="text" autocomplete="off"'} required spellcheck="false"></label>${x.hilfe ? `<p class="hinweis">${h(x.hilfe)}</p>` : ''}`).join('')}
            ${v.felder.length ? '' : `<p class="hinweis">${t('Braucht keine Zugangsdaten.')}</p>`}`;
          felder.querySelector('input')?.focus();
        });
      },
    });
    if (!r) return;
    toast(t('Indexer hinzugefügt – Prowlarr hat ihn erreicht.'));
    s.indexer = r.indexer;
    zeichnen();
  };

  box.addEventListener('click', async (e) => {
    const k = (sel) => e.target.closest(sel);
    if (k('[data-osdl-an]')) {
      k('[data-osdl-an]').disabled = true;
      if (await versuche(() => api.post('/admin/geraet/downloads-an', {}))) { s = { ...s, stand: 'laedt', prozent: 0 }; zeichnen(); setTimeout(laden, 1500); }
      return;
    }
    if (k('[data-osdl-aus]')) {
      if (!(await bestaetigen(t('SABnzbd und Prowlarr ausschalten?'), t('Die Container werden entfernt. Usenet-Zugang, Indexer und schon geladene Dateien bleiben – beim Wieder-Einschalten ist alles gleich wieder da. Solange sie aus sind, sind Usenet-Downloads in Amberwave ausgeschaltet.'), t('Ausschalten'), true))) return;
      if (await versuche(() => api.post('/admin/geraet/downloads-aus', {}))) { await laden(); beiAenderung?.(); }
      return;
    }
    const sv = k('[data-osdl-server]');
    if (sv) { serverDialog(sv.dataset.osdlServer); return; }
    const svWeg = k('[data-osdl-server-weg]');
    if (svWeg) {
      if (!(await bestaetigen(t('Usenet-Zugang entfernen?'), t('SABnzbd vergisst den Zugang „{name}“.', { name: svWeg.dataset.osdlServerWeg }), t('Entfernen'), true))) return;
      const r = await versuche(() => api.post('/admin/geraet/downloads-server-weg', { name: svWeg.dataset.osdlServerWeg }));
      if (r) { s.server = r.server; zeichnen(); }
      return;
    }
    if (k('[data-osdl-indexer]')) { indexerDialog(); return; }
    const ixWeg = k('[data-osdl-indexer-weg]');
    if (ixWeg) {
      if (!(await bestaetigen(t('Indexer entfernen?'), t('Prowlarr vergisst diesen Indexer samt Schlüssel.'), t('Entfernen'), true))) return;
      const r = await versuche(() => api.post('/admin/geraet/downloads-indexer-weg', { id: Number(ixWeg.dataset.osdlIndexerWeg) }));
      if (r) { s.indexer = r.indexer; zeichnen(); }
    }
  });

  box.innerHTML = '<div class="lade"></div>';
  laden();
}
