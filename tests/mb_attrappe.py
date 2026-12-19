# Attrappe der MusicBrainz-API für tests/musicbrainz_test.php: /plan?art=suche|liste|andere&s=503,503 legt die nächsten Antworten fest, /zaehler zählt
import json, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
PLAN = {}   # art -> list of statuses to return in order (then 200)
ZAEHLER = {}
def rel(i, rg, titel='Album'):
    return {'id': f'00000000-0000-0000-0000-{i:012d}', 'title': titel, 'score': 100, 'date': '2001', 'country': 'DE',
            'release-group': {'id': rg, 'title': titel, 'primary-type': 'Album'}, 'artist-credit': [{'name': 'Band', 'artist': {'name': 'Band'}}],
            'media': [{'format': 'CD', 'track-count': 10}], 'status': 'Official'}
RG1 = '11111111-1111-1111-1111-111111111111'; RG2 = '22222222-2222-2222-2222-222222222222'
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == '/plan':
            PLAN[q['art'][0]] = [int(x) for x in q.get('s', [''])[0].split(',') if x]; self.send_response(200); self.end_headers(); self.wfile.write(b'ok'); return
        if u.path == '/zaehler':
            self.send_response(200); self.end_headers(); self.wfile.write(json.dumps(ZAEHLER).encode()); return
        art = 'liste' if 'release-group' in q else 'suche' if 'query' in q else 'andere'
        ZAEHLER[art] = ZAEHLER.get(art, 0) + 1
        p = PLAN.get(art, [])
        st = p.pop(0) if p else 200
        if st != 200:
            self.send_response(st)
            if st == 599: pass
            ra = PLAN.get('retry_after')
            if ra: self.send_header('Retry-After', str(ra[0]))
            self.end_headers(); self.wfile.write(b'busy'); return
        if art == 'suche':
            d = {'count': 2, 'releases': [rel(1, RG1), rel(2, RG2, 'Album Live')]}
        elif art == 'andere':
            d = {'id': 'x', 'name': 'Band'}
        else:
            rg = q['release-group'][0]
            d = {'release-count': 3, 'releases': [rel(10 + i, rg) for i in range(3)]}
        b = json.dumps(d).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(b)
ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()
