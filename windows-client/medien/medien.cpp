// Amberwave Medien: meldet die Wiedergabe des Windows Clients bei Windows an (System Media Transport Controls) – das Medienfeld
// bei den Lautstärketasten, in den Schnelleinstellungen und auf dem Sperrbildschirm, samt Medientasten und Kopfhörer-Tasten.
//
// Eigenes kleines Programm statt Teil der Engine: die Schnittstelle braucht ein Fenster mit Nachrichtenschleife, und fällt sie
// aus (älteres Windows, Gruppenrichtlinie), läuft die Wiedergabe unberührt weiter. Der Client startet es und spricht über
// stdin/stdout zeilenweise (UTF-8, Felder durch Tabulator getrennt):
//
//   rein:  meta <Titel> <Künstler> <Album> <Coverdatei|leer>
//          zustand spielt|pause|stopp|aus
//          zeit <Position ms> <Dauer ms>
//          knoepfe <zurück 0|1> <weiter 0|1>
//   raus:  bereit | fehler <Schritt> <HRESULT> | taste play|pause|stop|next|prev | springen <ms>
//
// Endet stdin (Client beendet oder abgestürzt), beendet sich das Programm. Aufruf: amberwave-medien.exe [AppUserModelID]
// Die WinRT-Schnittstellen sind hier von Hand deklariert (Reihenfolge der Methoden wie in windows.media.idl) und combase/shcore
// werden zur Laufzeit geladen – so braucht der Bau keine Windows-SDK-Header.
#ifndef UNICODE
#define UNICODE
#endif
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <objidl.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <propkey.h>
#include <shellapi.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <vector>

/* ---------- WinRT-Grundlagen ---------- */
typedef struct HSTRING__ *HSTRING;
typedef unsigned char boolean_t;
struct EventToken { int64_t wert; };

struct IInspectableX : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE GetIids(ULONG *, GUID **) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetRuntimeClassName(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetTrustLevel(int *) = 0;
};

typedef HRESULT(WINAPI *RoInitializeFn)(int);
typedef HRESULT(WINAPI *RoGetActivationFactoryFn)(HSTRING, REFIID, void **);
typedef HRESULT(WINAPI *RoActivateInstanceFn)(HSTRING, IInspectableX **);
typedef HRESULT(WINAPI *WindowsCreateStringFn)(const wchar_t *, UINT32, HSTRING *);
typedef HRESULT(WINAPI *WindowsDeleteStringFn)(HSTRING);
typedef HRESULT(WINAPI *CreateRasOverStreamFn)(IStream *, int, REFIID, void **);
static RoInitializeFn pRoInitialize;
static RoGetActivationFactoryFn pRoGetActivationFactory;
static RoActivateInstanceFn pRoActivateInstance;
static WindowsCreateStringFn pWindowsCreateString;
static WindowsDeleteStringFn pWindowsDeleteString;
static CreateRasOverStreamFn pCreateRandomAccessStreamOverStream;

/** HSTRING mit automatischem Freigeben */
struct HText {
  HSTRING h = nullptr;
  explicit HText(const std::wstring &s) { pWindowsCreateString(s.c_str(), (UINT32)s.size(), &h); }
  ~HText() { if (h) pWindowsDeleteString(h); }
};

/* ---------- Schnittstellen (windows.media.idl, windows.storage.streams.idl) ---------- */
static const GUID IID_SmtcInterop = {0xddb0472d, 0xc911, 0x4a1f, {0x86, 0xd9, 0xdc, 0x3d, 0x71, 0xa9, 0x5f, 0x5a}};
static const GUID IID_Smtc = {0x99fa3ff4, 0x1742, 0x42a6, {0x90, 0x2e, 0x08, 0x7d, 0x41, 0xf9, 0x65, 0xec}};
static const GUID IID_Smtc2 = {0xea98d2f6, 0x7f3c, 0x4af2, {0xa5, 0x86, 0x72, 0x88, 0x98, 0x08, 0xef, 0xb1}};
static const GUID IID_Anzeige = {0x8abbc53e, 0xfa55, 0x4ecf, {0xad, 0x8e, 0xc9, 0x84, 0xe5, 0xdd, 0x15, 0x50}};
static const GUID IID_Musik = {0x6bbf0c59, 0xd0a0, 0x4d26, {0x92, 0xa0, 0xf9, 0x78, 0xe1, 0xd1, 0x8e, 0x7b}};
static const GUID IID_Musik2 = {0x00368462, 0x97d3, 0x44b9, {0xb0, 0x0f, 0x00, 0x8a, 0xfc, 0xef, 0xaf, 0x18}};
static const GUID IID_Knopfdruck = {0xb7f47116, 0xa56f, 0x4dc8, {0x9e, 0x11, 0x92, 0x03, 0x1f, 0x4a, 0x87, 0xc2}};
static const GUID IID_Stellenwunsch = {0xb4493f88, 0xeb28, 0x4961, {0x9c, 0x14, 0x33, 0x5e, 0x44, 0xf3, 0xe1, 0x25}};
static const GUID IID_Zeitleiste = {0x5125316a, 0xc3a2, 0x475b, {0x85, 0x07, 0x93, 0x53, 0x4d, 0xc8, 0x8f, 0x15}};
static const GUID IID_StreamRefStatics = {0x857309dc, 0x3fbf, 0x4e7d, {0x98, 0x6f, 0xef, 0x3b, 0x1a, 0x07, 0xa9, 0x64}};
static const GUID IID_RandomAccessStream = {0x905a0fe1, 0xbc53, 0x11df, {0x8c, 0x49, 0x00, 0x1e, 0x4f, 0xc6, 0x86, 0xda}};
static const GUID IID_AgileObject = {0x94ea2b94, 0xe9cc, 0x49e0, {0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90}};
// TypedEventHandler<SystemMediaTransportControls, …EventArgs> – IIDs nach dem WinRT-Verfahren für parametrisierte Schnittstellen
static const GUID IID_HandlerKnopf = {0x0557e996, 0x7b23, 0x5bae, {0xaa, 0x81, 0xea, 0x0d, 0x67, 0x11, 0x43, 0xa4}};
static const GUID IID_HandlerStelle = {0x44e34f15, 0xbdc0, 0x50a7, {0xac, 0xe4, 0x39, 0xe9, 0x1f, 0xb7, 0x53, 0xf1}};

struct ISmtcInterop : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE GetForWindow(HWND, REFIID, void **) = 0;
};
struct ISmtc : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_PlaybackStatus(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_PlaybackStatus(int) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_DisplayUpdater(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_SoundLevel(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsPlayEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsPlayEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsStopEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsStopEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsPauseEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsPauseEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsRecordEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsRecordEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsFastForwardEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsFastForwardEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsRewindEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsRewindEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsPreviousEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsPreviousEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsNextEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsNextEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsChannelUpEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsChannelUpEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_IsChannelDownEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_IsChannelDownEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE add_ButtonPressed(IUnknown *, EventToken *) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_ButtonPressed(EventToken) = 0;
  virtual HRESULT STDMETHODCALLTYPE add_PropertyChanged(IUnknown *, EventToken *) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_PropertyChanged(EventToken) = 0;
};
struct ISmtc2 : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_AutoRepeatMode(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_AutoRepeatMode(int) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_ShuffleEnabled(boolean_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_ShuffleEnabled(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_PlaybackRate(double *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_PlaybackRate(double) = 0;
  virtual HRESULT STDMETHODCALLTYPE UpdateTimelineProperties(IInspectableX *) = 0;
  virtual HRESULT STDMETHODCALLTYPE add_PlaybackPositionChangeRequested(IUnknown *, EventToken *) = 0;
  virtual HRESULT STDMETHODCALLTYPE remove_PlaybackPositionChangeRequested(EventToken) = 0;
};
struct IAnzeige : public IInspectableX {   // ISystemMediaTransportControlsDisplayUpdater
  virtual HRESULT STDMETHODCALLTYPE get_Type(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Type(int) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_AppMediaId(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_AppMediaId(HSTRING) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Thumbnail(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Thumbnail(IInspectableX *) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_MusicProperties(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_VideoProperties(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_ImageProperties(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE CopyFromFileAsync(int, IInspectableX *, IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE ClearAll() = 0;
  virtual HRESULT STDMETHODCALLTYPE Update() = 0;
};
struct IMusik : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_Title(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Title(HSTRING) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_AlbumArtist(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_AlbumArtist(HSTRING) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Artist(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Artist(HSTRING) = 0;
};
struct IMusik2 : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_AlbumTitle(HSTRING *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_AlbumTitle(HSTRING) = 0;
};
struct IKnopfdruck : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_Button(int *) = 0;
};
struct IStellenwunsch : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_RequestedPlaybackPosition(int64_t *) = 0;
};
struct IZeitleiste : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_StartTime(int64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_StartTime(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_EndTime(int64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_EndTime(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_MinSeekTime(int64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_MinSeekTime(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_MaxSeekTime(int64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_MaxSeekTime(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Position(int64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Position(int64_t) = 0;
};
struct IStreamRefStatics : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE CreateFromFile(IInspectableX *, IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE CreateFromUri(IInspectableX *, IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE CreateFromStream(IInspectableX *, IInspectableX **) = 0;
};

template <class T> static void freigeben(T *&p) { if (p) { p->Release(); p = nullptr; } }

/* ---------- Ausgabe an den Client ---------- */
static CRITICAL_SECTION aus_sperre;
static void melden(const char *zeile) {
  EnterCriticalSection(&aus_sperre);
  DWORD n;
  std::string z = std::string(zeile) + "\n";
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), z.data(), (DWORD)z.size(), &n, NULL);
  LeaveCriticalSection(&aus_sperre);
}

/* ---------- Ereignis-Empfänger (Knopf gedrückt, Stelle gewünscht) ---------- */
struct Empfaenger final : public IUnknown {   // final: kein virtueller Destruktor (der verschöbe die COM-Methodentabelle)
  LONG zaehler = 1;
  GUID iid;
  int art;   // 0 = Knopf, 1 = Stelle
  Empfaenger(const GUID &i, int a) : iid(i), art(a) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID r, void **p) override {
    if (IsEqualGUID(r, IID_IUnknown) || IsEqualGUID(r, iid) || IsEqualGUID(r, IID_AgileObject)) { *p = this; AddRef(); return S_OK; }
    *p = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return (ULONG)InterlockedIncrement(&zaehler); }
  ULONG STDMETHODCALLTYPE Release() override { LONG n = InterlockedDecrement(&zaehler); if (!n) delete this; return (ULONG)n; }
  virtual HRESULT STDMETHODCALLTYPE Invoke(IInspectableX *, IInspectableX *args) {
    if (!args) return S_OK;
    if (art == 0) {
      IKnopfdruck *k = nullptr;
      int knopf = -1;
      if (SUCCEEDED(args->QueryInterface(IID_Knopfdruck, (void **)&k)) && k) { k->get_Button(&knopf); k->Release(); }
      const char *name = knopf == 0 ? "play" : knopf == 1 ? "pause" : knopf == 2 ? "stop" : knopf == 6 ? "next" : knopf == 7 ? "prev" : nullptr;
      if (name) { char z[40]; snprintf(z, sizeof z, "taste\t%s", name); melden(z); }
    } else {
      IStellenwunsch *s = nullptr;
      int64_t pos = -1;
      if (SUCCEEDED(args->QueryInterface(IID_Stellenwunsch, (void **)&s)) && s) { s->get_RequestedPlaybackPosition(&pos); s->Release(); }
      if (pos >= 0) { char z[48]; snprintf(z, sizeof z, "springen\t%lld", (long long)(pos / 10000)); melden(z); }
    }
    return S_OK;
  }
};

/* ---------- Zustand ---------- */
static ISmtc *smtc;
static ISmtc2 *smtc2;
static IAnzeige *anzeige;
static IStreamRefStatics *streamRef;
static int an = 0;

static std::wstring breit(const std::string &s) {
  if (s.empty()) return std::wstring();
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), NULL, 0);
  std::wstring w(n, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
  return w;
}

static std::vector<std::string> felder(const std::string &z) {
  std::vector<std::string> f;
  size_t a = 0;
  for (;;) {
    size_t t = z.find('\t', a);
    f.push_back(z.substr(a, t == std::string::npos ? std::string::npos : t - a));
    if (t == std::string::npos) break;
    a = t + 1;
  }
  return f;
}

/** Cover aus einer Datei (vom Client abgelegt) als Vorschaubild – über einen Speicher-Stream, ohne Dateizugriff durch Windows */
static IInspectableX *coverLaden(const std::wstring &pfad) {
  if (pfad.empty() || !streamRef || !pCreateRandomAccessStreamOverStream) return nullptr;
  HANDLE h = CreateFileW(pfad.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  if (h == INVALID_HANDLE_VALUE) return nullptr;
  LARGE_INTEGER g;
  std::vector<BYTE> d;
  if (GetFileSizeEx(h, &g) && g.QuadPart > 0 && g.QuadPart < (8 << 20)) {
    d.resize((size_t)g.QuadPart);
    DWORD n = 0;
    if (!ReadFile(h, d.data(), (DWORD)d.size(), &n, NULL) || n != d.size()) d.clear();
  }
  CloseHandle(h);
  if (d.empty()) return nullptr;
  IStream *st = SHCreateMemStream(d.data(), (UINT)d.size());
  if (!st) return nullptr;
  IInspectableX *ras = nullptr, *ref = nullptr;
  if (SUCCEEDED(pCreateRandomAccessStreamOverStream(st, 0, IID_RandomAccessStream, (void **)&ras)) && ras) {
    streamRef->CreateFromStream(ras, &ref);
    ras->Release();
  }
  st->Release();
  return ref;
}

static void anschalten(int ja) {
  if (an == ja) return;
  an = ja;
  smtc->put_IsEnabled(ja ? 1 : 0);
}

static void befehl(const std::string &zeile) {
  std::vector<std::string> f = felder(zeile);
  const std::string &c = f[0];
  if (c == "meta" && f.size() >= 5) {
    anschalten(1);
    anzeige->put_Type(1);   // Musik
    IInspectableX *m = nullptr;
    if (SUCCEEDED(anzeige->get_MusicProperties(&m)) && m) {
      IMusik *mu = nullptr;
      if (SUCCEEDED(m->QueryInterface(IID_Musik, (void **)&mu)) && mu) {
        HText t(breit(f[1])), k(breit(f[2]));
        mu->put_Title(t.h);
        mu->put_Artist(k.h);
        mu->put_AlbumArtist(k.h);
        mu->Release();
      }
      IMusik2 *m2 = nullptr;
      if (SUCCEEDED(m->QueryInterface(IID_Musik2, (void **)&m2)) && m2) { HText a(breit(f[3])); m2->put_AlbumTitle(a.h); m2->Release(); }
      m->Release();
    }
    IInspectableX *bild = coverLaden(breit(f[4]));
    anzeige->put_Thumbnail(bild);
    if (bild) bild->Release();
    anzeige->Update();
  } else if (c == "zustand" && f.size() >= 2) {
    if (f[1] == "aus") {
      smtc->put_PlaybackStatus(0);   // Closed
      anzeige->ClearAll();
      anzeige->Update();
      anschalten(0);
    } else {
      anschalten(1);
      smtc->put_PlaybackStatus(f[1] == "spielt" ? 3 : f[1] == "pause" ? 4 : 2);
    }
  } else if (c == "zeit" && f.size() >= 3 && smtc2 && pRoActivateInstance) {
    long long pos = atoll(f[1].c_str()), dauer = atoll(f[2].c_str());
    if (dauer <= 0) return;
    if (pos < 0) pos = 0;
    if (pos > dauer) pos = dauer;
    HText klasse(L"Windows.Media.SystemMediaTransportControlsTimelineProperties");
    IInspectableX *obj = nullptr;
    if (SUCCEEDED(pRoActivateInstance(klasse.h, &obj)) && obj) {
      IZeitleiste *z = nullptr;
      if (SUCCEEDED(obj->QueryInterface(IID_Zeitleiste, (void **)&z)) && z) {
        z->put_StartTime(0);
        z->put_EndTime(dauer * 10000);
        z->put_MinSeekTime(0);
        z->put_MaxSeekTime(dauer * 10000);
        z->put_Position(pos * 10000);
        smtc2->UpdateTimelineProperties(obj);
        z->Release();
      }
      obj->Release();
    }
  } else if (c == "knoepfe" && f.size() >= 3) {
    smtc->put_IsPreviousEnabled(f[1] == "1");
    smtc->put_IsNextEnabled(f[2] == "1");
  }
}

/* ---------- Fenster und Lesen von stdin ---------- */
#define WM_ZEILE (WM_APP + 1)

static LRESULT CALLBACK fensterproc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_ZEILE) {
    std::string *z = (std::string *)l;
    befehl(*z);
    delete z;
    return 0;
  }
  if (m == WM_CLOSE) { DestroyWindow(h); return 0; }
  if (m == WM_DESTROY) { PostQuitMessage(0); return 0; }
  return DefWindowProcW(h, m, w, l);
}

static DWORD WINAPI leser(LPVOID p) {
  HWND fenster = (HWND)p;
  HANDLE ein = GetStdHandle(STD_INPUT_HANDLE);
  std::string rest;
  char puffer[8192];
  DWORD n;
  while (ReadFile(ein, puffer, sizeof puffer, &n, NULL) && n > 0) {
    rest.append(puffer, n);
    size_t i;
    while ((i = rest.find('\n')) != std::string::npos) {
      std::string z = rest.substr(0, i);
      rest.erase(0, i + 1);
      if (!z.empty() && z.back() == '\r') z.pop_back();
      if (!z.empty() && z.size() < 16384) PostMessageW(fenster, WM_ZEILE, 0, (LPARAM) new std::string(z));
    }
    if (rest.size() > 65536) rest.clear();
  }
  PostMessageW(fenster, WM_CLOSE, 0, 0);   // Client weg: beenden
  return 0;
}

static int fehler(const char *schritt, HRESULT hr) {
  char z[96];
  snprintf(z, sizeof z, "fehler\t%s\t0x%08lx", schritt, (unsigned long)hr);
  melden(z);
  return 2;
}

int wmain(int argc, wchar_t **argv) {
  InitializeCriticalSection(&aus_sperre);
  HMODULE combase = LoadLibraryW(L"combase.dll"), shcore = LoadLibraryW(L"shcore.dll");
  if (!combase) return fehler("combase", E_FAIL);
  pRoInitialize = (RoInitializeFn)(void *)GetProcAddress(combase, "RoInitialize");
  pRoGetActivationFactory = (RoGetActivationFactoryFn)(void *)GetProcAddress(combase, "RoGetActivationFactory");
  pRoActivateInstance = (RoActivateInstanceFn)(void *)GetProcAddress(combase, "RoActivateInstance");
  pWindowsCreateString = (WindowsCreateStringFn)(void *)GetProcAddress(combase, "WindowsCreateString");
  pWindowsDeleteString = (WindowsDeleteStringFn)(void *)GetProcAddress(combase, "WindowsDeleteString");
  if (shcore) pCreateRandomAccessStreamOverStream = (CreateRasOverStreamFn)(void *)GetProcAddress(shcore, "CreateRandomAccessStreamOverStream");
  if (!pRoInitialize || !pRoGetActivationFactory || !pWindowsCreateString || !pWindowsDeleteString) return fehler("winrt", E_NOTIMPL);
  HRESULT hr = pRoInitialize(0);   // RO_INIT_SINGLETHREADED: Fenster und Aufrufe in diesem Thread
  if (FAILED(hr) && hr != S_FALSE) return fehler("RoInitialize", hr);

  HINSTANCE inst = GetModuleHandleW(NULL);
  WNDCLASSW wc = {};
  wc.lpfnWndProc = fensterproc;
  wc.hInstance = inst;
  wc.lpszClassName = L"AmberwaveMedien";
  wc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
  RegisterClassW(&wc);
  // unsichtbares Fenster: Windows ordnet die Mediensitzung einem Fenster zu (gezeigt wird es nie)
  HWND fenster = CreateWindowExW(WS_EX_TOOLWINDOW, wc.lpszClassName, L"Amberwave", WS_OVERLAPPED, 0, 0, 0, 0, NULL, NULL, inst, NULL);
  if (!fenster) return fehler("Fenster", HRESULT_FROM_WIN32(GetLastError()));
  // Name und Symbol im Medienfeld: die App-Kennung der Startmenü-Verknüpfung (vom Client übergeben, nur bei Installation)
  if (argc > 1 && argv[1][0]) {
    IPropertyStore *ps = nullptr;
    if (SUCCEEDED(SHGetPropertyStoreForWindow(fenster, IID_IPropertyStore, (void **)&ps)) && ps) {
      PROPVARIANT pv;
      PropVariantInit(&pv);
      pv.vt = VT_LPWSTR;
      pv.pwszVal = argv[1];
      ps->SetValue(PKEY_AppUserModel_ID, pv);
      ps->Commit();
      ps->Release();
    }
  }

  ISmtcInterop *interop = nullptr;
  {
    HText klasse(L"Windows.Media.SystemMediaTransportControls");
    hr = pRoGetActivationFactory(klasse.h, IID_SmtcInterop, (void **)&interop);
    if (FAILED(hr) || !interop) return fehler("Fabrik", hr);
  }
  hr = interop->GetForWindow(fenster, IID_Smtc, (void **)&smtc);
  interop->Release();
  if (FAILED(hr) || !smtc) return fehler("GetForWindow", hr);
  hr = smtc->get_DisplayUpdater((IInspectableX **)&anzeige);
  if (FAILED(hr) || !anzeige) return fehler("DisplayUpdater", hr);
  {
    // get_DisplayUpdater liefert die Standard-Schnittstelle – zur Sicherheit über QueryInterface die richtige holen
    IAnzeige *a2 = nullptr;
    if (SUCCEEDED(anzeige->QueryInterface(IID_Anzeige, (void **)&a2)) && a2) { anzeige->Release(); anzeige = a2; }
  }
  smtc->QueryInterface(IID_Smtc2, (void **)&smtc2);
  {
    HText klasse(L"Windows.Storage.Streams.RandomAccessStreamReference");
    pRoGetActivationFactory(klasse.h, IID_StreamRefStatics, (void **)&streamRef);
  }
  smtc->put_IsPlayEnabled(1);
  smtc->put_IsPauseEnabled(1);
  smtc->put_IsStopEnabled(1);
  smtc->put_IsNextEnabled(1);
  smtc->put_IsPreviousEnabled(1);
  smtc->put_IsEnabled(0);   // erst mit dem ersten Titel sichtbar
  Empfaenger *knopf = new Empfaenger(IID_HandlerKnopf, 0);
  EventToken t1 = {}, t2 = {};
  hr = smtc->add_ButtonPressed(knopf, &t1);
  knopf->Release();
  if (FAILED(hr)) return fehler("ButtonPressed", hr);
  if (smtc2) {
    Empfaenger *stelle = new Empfaenger(IID_HandlerStelle, 1);
    smtc2->add_PlaybackPositionChangeRequested(stelle, &t2);
    stelle->Release();
  }
  melden("bereit");

  CreateThread(NULL, 0, leser, fenster, 0, NULL);
  MSG m;
  while (GetMessageW(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
  smtc->put_PlaybackStatus(0);
  anzeige->ClearAll();
  anzeige->Update();
  smtc->put_IsEnabled(0);
  freigeben(streamRef);
  freigeben(anzeige);
  freigeben(smtc2);
  freigeben(smtc);
  return 0;
}
