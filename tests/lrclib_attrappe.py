# Attrappe der LRCLIB-API für tests/liedtexte_test.php (Port als Argument): /api/get, /api/get/{id}, /api/search; /zaehler zählt
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
LRC = '[00:00.50] Erste Zeile\n[00:01.50] Zweite Zeile\n[00:03.00] Dritte Zeile\n[00:04.20] Vierte Zeile'
FALSCH = '[00:01.00] Ganz\n[00:10.00] anderes\n[00:30.00] Lied'
EINTRAEGE = {
    101: {'id': 101, 'trackName': 'Online', 'artistName': 'Liedband', 'albumName': 'Texte', 'duration': 5, 'instrumental': False, 'syncedLyrics': LRC, 'plainLyrics': 'Erste Zeile'},
    201: {'id': 201, 'trackName': 'Falsch', 'artistName': 'Liedband', 'albumName': 'Texte', 'duration': 5, 'instrumental': False, 'syncedLyrics': FALSCH, 'plainLyrics': 'Ganz anderes Lied'},
    202: {'id': 202, 'trackName': 'Falsch', 'artistName': 'Liedband', 'albumName': 'Texte (Deluxe)', 'duration': 6, 'instrumental': False, 'syncedLyrics': LRC, 'plainLyrics': 'Erste Zeile'},
    301: {'id': 301, 'trackName': 'Instrumental', 'artistName': 'Liedband', 'albumName': 'Texte', 'duration': 5, 'instrumental': True, 'syncedLyrics': None, 'plainLyrics': None},
}
NACH_TITEL = {'Online': 101, 'Falsch': 201, 'Instrumental': 301}
ZAEHLER = {}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def antwort(self, st, d):
        b = json.dumps(d).encode(); self.send_response(st); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == '/zaehler': return self.antwort(200, ZAEHLER)
        ZAEHLER[u.path] = ZAEHLER.get(u.path, 0) + 1
        ZAEHLER['ua'] = self.headers.get('User-Agent', '')
        if u.path == '/api/get':
            i = NACH_TITEL.get(q.get('track_name', [''])[0])
            if i is None or abs(EINTRAEGE[i]['duration'] - int(q.get('duration', ['0'])[0])) > 2: return self.antwort(404, {'message': 'not found'})
            return self.antwort(200, EINTRAEGE[i])
        if u.path.startswith('/api/get/'):
            i = int(u.path.rsplit('/', 1)[1])
            return self.antwort(200, EINTRAEGE[i]) if i in EINTRAEGE else self.antwort(404, {})
        if u.path == '/api/search':
            n = q.get('track_name', q.get('q', ['']))[0]
            return self.antwort(200, [e for e in EINTRAEGE.values() if e['trackName'] in n])
        self.antwort(404, {})
ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
