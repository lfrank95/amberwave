// Einstellungen: eine Stelle für alles, was man einmal festlegt.
// Links die Bereiche (Persönlich für jedes Konto, Server nur für Admins), rechts je Einstellung eine Zeile:
// Name und kurze Erklärung links, Regler rechts. Persönliches wirkt sofort; Serverwerte sammeln sich in einer Leiste unten
// („2 Änderungen · Verwerfen · Speichern“) – auch über mehrere Bereiche hinweg. Am Handy: erst die Liste, dann der Bereich.
import { api, versuche } from './api.js';
import { h, icon, toast, dialog, bestaetigen, datum, datumZeit, groesse, initialen } from './ui.js';
import { t, tn, zahl, locale, region } from './i18n.js';
import { QUALITAETEN, LAUTHEIT_ZIELE } from './player.js';
import { LueckenlosMotor } from './lueckenlos.js';
import { exportListe } from './export.js';
import { geraetZeichnen } from './geraet.js';
import { connectEinstellungenZeichnen } from './connect.js';
import { nativ } from './nativ.js';
import { netzweg } from './netzweg.js';
import { direktEinrichten, tunnelEinrichten, lautheitPanel, raeumePanel, sicherungWiederherstellen } from './verwaltung.js';
import { symbolSvg, symbolVon, ausgangName, ausgangUnter, layoutKurz, lsVon, lsName, raumSvg } from './ausgaenge.js';
import { ausgaengeFenster } from './ausgaenge_fenster.js';
import { heimnetzZeichnen } from './heimnetz.js';
import { falzStatus, falzBericht, falzWahl, falzWahlSetzen } from './falz.js';
import { vstKarte } from './vstbrowser.js';
import { downloadAnbieterPanel } from './dl_anbieter.js';
import { osDownloadsPanel } from './os_downloads.js';
import { offline, offlineStufen, offlineAktuell, offlineWunsch } from './offline.js';
import { offlineAn, offlineQualitaetText } from './offline_ui.js';
import { android, androidJson, androidRufen } from './android.js';

// Seiten: eine Ebene, zehn Themen. „Für mich“ (jedes Konto) und „Server“ (nur Admins).
// Eine Seite besteht aus Teilen (den früheren Bereichen); jeder Teil hat seinen Geltungsbereich:
// nur dieses Gerät, dein Konto oder für alle. Gemischte Seiten zeigen ihn je Teil.
const SEITEN = [
  { id: 'klang', titel: t('Wiedergabe & Klang'), icon: 'play', text: t('Wie Musik auf diesem Gerät klingt – und was der Server dafür misst und bereitstellt.') },
  { id: 'ausgabe', titel: t('Ausgabe & Lautsprecher'), icon: 'surround', text: t('Soundkarte und Signalweg, Lautsprecher und Raum, eigene Plug-ins – alles für diesen PC.') },
  { id: 'offline', titel: t('Offline'), icon: 'download', text: t('Was dieses Gerät zum Hören ohne Netz speichert – und die Grenzen, die für alle gelten.') },
  { id: 'konto', titel: t('Konto'), icon: 'profil', text: t('Name, Bild, Passwort, Sprache und die Geräte, auf denen du angemeldet bist.') },
  { id: 'app', titel: t('Diese App'), icon: 'computer', text: t('Version und Updates, mit welchem Server die App spricht und wie sie sich auf diesem Gerät verhält.') },
  { id: 'bibliothek', titel: t('Bibliothek'), icon: 'alben', server: true, text: t('Was Amberwave mit deiner Sammlung selbst tut. Von Hand ausführen: Verwaltung › Bibliothek.') },
  { id: 'dienste', titel: t('Dienste & Downloads'), icon: 'schluessel', server: true, text: t('Woher Amberwave Daten holt und neue Musik lädt. Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt.') },
  { id: 'teilen', titel: t('Teilen & Heimnetz'), icon: 'connect', server: true, text: t('Auf Receivern und Fernsehern abspielen, andere Amberwave-Server koppeln.') },
  { id: 'zugang', titel: t('Zugang & Mail'), icon: 'start', server: true, text: t('Wie Geräte den Server erreichen – und wie er Mails verschickt.') },
  { id: 'system', titel: t('System'), icon: 'schild', server: true, text: t('Region, Sicherung und Updates, das Gerät selbst und was beim Start festgelegt ist.') },
  { id: 'geaendert', titel: t('Vom Standard abweichend'), icon: 'regler', server: true, versteckt: true, text: t('Server-Einstellungen, die in der App festgelegt wurden – jede lässt sich einzeln auf den Standard zurücksetzen.') },
];
const seiteVon = (id) => SEITEN.find((s) => s.id === id);
// Teile (frühere Bereiche): Seite, Geltung, ggf. Reiter (Ausgabe) und „Erweitert“ (zugeklappt)
const BEREICHE = [
  { id: 'wiedergabe', seite: 'klang', scope: 'geraet', titel: t('Wiedergabe'), icon: 'play' },
  { id: 'lautheit', seite: 'klang', scope: 'alle', titel: t('Lautheitsanalyse'), icon: 'tacho' },
  { id: 'raeume', seite: 'klang', scope: 'alle', titel: t('Räume für den Raumklang'), icon: 'surround' },
  { id: 'ausgabe', seite: 'ausgabe', tab: 'ausgabe', scope: 'geraet', titel: t('Ausgabe & Signalweg'), icon: 'surround', nurNativ: true },
  { id: 'lautsprecher', seite: 'ausgabe', tab: 'lautsprecher', scope: 'geraet', titel: t('Lautsprecher & Raum'), icon: 'anlage', nurNativ: true },
  { id: 'plugins', seite: 'ausgabe', tab: 'plugins', scope: 'geraet', titel: t('Plug-ins (VST3)'), icon: 'regler', nurNativ: true },
  { id: 'speichern', seite: 'offline', scope: 'geraet', titel: t('Auf diesem Gerät'), icon: 'download', nurOffline: true },
  { id: 'offline', seite: 'offline', scope: 'alle', titel: t('Grenzen für alle'), icon: 'download' },
  { id: 'konto', seite: 'konto', scope: 'konto', titel: t('Konto'), icon: 'profil' },
  { id: 'app', seite: 'app', scope: 'geraet', titel: t('Diese App'), icon: 'computer' },
  { id: 'bibliothek', seite: 'bibliothek', scope: 'alle', titel: t('Bibliothek'), icon: 'verlauf' },
  { id: 'dienste', seite: 'dienste', scope: 'alle', titel: t('Metadaten-Dienste'), icon: 'schluessel' },
  { id: 'downloads', seite: 'dienste', scope: 'alle', titel: t('Usenet & Indexer'), icon: 'holen' },
  { id: 'heimnetz', seite: 'teilen', scope: 'alle', titel: t('Geräte im Heimnetz'), icon: 'anlage', text: t('AV-Receiver, Fernseher und Streamer, die per DLNA abspielen. Sie erscheinen unter „Wiedergabe auf“ – Ein, Eingang und Lautstärke steuert Amberwave bei Denon/Marantz, Yamaha und Onkyo/Pioneer selbst.') },
  { id: 'connect', seite: 'teilen', scope: 'alle', titel: 'Amberwave Connect', icon: 'connect', text: t('Andere Amberwave-Server koppeln – im Wohnwagen, bei der Familie. Stöbern, reinhören und Musik herüberholen, Ende zu Ende verschlüsselt.') },
  { id: 'zugang', seite: 'zugang', scope: 'alle', titel: t('Erreichbarkeit'), icon: 'start' },
  { id: 'mail', seite: 'zugang', scope: 'alle', titel: t('E-Mail'), icon: 'mail', text: t('Für Freischaltungen, Ablauf-Erinnerungen und „Passwort vergessen“.') },
  { id: 'region', seite: 'system', scope: 'alle', titel: t('Region & Sprache'), icon: 'start' },
  { id: 'sicherung', seite: 'system', scope: 'alle', titel: t('Sicherung & Update'), icon: 'schild', eigenerKopf: true },
  { id: 'geraet', seite: 'system', scope: 'alle', titel: t('Amberwave OS'), icon: 'computer', nurOs: true, text: t('Dieses Gerät: Name im Netz, Netzwerk, wo die Musik liegt, Speicher, Updates und Strom.') },
  { id: 'system', seite: 'system', scope: 'alle', titel: t('Ordner & .env'), icon: 'ordner', erweitert: true, text: t('Was Amberwave beim Start festgelegt hat – Benutzer, Ordner, Datenbank – und woher jeder Wert kommt. Geändert wird in der .env, danach den Stack neu starten.') },
  { id: 'geaendert', seite: 'geaendert', scope: 'alle', titel: t('Vom Standard abweichend'), icon: 'regler' },
];
const istServer = (b) => b?.scope === 'alle';
const bereichVon = (id) => BEREICHE.find((b) => b.id === id);
/** Adresse einer Einstellung: Seite (und Reiter) */
const adresse = (b) => `/einstellungen/${b.seite}${b.tab && b.tab !== 'ausgabe' ? '/' + b.tab : ''}`;
const GERAETE_SICHTBAR = 6;
const AUFSCHLAG_STUFEN = [[0, t('Keine')], [100, '100 ms'], [250, t('250 ms (Standard)')], [500, '500 ms'], [750, '750 ms'], [1000, '1 s'], [1500, `${zahl(1.5)} s`], [2000, '2 s'], [2500, `${zahl(2.5)} s`], [3000, '3 s'], [4000, '4 s'], [5000, '5 s']];

// ---------- Serverwerte: Beschreibung je Schlüssel (Bereich, Karte, Regler) ----------
const an1 = (w) => w === '1';
const nicht0 = (w) => w !== '0';
const STUNDEN = (aus = t('Aus')) => [['-1', aus], ...Array.from({ length: 24 }, (_, i) => [String(i), `${String(i).padStart(2, '0')}:00`])];
const SERVER = {
  bibliothek: [
    { karte: t('Musikordner'), hinweis: t('Aus: Amberwave liest deine Sammlung nur. Tags schreiben, Aufräumen, Download-Import, „Aus anderem Album übernehmen“ und der Papierkorb sind dann gesperrt. Für einen harten Schutz zusätzlich MUSIK_MOUNT_MODUS=ro in der .env.'), felder: [
      { k: 'musik_schreiben', name: t('Amberwave darf im Musikordner schreiben'), hinweis: t('Neu eingerichtet: aus. Vorher eine Sicherung deiner Sammlung ist eine gute Idee.'), typ: 'schalter', an: an1 },
      { k: 'tags_auto_schreiben', name: t('Beim Bearbeiten gleich in die Dateien schreiben'), hinweis: t('Wer im Metadaten-Editor speichert, ändert auch die Tags der Dateien (Audio bleibt bitgenau). Aus: unter „Dateien“ im Editor von Hand schreiben. Nur mit Schreibrecht im Musikordner.'), typ: 'schalter', an: nicht0 },
    ] },
    { karte: t('Einlesen'), felder: [
      { k: 'scan_auto_stunden', name: t('Automatisch einlesen alle'), hinweis: t('0 heißt nur von Hand.'), typ: 'zahl', einheit: t('Stunden'), min: 0, max: 720 },
      { k: 'nachtlauf_stunde', name: t('Nachtlauf'), hinweis: t('Dieselbe Kette einmal täglich, fängt Liegengebliebenes auf.'), typ: 'auswahl', optionen: STUNDEN() },
    ] },
    { karte: t('Erkennung'), hinweis: t('Amberwave ordnet Alben zuerst über ihre Tags zu (Interpret, Titel, MusicBrainz-ID, Titelzahl und Laufzeiten) – das fragt AcoustID nicht. Der Klang kommt nur zum Einsatz, wo es keinen Anhaltspunkt gibt.'), felder: [
      { k: 'erkennung_modus', name: t('Am Klang erkennen (AcoustID)'), hinweis: t('Standard: nur bei Alben ohne brauchbare Tags. Alles Unsichere wartet auf deinen Knopf unter Verwaltung › Bibliothek. „Gründlich“ fragt den Klang auch dann, wenn die Tags nicht gereicht haben – mehr Anfragen an AcoustID.'), typ: 'auswahl', optionen: [['anhalt', t('Nur ohne Anhaltspunkt (Standard)')], ['gruendlich', t('Gründlich – auch wenn die Tags nicht reichen')]] },
    ] },
    { karte: t('Nach dem Einlesen'), hinweis: t('Läuft der Reihe nach, sobald etwas neu oder geändert war: erst die Erkennung am Klang, dann diese Schritte. Von Hand angehaltene Aufträge werden nicht überstimmt.'), felder: [
      { k: 'auto_metadaten', name: t('Metadaten vervollständigen'), hinweis: t('Alben, Künstler und Künstlerbilder von MusicBrainz und fanart.tv.'), typ: 'schalter', an: nicht0 },
      { k: 'auto_vorschau', name: t('Aufräum-Vorschau berechnen'), hinweis: t('Nur Vorschau – umbenannt wird erst nach deiner Freigabe.'), typ: 'schalter', an: nicht0 },
      { k: 'klang_aktiv', name: t('Klanganalyse im Hintergrund'), hinweis: t('Für Klangradio und als Signal im Radio.'), typ: 'schalter', an: nicht0 },
    ] },
    { karte: t('Liedtexte'), hinweis: t('Zuerst aus den Dateien (.lrc neben dem Titel, Text in den Tags), sonst von LRCLIB – frei und offen, gesucht mit Künstler, Titel, Album und Dauer. Prüfen und bearbeiten unter Verwaltung › Übersicht › Liedtexte.'), felder: [
      { k: 'liedtext_lrclib', name: t('Bei LRCLIB suchen'), hinweis: t('Beim Abspielen und im Hintergrund. Aus: nur Texte aus den Dateien.'), typ: 'schalter', an: an1 },
      { k: 'liedtext_auto', name: t('Fehlende im Hintergrund holen'), hinweis: t('Höchstens eine Anfrage pro Sekunde, Neues zuerst. Nicht gefundene: nach einem Tag noch einmal, dann alle 30 Tage.'), typ: 'schalter', an: an1 },
      { k: 'liedtext_dateien', name: t('Als .lrc neben die Datei schreiben'), hinweis: t('Damit andere Player sie auch finden. Nur geprüfte Texte, nur mit Schreibrecht im Musikordner; eine vorhandene .lrc bleibt unangetastet, eine selbst geschriebene verschwindet mit dem Text.'), typ: 'schalter', an: (w) => w === 'lrc', werte: ['lrc', 'aus'] },
    ] },
    { karte: t('Namen in den Dateien'), felder: [
      { k: 'kuenstler_standardnamen', name: t('Standardnamen statt stilisierter Schreibweisen'), hinweis: t('Beim Aufräumen in Tags und Ordnern, z. B. „JAŸ-Z“ → „JAY-Z“. Nachteil: auch gewollte wie „P!nk“ werden vereinheitlicht. In Amberwave bleibt die Schreibweise wie bei MusicBrainz.'), typ: 'schalter', an: an1 },
    ] },
  ],
  dienste: [
    { karte: 'MusicBrainz', felder: [
      { k: 'musicbrainz_server', name: t('MusicBrainz-Server'), hinweis: t('Eigener Spiegel (musicbrainz-docker), z. B. http://192.168.1.10:5000 – dann ohne Wartezeit zwischen den Anfragen. Leer = musicbrainz.org.'), typ: 'text', platzhalter: 'https://musicbrainz.org', breit: true },
      { k: 'musicbrainz_user_agent', name: t('MusicBrainz-Kennung'), hinweis: t('Nur für MusicBrainz, ersetzt die gemeinsame Amberwave-Kennung (siehe „Anfragen an Dienste“). Normalerweise leer lassen.'), typ: 'text', platzhalter: t('Amberwave/Version ( deine Adresse )'), breit: true },
    ] },
    { karte: t('Schlüssel'), hinweis: t('LRCLIB für Liedtexte braucht keinen Schlüssel – ein- und ausschalten unter Bibliothek › Liedtexte.'), felder: [
      { k: 'fanart_api_key', name: 'fanart.tv', hinweis: t('Künstlerbilder.'), typ: 'geheim' },
      { k: 'acoustid_api_key', name: 'AcoustID', hinweis: t('Alben am Klang erkennen. Kostenlos: acoustid.org → „Register an application“.'), typ: 'geheim' },
      { k: 'claude_api_key', name: 'Claude', hinweis: t('Übersetzt Albumbeschreibungen ins Deutsche.'), typ: 'geheim' },
    ] },
    { karte: 'Lidarr', erweitert: true, felder: [
      { k: 'lidarr_url', name: t('Lidarr-Adresse'), typ: 'url', platzhalter: 'http://192.168.1.10:8686' },
      { k: 'lidarr_api_key', name: t('Lidarr API-Schlüssel'), typ: 'geheim' },
    ] },
  ],
  downloads: [
    { karte: t('Usenet-Downloads'), hinweis: t('Suche bei Indexern und Laden über SABnzbd. Aus: kein Downloads-Bereich, keine Suche, nichts wird geholt. Du bist selbst dafür verantwortlich, was du lädst.'), felder: [
      { k: 'usenet_aktiv', name: t('Usenet-Downloads verwenden'), typ: 'schalter', an: an1 },
    ] },
    { karte: t('Nach dem Laden'), felder: [
      { k: 'download_ziel', name: t('Zielordner im Musikordner'), typ: 'text', platzhalter: 'Downloads' },
      { k: 'download_einsortieren', name: t('Abgeglichene Alben einsortieren'), hinweis: t('Nach Schema /Künstler/Jahr - Album. Aus: alles bleibt im Zielordner, bis du es unter „Dateien aufräumen“ freigibst. Nicht erkannte Alben bleiben immer liegen.'), typ: 'schalter', an: nicht0 },
      { k: 'download_wav_flac', name: t('WAV und AIFF als FLAC übernehmen'), hinweis: t('Verlustfrei, per Prüfsumme kontrolliert – kleiner und vollständig taggbar.'), typ: 'schalter', an: nicht0 },
      { k: 'download_nach_import', name: t('Original im Download-Ordner löschen'), hinweis: t('Erst nach geprüfter Kopie.'), typ: 'schalter', an: (w) => w !== 'behalten', werte: ['loeschen', 'behalten'] },
    ] },
    { karte: t('Wächter & Anzeige'), erweitert: true, hinweis: t('Ändert sich ein Download in SABnzbd so lange gar nicht, gilt er als gescheitert. Stand er schon bei 100 %, schaut Amberwave im Download-Ordner nach und übernimmt, was da ist. Pausen und Warten in der Schlange zählen nicht.'), felder: [
      { k: 'download_haengt_min', name: t('Hängt – abbrechen nach'), typ: 'zahl', einheit: t('min'), min: 5, max: 1440 },
      { k: 'download_weg_min', name: t('Verschwunden – aufgeben nach'), typ: 'zahl', einheit: t('min'), min: 5, max: 1440 },
      { k: 'download_reiter', name: t('Eigener Punkt im Hauptmenü'), hinweis: t('Neben Playlists (am Handy unter „Mehr“), mit der Zahl der laufenden Downloads. Nur für Admins.'), typ: 'schalter', an: an1 },
    ] },
  ],
  connect: [
    { karte: t('Übertragungen'), hinweis: t('Gilt für alles, was dieser Server von gekoppelten Servern holt – und für das, was sie hier abholen.'), felder: [
      { k: 'connect_qualitaet', name: t('Standardqualität'), hinweis: t('Vorausgewählt bei „Auf diesen Server laden“. Für jedes Album, jeden Titel und jede Playlist lässt sich eine andere wählen.'), typ: 'auswahl',
        optionen: [['original', t('Original (verlustfrei)')], ['flac1644', t('FLAC 16/44,1 (verlustfrei, CD-Qualität)')], ['opus256', t('Opus 256 kbit/s (Standard)')], ['opus160', 'Opus 160 kbit/s'], ['opus128', 'Opus 128 kbit/s'], ['aac256', 'AAC 256 kbit/s'], ['aac160', 'AAC 160 kbit/s']] },
      { k: 'connect_heim_original', name: t('Im Heimnetz immer Original'), hinweis: t('Stehen beide Server im selben Netz, kostet das nichts – dann verlustfrei, egal welche Qualität eingestellt ist.'), typ: 'schalter', an: nicht0 },
      { k: 'connect_ordner', name: t('Zielordner im Musikordner'), hinweis: t('Darunter je Server ein Ordner, dann Künstler und Album.'), typ: 'text', platzhalter: 'Connect' },
    ] },
    { karte: t('Tempo'), erweitert: true, hinweis: t('Für knappe Leitungen wie Starlink oder Mobilfunk: eine gemeinsame Grenze für alle Übertragungen zusammen. 0 = ohne Grenze.'), felder: [
      { k: 'connect_runter_mbit', name: t('Herunterladen höchstens'), typ: 'zahl', einheit: 'Mbit/s', min: 0, max: 10000 },
      { k: 'connect_hoch_mbit', name: t('Hochladen höchstens'), hinweis: t('Wenn gekoppelte Server hier Musik abholen oder reinhören.'), typ: 'zahl', einheit: 'Mbit/s', min: 0, max: 10000 },
      { k: 'connect_nachts_frei', name: t('Nachts ohne Grenze'), hinweis: t('Von 0 bis 6 Uhr gilt keine Grenze.'), typ: 'schalter', an: nicht0 },
      { k: 'connect_heim_frei', name: t('Im Heimnetz ohne Grenze'), typ: 'schalter', an: nicht0 },
    ] },
  ],
  offline: [
    { karte: t('Offline speichern'), hinweis: t('Alben, Playlists und Titel „offline speichern“, damit sie ohne Netz spielen. Sie bleiben in der App und lassen sich nicht weitergeben.'), felder: [
      { k: 'offline_qualitaet', name: t('Höchste Qualität'), hinweis: t('Jedes Gerät wählt seine Qualität bis zu dieser Grenze selbst. Original gibt es nur in der Android-App – Browser speichern höchstens Opus 256 (etwa 2 MB pro Minute, Original-FLAC etwa 5–10 MB).'), typ: 'auswahl',
        optionen: [['0', t('Aus – nichts offline speichern')], ['opus128', 'Opus 128 kbit/s'], ['opus160', 'Opus 160 kbit/s'], ['opus256', t('Opus 256 kbit/s (Standard)')], ['original', t('Original (verlustfrei)')]] },
    ] },
    { karte: t('Echte Dateien'), hinweis: t('„Datei herunterladen“ im Menü eines Titels und der WAV-Export. Die Datei liegt danach frei auf dem Gerät – was damit passiert, hat Amberwave nicht mehr in der Hand. Admins dürfen das immer.'), felder: [
      { k: 'downloads_erlaubt', name: t('Alle Konten dürfen Dateien herunterladen'), typ: 'schalter', an: an1 },
    ] },
  ],
  mail: [
    { karte: t('Server'), test: 'mail', hinweis: t('Bei web.de: smtp.web.de, Port 587, STARTTLS – in web.de „POP3/IMAP/SMTP“ erlauben.'), felder: [
      { k: 'smtp_host', name: t('Server'), typ: 'text', platzhalter: 'smtp.example.de' },
      { k: 'smtp_port', name: 'Port', typ: 'zahl', min: 1, max: 65535 },
      { k: 'smtp_verschluesselung', name: t('Verschlüsselung'), typ: 'segment', optionen: [['tls', 'STARTTLS'], ['ssl', 'SSL/TLS'], ['keine', t('Keine')]] },
      { k: 'smtp_benutzer', name: t('Benutzername'), typ: 'text' },
      { k: 'smtp_passwort', name: t('Passwort'), typ: 'geheim' },
      { k: 'smtp_tls_pruefen', name: t('Zertifikat prüfen'), hinweis: t('Nur für Server im eigenen Netz abschalten.'), typ: 'schalter', an: nicht0 },
    ] },
    { karte: t('Absender und Erinnerungen'), felder: [
      { k: 'smtp_absender', name: t('Absender-Adresse'), typ: 'email', platzhalter: 'musik@example.de' },
      { k: 'smtp_absender_name', name: t('Absender-Name'), typ: 'text' },
      { k: 'mail_ablauf_tage', name: t('Ablauf-Erinnerung'), hinweis: t('So viele Tage, bevor ein Konto abläuft.'), typ: 'zahl', einheit: t('Tage vorher'), min: 1, max: 120 },
    ] },
  ],
  sicherung: [
    { karte: t('Updates'), felder: [
      { k: 'update_hinweis', name: t('Auf neue Versionen hinweisen'), hinweis: t('Schaut zweimal täglich bei GitHub nach, ob es eine neuere Version gibt, und zeigt sie in der Verwaltung an. Lädt und installiert nichts.'), typ: 'schalter', an: nicht0 },
    ] },
    { karte: t('Zeitplan'), felder: [
      { k: 'sicherung_stunde', name: t('Täglich sichern um'), hinweis: t('Von Hand angelegte Sicherungen bleiben, bis du sie löschst.'), typ: 'auswahl', optionen: STUNDEN(t('Aus – keine nächtliche Sicherung')) },
      { k: 'sicherung_tage', name: t('Tägliche Sicherungen behalten'), typ: 'zahl', einheit: t('Tage'), min: 1, max: 365 },
      { k: 'sicherung_wochen', name: t('Wöchentliche Sicherungen behalten'), hinweis: t('Zusätzlich je Woche eine. Überzähliges entfernt die nächste Sicherung.'), typ: 'zahl', einheit: t('Wochen'), min: 0, max: 104 },
    ] },
  ],
};
const FELD = {};
for (const [b, karten] of Object.entries(SERVER)) for (const k of karten) for (const f of k.felder) FELD[f.k] = { ...f, bereich: b };

// Persönliches für die Suche (Server-Felder kommen aus SERVER)
const SUCHE_PERSOENLICH = [
  ['konto', 'bild', t('Profilbild'), t('foto avatar')], ['konto', 'name', t('Name'), t('vorname nachname')], ['konto', 'passwort', t('Passwort ändern'), t('kennwort')],
  ['konto', 'mail_info', t('E-Mails zu meinem Konto'), t('erinnerung ablauf')], ['konto', 'sprache', 'Sprache / Language', 'language sprache deutsch english englisch german'], ['konto', 'geraete', t('Angemeldete Geräte'), t('abmelden umbenennen gerätename')],
  ['wiedergabe', 'qualitaet_heim', t('Qualität zuhause'), t('original flac opus heimnetz')], ['wiedergabe', 'qualitaet_unterwegs', t('Qualität unterwegs'), t('opus mobilfunk datensparen')],
  ['speichern', 'offline_qualitaet', t('Qualität beim Speichern'), t('offline herunterladen download speicher')],
  ['app', 'version', t('Nach Updates suchen'), t('update version aktualisieren neue app installieren')], ['app', 'server', t('Anderen Server wählen'), t('server wechseln adresse')],
  ['app', 'fern_erlaubt', t('Fernsteuerung erlauben'), t('fernbedienung steuern andere geräte')], ['app', 'tray', t('Im Infobereich weiterlaufen'), t('tray autostart windows')],
  ['app', 'haelften', t('Zwei Hälften (Faltgeräte)'), t('fold falz')],
  ['wiedergabe', 'lueckenlos', t('Lückenlose Wiedergabe'), t('gapless pause')], ['wiedergabe', 'lautheit', t('Lautstärke angleichen'), t('ebu r128 replaygain lufs normalisieren')],
  ['wiedergabe', 'lautheit_ziel', t('Zielwert Lautheit'), t('lufs')], ['wiedergabe', 'pegel', t('Pegelanzeige im Player'), t('meter dbfs')],
  ['wiedergabe', 'klang', t('Raumklang und Effekte'), t('upmix space hall glow iron silk eq rack')],
  ['ausgabe', 'geraet', t('Ausgabegerät'), t('asio wasapi soundkarte interface')], ['ausgabe', 'modus', t('Exklusiv oder geteilt'), t('bitgenau wasapi')],
  ['ausgabe', 'rate', t('Abtastrate am Gerät'), t('samplerate khz')], ['ausgabe', 'aufschlag', t('Pause nach dem Umschalten'), t('ratenwechsel anlauf')],
  ['lautheit', 'lautheit_analyse', t('Lautheitsanalyse'), t('ebu r128 messen')], ['region', 'region', t('Region & Sprache'), t('land sprache zeitzone datum format währung einheiten metrisch')], ['plugins', 'vst', t('Plug-ins (VST3)'), t('vst plugin eq raumkorrektur')], ['lautsprecher', 'lautsprecher', t('Lautsprecher & Raum'), t('abstand pegel delay subwoofer bassmanagement kopfhörer crossfeed testton kanal')], ['zugang', 'direkt', t('Direktzugang im Heimnetz'), t('cloudflare zertifikat lets encrypt dns')], ['zugang', 'tunnel', t('Cloudflare Tunnel'), t('unterwegs cloudflared von außen erreichbar')],
  ['zugang', 'apps', t('Für Apps'), t('token api windows')], ['downloads', 'suchanbieter', t('Suchanbieter'), t('prowlarr newznab indexer usenet suche')], ['downloads', 'downloadclients', t('Downloadclients'), t('sabnzbd nzb client kategorie import ordner')], ['raeume', 'raeume', t('Impulsantworten'), t('hall voxengo ir')],
  ['geraet', 'name', t('Name im Netz'), t('hostname local adresse amberwave os gerät')], ['geraet', 'netz', t('Feste IP-Adresse'), t('netzwerk dhcp statisch ip router dns')],
  ['geraet', 'musik', t('Wo liegt deine Musik?'), t('musikquelle nas freigabe smb usb platte festplatte')], ['geraet', 'kanal', t('Stabil oder Beta'), t('updates version kanal')],
  ['geraet', 'strom', t('Gerät neu starten oder ausschalten'), t('neustart herunterfahren aus')], ['geraet', 'ssh', t('Fernzugang per SSH'), t('ssh konsole terminal schlüssel')],
  ['heimnetz', 'geraete', t('Geräte im Heimnetz'), t('dlna upnp receiver avr denon marantz yamaha onkyo pioneer fernseher tv streamer')],
  ['connect', 'kennung', t('Ausweis dieses Servers'), t('kennung fingerabdruck schlüssel connect')], ['connect', 'code', t('Server koppeln'), t('connect koppeln code zweiter server wohnwagen familie')], ['connect', 'suchen', t('Im Heimnetz suchen'), t('connect server finden')],
  ['system', 'festgelegt', t('Was Amberwave festgelegt hat'), t('benutzer puid pgid ordner pfad appdata datenbank zeitzone schluessel')], ['sicherung', 'liste', t('Vorhandene Sicherungen'), t('backup wiederherstellen')], ['sicherung', 'update', t('Update einspielen'), t('version zip')],
];

// ---------- Zustand über Bereichswechsel hinweg ----------
const offen = new Map();     // Schlüssel → neuer Wert (null = auf .env/Standard zurücksetzen)
const entsperrt = new Set(); // .env-Werte, die man in der App überschreiben will
let springen = null;         // Zeile, zu der nach dem Zeichnen gesprungen wird (aus der Suche)
let serverStand = null;      // letzte Antwort von /admin/einstellungen

// ---------- Bausteine ----------
const schalter = (an, attr = '') => `<button type="button" class="schalter" role="switch" aria-checked="${an ? 'true' : 'false'}" ${attr}></button>`;
const segment = (optionen, wert, attr = '') => `<div class="segment" role="radiogroup" ${attr}>${optionen.map(([w, tx]) => `<button type="button" role="radio" data-w="${h(w)}" aria-checked="${String(w) === String(wert)}">${h(tx)}</button>`).join('')}</div>`;
const zeile = (k, name, hinweis, regler, extra = '') => `<div class="einst-zeile" data-k="${h(k)}" ${extra}><div class="einst-text"><span class="einst-name">${name}</span>${hinweis ? `<p>${hinweis}</p>` : ''}</div><div class="einst-regler">${regler}</div></div>`;
const karte = (titel, inhalt, rechts = '', attr = '') => `<div class="einst-karte" ${attr}>${titel ? `<h2><span>${h(titel)}</span>${rechts}</h2>` : ''}${inhalt}</div>`;
/** Selten gebrauchte Karte: zugeklappt, „Erweitert“ im Kopf */
const erweitertKarte = (titel, inhalt, attr = '') => `<details class="einst-karte einst-erw" ${attr}><summary><h2><span>${h(titel)}</span><em>${t('Erweitert')}</em>${icon('rechts', 16)}</h2></summary>${inhalt}</details>`;
const chip = (text, art = '') => `<span class="einst-chip ${art}">${h(text)}</span>`;

function herkunft(k) {
  const x = serverStand?.einstellungen?.[k];
  if (offen.has(k)) return `<span class="herkunft geaendert">${offen.get(k) === null ? t('wird zurückgesetzt') : t('nicht gespeichert')}</span>`;
  if (!x) return '';
  if (x.quelle === 'db') return `<span class="herkunft abweichend" title="${h(t('in der App festgelegt'))}">${t('geändert')}</span><button type="button" class="herkunft-knopf" data-zuruecksetzen="${h(k)}" title="${h(x.env ? t('Auf den Wert aus der .env ({env}) bzw. den Standard zurücksetzen', { env: x.env }) : t('Auf den Standard zurücksetzen'))}">${icon('wiederholen', 11)}${x.env ? '.env' : t('Standard')}</button>`;
  if (x.quelle === 'env' && !entsperrt.has(k)) return `<span class="herkunft env" title="${h(x.env)}">${icon('schild', 11)}${t('aus der .env')}</span><button type="button" class="herkunft-knopf" data-entsperren="${h(k)}">${t('In der App festlegen')}</button>`;
  if (x.quelle === 'env') return `<span class="herkunft geaendert">${t('wird in der App festgelegt')}</span>`;
  if (x.quelle === 'standard') return `<span class="herkunft">${t('Standard')}</span>`;
  return `<span class="herkunft">${t('nicht gesetzt')}</span>`;
}

function serverWert(k) {
  if (offen.has(k) && offen.get(k) !== null) return offen.get(k);
  return serverStand?.einstellungen?.[k]?.wert ?? '';
}

function serverFeld(f) {
  const x = serverStand?.einstellungen?.[f.k] || {};
  const gesperrt = x.quelle === 'env' && !entsperrt.has(f.k) && !offen.has(f.k);
  const w = serverWert(f.k);
  const dis = gesperrt ? 'disabled' : '';
  const id = `es-${f.k}`;
  let regler;
  if (f.typ === 'schalter') regler = schalter(f.an(w), `data-s="${f.k}" aria-label="${h(f.name)}" ${dis}`);
  else if (f.typ === 'segment') regler = segment(f.optionen, w || f.optionen[0][0], `data-s="${f.k}" aria-label="${h(f.name)}" ${gesperrt ? 'data-gesperrt' : ''}`);
  else if (f.typ === 'auswahl') regler = `<select id="${id}" class="einst-feld" data-s="${f.k}" ${dis}>${f.optionen.map(([v, tx]) => `<option value="${h(v)}" ${String(v) === String(w) ? 'selected' : ''}>${h(tx)}</option>`).join('')}</select>`;
  else if (f.typ === 'zahl') regler = `<input id="${id}" class="einst-feld zahl" type="number" inputmode="numeric" data-s="${f.k}" value="${h(w)}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''} ${dis}>${f.einheit ? `<span class="einheit">${h(f.einheit)}</span>` : ''}`;
  else if (f.typ === 'geheim') regler = `<input id="${id}" class="einst-feld" type="password" autocomplete="new-password" data-s="${f.k}" value="${offen.has(f.k) && offen.get(f.k) ? h(offen.get(f.k)) : ''}" placeholder="${h(x.gesetzt ? t('•••••••• gesetzt – leer lassen = unverändert') : t('Schlüssel eintragen'))}" ${dis}>`;
  else regler = `<input id="${id}" class="einst-feld" type="${f.typ === 'url' ? 'url' : f.typ === 'email' ? 'email' : 'text'}" data-s="${f.k}" value="${h(w)}" placeholder="${h(f.platzhalter || '')}" ${dis}>`;
  const breit = ['text', 'url', 'email', 'geheim', 'auswahl'].includes(f.typ);
  const name = ['schalter', 'segment'].includes(f.typ) ? h(f.name) : `<label for="${id}">${h(f.name)}</label>`;
  return `<div class="einst-zeile" data-k="${f.k}"><div class="einst-text"><span class="einst-name">${name}<span class="herkunft-box">${herkunft(f.k)}</span></span>${f.hinweis ? `<p>${h(f.hinweis)}</p>` : ''}</div><div class="einst-regler${breit ? ' breit' : ''}">${regler}</div></div>`;
}

function serverKarten(bereich, extraKopf = {}, auswahl = null) {
  return (SERVER[bereich] || []).filter((k, i) => !auswahl || auswahl(k, i)).map((k) => {
    const rechts = k.test ? `<button type="button" class="btn btn-zweit btn-klein" data-test="${k.test}">${k.test === 'mail' ? t('Testmail senden') : t('Verbindung testen')}</button>` : (extraKopf[k.karte] || '');
    const inhalt = (k.hinweis ? `<p class="einst-karten-hinweis">${h(k.hinweis)}</p>` : '') + k.felder.map(serverFeld).join('') + (k.test ? '<pre class="log einst-log" data-test-log hidden></pre>' : '');
    return k.erweitert ? erweitertKarte(k.karte, inhalt) : karte(k.karte, inhalt, rechts);
  }).join('');
}

// ---------- Speicherleiste ----------
function leisteZeichnen(app) {
  let l = document.querySelector('[data-einst-leiste]');
  const n = offen.size;
  document.body.classList.toggle('einst-ungespeichert', n > 0);
  if (!n) { if (l && !l.classList.contains('raus')) { l.classList.add('raus'); setTimeout(() => l.remove(), 200); } markierungen(); return; }
  if (l?.classList.contains('raus')) { l.remove(); l = null; }
  if (!l) {
    l = document.createElement('div');
    l.className = 'einst-leiste';
    l.setAttribute('data-einst-leiste', '');
    l.setAttribute('role', 'region');
    l.setAttribute('aria-label', t('Ungespeicherte Änderungen'));
    document.body.appendChild(l);
  }
  const bereiche = [...new Set([...offen.keys()].map((k) => bereichVon(FELD[k]?.bereich)?.seite).filter(Boolean))].map((x) => seiteVon(x).titel);
  l.innerHTML = `<div class="einst-leiste-text"><b>${tn(n, '{n} Änderung nicht gespeichert', '{n} Änderungen nicht gespeichert')}</b><small>${h(bereiche.join(' · '))}</small></div>
    <button type="button" class="btn btn-zweit" data-verwerfen>${t('Verwerfen')}</button><button type="button" class="btn" data-speichern>${t('Speichern')}</button>`;
  l.querySelector('[data-verwerfen]').addEventListener('click', () => { offen.clear(); entsperrt.clear(); leisteZeichnen(app); neuZeichnen(app); toast(t('Änderungen verworfen')); });
  l.querySelector('[data-speichern]').addEventListener('click', () => speichern(app));
  markierungen();
}

function markierungen() {
  const seiten = new Set([...offen.keys()].map((k) => bereichVon(FELD[k]?.bereich)?.seite));
  document.querySelectorAll('[data-seite]').forEach((a) => a.classList.toggle('ungespeichert', seiten.has(a.dataset.seite)));
}

async function speichern(app) {
  const werte = Object.fromEntries(offen);
  const n = offen.size;
  const knopf = document.querySelector('[data-einst-leiste] [data-speichern]');
  if (knopf) knopf.disabled = true;
  const r = await versuche(() => api.put('/admin/einstellungen', { einstellungen: werte }));
  if (knopf) knopf.disabled = false;
  if (!r) return;
  const dl = Object.keys(werte).some((k) => k.startsWith('download_') || k.startsWith('prowlarr') || k.startsWith('sabnzbd') || k === 'usenet_aktiv' || k === 'musik_schreiben');
  offen.clear(); entsperrt.clear();
  leisteZeichnen(app);
  toast(tn(n, '{n} Einstellung gespeichert', '{n} Einstellungen gespeichert'), 'gut');
  if (dl) app.zaehlerAktualisieren(); // Menüpunkt „Downloads“ ein-/ausblenden
  neuZeichnen(app);
}

function neuZeichnen(app) {
  if (location.pathname.startsWith('/einstellungen')) app.navigieren(location.pathname, false, true);
}

/** Regler eines Server-Bereichs: Änderungen sammeln, Herkunft mitziehen */
function serverVerbinden(app, ziel) {
  const merken = (k, w) => {
    const x = serverStand?.einstellungen?.[k] || {};
    if (FELD[k]?.typ === 'geheim') { if (w === '') offen.delete(k); else offen.set(k, w); }
    else if (String(w) === String(x.wert ?? '') && !(x.quelle === 'env' && entsperrt.has(k))) offen.delete(k);
    else offen.set(k, w);
    const box = ziel.querySelector(`.einst-zeile[data-k="${k}"] .herkunft-box`);
    if (box) { box.innerHTML = herkunft(k); herkunftVerbinden(app, box); }
    leisteZeichnen(app);
  };
  ziel.querySelectorAll('.schalter[data-s]').forEach((b) => b.addEventListener('click', () => {
    if (b.disabled) return;
    const f = FELD[b.dataset.s];
    const an = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(an));
    merken(f.k, an ? (f.werte?.[0] ?? '1') : (f.werte?.[1] ?? '0'));
  }));
  ziel.querySelectorAll('.segment[data-s]').forEach((g) => g.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    if (g.hasAttribute('data-gesperrt')) return;
    g.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    merken(g.dataset.s, b.dataset.w);
  })));
  ziel.querySelectorAll('.einst-feld[data-s]').forEach((f) => {
    f.addEventListener(f.tagName === 'SELECT' ? 'change' : 'input', () => merken(f.dataset.s, f.value));
  });
  ziel.querySelectorAll('.herkunft-box').forEach((box) => herkunftVerbinden(app, box));
  // Verbindung testen / Testmail
  ziel.querySelectorAll('[data-test]').forEach((b) => b.addEventListener('click', async () => {
    const log = b.closest('.einst-karte').querySelector('[data-test-log]');
    log.hidden = false;
    if (offen.size) { log.textContent = t('Erst speichern – getestet wird mit den gespeicherten Werten.'); return; }
    b.disabled = true;
    log.textContent = b.dataset.test === 'mail' ? t('Sende …') : t('Prüfe …');
    try {
      if (b.dataset.test === 'mail') {
        const res = await api.post('/admin/mailtest', {});
        log.textContent = (res.ok ? t('✓ Testmail verschickt an deine Adresse.') + '\n\n' : `✗ ${res.fehler || t('Fehlgeschlagen')}\n\n`) + (res.schritte || []).join('\n');
      } else {
        const res = await api.post('/admin/downloads/test', {});
        log.textContent = Object.values(res.pruefungen || {}).map((x) => `${x.ok === null ? '?' : x.ok ? '✓' : '✗'} ${x.text}${x.ok !== true && x.tipp ? `\n    → ${x.tipp}` : ''}`).join('\n') + (res.ok ? '\n\n' + t('Alles in Ordnung.') : '');
      }
    } catch (e) { log.textContent = e.message; }
    b.disabled = false;
  }));
}

function herkunftVerbinden(app, box) {
  box.querySelector('[data-zuruecksetzen]')?.addEventListener('click', (e) => {
    const k = e.currentTarget.dataset.zuruecksetzen;
    offen.set(k, null);
    leisteZeichnen(app);
    box.innerHTML = herkunft(k);
  });
  box.querySelector('[data-entsperren]')?.addEventListener('click', (e) => {
    const k = e.currentTarget.dataset.entsperren;
    entsperrt.add(k);
    const z = box.closest('.einst-zeile');
    z.querySelectorAll('[disabled]').forEach((x) => { x.disabled = false; });
    z.querySelector('[data-gesperrt]')?.removeAttribute('data-gesperrt');
    box.innerHTML = herkunft(k);
    const feld = z.querySelector('input, select');
    if (feld) { if (FELD[k]?.typ === 'geheim') feld.placeholder = t('neuen Schlüssel eintragen'); feld.focus(); }
  });
}

// ---------- Persönlich ----------
async function kontoZeichnen(app, inhalt, signal) {
  const p = await api.get('/profil', { signal });
  const u = app.ich.user;
  const bild = (url, gross = true) => `<span class="einst-bild${gross ? ' gross' : ''}${url ? ' mit-bild' : ''}" ${url ? `style="background-image:url('${h(url)}')"` : ''}><span>${h(initialen(`${p.vorname} ${p.nachname}`))}</span></span>`;
  const geraetIcon = (g) => icon(g.art === 'app' ? 'computer' : /android|iphone|handy|mobil/i.test(g.erkannt || '') ? 'handy' : /ipad|tablet/i.test(g.erkannt || '') ? 'handy' : 'computer', 18);
  inhalt.innerHTML = `
    ${karte(t('Persönliches'), `
      ${zeile('bild', t('Profilbild'), t('Erscheint oben rechts und in „Wer hört gerade“. JPG, PNG oder WebP – wird quadratisch zugeschnitten.'),
        `<label class="btn btn-zweit btn-klein" for="einst-bild-datei">${t('Bild ändern')}</label><input id="einst-bild-datei" type="file" accept="image/jpeg,image/png,image/webp" hidden data-bild-datei>${p.bild ? `<button type="button" class="btn btn-zweit btn-klein btn-rot-text" data-bild-weg>${t('Entfernen')}</button>` : ''}`, 'data-bild-zeile').replace('<div class="einst-text">', `${bild(p.bild)}<div class="einst-text">`)}
      ${zeile('name', t('Name'), `${h(`${p.vorname} ${p.nachname}`.trim())} · @${h(p.benutzername)}`, `<button type="button" class="btn btn-zweit btn-klein" data-name-aendern>${t('Ändern')}</button>`)}
      ${zeile('email', t('E-Mail-Adresse'), `${h(p.email)} · ${t('ändern kann sie ein Admin unter Verwaltung › Konten')}`, '')}
      ${zeile('passwort', t('Passwort'), t('Andere Geräte werden danach abgemeldet.'), `<button type="button" class="btn btn-zweit btn-klein" data-pw-aendern>${t('Ändern')}</button>`)}
      ${zeile('mail_info', t('E-Mails zu meinem Konto'), t('Zum Beispiel die Erinnerung, bevor das Konto abläuft.'), schalter(p.mail_info, `data-mail-info aria-label="${h(t('E-Mails zu meinem Konto'))}"`))}
      ${zeile('sprache', '<label for="einst-sprache">Sprache / Language</label>', t('Gilt für die ganze App und die Anmeldeseiten. „Automatisch“ folgt der Sprache deines Browsers.'),
        `<select id="einst-sprache" class="einst-feld" data-sprache>${[['', t('Automatisch (Browser)')], ['de', 'Deutsch'], ['en', 'English']].map(([v, tx]) => `<option value="${v}" ${(p.sprache || '') === v ? 'selected' : ''}>${h(tx)}</option>`).join('')}</select>`)}
      ${app.ich.user.rolle === 'admin' ? quer('region', t('<b>Region & Sprache</b> des Servers – Formate, Zeitzone, Einheiten'), 'alle') : ''}
    `)}
    ${karte(t('Angemeldete Geräte'), `${p.geraete.map((g, i) => `<div class="einst-zeile einst-geraet" data-k="geraete" data-g="${g.id}" ${i >= GERAETE_SICHTBAR ? 'data-mehr hidden' : ''}>
        <span class="einst-mini">${geraetIcon(g)}</span>
        <div class="einst-text"><span class="einst-name geraet-name"><span data-g-name>${h(g.name)}</span><button type="button" class="stift" data-umbenennen aria-label="${h(t('Gerät umbenennen'))}" title="${h(t('Umbenennen'))}">${icon('stift', 15)}</button></span>
          <p>${g.dieses ? `<b class="einst-dieses">${t('dieses Gerät')}</b> · ` : ''}${g.eigener_name ? `${t('erkannt als {name}', { name: h(g.erkannt) })} · ` : ''}${t('zuletzt {zeit}', { zeit: datumZeit(g.zuletzt) })}</p></div>
        <div class="einst-regler">${g.dieses ? '' : `<button type="button" class="btn btn-zweit btn-klein btn-rot-text" data-abmelden="${g.id}">${t('Abmelden')}</button>`}</div></div>`).join('')}
      ${p.geraete.length > GERAETE_SICHTBAR ? `<div class="einst-knopfzeile"><button type="button" class="btn btn-zweit btn-klein" data-alle-geraete>${t('Alle {n} Geräte zeigen', { n: zahl(p.geraete.length) })}</button></div>` : ''}
      <p class="einst-fuss">${t('Den Stift antippen, um ein Gerät zu benennen – der Name erscheint auch in „Wer hört gerade“. Leer lassen = automatisch.')}</p>`,
      p.max_geraete ? chip(t('höchstens {n} gleichzeitig', { n: p.max_geraete })) : '')}
    ${karte(t('Dein Konto'), `
      ${zeile('art', t('Kontoart'), '', `<span class="einst-wert">${p.rolle === 'admin' ? t('Administrator') : t('Familie')}</span>`)}
      ${zeile('gueltig', t('Gültig bis'), '', `<span class="einst-wert">${p.gueltig_bis ? datum(p.gueltig_bis) : t('unbegrenzt')}</span>`)}
      ${p.aktiviert_am ? zeile('seit', t('Freigeschaltet am'), '', `<span class="einst-wert">${datum(p.aktiviert_am)}</span>`) : ''}
      ${zeile('gehoert', t('Gehört'), '', `<span class="einst-wert">${tn(p.statistik.gehoert, 'ein Titel · {std} Stunden', '{n} Titel · {std} Stunden', { std: Number(p.statistik.stunden).toLocaleString(locale, { maximumFractionDigits: 1 }) })}</span>`)}
    `)}
    <div class="einst-karte einst-frei" data-exporte hidden></div>`;
  exportListe(inhalt.querySelector('[data-exporte]'));

  inhalt.querySelector('[data-alle-geraete]')?.addEventListener('click', (e) => {
    inhalt.querySelectorAll('[data-mehr]').forEach((z) => { z.hidden = false; });
    e.currentTarget.parentElement.remove();
  });
  // Profilbild
  const bildDatei = inhalt.querySelector('[data-bild-datei]');
  bildDatei.addEventListener('change', async () => {
    const d = bildDatei.files[0];
    if (!d) return;
    const fd = new FormData(); fd.append('bild', d);
    const r = await versuche(() => api.post('/profil/bild', fd));
    if (r) { app.profilAktualisieren?.({ bild: r.bild }); toast(t('Profilbild geändert'), 'gut'); neuZeichnen(app); }
  });
  inhalt.querySelector('[data-bild-weg]')?.addEventListener('click', async () => {
    const r = await versuche(() => api.del('/profil/bild'));
    if (r) { app.profilAktualisieren?.({ bild: null }); toast(t('Profilbild entfernt')); neuZeichnen(app); }
  });
  // Name
  inhalt.querySelector('[data-name-aendern]').addEventListener('click', async () => {
    const d = await dialog({ titel: t('Name ändern'), inhalt: `<label for="dn-vor">${t('Vorname')}</label><input id="dn-vor" name="vorname" value="${h(p.vorname)}" required maxlength="100" autocomplete="given-name">
        <label for="dn-nach">${t('Nachname')}</label><input id="dn-nach" name="nachname" value="${h(p.nachname)}" maxlength="100" autocomplete="family-name">`,
      knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: t('Speichern'), wert: 'ok' }] });
    if (!d) return;
    const r = await versuche(() => api.put('/profil', { vorname: d.form.get('vorname'), nachname: d.form.get('nachname') }));
    if (r) { app.profilAktualisieren?.({ vorname: r.vorname, nachname: r.nachname }); toast(t('Name geändert'), 'gut'); neuZeichnen(app); }
  });
  // Passwort
  inhalt.querySelector('[data-pw-aendern]').addEventListener('click', async () => {
    const d = await dialog({ titel: t('Passwort ändern'), inhalt: `<label for="dp-alt">${t('Bisheriges Passwort')}</label><input id="dp-alt" type="password" name="alt" required autocomplete="current-password">
        <label for="dp-neu">${t('Neues Passwort')} <small>${t('(mind. 8 Zeichen)')}</small></label><input id="dp-neu" type="password" name="neu" required minlength="8" autocomplete="new-password">
        <label for="dp-neu2">${t('Wiederholen')}</label><input id="dp-neu2" type="password" name="neu2" required minlength="8" autocomplete="new-password">
        <p class="hinweis" style="margin:12px 0 0">${t('Andere Geräte werden danach abgemeldet; dieses bleibt angemeldet.')}</p>`,
      knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: t('Passwort ändern'), wert: 'ok' }] });
    if (!d) return;
    if (d.form.get('neu') !== d.form.get('neu2')) { toast(t('Die beiden neuen Passwörter stimmen nicht überein.'), 'fehler'); return; }
    if (await versuche(() => api.post('/profil/passwort', { alt: d.form.get('alt'), neu: d.form.get('neu') }))) { toast(t('Passwort geändert – andere Geräte sind abgemeldet'), 'gut'); neuZeichnen(app); }
  });
  // E-Mails
  inhalt.querySelector('[data-mail-info]').addEventListener('click', async (e) => {
    const b = e.currentTarget, an = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(an));
    if (!(await versuche(() => api.put('/profil', { mail_info: an }), an ? t('E-Mails an') : t('E-Mails aus')))) b.setAttribute('aria-checked', String(!an));
  });
  // Sprache: im Profil speichern, Cookie für die Anmeldeseiten setzen, neu laden
  const sprachWahl = inhalt.querySelector('[data-sprache]');
  sprachWahl?.addEventListener('change', async () => {
    const v = sprachWahl.value;
    sprachWahl.disabled = true;
    const r = await versuche(() => api.put('/profil', { sprache: v }));
    if (!r) { sprachWahl.value = p.sprache || ''; sprachWahl.disabled = false; return; }
    try {
      const sicher = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = v ? `aw_sprache=${v}; path=/; max-age=31536000; SameSite=Lax${sicher}` : `aw_sprache=; path=/; max-age=0; SameSite=Lax${sicher}`;
    } catch (e) { /* Cookie nicht möglich – der Server kennt die Wahl ohnehin */ }
    location.reload();
  });
  // Geräte
  inhalt.querySelectorAll('[data-abmelden]').forEach((b) => b.addEventListener('click', async () => {
    const z = b.closest('[data-g]');
    if (!(await bestaetigen(t('Gerät abmelden?'), t('„{name}“ muss sich danach neu anmelden.', { name: z.querySelector('[data-g-name]').textContent }), t('Abmelden')))) return;
    if (await versuche(() => api.del(`/profil/geraete/${b.dataset.abmelden}`), t('Gerät abgemeldet'))) z.remove();
  }));
  inhalt.querySelectorAll('[data-umbenennen]').forEach((b) => b.addEventListener('click', () => {
    const z = b.closest('[data-g]');
    const box = b.closest('.geraet-name');
    const name = box.querySelector('[data-g-name]');
    const g = p.geraete.find((x) => String(x.id) === z.dataset.g);
    const f = document.createElement('input');
    f.className = 'einst-feld geraet-feld'; f.maxLength = 80; f.value = g.eigener_name || g.name; f.placeholder = g.erkannt; f.setAttribute('aria-label', t('Gerätename'));
    name.hidden = true; b.hidden = true; box.prepend(f); f.focus(); f.select();
    let fertig = false;
    const ende = async (ok) => {
      if (fertig) return; fertig = true;
      const neu = f.value.trim();
      f.remove(); name.hidden = false; b.hidden = false;
      if (!ok || neu === (g.eigener_name || g.name)) return;
      const r = await versuche(() => api.put(`/profil/geraete/${g.id}`, { name: neu }));
      if (r) {
        const n = r.geraete.find((x) => x.id === g.id);
        Object.assign(g, n);
        name.textContent = n.name;
        if (n.id === app.ich.geraet_id) app.ich.geraet_name = n.name;
        toast(neu ? t('Gerätename gespeichert') : t('Gerätename wieder automatisch'), 'gut');
      }
    };
    f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ende(true); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ende(false); } });
    f.addEventListener('blur', () => ende(true));
  }));
}

/** „Lorenzos PC · Windows Client“, „Pixel 8 · Android-App“, „Browser · Firefox“ – oben in der Gruppe „Dieses Gerät“ */
function geraetBeschreibung(app) {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const art = nativ ? 'Windows Client' : android ? t('Android-App') : browser ? t('Browser · {name}', { name: browser }) : t('Browser');
  const name = app.ich.geraet_name || '';
  return [name, browser && name.includes(browser) && !nativ && !android ? '' : art].filter(Boolean).join(' · ');
}

/** Dieses Gerät › App & Updates: Version und Updates der App, mit welchem Server sie spricht, wie das Gerät in Amberwave heißt */
function appZeichnen(app, inhalt, signal) {
  const knoepfe = `<div class="os-knoepfe app-upd-knoepfe" style="margin:0"><button type="button" class="btn btn-zweit btn-klein" data-upd-suchen>${icon('suche', 16)}<span>${t('Nach Updates suchen')}</span></button>
    <button type="button" class="btn btn-klein" data-upd-los hidden>${icon('download', 16)}<span>${t('Jetzt installieren')}</span></button></div>`;
  let appKarte = '';
  if (nativ) {
    appKarte = karte(t('App'), `
      ${zeile('version', `Amberwave Windows Client ${h(nativ.version || '')}`, '<span data-upd-text></span><span class="app-upd-balken" data-upd-balken hidden><i></i></span>', nativ.update?.suchen ? knoepfe : '')}
      <div data-upd-ablauf hidden>${zeile('upd_ablauf', t('Was dabei passiert'), t('Amberwave schließt sich kurz, installiert die neue Version und öffnet sich wieder. Die Wiedergabe pausiert solange.'), '')}</div>
      ${nativ.clientEinst ? zeile('tray', t('Im Infobereich weiterlaufen'), t('Fenster schließen beendet Amberwave nicht – der PC bleibt per Fernsteuerung erreichbar. Ganz beenden: Rechtsklick aufs Symbol im Infobereich › Beenden.'),
        schalter(true, `data-client-einst="tray" aria-label="${h(t('Im Infobereich weiterlaufen'))}"`)) : ''}
      ${nativ.clientEinst ? zeile('autostart', t('Mit Windows starten'), t('Startet unsichtbar im Infobereich – so lässt sich der PC gleich nach dem Anmelden fernsteuern.'),
        schalter(false, `data-client-einst="autostart" aria-label="${h(t('Mit Windows starten'))}"`)) : ''}`, '<span data-upd-chip></span>');
  } else if (android) {
    appKarte = karte(t('App'), `
      ${zeile('version', t('Amberwave für Android {version}', { version: h(String(androidRufen('version') || '')) }), '<span data-upd-text></span><span class="app-upd-balken" data-upd-balken hidden><i></i></span>', knoepfe)}
      <div data-upd-ablauf hidden>${zeile('upd_ablauf', t('Was dabei passiert'), t('Die App lädt die neue Version, danach fragt Android einmal, ob Amberwave installieren darf. Musik, Offline-Titel und Anmeldung bleiben.'), '')}</div>
      ${zeile('upd_auto', t('Selbst nach Updates schauen'), t('Zweimal am Tag – installiert wird nur, wenn du es sagst.'), `<span class="einst-wert">${t('an')}</span>`)}`, '<span data-upd-chip></span>');
  } else {
    appKarte = karte(t('App'), zeile('version', t('Amberwave im Browser · {version}', { version: h(app.ich.app.version) }),
      t('Die Oberfläche kommt immer vom Server – ein Update des Servers bringt sie mit. Am Handy und am PC gibt es Amberwave auch als App mit eigenem Update-Knopf.'), ''));
  }
  const serverKarte = karte(t('Server'), zeile('server', h(location.host), android || nativ ? t('Mit diesem Server spricht die App – zuhause und unterwegs findet sie ihn von selbst.') : t('Mit diesem Server ist dieser Browser gerade verbunden.'),
    android || nativ?.serverWechseln ? `<button type="button" class="btn btn-zweit btn-klein" data-server-wechseln>${t('Anderen Server wählen')}</button>` : ''));
  inhalt.innerHTML = `${appKarte}${serverKarte}
    ${karte(t('Dieses Gerät in Amberwave'), `
      ${zeile('geraet_name', t('Name'), t('So erscheint das Gerät unter „Wiedergabe auf“, in „Wer hört gerade“ und bei deinen angemeldeten Geräten. Leer = automatisch.'), `<input type="text" class="einst-feld" data-geraet-name maxlength="60" placeholder="${h(app.ich.geraet_name || '')}" value="${h(app.ich.geraet_name || '')}" aria-label="${h(t('Name dieses Geräts'))}">`)}
      ${zeile('fern_erlaubt', t('Fernsteuerung erlauben'), t('Deine anderen Geräte dürfen die Wiedergabe hier steuern (Knopf „Wiedergabe auf …“ im Player). Admins können es immer.'),
        schalter(true, `data-fern-erlaubt aria-label="${h(t('Fernsteuerung erlauben'))}"`))}
      ${zeile('fern_max', t('Höchste Lautstärke per Fernsteuerung'), t('Schutz für nachts oder fürs Kinderzimmer – gilt nur für Befehle von anderen Geräten, hier selbst geht alles.'),
        `<select class="einst-feld" data-fern-max aria-label="${h(t('Höchste Lautstärke per Fernsteuerung'))}">${[100, 90, 80, 70, 60, 50, 40, 30].map((v) => `<option value="${v}">${v === 100 ? t('keine Grenze') : `${v} %`}</option>`).join('')}</select>`)}
      ${zeile('haelften', t('Zwei Hälften (Faltgeräte)'), t('Kopf, Player und „Läuft gerade“ links/rechts der Falz. Automatisch: wenn der Browser eine Falz meldet oder das Gerät wie ein aufgeklapptes Fold aussieht.'),
        `<select class="einst-feld" data-haelften-wahl aria-label="${h(t('Zwei Hälften'))}"><option value="">${t('Automatisch')}</option><option value="an">${t('Immer')}</option><option value="aus">${t('Nie')}</option></select>`)}
      <details class="falz-bericht"><summary>${t('Was meldet dieses Gerät?')} <span data-falz-kurz></span></summary><dl data-falz-liste></dl>
        <p class="einst-fuss">${t('Tipp: Fold halb zuklappen – die Liste aktualisiert sich von selbst. Steht bei „Falz-Schnittstelle“ „fehlt“, kann dieser Browser die Falz nicht melden; Chrome, Edge und Samsung Internet können es.')}</p></details>
    `)}
`;
  // Updates der App: Windows Client über die Brücke (Installer läuft eigenständig), Android ohne Dialog mit Fortschritt
  const txt = inhalt.querySelector('[data-upd-text]');
  const los = inhalt.querySelector('[data-upd-los]');
  const such = inhalt.querySelector('[data-upd-suchen]');
  const balken = inhalt.querySelector('[data-upd-balken]');
  const chipBox = inhalt.querySelector('[data-upd-chip]');
  const ablauf = inhalt.querySelector('[data-upd-ablauf]');
  const zeigen = (u) => {
    if (!txt) return;
    const st = u?.stand || '';
    const neu = u?.neu || u?.version || '';
    const laedt = st === 'laedt';
    txt.innerHTML = st === 'sucht' ? h(t('Sucht bei GitHub …'))
      : laedt ? h(t('{version} wird geladen · {p} %', { version: neu, p: u.prozent || 0 }))
        : st === 'startet' || st === 'installieren' ? h(nativ ? t('Wird installiert – Amberwave startet gleich in der neuen Version.') : t('Android fragt jetzt, ob Amberwave installieren darf.'))
          : st === 'fehler' ? h(u.fehler === 'github' ? t('GitHub ist gerade nicht erreichbar – später noch einmal versuchen.') : u.fehler && u.fehler !== 'laden' ? u.fehler : t('Das hat nicht geklappt – noch einmal versuchen.'))
            : st === 'aktuell' ? h(t('Auf dem neuesten Stand.'))
              : neu && st !== 'aktuell' ? `<b>${h(t('{version} ist da', { version: neu }))}</b>`
                : h(t('Schaut zweimal am Tag selbst nach – installiert wird nur, wenn du es sagst.'));
    const da = !!neu && !['aktuell', 'sucht', 'laedt', 'startet', 'installieren'].includes(st) && (nativ ? u?.installierbar !== false : true);
    if (los) los.hidden = !da;
    if (ablauf) ablauf.hidden = !da && !laedt;
    if (balken) { balken.hidden = !laedt; balken.querySelector('i').style.width = `${u?.prozent || 0}%`; }
    if (such) such.disabled = st === 'sucht' || laedt;
    if (chipBox) chipBox.innerHTML = laedt ? chip(t('Update lädt'), 'akzent') : da ? chip(t('Update da'), 'akzent') : st === 'aktuell' ? chip(t('aktuell'), 'gut') : '';
  };
  if (nativ?.update?.suchen) {
    nativ.update.info().then((u) => zeigen(u ? { ...u, neu: u.version } : null)).catch(() => zeigen(null));
    const ab = nativ.update.auf?.((u) => zeigen(u ? { ...u, neu: u.version } : null));
    signal?.addEventListener('abort', () => ab?.());
    such?.addEventListener('click', async () => {
      zeigen({ stand: 'sucht' });
      const r = await nativ.update.suchen().catch(() => null);
      if (!r?.ok) zeigen({ stand: 'fehler', fehler: 'github' });
      else if (!r.update) zeigen({ stand: 'aktuell' });
      else zeigen({ ...r.update, neu: r.update.version });
    });
    los?.addEventListener('click', async () => { los.disabled = true; await nativ.update.installieren().catch(() => false); los.disabled = false; });
  } else if (android) {
    const neueApp = typeof android.updateStand === 'function';
    window.awAndroidUpdate = (u) => { if (inhalt.isConnected) zeigen(u); };
    signal?.addEventListener('abort', () => { delete window.awAndroidUpdate; });
    zeigen(neueApp ? androidJson('updateStand') : null);
    such?.addEventListener('click', () => { if (neueApp) androidRufen('updateSuchen'); else androidRufen('updatePruefen'); });
    los?.addEventListener('click', () => androidRufen('updateInstallieren'));
  }
  inhalt.querySelector('[data-server-wechseln]')?.addEventListener('click', async () => {
    if (android) {
      if (!await bestaetigen(t('Anderen Server wählen?'), t('Die Offline-Musik auf diesem Handy gehört zu diesem Server und wird beim Wechsel gelöscht.'), t('Server wählen'), true)) return;
      androidRufen('serverWechseln');
    } else nativ?.serverWechseln?.();
  });
  // Name dieses Geräts (wie unter Konto › Angemeldete Geräte; leer = automatisch)
  const nameFeld = inhalt.querySelector('[data-geraet-name]');
  nameFeld?.addEventListener('change', async () => {
    const neu = nameFeld.value.trim();
    if (!app.ich.geraet_id) return;
    const r = await versuche(() => api.put(`/profil/geraete/${app.ich.geraet_id}`, { name: neu }));
    if (r) {
      const g = (r.geraete || []).find((x) => x.id === app.ich.geraet_id);
      app.ich.geraet_name = g?.name || neu;
      nameFeld.value = app.ich.geraet_name;
      toast(neu ? t('Gerätename gespeichert') : t('Gerätename wieder automatisch'), 'gut');
      const z = document.querySelector('.einst-geraet-name'); if (z) z.textContent = geraetBeschreibung(app);
    }
  });
  // Fernsteuerung: erlauben und Lautstärke-Grenze (am Gerät auf dem Server gemerkt – der Server prüft beides)
  api.get('/geraet/einstellungen').then((r) => {
    const e = r?.einstellungen || {};
    inhalt.querySelector('[data-fern-erlaubt]')?.setAttribute('aria-checked', String(e.fern_erlaubt !== false));
    const m = inhalt.querySelector('[data-fern-max]');
    if (m) m.value = String([100, 90, 80, 70, 60, 50, 40, 30].includes(Number(e.fern_max_lautstaerke)) ? Number(e.fern_max_lautstaerke) : 100);
  }).catch(() => {});
  inhalt.querySelector('[data-fern-erlaubt]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget, an = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(an));
    if (!(await versuche(() => api.put('/geraet/einstellungen', { einstellungen: { fern_erlaubt: an } }), an ? t('Fernsteuerung erlaubt') : t('Fernsteuerung aus')))) b.setAttribute('aria-checked', String(!an));
  });
  inhalt.querySelector('[data-fern-max]')?.addEventListener('change', async (e) => {
    const v = Number(e.target.value);
    if (await versuche(() => api.put('/geraet/einstellungen', { einstellungen: { fern_max_lautstaerke: v } }), v === 100 ? t('Keine Grenze') : t('Fernsteuerung höchstens {v} %', { v })) && app.fern) app.fern.maxVol = v / 100;
  });
  // Windows Client: im Infobereich weiterlaufen, mit Windows starten
  if (nativ?.clientEinst) {
    nativ.clientEinst().then((w) => {
      inhalt.querySelectorAll('[data-client-einst]').forEach((b) => b.setAttribute('aria-checked', String(!!w?.[b.dataset.clientEinst])));
    }).catch(() => {});
    inhalt.querySelectorAll('[data-client-einst]').forEach((b) => b.addEventListener('click', async () => {
      const an = b.getAttribute('aria-checked') !== 'true';
      b.setAttribute('aria-checked', String(an));
      const w = await nativ.clientEinstSetzen({ [b.dataset.clientEinst]: an }).catch(() => null);
      if (!w) { b.setAttribute('aria-checked', String(!an)); toast(t('Nicht gespeichert'), 'fehler'); return; }
      toast(b.dataset.clientEinst === 'tray' ? (an ? t('Läuft beim Schließen im Infobereich weiter') : t('Schließen beendet Amberwave')) : (an ? t('Startet mit Windows') : t('Startet nicht mehr mit Windows')), 'gut');
    }));
  }
  // Faltgerät: Wahl + Live-Bericht
  const hw = inhalt.querySelector('[data-haelften-wahl]');
  hw.value = falzWahl();
  hw.addEventListener('change', () => falzWahlSetzen(hw.value));
  const falzZeigen = () => {
    if (!inhalt.isConnected) { window.removeEventListener('aw-falz', falzZeigen); return; }
    const st = falzStatus();
    inhalt.querySelector('[data-falz-liste]').innerHTML = falzBericht(st).map(([k, w]) => `<dt>${h(k)}</dt><dd>${h(w)}</dd>`).join('');
    inhalt.querySelector('[data-falz-kurz]').textContent = st.buch ? t('· halb geklappt (Buch)') : st.tisch ? t('· aufgestellt (Laptop)') : '';
  };
  falzZeigen();
  window.addEventListener('aw-falz', falzZeigen, signal ? { signal } : undefined);
}

/** Dieses Gerät › Offline: Qualität beim Speichern, am Handy nur im WLAN */
function speichernZeichnen(app, inhalt) {
  const pl = app.player;
  const persoenlich = (feld, wert) => {
    pl.einst[feld] = wert;
    pl.einstSpeichern();
    api.put('/geraet/einstellungen', { einstellungen: { [feld]: wert } }).catch(() => {});
    toast(t('Übernommen'));
  };
  inhalt.innerHTML = `
    ${offlineAn() ? karte(t('Speichern'), `
      ${zeile('offline_qualitaet', `<label for="ew-oq">${t('Qualität beim Speichern')}</label>`, t('Gilt für neu gespeicherte Titel. Höher klingt besser und braucht mehr Platz: Opus 256 etwa 2 MB pro Minute, Original etwa 5–10 MB.') + (offlineStufen().length < 4 && android ? ' ' + t('Mehr hat der Admin nicht freigegeben.') : ''),
        `<select id="ew-oq" class="einst-feld" data-offline-q>${offlineStufen().map((q) => `<option value="${q}" ${offlineAktuell() === q ? 'selected' : ''}>${h(offlineQualitaetText(q))}</option>`).join('')}</select>`)}
      ${android ? zeile('offline_wlan', t('Nur im WLAN laden'), t('Im Mobilfunk wartet das Speichern, bis wieder WLAN da ist.'), schalter(!!androidJson('einstellungen')?.nurWlan, `data-offline-wlan aria-label="${h(t('Nur im WLAN laden'))}"`)) : ''}
    `) : ''}
    ${karte(t('Gespeicherte Titel'), zeile('offline_liste', t('Auf diesem Gerät'), t('Was gespeichert ist, wie viel Platz es braucht, und neu laden oder löschen.'), `<a class="btn btn-zweit btn-klein" href="/offline" data-link>${t('Öffnen')}</a>`))}
    ${app.ich.user.rolle === 'admin' ? quer('offline', t('<b>Offline & Dateien</b> · Grenzen für alle Geräte'), 'alle') : ''}`;
  inhalt.querySelector('[data-offline-q]')?.addEventListener('change', (ev) => {
    offlineWunsch(ev.target.value);
    persoenlich('offline_qualitaet', ev.target.value);
    if (offline.andereQualitaet()) toast(t('Schon gespeicherte Titel lassen sich unter „Auf diesem Gerät“ neu laden.'), 'info', 6000);
  });
  inhalt.querySelector('[data-offline-wlan]')?.addEventListener('click', (ev) => {
    const b = ev.currentTarget, an = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(an));
    androidRufen('einstellungSetzen', 'nurWlan', an ? '1' : '0');
    toast(t('Übernommen'));
  });
}

function wiedergabeZeichnen(app, inhalt) {
  const pl = app.player;
  const admin = app.ich.user.rolle === 'admin';
  const e = pl.einst;
  const dg = LueckenlosMotor.diagnose();
  const jn = (x) => (x ? t('ja') : t('nein'));
  const qOpt = (feld, auto) => QUALITAETEN.map(([w, tx]) => `<option value="${w}" ${e[feld] === w ? 'selected' : ''}>${h(w === 'auto' ? auto : tx)}</option>`).join('');
  inhalt.innerHTML = `
    ${karte(t('Qualität'), `
      ${zeile('qualitaet_heim', `<label for="ew-qh">${t('Zuhause')}</label>`, t('Im Heimnetz – auch über die öffentliche Adresse. „Original“ spielt die Datei unverändert; was hier nicht abspielbar ist (z. B. DSD, APE), wird umgewandelt.'), `<select id="ew-qh" class="einst-feld" data-qualitaet="heim">${qOpt('qualitaet_heim', t('Automatisch (Original, wenn möglich)'))}</select>`)}
      ${zeile('qualitaet_unterwegs', `<label for="ew-qu">${t('Unterwegs')}</label>`, t('Über das Internet und Mobilfunk. Original braucht viel Datenvolumen.'), `<select id="ew-qu" class="einst-feld" data-qualitaet="unterwegs">${qOpt('qualitaet_unterwegs', t('Automatisch ({was})', { was: pl.mobil ? t('Handy/Tablet: Opus 160, im Mobilfunk 128') : 'Opus 256' }))}</select>`)}
    `, chip(pl.netz?.lokal ? t('gerade zuhause') : t('gerade unterwegs'), pl.netz?.lokal ? 'gut' : ''))}
    ${karte(t('Lückenlos'), `
      ${zeile('lueckenlos', t('Titel ohne Pause aneinanderhängen'), t('Live-Alben und durchgehende Alben laufen auf das Sample genau durch. Nur ausschalten, wenn ein Gerät Probleme macht.'), schalter(e.lueckenlos !== false, `data-lueckenlos aria-label="${h(t('Lückenlose Wiedergabe'))}"`))}
      ${zeile('lueckenlos_vorrang', `<label for="ew-lv">${t('Wenn „Original“ hier nicht lückenlos geht')}</label>`, h(t('Dieses Gerät: {mse} · FLAC-Strom: {flac} · Opus-Strom: {opus}', { mse: dg.mse || t('keine Media Source Extensions'), flac: jn(dg.flac), opus: jn(dg.opus) }) + (pl.motorFehlerText ? ' · ' + t('zuletzt gestört: {fehler}', { fehler: pl.motorFehlerText }) : '')),
        `<select id="ew-lv" class="einst-feld" data-lueckenlos-vorrang><option value="ja" ${e.lueckenlos_vorrang !== false ? 'selected' : ''}>${t('Lückenlos mit Opus 256 (empfohlen)')}</option><option value="nein" ${e.lueckenlos_vorrang === false ? 'selected' : ''}>${t('Original, dafür mit kurzen Pausen')}</option></select>`)}
    `)}
    ${karte(t('Lautstärke angleichen'), `
      ${zeile('lautheit', t('Verfahren'), t('EBU R128. Albumweise, wenn Titel eines Albums in Reihenfolge laufen – leise Intros bleiben leise; sonst je Titel. Kein Limiter, keine Kompression. „Aus“ hält die Wiedergabe bitgenau.'), segment([['aus', t('Aus')], ['auto', t('Automatisch')]], e.lautheit === 'aus' ? 'aus' : 'auto', `data-lautheit aria-label="${h(t('Lautstärke angleichen'))}"`))}
      ${zeile('lautheit_ziel', `<label for="ew-lz">${t('Zielwert')}</label>`, t('Angehoben wird nur so weit, dass der True-Peak unter −1 dBTP bleibt.'), `<select id="ew-lz" class="einst-feld" data-lautheit-ziel ${e.lautheit === 'aus' ? 'disabled' : ''}>${LAUTHEIT_ZIELE.map(([w, tx]) => `<option value="${w}" ${Number(e.lautheit_ziel) === w ? 'selected' : ''}>${h(tx)}</option>`).join('')}</select>`)}
      ${admin ? quer('lautheit', t('<b>Lautheitsanalyse</b> des Servers – misst die Dateien, nach denen hier angeglichen wird'), 'alle') : ''}
    `)}
    ${karte(t('Anzeige und Klang'), `
      ${zeile('pegel', t('Pegelanzeige im Player'), t('Kleine Spitzenpegel-Meter (dBFS) neben der Qualität. Läuft im Browser über Web Audio; an Handy/Tablet standardmäßig aus.'), schalter(pl.pegelAn, `data-pegel aria-label="${h(t('Pegelanzeige'))}"`))}
      ${zeile('klang', t('Raumklang und Effekte'), t('Upmix, Hall, Glow, Iron, Silk und EQ stellst du direkt im Player ein – über die Klang-Knöpfe und das Effektrack. Gemerkt wird pro Gerät.'), `<button type="button" class="btn btn-zweit btn-klein" data-rack-oeffnen>${t('Effektrack öffnen')}</button>`)}
      ${admin ? quer('raeume', t('<b>Räume verwalten</b> · eigene Impulsantworten für den Hall'), 'alle') : ''}
      ${nativ ? quer('ausgabe', t('<b>Ausgabe</b> und <b>Lautsprecher & Raum</b> dieses PCs'), 'geraet') : ''}
    `)}`;
  inhalt.querySelectorAll('[data-qualitaet]').forEach((s) => s.addEventListener('change', () => { pl.qualitaetSetzen(s.value, s.dataset.qualitaet); toast(t('Übernommen')); app.leiste?.aktualisieren?.(); }));
  const persoenlich = (feld, wert, neuLaden = false) => {
    pl.einst[feld] = wert;
    pl.einstSpeichern();
    api.put('/geraet/einstellungen', { einstellungen: { [feld]: wert } }).catch(() => {});
    if (neuLaden && pl.track && pl.audio.src) pl.laden(pl.zeit, !pl.audio.paused);
    toast(t('Übernommen'));
  };
  inhalt.querySelector('[data-lueckenlos]').addEventListener('click', (ev) => { const b = ev.currentTarget, an = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(an)); persoenlich('lueckenlos', an, true); });
  inhalt.querySelector('[data-lueckenlos-vorrang]').addEventListener('change', (ev) => persoenlich('lueckenlos_vorrang', ev.target.value === 'ja', true));
  inhalt.querySelectorAll('[data-lautheit] button').forEach((b) => b.addEventListener('click', async () => {
    inhalt.querySelectorAll('[data-lautheit] button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    inhalt.querySelector('[data-lautheit-ziel]').disabled = b.dataset.w === 'aus';
    await pl.lautheitSetzen({ lautheit: b.dataset.w });
    toast(b.dataset.w === 'aus' ? t('Lautstärke-Angleich aus') : t('Lautstärke-Angleich an'));
  }));
  inhalt.querySelector('[data-lautheit-ziel]').addEventListener('change', async (ev) => { await pl.lautheitSetzen({ lautheit_ziel: Number(ev.target.value) }); toast(t('Übernommen')); });
  inhalt.querySelector('[data-pegel]').addEventListener('click', (ev) => {
    const b = ev.currentTarget, an = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(an));
    pl.pegelSetzen(an);
    toast(an ? t('Pegelanzeige an') : t('Pegelanzeige aus – bitgenau wieder nach Neuladen der Seite'));
  });
  inhalt.querySelector('[data-rack-oeffnen]').addEventListener('click', () => {
    const k = document.querySelector('[data-rack-leiste]');
    if (k && getComputedStyle(k).display !== 'none') k.click(); else document.querySelector('[data-rk-leiste]')?.click();
  });
}

// ---------- Windows-Ausgabe: Signalweg als Bühne, Geräte gruppiert, Einstellungen darunter ----------
const khz = (r) => `${(Math.round(r / 100) / 10).toLocaleString(locale, { maximumFractionDigits: 1 })} kHz`;
const istAsioId = (id) => String(id || '').startsWith('asio:');
const kanalText = (k) => (k >= 8 ? '7.1' : k >= 6 ? '5.1' : k === 4 ? t('Quadro') : t('{n} Kanäle', { n: k || 2 }));
const BUEHNE_ICON = {
  datei: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><circle cx="10" cy="15" r="2"/><path d="M12 15V9.5l3 1"/>',
  engine: '<path d="M3 12h3l2-5 4 10 3-7 2 2h4"/>',
  treiber: '<rect x="2" y="7" width="20" height="10" rx="2.5"/><circle cx="12" cy="12" r="2.4"/><circle cx="17" cy="12" r="1.6"/><path d="M5 10.5h3M5 13.5h3"/>',
  mixer: '<path d="M6 4v16M12 4v16M18 4v16"/><rect x="4" y="13" width="4" height="3" rx="1"/><rect x="10" y="7" width="4" height="3" rx="1"/><rect x="16" y="11" width="4" height="3" rx="1"/>',
  schild: '<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z"/><path d="m8.8 12.2 2.2 2.2 4.3-4.6"/>',
  pfeil: '<path d="m9 6 6 6-6 6"/>',
};
const ICON_GERAET = {
  interface: '<rect x="2" y="7" width="20" height="10" rx="2.5"/><circle cx="12" cy="12" r="2.4"/><circle cx="17" cy="12" r="1.6"/><path d="M5 10.5h3M5 13.5h3"/>',
  lautsprecher: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><circle cx="12" cy="14.5" r="3.6"/><circle cx="12" cy="7" r="1.6"/>',
  receiver: '<rect x="2" y="6" width="20" height="11" rx="2"/><path d="M6 20h12M8 9.5h8M8 12.5h5"/>',
  kopfhoerer: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>',
  windows: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
};
const AUGE_ZU = '<path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A9.6 9.6 0 0 1 12 5c5 0 9 4.5 10 7a12.6 12.6 0 0 1-3 4M6.2 6.6C4.2 8 2.8 10 2 12c1 2.5 5 7 10 7a9.4 9.4 0 0 0 4.2-1"/>';
const AUGE = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
function geraetArt(g) {
  if (!g || g.id === '') return 'windows';
  if (istAsioId(g.id)) return 'interface';
  const n = `${g.name || ''}`.toLowerCase();
  if (/hdmi|receiver|\bav\b|displayport|nvidia|amd high definition|intel.*display/.test(n)) return 'receiver';
  if (/kopfh|headphone|headset|dac|usb audio/.test(n)) return 'kopfhoerer';
  return 'lautsprecher';
}
const treiberName = (g) => (g ? g.eigener_name || String(g.name || '').replace(/^ASIO · /, '') || t('Windows-Standardgerät') : t('Windows-Standardgerät'));
/** Anzeigename: ASIO-Ausgang „Treiber · Ausgang“ nur, wo der Treiber nicht schon dasteht */
const geraetName = (g, mitTreiber = true) => (g?.ausgang ? (mitTreiber ? `${ausgangName(g.ausgang)} · ${treiberName(g)}` : ausgangName(g.ausgang)) : treiberName(g));

function ausgabeZeichnen(app, inhalt, signal) {
  if (!nativ) {
    inhalt.innerHTML = karte('', `<p class="einst-leer">${icon('computer', 22)}${t('Diese Einstellungen gibt es nur im Amberwave Windows Client – dort wählst du Ausgabegerät, Exklusiv-Modus, ASIO und Abtastrate für diesen PC.')}</p>`);
    return;
  }
  const pl = app.player;
  const merkenGeht = typeof nativ.geraetMerken === 'function';
  let geraete = [], wahl = { geraet: '', exklusiv: false, rate: 0, aufschlag: 250 }, ausgeblendetZeigen = false, bearbeitet = null;
  const kanalInfo = {};   // ASIO-Treiber → { gesamt, belegt }
  inhalt.innerHTML = `
    <section class="aus-buehne" data-k="geraet" data-buehne aria-label="${h(t('Signalweg'))}"></section>
    <div class="einst-karte" data-k="geraete"><h2><span>${t('Ausgabegerät')}</span><span class="einst-chip" data-geraete-zahl></span></h2><div class="aus-geraete" data-geraete><div class="lade"></div></div></div>
    ${karte('', `
      ${zeile('modus', t('Modus'), '<span data-modus-text></span>', segment([['geteilt', t('Geteilt')], ['exklusiv', t('Exklusiv')]], 'geteilt', `data-modus aria-label="${h(t('Modus'))}"`))}
      ${zeile('rate', `<label for="en-rate">${t('Abtastrate am Gerät')}</label>`, t('„Folgt der Datei“ bleibt bitgenau, das Interface schaltet aber bei jedem Ratenwechsel um – manche knacken dabei. Fest bzw. „Beste des Geräts“: das Interface bleibt auf einer Rate, anderes wird linearphasig umgerechnet (Störungen unter −150 dB), Übergänge bleiben lückenlos. Gemerkt für dieses Gerät.'), '<select id="en-rate" class="einst-feld" data-n-rate></select>')}
      ${zeile('aufschlag', `<label for="en-aufschlag">${t('Pause nach dem Umschalten')}</label>`, t('Wie beim CD-Wechsel: lieber kurz Stille als ein abgeschnittener Anfang. Manche Interfaces geben ihren Ausgang nach einem Ratenwechsel erst spät frei. Gemerkt für dieses Gerät.') + ' <span class="aus-zeitleiste" data-zeitleiste></span>', `<select id="en-aufschlag" class="einst-feld" data-n-aufschlag>${AUFSCHLAG_STUFEN.map(([w, tx]) => `<option value="${w}">${tx}</option>`).join('')}</select>`)}
      ${zeile('asio', t('ASIO-Treiber'), t('Puffergröße und Taktquelle stellt das Treiberfenster des Herstellers ein.'), `<button type="button" class="btn btn-zweit btn-klein" data-n-asio>${t('Treiber-Einstellungen …')}</button>`, 'data-asio-zeile hidden')}
    `)}
    <p class="einst-fuss aus-fuss">${t('Bitgenau (exklusiv oder ASIO) heißt: Lautstärke 100 %, Lautstärke-Angleich aus und keine Effekte – sonst rechnet die Engine (64 Bit, mit Dither).')} Amberwave Windows Client ${h(nativ.version || '')}.</p>`;
  const $ = (s) => inhalt.querySelector(s);
  const aktuell = () => geraete.find((g) => g.id === wahl.geraet) || (wahl.geraet === '' ? { id: '', name: t('Windows-Standardgerät') } : null);

  // ----- Bühne: Datei → Engine → Treiber/Windows → Ausgang (feste Maße; Umbruch je nach Platz macht das CSS) -----
  const buehne = () => {
    const f = pl.audio.format;
    const g = aktuell();
    const asio = f ? f.asio : istAsioId(wahl.geraet);
    const exkl = f ? f.exklusiv && !f.asio : wahl.exklusiv && !asio;
    const weg = asio ? 'asio' : exkl ? 'exklusiv' : 'geteilt';
    const bw = app.leiste?.bewertung?.() || { stufe: 'transparent', grund: '' };
    const tr = pl.track;
    const codec = (tr?.format?.codec || tr?.format?.datei || '').replace(/^pcm_.*/, 'PCM').toUpperCase();
    const gr = f ? f.geraet_rate || f.aus_rate : 0;
    const ms = f && f.latenz && gr ? `${zahl(Math.round(f.latenz / gr * 10000) / 10)} ms` : '';
    const status = !f ? { klasse: '', text: t('noch nichts abgespielt') }
      : bw.stufe === 'bitgenau' ? { klasse: 'gut', text: t('bitgenau') } : bw.stufe === 'transparent' ? { klasse: 'gut', text: t('transparent') } : { klasse: 'warn', text: t('verändert') };
    const kopf = weg === 'asio'
      ? ['', 'ASIO', t('Direkt zum Treiber.'), f?.umgerechnet ? t('Kein Windows-Mixer, keine Systemklänge – auf die feste Rate rechnet Amberwave selbst um, linearphasig und transparent.') : t('Kein Windows-Mixer, kein Umrechnen, keine Systemklänge – jedes Sample kommt so am Wandler an, wie es in der Datei steht.')]
      : weg === 'exklusiv'
        ? ['klein', t('Exklusiv'), t('Amberwave hat das Gerät für sich.'), t('An der Windows-Mischung vorbei, die Abtastrate folgt der Datei. Andere Programme sind solange stumm.')]
        : ['klein leise', t('Geteilt'), t('Windows mischt mit.'), t('Andere Programme bleiben hörbar – dafür mischt und rechnet Windows. Für bitgenau „Exklusiv“ wählen oder ein ASIO-Gerät.')];
    const ic = (n, gr2 = 15) => `<svg width="${gr2}" height="${gr2}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BUEHNE_ICON[n] || n}</svg>`;
    const st = (art, titel, symbol, name, wert, det, extra = '') => `<div class="aus-st ${art}" ${extra}><span class="aus-st-zeile"><span class="aus-klein">${titel}</span>${symbol}</span><b title="${h(name)}">${h(name)}</b><span class="aus-st-wert">${wert ? h(wert) : ''}</span><span class="aus-st-det">${det}</span></div>`;
    const ver = (k, chip = '') => `<div class="aus-ver ${k}" aria-hidden="true">${ic('pfeil', 16)}${chip ? `<span class="aus-ver-chip">${h(chip)}</span>` : ''}</div>`;
    // Treiber bzw. Windows-Mixer
    const treiber = weg === 'asio'
      ? st('treiber', t('ASIO-Treiber'), ic('treiber'), g?.eigener_name || (f?.geraet || treiberName(g)).replace(/^ASIO · /, ''), ms ? t('Latenz {ms}', { ms }) : '', f ? '<i></i>' + t('läuft') : t('bereit'))
      : weg === 'exklusiv'
        ? st('treiber', t('WASAPI exklusiv'), ic('treiber'), t('Windows-Treiber'), '', t('direkt, ohne Mischung'))
        : st('mixer', t('Windows-Audio'), ic('mixer'), t('Mixer'), f && gr && Math.abs(gr - f.rate) > 1 ? `${khz(f.rate)} → ${khz(gr)}` : '', t('mischt Programme und Systemklänge dazu'));
    // Ausgang: ASIO-Ausgang mit Symbol und Kanälen, sonst das Windows-Gerät
    const ausgang = g?.ausgang
      ? st('ausgang', t('Ausgang'), `<span class="aus-st-sym">${symbolSvg(symbolVon(g.ausgang), 18)}</span>`, ausgangName(g.ausgang), gr ? khz(gr) : '', h(ausgangUnter(g.ausgang)))
      : st('ausgang', t('Ausgang'), `<span class="aus-st-sym">${ic(ICON_GERAET[geraetArt(g)], 18)}</span>`, geraetName(g, false), gr ? khz(gr) : '', g && g.id !== '' ? h(`${g.kanaele ? `${kanalText(g.kanaele)} · ` : ''}${asio ? 'ASIO' : 'WASAPI'}`) : t('folgt der Einstellung in Windows'));
    const format = f ? f.aus_format || '' : '';
    const genau = !!f && bw.stufe === 'bitgenau';
    const engineWert = !f ? '' : genau ? t('bitgenau') : format;
    const engineText = !f ? t('wartet auf den ersten Titel') : genau ? t('reicht unverändert durch') : h(bw.grund || t('rechnet in 64 Bit'));
    const umweg = weg !== 'geteilt'
      ? `<div class="aus-umweg">${ic('schild', 22)}<div><span><s>${t('Windows-Audio')}</s> <em>${t('umgangen')}</em></span><span>${f?.umgerechnet ? t('kein Windows-Mixer') : t('kein Mixer, kein Umrechnen')}</span></div></div>`
      : `<div class="aus-umweg">${ic('mixer', 22)}<div><span><em>${t('Windows mischt')}</em></span><span>${t('für bitgenau: Exklusiv oder ASIO')}</span></div></div>`;
    const b = $('[data-buehne]');
    b.className = `aus-buehne ${weg}${f ? '' : ' ruhe'}${f && pl.audio.aussetzerZahl ? ' mit-aussetzern' : ''}`;
    // Signalweg als Kette: jede Stufe unverändert / verändert / umgangen, umschaltbar, wo es geht
    const stufe = (z, ico, titel, det, extra = '') => `<li class="sw-s ${z}"><span class="sw-punkt">${ic(ico, 15)}</span><div class="sw-tx"><b>${titel}</b><small>${det}</small></div><span class="sw-st ${z}">${{ gleich: t('unverändert'), transp: t('transparent'), anders: t('verändert'), weg: t('umgangen') }[z]}</span><span class="sw-tun">${extra}</span></li>`;
    const sw = [];
    sw.push(stufe('gleich', 'datei', t('Datei'), f ? h(`${codec || 'PCM'} · ${f.bits} Bit · ${khz(f.rate)} · ${kanalText(f.kanaele)}`) : t('noch nichts abgespielt')));
    const orig = !pl.modus || pl.modus.art === 'original' || pl.modus.qualitaet === 'original';
    if (!orig) sw.push(stufe('anders', 'engine', t('Übertragung'), h(t('verlustbehaftet vom Server ({q})', { q: pl.modus.qualitaet }))));
    // verändert, aber ohne hörbaren Verlust (64 Bit, Dither, linearphasige Umrechnung): grün „transparent“ – bei 16 Bit am Gerät nicht
    const transp = f && f.aus_format === '16 Bit' ? 'anders' : 'transp';
    const angleich = pl.einst.lautheit !== 'aus';
    const lh = angleich && tr ? pl.lautheitFuer?.(tr) : null;
    sw.push(stufe(angleich && lh && Math.abs(lh.db || 0) > 0.05 ? transp : 'gleich', 'engine', t('Lautstärke angleichen'),
      !angleich ? t('aus') : lh ? h(`${(lh.db > 0 ? '+' : '') + zahl(Math.round(lh.db * 10) / 10)} dB${lh.art === 'album' ? ` · ${t('Album')}` : ''}`) : t('an – wartet auf den Titel'),
      schalter(angleich, `data-sw="angleich" aria-label="${h(t('Lautstärke angleichen'))}"`)));
    const rk = pl.raumklang;
    const effekte = rk?.angeschlossen && !pl.bypass ? (pl.einst.reihe || []).filter((x) => rk.stufeWirksam(x)).map((x) => ({ glow: 'Glow', iron: 'Iron', silk: 'Silk', eq: 'EQ' })[x] || t('Plug-in')) : [];
    if (rk?.aktiv && !pl.bypass) effekte.unshift('Space');
    sw.push(stufe(effekte.length ? 'anders' : 'gleich', 'engine', t('Space, Effekte & Plug-ins'), effekte.length ? h(effekte.join(' → ')) : pl.bypass ? t('Rack überbrückt') : t('aus'),
      schalter(!pl.bypass, `data-sw="rack" aria-label="${h(t('Effekte'))}" title="${h(t('Alle Effekte überbrücken oder wieder einschalten'))}"`)));
    const bass = pl.ausgangBassInfo;
    if (bass?.an) sw.push(stufe(transp, 'engine', t('Bassmanagement'), h(t('unter {hz} Hz zum Subwoofer', { hz: bass.hz })), `<a href="/einstellungen/lautsprecher" data-link class="sw-link">${t('Lautsprecher')}</a>`));
    if (g?.ausgang) sw.push(stufe(f && f.aus_kanaele < f.kanaele ? 'anders' : 'gleich', 'pfeil', t('Kanäle'), h(`${ausgangName(g.ausgang)} · ${ausgangUnter(g.ausgang)}${f && f.aus_kanaele < f.kanaele ? ` · ${t('heruntergemischt')}` : ''}`)));
    sw.push(weg === 'geteilt'
      ? stufe(f && gr && Math.abs(gr - f.rate) > 1 ? 'anders' : 'gleich', 'mixer', t('Windows-Mixer'), f && gr && Math.abs(gr - f.rate) > 1 ? h(t('mischt mit und rechnet {von} → {nach} um', { von: khz(f.rate), nach: khz(gr) })) : t('mischt Programme und Systemklänge dazu'))
      : stufe('weg', 'mixer', t('Windows-Mixer'), weg === 'asio' ? t('ASIO geht an Windows vorbei') : t('Exklusiv – Amberwave hat das Gerät für sich')));
    sw.push(stufe(f?.umgerechnet ? transp : 'gleich', 'treiber', weg === 'asio' ? t('ASIO-Treiber') : 'WASAPI', f ? h(`${gr ? khz(gr) : ''}${format ? ` · ${format}` : ''}${f.umgerechnet ? ` · ${t('fest, linearphasig umgerechnet')}` : ''}${ms ? ` · ${ms}` : ''}`) : t('bereit')));
    sw.push(stufe('gleich', 'treiber', t('Wandler'), h(g?.ausgang ? treiberName(g) : geraetName(g, false))));
    const urteil = !f ? `<div class="sw-urteil ruhe">${ic('schild', 18)}<div><b>${t('Noch nichts abgespielt')}</b><small>${t('Sobald ein Titel läuft, zeigt die Kette, was mit dem Signal passiert.')}</small></div></div>`
      : bw.stufe === 'bitgenau' ? `<div class="sw-urteil gut">${ic('schild', 18)}<div><b>${t('Bitgenau')}</b><small>${t('Jedes Sample kommt so am Wandler an, wie es in der Datei steht.')}</small></div></div>`
      : bw.stufe === 'transparent' ? `<div class="sw-urteil gut">${ic('schild', 18)}<div><b>${t('Transparent')}</b><small>${h(bw.grund || t('verändert, aber ohne hörbaren Verlust – nicht bitgenau'))}</small></div></div>`
      : `<div class="sw-urteil">${ic('engine', 18)}<div><b>${t('Verändert')}</b><small>${h(bw.grund || '')} · ${t('Für bitgenau: Angleich und Effekte aus, Lautstärke 100 %, Exklusiv oder ASIO.')}</small></div></div>`;
    b.innerHTML = `
      <div class="aus-kopf"><div class="aus-wort ${kopf[0]}">${kopf[1]}</div><div class="aus-kopf-tx"><b>${kopf[2]}</b><span>${kopf[3]}</span></div><span class="aus-status ${status.klasse}" title="${h(bw.grund || '')}"><i></i>${status.text}</span></div>
      ${urteil}<ol class="sw">${sw.join('')}</ol>
      <div class="aus-leiste">${umweg}<div class="aus-werte">
        <div><small>${t('Abtastrate')}</small><b>${gr ? khz(gr) : '—'}</b><span>${!f ? '&nbsp;' : f.umgerechnet ? t('fest, umgerechnet') : weg === 'geteilt' ? t('Mischrate von Windows') : t('folgt der Datei')}</span></div>
        <div><small>${t('Format am Gerät')}</small><b>${f ? h(format || '—') : '—'}</b><span>${f ? `${kanalText(f.aus_kanaele)}${f.geraet_kanaele > f.aus_kanaele ? ` ${t('von {kanaele}', { kanaele: kanalText(f.geraet_kanaele) })}` : ''}` : '&nbsp;'}</span></div>
        <div><small>${t('Latenz')}</small><b>${ms || '—'}</b><span>${f?.asio ? t('laut Treiber') : t('nur bei ASIO')}</span></div>
        <div><small>${t('Aussetzer')}</small><b class="${(pl.audio.aussetzerZahl || 0) ? 'warn' : 'gut'}">${f ? pl.audio.aussetzerZahl || 0 : '—'}</b><span>${t('seit dem Öffnen')}</span></div>
      </div></div>`;
  };

  // ----- Geräteliste: ASIO zuerst, ausgeblendete gesammelt -----
  const liste = () => {
    const box = $('[data-geraete]');
    const alle = [{ id: '', name: t('Windows-Standardgerät'), standard: false, virtuell: true }, ...geraete];
    const sichtbar = (g) => !g.aus || g.id === wahl.geraet || (g.treiber && g.treiber === String(wahl.geraet || '').split('#')[0]) || ausgeblendetZeigen;
    const gewTreiber = String(wahl.geraet || '').split('#')[0];
    const aus = alle.filter((g) => g.aus && g.id !== wahl.geraet && !(g.treiber && g.treiber === gewTreiber));
    const zahlG = new Set(geraete.map((g) => g.treiber || g.id)).size;
    const zahlAus = new Set(aus.map((g) => g.treiber || g.id)).size;
    $('[data-geraete-zahl]').textContent = tn(zahlG, '{n} Gerät', '{n} Geräte') + (zahlAus ? ` · ${t('{n} ausgeblendet', { n: zahlAus })}` : '');
    const zeileG = (g) => {
      const an = g.id === wahl.geraet;
      const asio = istAsioId(g.id);
      const marken = [asio ? '<span class="aus-marke asio">ASIO</span>' : '', asio ? `<span class="aus-marke gut">${t('bitgenau')}</span>` : '', g.standard ? `<span class="aus-marke">${t('Windows-Standard')}</span>` : '', !asio && g.kanaele > 2 ? `<span class="aus-marke">${kanalText(g.kanaele)}</span>` : ''].join('');
      const unter = g.virtuell ? t('folgt der Einstellung in Windows') : g.eigener_name ? t('erkannt als „{name}“', { name: h(g.name) }) : asio ? t('an Windows vorbei · immer exklusiv') : g.kanaele ? `${kanalText(g.kanaele)} · WASAPI` : 'WASAPI';
      const name = bearbeitet === g.id
        ? `<div class="aus-g-name"><input class="einst-feld aus-g-feld" data-name-feld value="${h(g.eigener_name || g.name)}" maxlength="80" aria-label="${h(t('Gerätename'))}" placeholder="${h(g.name)}"><span>${t('Enter speichert · leer = wieder „{name}“', { name: h(g.name) })}</span></div>`
        : `<button type="button" class="aus-g-name" data-waehlen aria-pressed="${an}"><b>${h(geraetName(g))}</b><span>${unter}</span></button>`;
      const werkzeug = merkenGeht && !g.virtuell ? `<span class="aus-g-wz">
          <button type="button" class="stift" data-umbenennen aria-label="${h(t('Umbenennen'))}" title="${h(t('Umbenennen'))}">${icon('stift', 15)}</button>
          <button type="button" class="stift" data-ausblenden aria-label="${g.aus ? t('Einblenden') : t('Ausblenden')}" title="${an ? t('Das gewählte Gerät bleibt sichtbar') : g.aus ? t('Einblenden') : t('Ausblenden')}" ${an && !g.aus ? 'disabled' : ''}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${g.aus ? AUGE : AUGE_ZU}</svg></button></span>` : '';
      return `<div class="aus-g${an ? ' an' : ''}${g.aus ? ' aus' : ''}" data-geraet-id="${h(g.id)}">
        <svg class="aus-g-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${ICON_GERAET[geraetArt(g)]}</svg>
        ${name}${marken ? `<span class="aus-marken">${marken}</span>` : ''}${werkzeug}${an ? `<span class="aus-haken">${icon('haken', 13)}</span>` : ''}</div>`;
    };
    // ASIO: je Treiber eine Karte mit seinen Ausgängen (ältere Clients liefern nur den Treiber – dann eine Zeile wie bisher)
    const treiberKarte = (gs) => {
      const tk = gs[0];
      const an = gs.some((g) => g.id === wahl.geraet);
      const n = gs.length;
      const name = bearbeitet === tk.treiber
        ? `<div class="aus-g-name"><input class="einst-feld aus-g-feld" data-name-feld value="${h(tk.eigener_name || tk.name.replace(/^ASIO · /, ''))}" maxlength="80" aria-label="${h(t('Gerätename'))}" placeholder="${h(tk.name.replace(/^ASIO · /, ''))}"><span>${t('Enter speichert · leer = wieder „{name}“', { name: h(tk.name.replace(/^ASIO · /, '')) })}</span></div>`
        : `<div class="aus-g-name"><b>${h(treiberName(tk))}</b><span>${tk.eigener_name ? `${t('erkannt als „{name}“', { name: h(tk.name.replace(/^ASIO · /, '')) })} · ` : ''}${tn(n, '{n} Ausgang eingerichtet', '{n} Ausgänge eingerichtet')}</span></div>`;
      const werkzeug = merkenGeht ? `<span class="aus-g-wz">
          <button type="button" class="stift" data-umbenennen aria-label="${h(t('Umbenennen'))}" title="${h(t('Umbenennen'))}">${icon('stift', 15)}</button>
          <button type="button" class="stift" data-ausblenden aria-label="${tk.aus ? t('Einblenden') : t('Ausblenden')}" title="${an ? t('Das gewählte Gerät bleibt sichtbar') : tk.aus ? t('Einblenden') : t('Ausblenden')}" ${an && !tk.aus ? 'disabled' : ''}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${tk.aus ? AUGE : AUGE_ZU}</svg></button></span>` : '';
      const busse = gs.map((g) => {
        const gw = g.id === wahl.geraet;
        return `<div class="aus-bus${gw ? ' an' : ''}" data-geraet-id="${h(g.id)}">
          <span class="aus-bus-sym">${symbolSvg(symbolVon(g.ausgang), 24)}</span>
          <button type="button" class="aus-g-name" data-waehlen aria-pressed="${gw}"><b>${h(ausgangName(g.ausgang))}</b><span>${h(ausgangUnter(g.ausgang))}</span></button>
          ${gw ? `<span class="aus-haken">${icon('haken', 13)}</span>` : ''}</div>`;
      }).join('');
      return `<div class="aus-treiber${an ? ' an' : ''}${tk.aus ? ' aus' : ''}" data-geraet-id="${h(tk.treiber)}">
        <div class="aus-treiber-kopf">
          <svg class="aus-g-icon" width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${ICON_GERAET.interface}</svg>
          ${name}<span class="aus-marken"><span class="aus-marke asio">ASIO</span><span class="aus-marke gut">${t('bitgenau')}</span></span>${werkzeug}
          ${nativ.ausgaengeLesen ? `<button type="button" class="btn btn-zweit btn-klein aus-routing" data-routing><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>${t('Ausgänge & Lautsprecher …')}</button>` : ''}
        </div>
        <div class="aus-busse">${busse}</div>
        ${kanalInfo[tk.treiber] ? `<div class="aus-frei"><span>${t('{frei} von {gesamt} Kanälen frei', { frei: kanalInfo[tk.treiber].gesamt - kanalInfo[tk.treiber].belegt, gesamt: kanalInfo[tk.treiber].gesamt })}</span>${nativ.ausgaengeLesen ? `<button type="button" class="aus-mini" data-routing>${t('+ Ausgang anlegen')}</button>` : ''}<a href="/einstellungen/lautsprecher" data-link class="aus-mini">${t('Lautsprecher & Belegung')}</a></div>` : ''}</div>`;
    };
    const asioAlle = alle.filter((g) => istAsioId(g.id) && sichtbar(g));
    const gruppen = [];
    for (const g of asioAlle) {
      if (!g.treiber) { gruppen.push({ alt: g }); continue; }
      const gr = gruppen.find((x) => x.treiber === g.treiber);
      if (gr) gr.gs.push(g); else gruppen.push({ treiber: g.treiber, gs: [g] });
    }
    // alle Ausgänge eines Treibers bleiben sichtbar, wenn einer davon gewählt ist
    for (const gr of gruppen) if (gr.treiber) gr.gs = alle.filter((g) => g.treiber === gr.treiber);
    const asioHtml = gruppen.map((gr) => (gr.alt ? `<div class="aus-raster">${zeileG(gr.alt)}</div>` : treiberKarte(gr.gs))).join('');
    const winG = alle.filter((g) => !istAsioId(g.id) && sichtbar(g));
    box.innerHTML = `${gruppen.length ? `<div class="aus-gruppe asio">${t('ASIO · an Windows vorbei')}</div>${asioHtml}` : ''}
      <div class="aus-gruppe">${t('Windows (WASAPI)')}</div><div class="aus-raster">${winG.map(zeileG).join('')}</div>
      ${zahlAus ? `<button type="button" class="aus-ausgeblendet" data-ausgeblendet-zeigen><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${ausgeblendetZeigen ? AUGE : AUGE_ZU}</svg>${tn(zahlAus, '{n} Gerät ausgeblendet', '{n} Geräte ausgeblendet')} · <b>${ausgeblendetZeigen ? t('wieder verbergen') : t('anzeigen')}</b></button>` : ''}`;
    box.querySelectorAll('[data-waehlen]').forEach((b) => b.addEventListener('click', () => geraetWaehlen(b.closest('[data-geraet-id]').dataset.geraetId)));
    box.querySelectorAll('[data-routing]').forEach((b) => b.addEventListener('click', () => {
      const t = b.closest('[data-geraet-id]').dataset.geraetId;
      const g = geraete.find((x) => x.treiber === t);
      ausgaengeFenster({ treiber: t, name: treiberName(g), aktiv: istAsioId(wahl.geraet) && wahl.geraet.split('#')[0] === t ? wahl.geraet.split('#')[1] : '', player: pl, nachher: () => { pl?.ausgangBassLaden?.(); neuLaden(); } });
    }));
    box.querySelector('[data-ausgeblendet-zeigen]')?.addEventListener('click', () => { ausgeblendetZeigen = !ausgeblendetZeigen; liste(); });
    box.querySelectorAll('[data-ausblenden]').forEach((b) => b.addEventListener('click', () => {
      const id = b.closest('[data-geraet-id]').dataset.geraetId;
      const gs = geraete.filter((x) => x.id === id || x.treiber === id);
      if (!gs.length) return;
      const aus = !gs[0].aus;
      for (const g of gs) g.aus = aus;
      nativ.geraetMerken({ id, aus });
      toast(aus ? t('„{name}“ ausgeblendet', { name: treiberName(gs[0]) }) : t('„{name}“ wieder eingeblendet', { name: treiberName(gs[0]) }));
      liste();
    }));
    box.querySelectorAll('[data-umbenennen]').forEach((b) => b.addEventListener('click', () => { bearbeitet = b.closest('[data-geraet-id]').dataset.geraetId; liste(); }));
    const feld = box.querySelector('[data-name-feld]');
    if (feld) {
      feld.focus(); feld.select();
      let fertig = false;
      const ende = (ok) => {
        if (fertig) return; fertig = true;
        const id = bearbeitet;
        const gs = geraete.filter((x) => x.id === id || x.treiber === id);
        const g = gs[0];
        bearbeitet = null;
        if (ok && g) {
          const neu = feld.value.trim();
          const erkannt = String(g.name || '').replace(/^ASIO · /, '');
          const name = neu === g.name || neu === erkannt ? '' : neu;
          if (name !== (g.eigener_name || '')) { for (const x of gs) x.eigener_name = name; nativ.geraetMerken({ id, name }); toast(name ? t('Gerätename gespeichert') : t('Gerätename wieder automatisch'), 'gut'); }
        }
        liste(); buehne();
      };
      feld.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ende(true); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ende(false); } });
      feld.addEventListener('blur', () => ende(true));
    }
  };

  // ----- Einstellungen -----
  const modus = $('[data-modus]');
  const rate = $('[data-n-rate]');
  const aufschlag = $('[data-n-aufschlag]');
  const reglerZeigen = () => {
    const asio = istAsioId(wahl.geraet);
    modus.querySelectorAll('button').forEach((b) => { b.setAttribute('aria-checked', String(b.dataset.w === (wahl.exklusiv || asio ? 'exklusiv' : 'geteilt'))); b.disabled = asio; });
    $('[data-modus-text]').textContent = asio ? t('ASIO geht an Windows vorbei und ist immer exklusiv.') : t('Exklusiv: bitgenau, Amberwave belegt das Gerät allein. Geteilt: andere Programme bleiben hörbar.');
    $('[data-asio-zeile]').hidden = !asio;
    rateOptionen();
    aufschlag.value = String(wahl.aufschlag ?? 250);
    if (!aufschlag.value) aufschlag.value = '250';
  };
  // Abtastrate: bei ASIO nur die Raten, die der Treiber kann, dazu „Beste des Geräts“ (höchste bis 192 kHz)
  const ratenGeholt = new Set();
  const rateOptionen = () => {
    const asio = istAsioId(wahl.geraet);
    const treiber = String(wahl.geraet || '').split('#')[0];
    const bekannt = asio && Array.isArray(wahl.raten) && wahl.raten.length ? wahl.raten : null;
    if (asio && !bekannt && !ratenGeholt.has(treiber) && nativ.asioKanaele) {
      ratenGeholt.add(treiber);
      nativ.asioKanaele(treiber).then((k) => {
        if (!k?.raten?.length || String(wahl.geraet || '').split('#')[0] !== treiber) return;
        const bis = k.raten.filter((r) => r <= 192000);
        wahl = { ...wahl, raten: k.raten, beste: bis.length ? Math.max(...bis) : 0 };
        rateOptionen();
      }).catch(() => {});
    }
    const liste = bekannt || [44100, 48000, 88200, 96000, 176400, 192000];
    rate.innerHTML = `<option value="0">${t('Folgt der Datei')}</option>`
      + (asio ? `<option value="-1">${wahl.beste ? h(t('Beste des Geräts ({rate})', { rate: khz(wahl.beste) })) : t('Beste des Geräts')}</option>` : '')
      + liste.map((r) => `<option value="${r}">${t('Fest {rate}', { rate: khz(r) })}</option>`).join('');
    rate.value = String(wahl.rate || 0);
    if (!rate.value) rate.value = '0';
  };
  const zeitleiste = () => {
    const a = pl.audio.anlaufLetzt;
    const el = $('[data-zeitleiste]');
    if (!a) { el.innerHTML = ''; return; }
    const gesamt = Math.max(1, a.ms + a.aufschlag);
    el.innerHTML = `<span class="aus-balken" role="img" aria-label="${h(t('Zuletzt {ms} ms bis bereit, dann {pause} ms Pause', { ms: a.ms, pause: a.aufschlag }))}"><i style="width:${Math.round(a.ms / gesamt * 100)}%"></i><i style="width:${Math.round(a.aufschlag / gesamt * 100)}%"></i></span><span>${t('zuletzt <b>{ms} ms</b> bis bereit ({art}) + <b class="akzent">{pause}</b> Pause', { ms: a.ms, art: a.zeitueber ? t('kein stabiler Takt gemeldet') : t('gemessen'), pause: a.aufschlag >= 1000 ? `${zahl(a.aufschlag / 1000)} s` : `${a.aufschlag} ms` })}</span>`;
  };
  const speichern = (werte, meldung = t('Übernommen')) => {
    wahl = { ...wahl, ...werte };
    pl.nativAusgabeSetzen({ geraet: wahl.geraet, exklusiv: wahl.exklusiv, rate: wahl.rate, aufschlag: wahl.aufschlag });
    reglerZeigen(); buehne();
    if (meldung) toast(meldung);
  };
  const geraetWaehlen = async (id) => {
    if (id === wahl.geraet) return;
    wahl = { ...wahl, geraet: id };
    pl.nativAusgabeSetzen({ geraet: id, exklusiv: wahl.exklusiv });   // Rate und Pause: die gemerkten des Geräts
    await new Promise((r) => setTimeout(r, 150));
    try { const w = await nativ.ausgabeLesen(); wahl = { ...wahl, ...w }; pl.nativAusgabe = { ...pl.nativAusgabe, ...w }; } catch (e) { /* egal */ }
    reglerZeigen(); liste(); buehne();
    toast(t('Ausgabe: {name}', { name: geraetName(aktuell()) }));
  };
  modus.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { if (!b.disabled) speichern({ exklusiv: b.dataset.w === 'exklusiv' }); }));
  rate.addEventListener('change', () => speichern({ rate: Number(rate.value) || 0 }));
  aufschlag.addEventListener('change', () => speichern({ aufschlag: Number(aufschlag.value) }));
  $('[data-n-asio]').addEventListener('click', () => nativ.senden({ c: 'asio_einstellungen' }));
  pl.audio.addEventListener('nativformat', () => { buehne(); zeitleiste(); }, { signal });
  $('[data-buehne]').addEventListener('click', async (e) => {
    const k = e.target.closest('[data-sw]');
    if (!k) return;
    if (k.dataset.sw === 'angleich') { const an = pl.einst.lautheit === 'aus'; await pl.lautheitSetzen({ lautheit: an ? 'auto' : 'aus' }); toast(an ? t('Lautstärke-Angleich an') : t('Lautstärke-Angleich aus')); }
    if (k.dataset.sw === 'rack') { await pl.bypassSetzen(!pl.bypass); toast(pl.bypass ? t('Effekte überbrückt') : t('Effekte wieder an')); }
    buehne();
  });
  const auffrischen = setInterval(() => { if (!inhalt.isConnected) { clearInterval(auffrischen); return; } buehne(); }, 2000);
  signal?.addEventListener('abort', () => clearInterval(auffrischen));

  const neuLaden = () => Promise.all([nativ.geraete(), nativ.ausgabeLesen()]).then(([l, w]) => {
    geraete = l || []; wahl = { ...wahl, ...(w || {}) };
    // gemerkt noch ohne Ausgang (älterer Client-Stand): gilt als erster Ausgang des Treibers
    if (istAsioId(wahl.geraet) && !wahl.geraet.includes('#')) { const b = geraete.find((g) => g.treiber === wahl.geraet); if (b) wahl.geraet = b.id; }
    pl.nativAusgabe = { ...pl.nativAusgabe, ...(w || {}) };
    pl.nativGeraete = geraete;
    // ASIO zuerst (Ausgänge eines Treibers in ihrer Reihenfolge), dann Windows-Standard, dann nach Name
    geraete.sort((a, b) => (istAsioId(b.id) - istAsioId(a.id)) || (a.treiber && a.treiber === b.treiber ? 0 : (b.standard - a.standard) || treiberName(a).localeCompare(treiberName(b), locale)));
    reglerZeigen(); liste(); buehne();
    // Kanäle je ASIO-Treiber: wie viele es gibt und wie viele die Ausgänge belegen
    if (nativ.ausgaengeLesen) {
      for (const tr of new Set(geraete.filter((x) => x.treiber).map((x) => x.treiber))) {
        nativ.ausgaengeLesen(tr).then((r) => {
          if (!r) return;
          const belegt = new Set((r.ausgaenge || []).flatMap((a) => (a.art === 'kh' ? a.kh?.karte : a.karte) || []));
          kanalInfo[tr] = { gesamt: (r.namen || []).length || belegt.size, belegt: belegt.size };
          if (inhalt.isConnected) liste();
        }).catch(() => {});
      }
    }
  }).catch(() => { $('[data-geraete]').innerHTML = `<p class="einst-karten-hinweis">${t('Geräteliste nicht verfügbar.')}</p>`; });
  buehne(); zeitleiste();
  neuLaden();
}

// ---------- Lautsprecher & Raum: jeder ASIO-Ausgang mit Aufstellung, Kanälen, Abständen, Sub – und die Belegung des Geräts ----------
let lsWahl = '';
async function lautsprecherZeichnen(app, inhalt, signal) {
  if (!nativ?.geraete || !nativ.ausgaengeLesen) {
    inhalt.innerHTML = karte('', `<p class="einst-leer">${icon('computer', 22)}${t('Lautsprecher und Ausgänge richtest du im Amberwave Windows Client ein (neueste Version).')}</p>`);
    return;
  }
  const pl = app.player;
  const [geraete, wahl] = await Promise.all([nativ.geraete().catch(() => []), nativ.ausgabeLesen().catch(() => ({}))]);
  if (signal?.aborted) return;
  const busse = (geraete || []).filter((g) => g.ausgang && g.treiber);
  if (!busse.length) {
    inhalt.innerHTML = karte('', `<p class="einst-leer">${icon('anlage', 22)}${t('Abstände, Pegel, Subwoofer und Kopfhörer-Klang gibt es für Ausgänge an einem ASIO-Gerät. Unter „Ausgabe“ ein ASIO-Interface wählen – dann lassen sich dort Ausgänge anlegen.')}</p>`)
      + quer('ausgabe', t('Zur <b>Ausgabe</b>'), 'geraet');
    return;
  }
  if (!busse.some((g) => g.id === lsWahl)) lsWahl = busse.some((g) => g.id === wahl?.geraet) ? wahl.geraet : busse[0].id;
  const gw = busse.find((g) => g.id === lsWahl);
  const treiber = gw.treiber;
  const r = await nativ.ausgaengeLesen(treiber).catch(() => null);
  if (signal?.aborted) return;
  const alle = r?.ausgaenge || [];
  const busId = gw.id.split('#')[1];
  const a = alle.find((x) => x.id === busId) || gw.ausgang;
  const namen = r?.namen || [];
  const kanalName = (i) => (i == null || i < 0 ? '–' : namen[i] || t('Ausgang {n}', { n: i + 1 }));
  const meter = (m) => (region?.einheiten === 'imperial' ? `${zahl(Math.round(m / 0.3048 * 10) / 10)} ft` : `${zahl(Math.round(m * 100) / 100)} m`);
  const ms = (x) => `${zahl(Math.round(x * 10) / 10)} ms`;
  const fenster = () => ausgaengeFenster({ treiber, name: treiberName(gw), aktiv: busId, player: pl, nachher: () => { pl?.ausgangBassLaden?.(); neuLaden(); } });
  const neuLaden = () => app.navigieren('/einstellungen/lautsprecher', false, true);

  // Reiter: alle ASIO-Ausgänge aller Geräte
  const reiter = `<div class="ls-reiter" role="tablist">${busse.map((g) => `<button type="button" role="tab" class="ls-reiter-k${g.id === lsWahl ? ' an' : ''}" data-ls="${h(g.id)}" aria-selected="${g.id === lsWahl}">
      <span class="ls-reiter-sym">${symbolSvg(symbolVon(g.ausgang), 20)}</span><span><small>${h(treiberName(g))}</small><b>${h(ausgangName(g.ausgang))}</b><span>${h(layoutKurz(g.ausgang))}${g.id === wahl?.geraet ? ` · <em>${t('spielt')}</em>` : ''}</span></span></button>`).join('')}</div>`;

  let karten = '';
  if (a.art === 'kh') {
    const kh = { balance: 0, crossfeed: 'aus', pegel: 0, karte: a.karte || [0, 1], ...(a.kh || {}) };
    const cf = { aus: t('Aus'), leicht: t('Leicht'), mittel: t('Mittel'), stark: t('Stark') }[kh.crossfeed] || kh.crossfeed;
    karten = karte(t('Kopfhörer'), `<p class="einst-karten-hinweis">${t('Keine Aufstellung, Abstände oder Sub – beim Kopfhörer sitzt der Schall am Ohr.')}</p>
      ${zeile('kh_kanal', t('Kanäle'), h(`${t('Links')}: ${kanalName(kh.karte[0])} · ${t('Rechts')}: ${kanalName(kh.karte[1])}`), '')}
      ${zeile('kh_balance', t('Balance'), '', `<span class="einst-wert">${kh.balance === 0 ? t('Mitte') : kh.balance < 0 ? t('{n} % links', { n: -kh.balance }) : t('{n} % rechts', { n: kh.balance })}</span>`)}
      ${zeile('kh_crossfeed', t('Crossfeed'), t('Mischt etwas vom anderen Kanal dazu – Stereo klingt weniger „im Kopf“.'), `<span class="einst-wert">${h(cf)}</span>`)}
      ${zeile('kh_pegel', t('Fester Pegel'), t('Absenken für empfindliche Kopfhörer – der Lautstärkeregler hat dann mehr Weg.'), `<span class="einst-wert">${zahl(kh.pegel || 0)} dB</span>`)}`,
      `<button type="button" class="btn btn-klein" data-ls-bearbeiten>${t('Bearbeiten …')}</button>`);
  } else {
    const ls = lsVon(a);
    const dist = { L: 2.5, R: 2.5, C: 2.5, LFE: 2.5, Ls: 2.5, Rs: 2.5, ...(a.dist || {}) };
    const pegel = { ...(a.pegel || {}) };
    const weit = Math.max(...ls.map((k) => dist[k]));
    const delay = (k) => (a.delay_hand?.[k] != null ? a.delay_hand[k] : (weit - dist[k]) / 343 * 1000);
    const nummern = Object.fromEntries(ls.map((k, i) => [k, (a.karte?.[i] ?? -1) + 1 || '–']));
    const balken = ls.map((k) => {
      const lauf = dist[k] / 343 * 1000, d = delay(k), ges = Math.max(...ls.map((x) => dist[x] / 343 * 1000 + delay(x))) || 1;
      return `<div class="ls-b"><span>${h(k)}</span><div class="ls-b-bahn"><i class="d" style="width:${(d / ges * 100).toFixed(1)}%"></i><i class="l" style="width:${(lauf / ges * 100).toFixed(1)}%"></i></div><small>${ms(d)} + ${ms(lauf)}</small></div>`;
    }).join('');
    karten = karte(t('Aufstellung'), `<div class="ls-oben"><div class="ls-raum">${raumSvg(a.layout, { sub: !!a.sub, w: 260, h: 200, nummern, gross: true })}</div>
        <div class="ls-rechts"><div class="ls-aufst"><b>${h(layoutKurz(a))}</b><span>${h(ausgangName(a))} · ${h(treiberName(gw))}</span></div>
        <p class="ls-hinw">${t('Grau = Delay, Farbe = Laufzeit durch den Raum – enden alle Balken gleich, kommt alles gleichzeitig an.')}</p>${balken}</div></div>`,
      `<button type="button" class="btn btn-klein" data-ls-bearbeiten>${t('Assistent & Bearbeiten …')}</button>`)
      + karte(t('Lautsprecher'), `<div class="ls-tab-kopf"><span>${t('Lautsprecher')}</span><span>${t('Kanal am Gerät')}</span><span>${t('Abstand')}</span><span>${t('Pegel')}</span><span>${t('Delay')}</span><span></span></div>
        ${ls.map((k, i) => `<div class="ls-zeile" data-k="ls-${h(k)}"><b title="${h(lsName(a.layout, k))}">${h(k)}</b><span class="ls-kanal">${h(kanalName(a.karte?.[i]))}</span><span>${meter(dist[k])}</span><span>${zahl(pegel[k] || 0)} dB</span><span>${ms(delay(k))}${a.delay_hand?.[k] != null ? ' ↺' : ''}</span>
          ${nativ.testton ? `<button type="button" class="btn btn-zweit btn-klein" data-testton="${a.karte?.[i] ?? ''}">${t('Testton')}</button>` : '<span></span>'}</div>`).join('')}
        <p class="einst-fuss">${t('Testton: rosa Rauschen, −20 dBFS, 2 s, nur auf diesem Lautsprecher. Delay ergibt sich aus den Abständen; ↺ = von Hand verstellt.')}</p>`)
      + (a.sub || a.layout === '51' ? karte(t('Bassmanagement'), `
        ${zeile('sub', t('Bass auf den Subwoofer'), t('Unter der Trennfrequenz geht der Bass aller Kanäle auf den Sub.'), `<span class="einst-wert">${a.sub ? t('an') : t('aus')}</span>`)}
        ${zeile('trenn', t('Trennfrequenz'), t('Lässt sich auch live im Space-Menü des Players ändern, solange dieser Ausgang spielt.'), `<span class="einst-wert">${zahl(a.trenn || 80)} Hz</span>`)}
        ${zeile('phase', t('Phase Subwoofer'), t('Am Hörplatz umschalten: wo der Bass an der Trennfrequenz voller klingt, ist richtig.'), `<span class="einst-wert">${a.phase ? '180°' : '0°'}</span>`)}`) : '');
  }
  // Belegung aller Kanäle des Geräts
  const wer = {};
  alle.forEach((x, i) => (((x.art === 'kh' ? x.kh?.karte : x.karte) || []).forEach((c, j) => { if (c >= 0) wer[c] = { i, x, k: x.art === 'kh' ? ['L', 'R'][j] : lsVon(x)[j] }; })));
  const zahlK = Math.max(namen.length, ...Object.keys(wer).map((c) => Number(c) + 1), 0);
  const belegung = zahlK ? karte(t('Belegung: {name}', { name: treiberName(gw) }), `<p class="einst-karten-hinweis">${t('Alle Kanäle des Geräts – welcher Amberwave-Ausgang welchen benutzt.')}</p>
      <div class="bel">${Array.from({ length: zahlK }, (_, c) => { const w = wer[c]; return `<span class="bel-k${w ? ` b${w.i % 4}` : ''}${w && w.x.id === busId ? ' bel-akt' : ''}" title="${h(w ? `${ausgangName(w.x)} · ${w.k}` : t('frei'))}"><small>${h(kanalName(c))}</small><b>${w ? h(w.k) : '–'}</b></span>`; }).join('')}</div>
      <div class="bel-leg">${alle.map((x, i) => `<span><i class="b${i % 4}"></i>${h(ausgangName(x))} (${h(layoutKurz(x))})</span>`).join('')}<span><i></i>${t('frei')}</span></div>`,
    `<button type="button" class="btn btn-zweit btn-klein" data-ls-bearbeiten>${t('+ Ausgang anlegen')}</button>`) : '';

  inhalt.innerHTML = reiter + karten + belegung + quer('ausgabe', t('<b>Ausgabe</b>: Gerät, Modus, Abtastrate und Signalweg'), 'geraet');
  inhalt.querySelectorAll('[data-ls]').forEach((b) => b.addEventListener('click', () => { lsWahl = b.dataset.ls; neuLaden(); }));
  inhalt.querySelectorAll('[data-ls-bearbeiten]').forEach((b) => b.addEventListener('click', fenster));
  inhalt.querySelectorAll('[data-testton]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.testton === '') return;
    b.disabled = true;
    await nativ.testton(treiber, Number(b.dataset.testton)).catch(() => null);
    setTimeout(() => { b.disabled = false; }, 2000);
  }));
}

// ---------- Server ----------
async function serverLaden(signal) {
  serverStand = await api.get('/admin/einstellungen', { signal });
  return serverStand;
}

async function bibliothekZeichnen(app, inhalt, signal) {
  await serverLaden(signal);
  inhalt.innerHTML = serverKarten('bibliothek') + quer('lautheit', t('<b>Lautheitsanalyse</b> · misst jede Datei nach EBU R128'), 'alle');
  serverVerbinden(app, inhalt);
}

async function lautheitZeichnen(app, inhalt, signal) {
  inhalt.innerHTML = '<div class="einst-karte einst-frei" data-k="lautheit_analyse" data-lh><div class="lade"></div></div>'
    + quer('wiedergabe', t('Wie laut abgespielt wird, stellt jedes Gerät selbst ein: <b>Wiedergabe › Lautstärke angleichen</b>'), 'geraet');
  lautheitPanel(inhalt.querySelector('[data-lh]'), signal);
}

async function regionZeichnen(app, inhalt, signal) {
  inhalt.innerHTML = '<div class="einst-karte einst-frei" data-k="region" data-region><div class="lade"></div></div>'
    + quer('konto', t('Deine eigene Sprache: <b>Konto › Sprache</b>'), 'konto');
  regionKarte(inhalt.querySelector('[data-region]'), signal);
}

function pluginsZeichnen(app, inhalt, signal) {
  if (!nativ) { inhalt.innerHTML = karte('', `<p class="einst-leer">${icon('computer', 22)}${t('Plug-ins gibt es nur im Amberwave Windows Client.')}</p>`); return; }
  if (!nativ.vst) { inhalt.innerHTML = karte('', `<p class="einst-leer">${icon('computer', 22)}${t('Dafür braucht es den neuesten Amberwave Windows Client.')}</p>`); return; }
  inhalt.innerHTML = '<div data-k="vst"></div>';
  vstKarte(inhalt, signal);
}

async function zugangZeichnen(app, inhalt, signal) {
  inhalt.innerHTML = `<section class="einst-karte einst-frei direkt-panel" data-k="direkt" data-direkt><div class="lade"></div></section>
    <section class="einst-karte einst-frei direkt-panel" data-k="tunnel" data-tunnel><div class="lade"></div></section>
    ${karte(t('Für Apps'), zeile('apps', t('Windows Client und andere Apps'), t('Melden sich mit Benutzername und Passwort an und erhalten einen Geräteschlüssel. Jedes Gerät erscheint unter Konto › Angemeldete Geräte und lässt sich dort abmelden. Die Schnittstellen beschreibt docs/API.md im Paket.'), ''))}`;
  direktEinrichten(inhalt.querySelector('[data-direkt]'), signal);
  tunnelEinrichten(inhalt.querySelector('[data-tunnel]'), signal);
}

async function downloadsZeichnen(app, inhalt, signal, osdlBox = null) {
  await serverLaden(signal);
  // Amberwave OS: SABnzbd/Prowlarr des Geräts ganz oben (bleibt beim Neuzeichnen der übrigen Karten stehen).
  // Dann der Schalter „Usenet-Downloads verwenden“, Anbieter und Clients, der Rest.
  const os = app.ich.app?.os;
  const rest = serverKarten('downloads', {}, (k, i) => i === 0) + '<div class="dla" data-dla-panel><div class="lade"></div></div>' + serverKarten('downloads', {}, (k, i) => i > 0);
  inhalt.innerHTML = (os ? '<div data-osdl-platz></div>' : '') + rest;
  if (os) {
    const box = osdlBox || Object.assign(document.createElement('div'), { className: 'osdl-box' });
    inhalt.querySelector('[data-osdl-platz]').replaceWith(box);
    // Gerät hat sich gerade auf SABnzbd/Prowlarr eingestellt (oder sie sind aus) → Schalter und Anbieterliste neu
    if (!osdlBox) osDownloadsPanel(app, box, signal, () => { if (!signal.aborted) downloadsZeichnen(app, inhalt, signal, box); });
  }
  serverVerbinden(app, inhalt);
  downloadAnbieterPanel(inhalt.querySelector('[data-dla-panel]'), signal);
}

async function raeumeZeichnen(app, inhalt, signal) {
  inhalt.innerHTML = '<div class="einst-karte einst-frei" data-k="raeume" data-raeume><div class="lade"></div></div>' + quer('wiedergabe', t('Einschalten tut jedes Gerät selbst: <b>Wiedergabe › Raumklang und Effekte</b>'), 'geraet');
  raeumePanel(inhalt.querySelector('[data-raeume]'), signal);
}

async function systemZeichnen(app, inhalt, signal) {
  const s = await api.get('/admin/system', { signal });
  const b = s.benutzer;
  const ordnerZeile = (o) => {
    const gut = o.nur_anzeige || (o.vorhanden && o.ok);
    const besitz = o.besitzer ? `${h(o.besitzer.name)}:${h(o.besitzer.gruppe)} (${o.besitzer.uid}:${o.besitzer.gid})` : '';
    return `<div class="einst-zeile" data-k="ordner-${h(o.schluessel)}"><div class="einst-text"><div class="einst-name">${h(o.name)}</div>
      <p>${o.host ? `<code>${h(o.host)}</code> → ` : ''}<code>${h(o.pfad)}</code></p>
      <p>${t('Quelle: {quelle}', { quelle: h(o.quelle) })}${besitz ? ` · ${t('Besitzer {besitzer}', { besitzer: besitz })}` : ''}${o.schreiben === false && !o.optional ? ` · ${t('nur lesbar')}` : ''}</p>
      ${o.fehler ? `<p class="fehler-text">${h(o.fehler)}${o.befehl ? ` ${t('Auf dem Server:')} <code>${h(o.befehl)}</code>` : ''}</p>` : ''}</div>
      <div class="einst-wert">${o.nur_anzeige ? chip(t('vom Datenbank-Container')) : chip(gut ? t('in Ordnung') : t('Problem'), gut ? 'gut' : 'warn')}</div></div>`;
  };
  inhalt.innerHTML = `
    <div class="einst-teil"><span>${t('Version {version}', { version: h(s.version) })}</span></div>
    ${karte(t('Läuft als'), `<div class="einst-zeile" data-k="benutzer"><div class="einst-text"><div class="einst-name">${h(b.name)} (${b.uid}) · ${t('Gruppe {gruppe}', { gruppe: h(b.gruppe) })} (${b.gid})</div>
      <p>${t('Quelle: {quelle}', { quelle: h(b.quelle) })}. ${t('Amberwave läuft nie als root.')}</p>${b.hinweis ? `<p>${h(b.hinweis)}</p>` : ''}</div></div>`)}
    ${karte(t('Ordner'), s.ordner.map(ordnerZeile).join('') + `<p class="einst-fuss">${t('Ändern: in der <code>.env</code> <code>APPDATA_PFAD</code> (ein Ordner für Datenbank, App-Daten und Sicherungen) und bei Bedarf <code>SICHERUNG_PFAD</code> auf ein anderes Laufwerk setzen. Eigene Variablen wie <code>CACHE_PFAD</code> haben Vorrang. Bestehende Ordner umziehen: <code>scripts/pfade-migrieren.sh</code>.')}</p>`)}
    ${karte(t('Server'), s.server.map((x) => `<div class="einst-zeile" data-k="server-${h(x.name)}"><div class="einst-text"><div class="einst-name">${h(x.name)}: ${h(x.wert)}</div><p>${t('Quelle: {quelle}', { quelle: h(x.quelle) })}</p></div></div>`).join(''))}`;
  datenbankKarte(inhalt, signal);
}

async function sicherungZeichnen(app, inhalt, signal) {
  const [, s] = await Promise.all([serverLaden(signal), api.get('/admin/sicherungen', { signal })]);
  const fehler = (s.meldung || '').startsWith('FEHLER');
  const letzte = s.liste[0];
  inhalt.innerHTML = `
    <div class="einst-teil"><span>${t('Sicherung')}</span>${letzte ? chip(t('letzte: {zeit}', { zeit: datumZeit(letzte.zeit) }), 'gut') : chip(t('noch keine Sicherung'), 'warn')}</div>
    ${serverKarten('sicherung')}
    ${karte(t('Vorhandene Sicherungen'), `
      ${s.meldung ? `<p class="einst-karten-hinweis${fehler ? ' fehler-text' : ''}">${h(s.meldung)}</p>` : ''}
      ${s.laeuft ? `<p class="einst-karten-hinweis fehler-text">${t('Gerade läuft eine Wiederherstellung …')}</p>` : ''}
      ${s.liste.length ? s.liste.map((x) => `<div class="einst-zeile" data-k="liste">
          <div class="einst-text"><span class="einst-name">${datumZeit(x.zeit)}</span><p>${h(x.art_text)}${x.woche ? ` · ${t('Wochensicherung')}` : ''} · ${groesse(x.groesse)}</p></div>
          <div class="einst-regler">
            <a class="btn btn-zweit btn-klein" href="${h('/api/v1/admin/sicherungen/datei?name=' + encodeURIComponent(x.name))}" download>${t('Herunterladen')}</a>
            <button type="button" class="btn btn-zweit btn-klein" data-s-zurueck="${h(x.name)}" data-s-zeit="${h(x.zeit)}">${t('Wiederherstellen')}</button>
            ${x.art !== 'update' ? `<button type="button" class="btn-ico" data-s-weg="${h(x.name)}" aria-label="${h(t('Sicherung löschen'))}" title="${h(t('Löschen'))}">${icon('muell', 17)}</button>` : ''}
          </div></div>`).join('') : `<p class="einst-karten-hinweis">${t('Noch keine Sicherung vorhanden.')}</p>`}
      <p class="einst-fuss">${t('Ordner:')} <code>${h(s.ordner)}</code></p>`,
      `<button type="button" class="btn btn-zweit btn-klein" data-s-jetzt>${t('Jetzt sichern')}</button>`)}
    ${erweitertKarte(t('Umzug auf einen anderen Server'), `<p class="einst-karten-hinweis">${t('Ein Paket mit Bibliothek, Konten, Playlists, Verlauf und Einstellungen – für einen neuen Server, egal ob Docker-Stack, All-in-One oder Windows. Dort in der Einrichtung „Von einer anderen Installation übernehmen“ wählen. Das Paket ist mit einem Passwort verschlüsselt, das du hier festlegst. Deine Musik selbst ist nicht enthalten.')}</p>
      <p class="einst-fuss"><button type="button" class="btn btn-zweit btn-klein" data-s-umzug>${t('Umzugspaket erstellen …')}</button></p>`)}
    <div class="einst-teil einst-teil-update"><span>${t('Update')}</span>${chip(t('installiert: {version}', { version: app.ich.app.version }))}</div>
    ${app.ich.app.windows ? `<div class="einst-karte" data-k="update"><h2><span>${t('Neue Version einspielen')}</span></h2>
      <p class="einst-karten-hinweis">${t('Der Windows-Server sucht täglich selbst nach neuen Versionen. Gibt es eine, steht im Menü des Amberwave-Symbols im Infobereich „Update installieren“ – Bibliothek, Konten und Einstellungen bleiben.')}</p></div>` : ''}
    ${app.ich.app.os ? `<div class="einst-karte" data-k="update"><h2><span>${t('Neue Version einspielen')}</span></h2>
      <p class="einst-karten-hinweis">${t('Gibt es eine neue Version, steht unter Verwaltung › Übersicht „Update installieren“. Amberwave lädt sie, startet in der neuen Version und geht von selbst zurück, falls sie nicht startet – Bibliothek, Konten und Einstellungen bleiben.')}</p></div>` : ''}
    ${app.ich.app.image && !app.ich.app.windows && !app.ich.app.os ? `<div class="einst-karte" data-k="update"><h2><span>${t('Neue Version einspielen')}</span></h2>
      <p class="einst-karten-hinweis">${t('Diese Installation läuft als fertiges Docker-Image. Update auf dem Server:')}</p><pre class="log">docker compose pull &amp;&amp; docker compose up -d</pre>
      <p class="einst-karten-hinweis">${t('Daten, Einstellungen und Musik bleiben erhalten; Datenbank-Änderungen laufen beim Start automatisch.')}</p></div>` : ''}
    <form class="einst-karte einst-update" data-k="update" data-update ${app.ich.app.image || app.ich.app.windows || app.ich.app.os ? 'hidden' : ''}>
      <h2><span>${t('Neue Version einspielen')}</span></h2>
      ${zeile('update', t('Update-Paket (.zip)'), t('Vorher wird automatisch gesichert (Datenbank und Code – es bleibt immer die letzte). Danach werden ausstehende Datenbank-Änderungen angewendet. Die App ist dabei kurz nicht erreichbar.'),
        `<label class="einst-ablage" for="einst-update-zip" data-ablage>${t('Paket auswählen …')}</label><input id="einst-update-zip" type="file" name="archiv" accept=".zip,application/zip" hidden>`)}
      <div class="einst-knopfzeile"><button type="submit" class="btn" data-einspielen disabled>${t('Sichern und einspielen')}</button></div>
      <pre class="log einst-log" data-log hidden></pre>
    </form>`;
  serverVerbinden(app, inhalt);
  inhalt.querySelector('[data-s-jetzt]').addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = t('Sichere …');
    const r = await versuche(() => api.post('/admin/sicherungen', {}));
    b.disabled = false; b.textContent = t('Jetzt sichern');
    if (r) { toast(t('Sicherung angelegt'), 'gut'); neuZeichnen(app); }
  });
  inhalt.querySelector('[data-s-umzug]').addEventListener('click', async (e) => {
    const ok = await dialog({ titel: t('Umzugspaket erstellen'), inhalt: `
      <label for="umz-pw1">${t('Passwort für das Paket (mindestens 8 Zeichen)')}</label><input id="umz-pw1" type="password" name="paket_passwort" required minlength="8" autocomplete="new-password">
      <label for="umz-pw2">${t('Passwort wiederholen')}</label><input id="umz-pw2" type="password" name="paket_passwort2" required minlength="8" autocomplete="new-password">
      <label class="haken"><input type="checkbox" name="bilder" checked> ${t('Cover und Künstlerbilder mitnehmen (größer, dafür sofort vollständig)')}</label>
      <label for="umz-login">${t('Zur Sicherheit: dein Anmelde-Passwort')}</label><input id="umz-login" type="password" name="passwort" required autocomplete="current-password">
      <p class="einst-karten-hinweis">${t('Ohne das Paket-Passwort lässt sich das Paket nicht öffnen – auch nicht von uns. Gut aufheben, bis der Umzug fertig ist.')}</p>`,
      knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: t('Erstellen'), wert: 'ok' }] });
    if (!ok) return;
    const p1 = ok.form.get('paket_passwort') || '', p2 = ok.form.get('paket_passwort2') || '';
    if (p1.length < 8 || p1 !== p2) { toast(p1.length < 8 ? t('Bitte ein Passwort mit mindestens 8 Zeichen wählen.') : t('Die Passwörter stimmen nicht überein.'), 'fehler'); return; }
    const b = e.currentTarget; b.disabled = true; b.textContent = t('Packe …');
    const r = await versuche(() => api.post('/admin/umzug', { paket_passwort: p1, bilder: !!ok.form.get('bilder'), passwort: ok.form.get('passwort') || '' }));
    b.disabled = false; b.textContent = t('Umzugspaket erstellen …');
    if (!r) return;
    toast(t('Umzugspaket fertig ({groesse}) – der Download startet.', { groesse: groesse(r.groesse) }), 'gut');
    location.href = '/api/v1/admin/umzug/datei?name=' + encodeURIComponent(r.name);
  });
  inhalt.querySelectorAll('[data-s-weg]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await bestaetigen(t('Sicherung löschen?'), t('Die Datei wird endgültig aus dem Backup-Ordner entfernt.'), t('Löschen'), true))) return;
    if (await versuche(() => api.del('/admin/sicherungen?name=' + encodeURIComponent(b.dataset.sWeg)), t('Sicherung gelöscht'))) neuZeichnen(app);
  }));
  inhalt.querySelectorAll('[data-s-zurueck]').forEach((b) => b.addEventListener('click', async () => {
    if (await sicherungWiederherstellen(b.dataset.sZurueck, b.dataset.sZeit)) neuZeichnen(app);
  }));
  const form = inhalt.querySelector('[data-update]');
  const zip = form.querySelector('[name=archiv]');
  zip.addEventListener('change', () => {
    const d = zip.files[0];
    const a = form.querySelector('[data-ablage]');
    a.textContent = d ? d.name : t('Paket auswählen …');
    a.classList.toggle('gewaehlt', !!d);
    form.querySelector('[data-einspielen]').disabled = !d;
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!zip.files[0]) return;
    const ok = await dialog({ titel: t('Update einspielen?'), inhalt: `<p>${h(t('{name} – vorher wird gesichert, die App ist kurz nicht erreichbar.', { name: zip.files[0].name }))}</p>
      <label for="upd-pw">${t('Zur Sicherheit: dein Anmelde-Passwort')}</label><input id="upd-pw" type="password" name="passwort" required autocomplete="current-password">`,
      knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: t('Einspielen'), wert: 'ok' }] });
    if (!ok) return;
    const daten = new FormData(form);
    daten.set('passwort', ok.form.get('passwort') || '');
    const out = form.querySelector('[data-log]');
    out.hidden = false;
    out.textContent = t('Lade hoch, sichere und spiele ein …');
    form.querySelector('[data-einspielen]').disabled = true;
    try {
      const r = await api.post('/admin/update', daten);
      out.textContent = (r.ok ? t('✓ Update erfolgreich.') + '\n\n' : t('✗ Update fehlgeschlagen.') + '\n\n') + r.log.join('\n') + (r.ok ? '\n\n' + t('Die Seite lädt in 3 Sekunden neu.') : '');
      if (r.ok) setTimeout(() => location.reload(), 3000);
    } catch (err) { out.textContent = err.message; }
  });
}

/** Amberwave Connect: Ausweis, gekoppelte Server und Koppeln (connect.js), darunter Qualität und Tempo */
async function connectZeichnen(app, inhalt, signal) {
  inhalt.innerHTML = '<div class="einst-karten" data-cn-oben></div><div class="einst-karten" data-cn-unten></div>';
  const unten = inhalt.querySelector('[data-cn-unten]');
  await Promise.all([connectEinstellungenZeichnen(app, inhalt.querySelector('[data-cn-oben]'), signal), serverBereichZeichnen(app, unten, 'connect', signal)]);
}

async function serverBereichZeichnen(app, inhalt, bereich, signal) {
  await serverLaden(signal);
  inhalt.innerHTML = serverKarten(bereich);
  serverVerbinden(app, inhalt);
  if (bereich === 'dienste') anfragenKarte(inhalt, signal);
  if (bereich === 'offline' && offlineAn()) inhalt.insertAdjacentHTML('beforeend', quer('speichern', t('Was <b>dieses Gerät</b> speichert: Offline › Auf diesem Gerät'), 'geraet'));
}

// Datenbank & Schlüssel: woher die Zugangsdaten kommen, Anzeige (nach Passwort-Bestätigung) und Ändern des Datenbank-Passworts
async function datenbankKarte(inhalt, signal) {
  const platz = document.createElement('div');
  inhalt.appendChild(platz);
  let d;
  try { d = await api.get('/admin/datenbank', { signal }); } catch { return; }
  if (!platz.isConnected) return;
  const quelle = d.quelle === 'datei' ? t('aus der Einrichtung (Cache-Ordner, geheimnisse/)') : t('aus deiner .env (DB_PASSWORD)');
  const schluessel = d.schluessel_erzeugt
    ? `${t('Der Schlüssel für gespeicherte Zugangsdaten (Mail, API-Schlüssel, Cloudflare) wurde von Amberwave erzeugt.')} ${d.schluessel_gesichert ? t('Eine Kopie liegt als app_secret_key.txt neben deinen Sicherungen.') : t('Lege eine Kopie an einen sicheren Ort – ohne ihn sind diese Angaben nach einem Neuaufbau unlesbar.')}`
    : t('Der Schlüssel für gespeicherte Zugangsdaten steht in deiner .env (APP_SECRET_KEY).');
  platz.outerHTML = karte(t('Datenbank & Schlüssel'), `
    <p class="einst-karten-hinweis">${h(schluessel)}</p>
    ${zeile('datenbank', t('Datenbank'), `${h(d.name)} · ${t('Benutzer {name}', { name: h(d.user) })} · ${t('Passwort {quelle}', { quelle: h(quelle) })}`, `<button type="button" class="btn btn-zweit btn-klein" data-db-zeigen>${t('Zugangsdaten anzeigen')}</button>${d.passwort_aenderbar ? ` <button type="button" class="btn btn-zweit btn-klein" data-db-aendern>${t('Passwort ändern')}</button>` : ''}`)}`,
  d.root_notfall ? chip(t('Notfallzugang vorhanden'), 'gut') : '');
  const wurzel = inhalt.querySelector('[data-db-zeigen]')?.closest('.einst-karte');
  if (!wurzel) return;
  const abfrage = (titel, extra, knopf) => dialog({ titel, inhalt: `<p class="hinweis" style="margin:0 0 10px">${t('Zur Sicherheit bitte mit deinem Anmelde-Passwort bestätigen.')}</p>
      <label for="dbd-pw">${t('Dein Passwort')}</label><input id="dbd-pw" type="password" name="passwort" required autocomplete="current-password">${extra}`,
    knoepfe: [{ text: t('Abbrechen'), wert: 'abbrechen', art: 'zweit' }, { text: knopf, wert: 'ok' }] });
  const wertZeile = (name, wert) => wert ? `<label>${h(name)}</label><div class="einst-ua" style="user-select:all;padding:8px 10px;background:rgba(0,0,0,.28);border-radius:8px">${h(wert)}</div>` : '';
  wurzel.querySelector('[data-db-zeigen]').addEventListener('click', async () => {
    const a = await abfrage(t('Zugangsdaten anzeigen'), '', t('Anzeigen'));
    if (!a) return;
    const r = await versuche(() => api.post('/admin/datenbank/zeigen', { passwort: a.form.get('passwort') }));
    if (!r) return;
    await dialog({ titel: t('Zugangsdaten'), inhalt: `${wertZeile(t('Datenbank-Passwort'), r.db_passwort) || `<p class="hinweis">${t('Das Datenbank-Passwort steht in deiner .env.')}</p>`}
      ${wertZeile(t('Notfallzugang Datenbank (root)'), r.root_passwort)}${wertZeile(t('Schlüssel (APP_SECRET_KEY)'), r.schluessel)}
      <p class="hinweis" style="margin:12px 0 0">${t('Nicht weitergeben. Der Notfallzugang ist nur für die Verwaltung der Datenbank von außen gedacht (z. B. ein Backup-Werkzeug).')}</p>` });
  });
  wurzel.querySelector('[data-db-aendern]')?.addEventListener('click', async () => {
    const a = await abfrage(t('Datenbank-Passwort ändern'), `<label for="dbd-neu">${t('Neues Datenbank-Passwort')} <small>${t('(leer = zufällig erzeugen, mind. 16 Zeichen)')}</small></label>
      <input id="dbd-neu" type="text" name="neu" autocomplete="off" spellcheck="false" autocapitalize="none">`, t('Ändern'));
    if (!a) return;
    const r = await versuche(() => api.post('/admin/datenbank/passwort', { passwort: a.form.get('passwort'), neu: a.form.get('neu') }));
    if (!r) return;
    toast(t('Datenbank-Passwort geändert'), 'gut');
    await dialog({ titel: t('Neues Datenbank-Passwort'), inhalt: `${wertZeile(t('Datenbank-Passwort'), r.db_passwort)}<p class="hinweis" style="margin:12px 0 0">${t('Amberwave verwendet es ab sofort selbst – du musst nichts weiter tun.')}</p>` });
  });
}

// Anfragen an fremde Dienste: Zähler je Dienst (Free/Pro) und die Kennung, die Amberwave mitschickt
async function anfragenKarte(inhalt, signal) {
  const platz = document.createElement('div');
  inhalt.appendChild(platz);
  let d;
  try { d = await api.get('/admin/dienste/anfragen', { signal }); } catch { return; }
  if (!platz.isConnected) return;
  const z = (n) => zahl(n || 0);
  const zeilen = d.dienste.length
    ? d.dienste.map((x) => `<tr><th scope="row">${h(x.dienst)}</th><td>${z(x.heute)}</td><td>${z(x.woche)}</td><td>${z(x.monat)}${x.monat_pro ? `<small> ${t('davon {n} Pro', { n: z(x.monat_pro) })}</small>` : ''}${x.fehler_monat ? `<small class="fehler-text"> · ${t('{n} fehlgeschlagen', { n: z(x.fehler_monat) })}</small>` : ''}</td><td>${z(x.vormonat)}</td></tr>`).join('')
    : `<tr><td colspan="5" class="einst-anfragen-leer">${t('Noch keine Anfragen gezählt.')}</td></tr>`;
  platz.outerHTML = karte(t('Anfragen an Dienste'), `
    <p class="einst-karten-hinweis">${t('Jede Anfrage trägt diese Kennung – nur Name, Version und Projektadresse, wie MusicBrainz und andere Dienste es verlangen. Keine Installations-Nummer, nichts über dich. Die Zählung unten bleibt auf deinem Server.')}</p>
    <div class="einst-zeile"><code class="einst-ua">${h(d.user_agent)}</code></div>
    <div class="einst-anfragen"><table><thead><tr><th scope="col">${t('Dienst')}</th><th scope="col">${t('Heute')}</th><th scope="col">${t('7 Tage')}</th><th scope="col">${t('Dieser Monat')}</th><th scope="col">${t('Vormonat')}</th></tr></thead><tbody>${zeilen}</tbody></table></div>`,
  '');
}

// ---------- Kopfchips je Bereich ----------
function kopfChips(id) {
  const e = serverStand?.einstellungen || {};
  const ges = (k) => !!e[k]?.gesetzt;
  if (id === 'dienste') {
    const ks = ['fanart_api_key', 'acoustid_api_key', 'claude_api_key', 'lidarr_api_key'];
    const n = ks.filter(ges).length;
    return chip(t('{n} von {gesamt} Schlüsseln gesetzt', { n, gesamt: ks.length }), n === ks.length ? 'gut' : '');
  }
  if (id === 'mail') return ges('smtp_host') ? chip(t('Versand eingerichtet'), 'gut') : chip(t('noch nicht eingerichtet'), 'warn');
  if (id === 'downloads') return serverStand?.einstellungen?.usenet_aktiv?.wert !== '1' ? chip(t('aus'), '') : serverStand?.downloads_bereit ? chip(t('eingerichtet'), 'gut') : chip(t('noch nicht eingerichtet'), 'warn');
  return '';
}

// ---------- Suche ----------
function sichtbarFilter(app, admin) {
  return (b) => (!istServer(b) || admin) && (!b.nurNativ || nativ) && (!b.nurOs || app.ich.app.os) && (!b.nurOffline || offlineAn());
}
function suchIndex(app, admin) {
  const passt = sichtbarFilter(app, admin);
  const liste = SUCHE_PERSOENLICH.filter(([b]) => passt(bereichVon(b)))
    .map(([b, k, t, w]) => ({ b, k, t, w: `${t} ${w}`.toLowerCase() }));
  if (admin) for (const f of Object.values(FELD)) if (passt(bereichVon(f.bereich))) liste.push({ b: f.bereich, k: f.k, t: f.name, w: `${f.name} ${f.hinweis || ''} ${f.k.replace(/_/g, ' ')}`.toLowerCase() });
  return liste;
}
/** „Server › Dienste & Downloads › Usenet & Indexer“ */
function pfadVon(b) {
  const s = seiteVon(b.seite);
  const teile = BEREICHE.filter((x) => x.seite === b.seite).length;
  return [s.server ? t('Server') : '', s.titel, teile > 1 ? b.titel : ''].filter(Boolean).join(' › ');
}

function sucheVerbinden(app, wurzel, admin) {
  const feld = wurzel.querySelector('[data-einst-suche]');
  const box = wurzel.querySelector('[data-einst-treffer]');
  const nav = wurzel.querySelector('[data-einst-nav]');
  const index = suchIndex(app, admin);
  feld.addEventListener('input', () => {
    const q = feld.value.trim().toLowerCase();
    nav.hidden = !!q; box.hidden = !q;
    if (!q) return;
    const woerter = q.split(/\s+/);
    const funde = index.filter((x) => { const bb = bereichVon(x.b); const ort = `${bb.titel} ${seiteVon(bb.seite).titel}`.toLowerCase(); return woerter.every((w) => x.w.includes(w) || ort.includes(w)); }).slice(0, 14);
    box.innerHTML = funde.length
      ? funde.map((f, i) => { const bb = bereichVon(f.b); return `<button type="button" class="einst-treffer-zeile" data-i="${i}"><span>${h(f.t)}</span>${scopeChip(bb.scope)}<small>${h(pfadVon(bb))}</small></button>`; }).join('')
      : `<p class="einst-leer-treffer">${t('Nichts gefunden.')}</p>`;
    box.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => {
      const f = funde[Number(b.dataset.i)];
      springen = f.k;
      feld.value = '';
      app.navigieren(adresse(bereichVon(f.b)));
    }));
  });
  feld.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); box.querySelector('[data-i]')?.click(); }
    if (e.key === 'Escape') { feld.value = ''; feld.dispatchEvent(new Event('input')); }
  });
}

function zuZeileSpringen(inhalt) {
  if (!springen) return;
  const k = springen;
  springen = null;
  const versuch = (n) => {
    const z = inhalt.querySelector(`[data-k="${CSS.escape(k)}"]`) || inhalt.querySelector(`[data-teil="${CSS.escape(k)}"]`);
    if (!z) { if (n > 0) setTimeout(() => versuch(n - 1), 250); return; }
    const zu = z.closest('details');
    if (zu) zu.open = true;
    z.scrollIntoView({ block: z.matches('[data-teil]') ? 'start' : 'center', behavior: 'smooth' });
    if (z.matches('[data-teil]')) return;
    z.classList.remove('einst-blitz'); void z.offsetWidth; z.classList.add('einst-blitz');
    z.querySelector('input:not([type=hidden]):not([disabled]), select:not([disabled])')?.focus({ preventScroll: true });
  };
  versuch(8);
}

// ---------- Ansicht ----------
const SCOPE = { geraet: t('nur dieses Gerät'), konto: t('dein Konto'), alle: t('für alle') };
const SCOPE_ICON = { geraet: 'computer', konto: 'profil', alle: 'anlage' };
const scopeChip = (s) => `<span class="einst-scope ${s}">${icon(SCOPE_ICON[s], 12)}${SCOPE[s]}</span>`;
/** Querverweis zu einer zusammengehörigen Stelle (auf derselben Seite wird er weggelassen) */
const quer = (ziel, html, scope) => { const b = bereichVon(ziel); return `<a href="${b ? adresse(b) : '/einstellungen/' + ziel}" data-link class="einst-quer" data-quer="${h(ziel)}">${icon('rechts', 15)}<span>${html}</span>${scope ? scopeChip(scope) : ''}</a>`; };

/** Kurzstatus je Seite für die Startseite: [Text, in Ordnung?] */
async function startStatus(app, admin, signal) {
  const pl = app.player;
  const st = Object.fromEntries(SEITEN.map((s) => [s.id, []]));
  st.klang.push([pl.einst.lautheit === 'aus' ? t('Lautstärke angleichen aus') : t('Lautstärke angleichen an'), true]);
  st.klang.push([t('Zuhause: {q}', { q: (QUALITAETEN.find(([w]) => w === pl.einst.qualitaet_heim) || [, t('Automatisch')])[1] }), true]);
  const f = pl.audio?.format;
  if (nativ && f?.geraet) st.ausgabe.push([f.geraet.replace(/^ASIO · /, ''), true]);
  const u = app.ich.user;
  st.konto.push([`${u.vorname || ''} ${u.nachname || ''}`.trim() || u.benutzername, true]);
  if (app.ich.app.version) st.app.push([t('Version {version}', { version: app.ich.app.version }), true]);
  if (!admin) return st;
  const [, ue, si] = await Promise.all([serverLaden(signal).catch(() => null), api.get('/admin/uebersicht', { signal }).catch(() => null), api.get('/admin/sicherungen', { signal }).catch(() => null)]);
  const e = serverStand?.einstellungen || {};
  const std = Number(e.scan_auto_stunden?.wert || 0);
  st.bibliothek.push([std ? t('Einlesen alle {n} Std.', { n: std }) : t('Einlesen nur von Hand'), true]);
  st.bibliothek.push([e.musik_schreiben?.wert === '1' ? t('darf Dateien schreiben') : t('liest nur'), true]);
  if (ue?.pflege?.anteile?.lautheit !== undefined) st.klang.push([t('Lautheit {n} % gemessen', { n: zahl(ue.pflege.anteile.lautheit) }), ue.pflege.anteile.lautheit >= 90]);
  st.dienste.push([e.usenet_aktiv?.wert === '1' ? t('Usenet an') : t('Usenet aus'), true]);
  const ks = ['fanart_api_key', 'acoustid_api_key'].filter((k) => e[k]?.gesetzt).length;
  st.dienste.push([t('{n} von {gesamt} Schlüsseln gesetzt', { n: ks, gesamt: 2 }), ks === 2]);
  const oq = { 0: t('aus'), opus128: 'Opus 128', opus160: 'Opus 160', opus256: 'Opus 256', original: t('Original') }[e.offline_qualitaet?.wert || 'opus256'];
  st.offline.push([e.offline_qualitaet?.wert === '0' ? t('Offline speichern aus') : t('Offline höchstens {q}', { q: oq || e.offline_qualitaet?.wert }), true]);
  st.zugang.push([ue?.mail_eingerichtet ? t('E-Mail eingerichtet') : t('E-Mail nicht eingerichtet'), !!ue?.mail_eingerichtet]);
  const letzte = si?.liste?.[0];
  st.system.push([letzte ? t('Letzte Sicherung {zeit}', { zeit: datumZeit(letzte.zeit) }) : t('Noch keine Sicherung'), !!letzte]);
  if (ue?.update) st.system.push([t('Update auf {version} verfügbar', { version: ue.update.version }), false]);
  return st;
}

function geaendertZahl() {
  return Object.entries(serverStand?.einstellungen || {}).filter(([k, x]) => x.quelle === 'db' && FELD[k]).length;
}

/** Geltung einer Seite: eine für alle Teile – oder „gemischt“ */
function seitenScope(teile) {
  const sc = [...new Set(teile.map((b) => b.scope))];
  return sc.length === 1 ? sc[0] : 'mix';
}

async function startZeichnen(app, ziel, admin, seiten, sichtbar, signal) {
  ziel.innerHTML = `<div class="einst-start">
    <h1>${t('Einstellungen')}</h1><p class="einst-start-text">${admin ? t('Zehn Seiten, eine Ebene. Jede Einstellung zeigt, ob sie nur hier, für dein Konto oder für alle gilt.') : t('Jede Einstellung zeigt, ob sie nur auf diesem Gerät oder für dein Konto gilt.')}</p>
    <div class="einst-suche einst-suche-gross">${icon('suche', 20)}<input type="search" data-einst-suche placeholder="${h(t('Einstellung suchen … z. B. „lufs“, „tunnel“, „sprache“'))}" aria-label="${h(t('Einstellung suchen'))}" autocomplete="off" enterkeyhint="search"></div>
    <div class="einst-treffer" data-einst-treffer hidden></div>
    <div data-einst-nav><div class="lade"></div></div></div>`;
  sucheVerbinden(app, ziel, admin);
  const st = await startStatus(app, admin, signal);
  if (signal?.aborted) return;
  const kachel = (s) => {
    const unter = s.id === 'app' ? geraetBeschreibung(app) : s.text;
    return `<a href="/einstellungen/${s.id}" data-link class="einst-kachel" data-seite="${s.id}">
      <span class="einst-kachel-kopf"><span class="einst-kachel-ico">${icon(s.icon, 18)}</span><b>${h(s.titel)}</b></span>
      ${unter ? `<small>${h(unter)}</small>` : ''}
      <span class="einst-kachel-status">${(st[s.id] || []).map(([tx, gut]) => `<span><i class="${gut ? '' : 'warn'}"></i>${h(tx)}</span>`).join('')}</span></a>`;
  };
  const n = admin ? geaendertZahl() : 0;
  ziel.querySelector('[data-einst-nav]').innerHTML = `
    <div class="einst-teil">${icon('profil', 14)}<span>${t('Für mich')}</span></div>
    <div class="einst-kacheln">${seiten.filter((s) => !s.server).map(kachel).join('')}</div>
    ${admin ? `<div class="einst-teil">${icon('anlage', 14)}<span>${t('Server · für alle')}</span></div><div class="einst-kacheln">${seiten.filter((s) => s.server).map(kachel).join('')}</div>` : ''}
    ${n ? `<a href="/einstellungen/geaendert" data-link class="einst-abweichend"><span class="einst-kachel-ico">${icon('regler', 18)}</span><div><b>${tn(n, '1 Server-Einstellung weicht vom Standard ab', '{n} Server-Einstellungen weichen vom Standard ab')}</b><small>${t('Alles, was in der App festgelegt wurde – mit „Standard“ einzeln zurücksetzen.')}</small></div>${icon('rechts', 18)}</a>` : ''}`;
  markierungen();
}

/** Server-Einstellungen, die in der App festgelegt sind (Quelle db) – je Seite, mit „Standard“ */
async function geaendertZeichnen(app, inhalt, signal) {
  await serverLaden(signal);
  const nachBereich = {};
  for (const [k, x] of Object.entries(serverStand?.einstellungen || {})) if (x.quelle === 'db' && FELD[k]) (nachBereich[FELD[k].bereich] ||= []).push(FELD[k]);
  const bs = BEREICHE.filter((b) => nachBereich[b.id]);
  inhalt.innerHTML = bs.length ? bs.map((b) => karte(pfadVon(b).replace(/^[^›]*› /, ''), nachBereich[b.id].map(serverFeld).join(''), `<a href="${adresse(b)}" data-link class="einst-karte-link">${t('Zur Seite')} ${icon('rechts', 14)}</a>`)).join('')
    : karte('', `<p class="einst-leer">${icon('haken', 20)}${t('Nichts verstellt – überall gilt der Standard oder die .env.')}</p>`);
  serverVerbinden(app, inhalt);
}

const ZEICHNER = { app: appZeichnen, speichern: speichernZeichnen, konto: kontoZeichnen, wiedergabe: wiedergabeZeichnen, ausgabe: ausgabeZeichnen, lautsprecher: lautsprecherZeichnen, plugins: pluginsZeichnen, bibliothek: bibliothekZeichnen, lautheit: lautheitZeichnen, region: regionZeichnen, geaendert: geaendertZeichnen, zugang: zugangZeichnen, raeume: raeumeZeichnen, downloads: downloadsZeichnen, heimnetz: heimnetzZeichnen, sicherung: sicherungZeichnen, system: systemZeichnen, geraet: geraetZeichnen, connect: connectZeichnen };

/** Einen Teil zeichnen: bei mehreren Teilen mit eigener Zwischenüberschrift (und Geltung, wenn die Seite gemischt ist) */
async function teilZeichnen(app, platz, b, mehrere, gemischt, signal) {
  const zeichner = ZEICHNER[b.id] || ((a, i, s) => serverBereichZeichnen(a, i, b.id, s));
  const kopf = `<span>${h(b.titel)}</span>${gemischt ? scopeChip(b.scope) : ''}<span class="einst-teil-chips">${kopfChips(b.id)}</span>`;
  if (b.erweitert) {
    platz.innerHTML = `<details class="einst-karte einst-erw einst-erw-teil"><summary><h2><span>${h(b.titel)}</span><em>${t('Erweitert')}</em>${icon('rechts', 16)}</h2></summary>${b.text ? `<p class="einst-karten-hinweis">${h(b.text)}</p>` : ''}<div class="einst-karten" data-teil-innen></div></details>`;
    await zeichner(app, platz.querySelector('[data-teil-innen]'), signal);
    return;
  }
  const innen = document.createElement('div');
  innen.className = 'einst-teil-innen';
  if (mehrere && !b.eigenerKopf) platz.insertAdjacentHTML('beforeend', `<div class="einst-teil einst-teil-kopf">${icon(b.icon, 14)}${kopf}</div>${b.text ? `<p class="einst-teil-text">${h(b.text)}</p>` : ''}`);
  platz.appendChild(innen);
  await zeichner(app, innen, signal);
  if (mehrere) { const c = platz.querySelector('.einst-teil-chips'); if (c) c.innerHTML = kopfChips(b.id); }
}

export async function einstellungenAnsicht({ app, ziel, param, signal }) {
  const admin = app.ich.user.rolle === 'admin';
  const sichtbar = BEREICHE.filter(sichtbarFilter(app, admin));
  const seiten = SEITEN.filter((s) => !s.versteckt && sichtbar.some((b) => b.seite === s.id));
  const gewaehlt = param?.[0] || '';
  if (!gewaehlt) { await startZeichnen(app, ziel, admin, seiten, sichtbar, signal); leisteZeichnen(app); return; }
  // Alte Adressen (/einstellungen/wiedergabe, /lautsprecher …) führen auf die neue Seite und springen zum Teil
  const alt = { persoenlich: 'konto', ausgabe_alt: 'ausgabe', dashboard: '', hier: 'app', hoeren: 'teilen' }[gewaehlt] ?? gewaehlt;
  let s = seiteVon(alt);
  let tab = param?.[1] || '';
  if (!s) {
    const b0 = bereichVon(alt);
    if (b0) { s = seiteVon(b0.seite); tab = b0.tab || tab; if (!springen && BEREICHE.filter((x) => x.seite === b0.seite).length > 1 && !b0.tab) springen = b0.id; }
  }
  if (s && s.id === 'geaendert' && !admin) s = null;
  if (s && s.id !== 'geaendert' && !seiten.includes(s)) s = null;
  if (!s) s = seiten[0];
  const teileAlle = sichtbar.filter((b) => b.seite === s.id);
  const reiter = teileAlle.filter((b) => b.tab);
  if (reiter.length && !reiter.some((b) => b.tab === tab)) tab = reiter[0].tab;
  const teile = reiter.length ? reiter.filter((b) => b.tab === tab) : teileAlle;
  const soll = `/einstellungen/${s.id}${reiter.length && tab !== reiter[0].tab ? '/' + tab : ''}`;
  if (location.pathname !== soll) history.replaceState(history.state, '', soll);
  const sc = seitenScope(teileAlle);
  const punkt = (x) => `<a href="/einstellungen/${x.id}" data-link class="einst-ober einzeln einst-flach" data-seite="${x.id}" ${x === s ? 'aria-current="page"' : ''}>${icon(x.icon, 17)}<span>${h(x.titel)}</span></a>`;
  const hatServer = teileAlle.some(istServer);
  const wann = hatServer ? t('Server-Einstellungen sammeln sich unten in einer Leiste, bis du speicherst.') : t('Wird sofort übernommen.');
  const wo = sc === 'mix' ? t('Jeder Teil zeigt, für wen er gilt.') : sc === 'geraet' ? (app.ich.geraet_name ? t('Gilt nur hier („{name}“).', { name: h(app.ich.geraet_name) }) : t('Gilt nur auf diesem Gerät.')) : sc === 'konto' ? t('Gilt überall, wo du angemeldet bist.') : t('Gilt für alle Konten und Geräte.');
  ziel.innerHTML = `<div class="einst mit-bereich">
    <aside class="einst-seite" aria-label="${h(t('Seiten der Einstellungen'))}">
      <a href="/einstellungen" data-link class="einst-titel">${t('Einstellungen')}</a>
      <div class="einst-suche">${icon('suche', 17)}<input type="search" data-einst-suche placeholder="${h(t('Einstellung suchen …'))}" aria-label="${h(t('Einstellung suchen'))}" autocomplete="off" enterkeyhint="search"></div>
      <div class="einst-treffer" data-einst-treffer hidden></div>
      <nav data-einst-nav><div class="einst-gruppe">${t('Für mich')}</div>${seiten.filter((x) => !x.server).map(punkt).join('')}${admin ? `<div class="einst-gruppe">${t('Server · für alle')}</div>${seiten.filter((x) => x.server).map(punkt).join('')}` : ''}</nav>
    </aside>
    <section class="einst-inhalt">
      <a href="/einstellungen" data-link class="einst-zurueck">${icon('zurueckPfeil', 16)} ${t('Einstellungen')}</a>
      <div class="einst-kopf"><div><h1>${h(s.titel)}</h1><p>${h(s.id === 'app' ? `${s.text} ${geraetBeschreibung(app)}` : s.text)}</p><div class="einst-kopf-scope">${sc === 'mix' ? '' : scopeChip(sc)}<span>${wo} ${wann}</span></div></div><div class="einst-chips" data-einst-chips></div></div>
      ${reiter.length > 1 ? `<div class="einst-reiter" role="tablist">${reiter.map((b) => `<a href="/einstellungen/${s.id}${b === reiter[0] ? '' : '/' + b.tab}" data-link role="tab" class="einst-reiter-k" aria-selected="${b.tab === tab}">${icon(b.icon, 15)}${h(b.titel)}</a>`).join('')}</div>` : ''}
      <div class="einst-karten" data-einst-karten>${teile.map((b) => `<div class="einst-teilbereich" data-teil="${b.id}"></div>`).join('')}</div>
    </section>
  </div>`;
  sucheVerbinden(app, ziel, admin);
  // Wechsel innerhalb der Einstellungen: Seitenleiste bleibt stehen, nur der Inhalt gleitet herein
  const vorher = String(app.gezeichnet || '').split('?')[0];
  if (/^\/einstellungen\/[a-z]/.test(vorher) && vorher !== location.pathname) ziel.querySelector('.einst-inhalt')?.classList.add('wechsel');
  const inhalt = ziel.querySelector('[data-einst-karten]');
  const mehrere = teile.length > 1;
  await Promise.all(teile.map((b) => teilZeichnen(app, inhalt.querySelector(`[data-teil="${b.id}"]`), b, mehrere, sc === 'mix', signal).catch((e) => { if (e?.name !== 'AbortError') inhalt.querySelector(`[data-teil="${b.id}"]`).innerHTML = karte('', `<p class="einst-leer">${h(e.message)}</p>`); })));
  if (signal?.aborted) return;
  // Querverweise auf dieselbe Seite (und denselben Reiter) sind überflüssig
  inhalt.querySelectorAll('[data-quer]').forEach((q) => { const b = bereichVon(q.dataset.quer); if (b && b.seite === s.id && (!b.tab || b.tab === tab)) q.remove(); });
  if (!mehrere) ziel.querySelector('[data-einst-chips]').innerHTML = kopfChips(teile[0]?.id);
  leisteZeichnen(app);
  zuZeileSpringen(inhalt);
}

/** Beim Verlassen der Einstellungen mit ungespeicherten Serverwerten: Leiste bleibt sichtbar, damit nichts verloren geht */
export function einstellungenOffen() { return offen.size; }


/** Region des Servers (Land, Sprache, Zeitzone, Formate, Währung, Einheiten) – gilt für alle; jedes Konto kann seine Sprache selbst wählen */
async function regionKarte(wurzel, signal) {
  let d;
  try { d = await api.get('/admin/region', { signal }); } catch { wurzel.innerHTML = ''; return; }
  const l = d.laender;
  const r = { ...d.aktuell };
  const nachCode = (c) => l.find((x) => x.code === c);
  const opt = (liste, wahl) => liste.map(([v, tx]) => `<option value="${h(v)}"${v === wahl ? ' selected' : ''}>${h(tx)}</option>`).join('');
  const zeichnen = () => {
    const ld = nachCode(r.land);
    const zonen = ld && ld.zeitzonen.length ? ld.zeitzonen : d.alle_zonen;
    if (!zonen.includes(r.zeitzone)) r.zeitzone = (ld && zonen.includes(ld.zone) ? ld.zone : zonen[0]) || '';
    const dBsp = { dmy: '31.12.2026', mdy: '12/31/2026', ymd: '2026-12-31' };
    const auto = (bsp) => t('Automatisch ({beispiel})', { beispiel: bsp });
    wurzel.innerHTML = `<h2><span>${t('Region')}</span></h2>
      <p class="einst-karten-hinweis">${t('Land, Sprache und Zeitzone legen fest, wie {app} Texte, Datum, Uhrzeit und Preise zeigt. Jede Person kann ihre Sprache später selbst ändern.', { app: 'Amberwave' })}</p>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Land')}</div></div><div class="einst-wert"><select data-r="land"><option value="">–</option>${opt(l.map((x) => [x.code, x.name]), r.land)}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Sprache / Language')}</div></div><div class="einst-wert"><select data-r="sprache">${opt(Object.entries(d.sprachen), r.sprache || 'en')}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Zeitzone')}</div></div><div class="einst-wert"><select data-r="zeitzone">${opt(zonen.map((z) => [z, z.replace(/_/g, ' ')]), r.zeitzone)}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Währung')}</div></div><div class="einst-wert"><select data-r="waehrung">${opt(Object.entries(d.waehrungen).map(([c, n]) => [c, `${c} – ${n}`]), r.waehrung)}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Datumsformat')}</div></div><div class="einst-wert"><select data-r="datumsformat">${opt([['auto', auto(dBsp[ld ? ld.datumsformat : 'dmy'])], ['dmy', t('Tag Monat Jahr ({beispiel})', { beispiel: dBsp.dmy })], ['mdy', t('Monat Tag Jahr ({beispiel})', { beispiel: dBsp.mdy })], ['ymd', t('Jahr Monat Tag ({beispiel})', { beispiel: dBsp.ymd })]], r.datumsformat)}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Uhrzeit')}</div></div><div class="einst-wert"><select data-r="zeitformat">${opt([['auto', auto(ld && ld.zeitformat === '12' ? '2:30 PM' : '14:30')], ['24', t('24 Stunden ({beispiel})', { beispiel: '14:30' })], ['12', t('12 Stunden ({beispiel})', { beispiel: '2:30 PM' })]], r.zeitformat)}</select></div></div>
      <div class="einst-zeile"><div class="einst-text"><div class="einst-name">${t('Einheiten')}</div></div><div class="einst-wert"><select data-r="einheiten">${opt([['auto', auto(ld && ld.einheiten === 'imperial' ? t('Fuß, Zoll') : t('Meter, Zentimeter'))], ['metric', t('Meter, Zentimeter')], ['imperial', t('Fuß, Zoll')]], r.einheiten)}</select></div></div>
      <p class="einst-fuss"><button type="button" class="btn" data-r-speichern>${t('Region speichern')}</button> <small>${t('Wirkt nach dem Neuladen der Seite.')}</small></p>
      <p class="einst-fuss"><a class="btn btn-zweit" href="/einrichtung.php">${t('Einrichtungsassistent erneut öffnen')}</a> <small>${t('Region, Ordner und Servername Schritt für Schritt – dein Konto und deine Daten bleiben.')}</small></p>`;
    wurzel.querySelectorAll('[data-r]').forEach((el) => el.addEventListener('change', () => {
      const f = el.dataset.r;
      r[f] = el.value;
      if (f === 'land') { const n = nachCode(r.land); r.zeitzone = ''; r.waehrung = n ? n.waehrung : r.waehrung; r.datumsformat = 'auto'; r.zeitformat = 'auto'; r.einheiten = 'auto'; if (n) r.sprache = n.sprache; }
      zeichnen();
    }));
    wurzel.querySelector('[data-r-speichern]').onclick = async () => {
      if (await versuche(() => api.put('/admin/region', { region: r }), t('Region gespeichert'))) setTimeout(() => location.reload(), 600);
    };
  };
  zeichnen();
}
