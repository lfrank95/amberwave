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
#include <dwmapi.h>
#include <wincodec.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <algorithm>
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
static const GUID IID_OutputStream = {0x905a0fe6, 0xbc53, 0x11df, {0x8c, 0x49, 0x00, 0x1e, 0x4f, 0xc6, 0x86, 0xda}};
static const GUID IID_DataWriterFactory = {0x338c67c2, 0x8b84, 0x4c2b, {0x9c, 0x50, 0x7b, 0x87, 0x67, 0x84, 0x7a, 0x1f}};
static const GUID IID_DataWriter = {0x64b89265, 0xd341, 0x4922, {0xb3, 0x8a, 0xdd, 0x4a, 0xf8, 0x80, 0x8c, 0x4e}};
static const GUID IID_AsyncInfo = {0x00000036, 0x0000, 0x0000, {0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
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
struct IRandomAccessStreamX : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_Size(uint64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_Size(uint64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetInputStreamAt(uint64_t, IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetOutputStreamAt(uint64_t, IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Position(uint64_t *) = 0;
  virtual HRESULT STDMETHODCALLTYPE Seek(uint64_t) = 0;
};
struct IDataWriterFactoryX : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE CreateDataWriter(IInspectableX *, IInspectableX **) = 0;
};
struct IDataWriterX : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_UnstoredBufferLength(UINT32 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_UnicodeEncoding(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_UnicodeEncoding(int) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_ByteOrder(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE put_ByteOrder(int) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteByte(BYTE) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteBytes(UINT32, BYTE *) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteBuffer(IInspectableX *) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteBufferRange(IInspectableX *, UINT32, UINT32) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteBoolean(boolean_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteGuid(GUID) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteInt16(INT16) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteInt32(INT32) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteInt64(INT64) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteUInt16(UINT16) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteUInt32(UINT32) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteUInt64(UINT64) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteSingle(FLOAT) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteDouble(DOUBLE) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteDateTime(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteTimeSpan(int64_t) = 0;
  virtual HRESULT STDMETHODCALLTYPE WriteString(HSTRING, UINT32 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE MeasureString(HSTRING, UINT32 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE StoreAsync(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE FlushAsync(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE DetachBuffer(IInspectableX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE DetachStream(IInspectableX **) = 0;
};
struct IAsyncInfoX : public IInspectableX {
  virtual HRESULT STDMETHODCALLTYPE get_Id(UINT32 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_Status(int *) = 0;
  virtual HRESULT STDMETHODCALLTYPE get_ErrorCode(HRESULT *) = 0;
  virtual HRESULT STDMETHODCALLTYPE Cancel() = 0;
  virtual HRESULT STDMETHODCALLTYPE Close() = 0;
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

/** Auf eine WinRT-Operation warten (höchstens 3 s; Speicher-Ströme sind praktisch sofort fertig). true = abgeschlossen */
static bool abwarten(IInspectableX *op) {
  if (!op) return false;
  IAsyncInfoX *info = nullptr;
  if (FAILED(op->QueryInterface(IID_AsyncInfo, (void **)&info)) || !info) return false;
  int st = 0;
  for (int i = 0; i < 3000 && SUCCEEDED(info->get_Status(&st)) && st == 0; i++) Sleep(1);
  info->Release();
  return st == 1;   // Completed
}

/**
 * Cover als WinRT-Speicherstrom (InMemoryRandomAccessStream, „agil“): den können auch andere Prozesse lesen – der
 * Sperrbildschirm zeigt das Cover sonst nicht. Liefert eine RandomAccessStreamReference oder nullptr.
 */
static IInspectableX *coverAlsWinrtStrom(const std::vector<BYTE> &d) {
  if (!pRoActivateInstance || !streamRef) return nullptr;
  IInspectableX *obj = nullptr, *ref = nullptr;
  HText klasse(L"Windows.Storage.Streams.InMemoryRandomAccessStream");
  if (FAILED(pRoActivateInstance(klasse.h, &obj)) || !obj) return nullptr;
  IRandomAccessStreamX *strom = nullptr;
  IInspectableX *aus = nullptr;
  IDataWriterFactoryX *fabrik = nullptr;
  IInspectableX *schreiberObj = nullptr;
  IDataWriterX *schreiber = nullptr;
  bool ok = false;
  if (SUCCEEDED(obj->QueryInterface(IID_RandomAccessStream, (void **)&strom)) && strom
      && SUCCEEDED(obj->QueryInterface(IID_OutputStream, (void **)&aus)) && aus) {
    HText dw(L"Windows.Storage.Streams.DataWriter");
    if (SUCCEEDED(pRoGetActivationFactory(dw.h, IID_DataWriterFactory, (void **)&fabrik)) && fabrik
        && SUCCEEDED(fabrik->CreateDataWriter(aus, &schreiberObj)) && schreiberObj
        && SUCCEEDED(schreiberObj->QueryInterface(IID_DataWriter, (void **)&schreiber)) && schreiber
        && SUCCEEDED(schreiber->WriteBytes((UINT32)d.size(), (BYTE *)d.data()))) {
      IInspectableX *op = nullptr;
      if (SUCCEEDED(schreiber->StoreAsync(&op)) && abwarten(op)) {
        IInspectableX *op2 = nullptr;
        if (SUCCEEDED(schreiber->FlushAsync(&op2))) abwarten(op2);
        if (op2) op2->Release();
        IInspectableX *los = nullptr;
        schreiber->DetachStream(&los);   // sonst schließt das Freigeben des Schreibers den Strom
        if (los) los->Release();
        ok = SUCCEEDED(strom->Seek(0));
      }
      if (op) op->Release();
    }
  }
  if (ok) streamRef->CreateFromStream(strom, &ref);
  if (schreiber) schreiber->Release();
  if (schreiberObj) schreiberObj->Release();
  if (fabrik) fabrik->Release();
  if (aus) aus->Release();
  if (strom) strom->Release();
  obj->Release();
  return ref;
}

/** Cover aus einer Datei (vom Client abgelegt) als Vorschaubild – aus dem Speicher, ohne Dateizugriff durch Windows */
static IInspectableX *coverLaden(const std::wstring &pfad) {
  if (pfad.empty() || !streamRef) return nullptr;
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
  if (IInspectableX *r = coverAlsWinrtStrom(d)) return r;
  if (!pCreateRandomAccessStreamOverStream) return nullptr;
  // Ersatzweg (älteres Windows): klassischer Speicher-Stream, umhüllt – zeigt das Medienfeld, den Sperrbildschirm evtl. nicht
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

/* ---------- Taskleisten-Vorschau ----------
 * Electron kann als Vorschaubild nur einen Ausschnitt des Fensters zeigen. Statt dessen ein unsichtbares Vorschaufenster, das
 * als einziger „Tab“ des Client-Fensters angemeldet ist (ITaskbarList3::RegisterTab, wie Browser mit Tabs in eigenen
 * Prozessen): Windows fragt es nach dem Vorschaubild (hier: das Cover) und nach dem großen Vorschaubild beim Drüberfahren
 * (hier: das Client-Fenster, abgefilmt mit PrintWindow), zeigt darunter seine Knöpfe ⏮ ⏯ ⏭ und schickt Klicks dorthin.
 * Wird es angeklickt, holt es das Client-Fenster nach vorn; „Schließen“ auf der Vorschau schließt das Client-Fenster.
 */
#define KNOPF_ZURUECK 101
#define KNOPF_PLAY 102
#define KNOPF_WEITER 103
static HWND hauptfenster, vorschau;
static ITaskbarList3 *taskleiste;
static UINT msg_knopf_da;
static bool vorschau_tab = false, knoepfe_da = false, spielt = false, kn_zurueck = true, kn_weiter = true;
static std::wstring cover_pfad, titel_text, tx_zurueck = L"Vorheriger Titel", tx_play = L"Abspielen", tx_pause = L"Pause", tx_weiter = L"Nächster Titel";

/** 32-Bit-DIB (oben beginnend); bits zeigt auf die Pixel */
static HBITMAP dib(int b, int h, void **bits) {
  BITMAPINFO bi = {};
  bi.bmiHeader.biSize = sizeof bi.bmiHeader;
  bi.bmiHeader.biWidth = b;
  bi.bmiHeader.biHeight = -h;
  bi.bmiHeader.biPlanes = 1;
  bi.bmiHeader.biBitCount = 32;
  bi.bmiHeader.biCompression = BI_RGB;
  return CreateDIBSection(NULL, &bi, DIB_RGB_COLORS, bits, NULL, 0);
}

/** Cover-Datei (JPEG/PNG …) mit WIC einpassen: höchstens b × h, Seitenverhältnis bleibt; premultiplied BGRA */
static HBITMAP coverBitmap(int b, int h) {
  if (cover_pfad.empty() || b < 8 || h < 8) return NULL;
  IWICImagingFactory *wic = nullptr;
  if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, IID_IWICImagingFactory, (void **)&wic)) || !wic) return NULL;
  HBITMAP bmp = NULL;
  IWICBitmapDecoder *dec = nullptr;
  IWICBitmapFrameDecode *frame = nullptr;
  IWICBitmapScaler *skal = nullptr;
  IWICFormatConverter *konv = nullptr;
  UINT qb = 0, qh = 0;
  if (SUCCEEDED(wic->CreateDecoderFromFilename(cover_pfad.c_str(), NULL, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &dec)) && dec
      && SUCCEEDED(dec->GetFrame(0, &frame)) && frame && SUCCEEDED(frame->GetSize(&qb, &qh)) && qb && qh) {
    double f = std::min((double)b / qb, (double)h / qh);
    int zb = std::max(1, (int)(qb * f + 0.5)), zh = std::max(1, (int)(qh * f + 0.5));
    if (SUCCEEDED(wic->CreateBitmapScaler(&skal)) && SUCCEEDED(skal->Initialize(frame, zb, zh, WICBitmapInterpolationModeFant))
        && SUCCEEDED(wic->CreateFormatConverter(&konv))
        && SUCCEEDED(konv->Initialize(skal, GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, NULL, 0, WICBitmapPaletteTypeCustom))) {
      void *bits = nullptr;
      bmp = dib(zb, zh, &bits);
      if (bmp && FAILED(konv->CopyPixels(NULL, zb * 4, zb * zh * 4, (BYTE *)bits))) { DeleteObject(bmp); bmp = NULL; }
    }
  }
  if (konv) konv->Release();
  if (skal) skal->Release();
  if (frame) frame->Release();
  if (dec) dec->Release();
  wic->Release();
  return bmp;
}

/** Das Client-Fenster abfilmen (für das große Vorschaubild und, ohne Cover, verkleinert als Vorschaubild) */
static HBITMAP fensterBild(int *b, int *h) {
  RECT r;
  if (!hauptfenster || IsIconic(hauptfenster) || !GetWindowRect(hauptfenster, &r)) return NULL;
  *b = r.right - r.left; *h = r.bottom - r.top;
  if (*b < 8 || *h < 8) return NULL;
  void *bits = nullptr;
  HBITMAP bmp = dib(*b, *h, &bits);
  if (!bmp) return NULL;
  HDC dc = CreateCompatibleDC(NULL);
  HGDIOBJ alt = SelectObject(dc, bmp);
  BOOL ok = PrintWindow(hauptfenster, dc, 2 /* PW_RENDERFULLCONTENT */);
  SelectObject(dc, alt);
  DeleteDC(dc);
  if (!ok) { DeleteObject(bmp); return NULL; }
  for (int i = 0, n = *b * *h; i < n; i++) ((BYTE *)bits)[i * 4 + 3] = 255;   // deckend
  return bmp;
}

static void knoepfeSetzen() {
  if (!taskleiste || !vorschau || !vorschau_tab) return;
  THUMBBUTTON k[3] = {};
  HINSTANCE inst = GetModuleHandleW(NULL);
  int g = GetSystemMetrics(SM_CXSMICON);
  struct { int id, icon; const std::wstring *tip; bool an; } def[3] = {
    {KNOPF_ZURUECK, 11, &tx_zurueck, kn_zurueck}, {KNOPF_PLAY, spielt ? 13 : 12, spielt ? &tx_pause : &tx_play, true}, {KNOPF_WEITER, 14, &tx_weiter, kn_weiter}};
  static HICON icons[16] = {};
  for (int i = 0; i < 3; i++) {
    if (!icons[def[i].icon]) icons[def[i].icon] = (HICON)LoadImageW(inst, MAKEINTRESOURCEW(def[i].icon), IMAGE_ICON, g, g, 0);
    k[i].dwMask = (THUMBBUTTONMASK)(THB_ICON | THB_TOOLTIP | THB_FLAGS);
    k[i].iId = def[i].id;
    k[i].hIcon = icons[def[i].icon];
    wcsncpy(k[i].szTip, def[i].tip->c_str(), 259);
    k[i].dwFlags = def[i].an ? THBF_ENABLED : THBF_DISABLED;
  }
  if (!knoepfe_da) knoepfe_da = SUCCEEDED(taskleiste->ThumbBarAddButtons(vorschau, 3, k));
  else taskleiste->ThumbBarUpdateButtons(vorschau, 3, k);
}

static void vorschauAbmelden() {
  if (taskleiste && vorschau && vorschau_tab) taskleiste->UnregisterTab(vorschau);
  vorschau_tab = false;
  knoepfe_da = false;   // nach erneutem Anmelden neu anlegen
}

/** Client-Fenster setzen (0 = keins, z. B. im Infobereich versteckt): Vorschaufenster als dessen Tab an- bzw. abmelden */
static void vorschauFuer(HWND neu) {
  if (neu && !IsWindow(neu)) neu = NULL;
  if (neu == hauptfenster && vorschau_tab) return;
  vorschauAbmelden();
  hauptfenster = neu;
  if (!hauptfenster || !vorschau) { melden("vorschau\taus"); return; }
  if (!taskleiste) {
    if (FAILED(CoCreateInstance(CLSID_TaskbarList, NULL, CLSCTX_INPROC_SERVER, IID_ITaskbarList3, (void **)&taskleiste)) || !taskleiste) { melden("vorschau\tfehler\tTaskbarList"); return; }
    taskleiste->HrInit();
  }
  HRESULT hr = taskleiste->RegisterTab(vorschau, hauptfenster);
  if (SUCCEEDED(hr)) hr = taskleiste->SetTabOrder(vorschau, NULL);
  if (FAILED(hr)) { char z[64]; snprintf(z, sizeof z, "vorschau\tfehler\tRegisterTab 0x%08lx", (unsigned long)hr); melden(z); return; }
  taskleiste->SetTabActive(vorschau, hauptfenster, 0);
  vorschau_tab = true;
  knoepfeSetzen();
  DwmInvalidateIconicBitmaps(vorschau);
  melden("vorschau\tan");
}

static void vorschauNeu() {
  if (!vorschau) return;
  SetWindowTextW(vorschau, titel_text.empty() ? L"Amberwave" : titel_text.c_str());
  if (vorschau_tab) { knoepfeSetzen(); DwmInvalidateIconicBitmaps(vorschau); }
}

static LRESULT CALLBACK vorschauproc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == msg_knopf_da && msg_knopf_da) { knoepfe_da = false; knoepfeSetzen(); return 0; }
  switch (m) {
    case WM_DWMSENDICONICTHUMBNAIL: {
      int mb = HIWORD(l), mh = LOWORD(l), b = 0, hh = 0;
      HBITMAP bmp = coverBitmap(std::min(mb, mh), std::min(mb, mh));
      if (!bmp) {
        // ohne Cover: das Fenster verkleinert
        HBITMAP voll = fensterBild(&b, &hh);
        if (voll) {
          double f = std::min((double)mb / b, (double)mh / hh);
          int zb = std::max(1, (int)(b * f)), zh = std::max(1, (int)(hh * f));
          void *bits = nullptr;
          bmp = dib(zb, zh, &bits);
          HDC q = CreateCompatibleDC(NULL), z = CreateCompatibleDC(NULL);
          HGDIOBJ a1 = SelectObject(q, voll), a2 = SelectObject(z, bmp);
          SetStretchBltMode(z, HALFTONE);
          StretchBlt(z, 0, 0, zb, zh, q, 0, 0, b, hh, SRCCOPY);
          SelectObject(q, a1); SelectObject(z, a2); DeleteDC(q); DeleteDC(z);
          DeleteObject(voll);
          for (int i = 0, n = zb * zh; i < n; i++) ((BYTE *)bits)[i * 4 + 3] = 255;
        }
      }
      if (bmp) { DwmSetIconicThumbnail(h, bmp, 0); DeleteObject(bmp); }
      return 0;
    }
    case WM_DWMSENDICONICLIVEPREVIEWBITMAP: {
      int b = 0, hh = 0;
      HBITMAP bmp = fensterBild(&b, &hh);
      if (bmp) { DwmSetIconicLivePreviewBitmap(h, bmp, NULL, 0); DeleteObject(bmp); }
      return 0;
    }
    case WM_COMMAND:
      if (HIWORD(w) == THBN_CLICKED) {
        int id = LOWORD(w);
        if (id == KNOPF_ZURUECK) melden("taste\tprev");
        else if (id == KNOPF_WEITER) melden("taste\tnext");
        else if (id == KNOPF_PLAY) melden(spielt ? "taste\tpause" : "taste\tplay");
        return 0;
      }
      break;
    case WM_ACTIVATE:
      // Vorschau oder Taskleisten-Knopf angeklickt: das Client-Fenster nach vorn
      if (LOWORD(w) != WA_INACTIVE && hauptfenster) {
        if (IsIconic(hauptfenster)) ShowWindow(hauptfenster, SW_RESTORE);
        SetForegroundWindow(hauptfenster);
      }
      return 0;
    case WM_SYSCOMMAND:
      if ((w & 0xFFF0) == SC_CLOSE && hauptfenster) { PostMessageW(hauptfenster, WM_CLOSE, 0, 0); return 0; }
      if ((w & 0xFFF0) == SC_MINIMIZE && hauptfenster) { ShowWindow(hauptfenster, SW_MINIMIZE); return 0; }
      if ((w & 0xFFF0) == SC_RESTORE && hauptfenster) { ShowWindow(hauptfenster, SW_RESTORE); SetForegroundWindow(hauptfenster); return 0; }
      break;
    case WM_CLOSE:
      if (hauptfenster) PostMessageW(hauptfenster, WM_CLOSE, 0, 0);
      return 0;
  }
  return DefWindowProcW(h, m, w, l);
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
    if (!f[4].empty()) melden(bild ? "cover\tok" : "cover\tfehler");
    anzeige->put_Thumbnail(bild);
    if (bild) bild->Release();
    anzeige->Update();
    cover_pfad = breit(f[4]);
    titel_text = f[2].empty() ? breit(f[1]) : breit(f[1]) + L" – " + breit(f[2]);
    vorschauNeu();
  } else if (c == "zustand" && f.size() >= 2) {
    spielt = f[1] == "spielt";
    if (f[1] == "aus") {
      smtc->put_PlaybackStatus(0);   // Closed
      anzeige->ClearAll();
      anzeige->Update();
      anschalten(0);
      cover_pfad.clear();
      titel_text.clear();
      vorschauNeu();
    } else {
      knoepfeSetzen();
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
    kn_zurueck = f[1] == "1";
    kn_weiter = f[2] == "1";
    knoepfeSetzen();
  } else if (c == "probe" && f.size() >= 2) {
    // Prüfung: darf dieses Programm einem fremden Fenster ein eigenes Vorschaubild geben? (DWM, prozessübergreifend)
    HWND z = (HWND)(uintptr_t)_strtoui64(f[1].c_str(), NULL, 10);
    BOOL ja = TRUE;
    HRESULT h1 = DwmSetWindowAttribute(z, DWMWA_FORCE_ICONIC_REPRESENTATION, &ja, sizeof ja);
    HRESULT h2 = DwmSetWindowAttribute(z, DWMWA_HAS_ICONIC_BITMAP, &ja, sizeof ja);
    void *bits = nullptr;
    HBITMAP bmp = dib(64, 64, &bits);
    HRESULT h3 = bmp ? DwmSetIconicThumbnail(z, bmp, 0) : E_FAIL;
    if (bmp) DeleteObject(bmp);
    ja = FALSE;
    DwmSetWindowAttribute(z, DWMWA_HAS_ICONIC_BITMAP, &ja, sizeof ja);
    DwmSetWindowAttribute(z, DWMWA_FORCE_ICONIC_REPRESENTATION, &ja, sizeof ja);
    char t[96];
    snprintf(t, sizeof t, "probe\t0x%08lx\t0x%08lx\t0x%08lx", (unsigned long)h1, (unsigned long)h2, (unsigned long)h3);
    melden(t);
  } else if (c == "fenster" && f.size() >= 2) {
    vorschauFuer((HWND)(uintptr_t)_strtoui64(f[1].c_str(), NULL, 10));
  } else if (c == "texte" && f.size() >= 5) {
    tx_zurueck = breit(f[1]); tx_play = breit(f[2]); tx_pause = breit(f[3]); tx_weiter = breit(f[4]);
    knoepfeSetzen();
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
  {
    // Fensterbilder in echter Pixelgröße (PrintWindow, Vorschaubilder)
    typedef BOOL(WINAPI * DpiFn)(HANDLE);
    HMODULE u32 = GetModuleHandleW(L"user32.dll");
    DpiFn f = u32 ? (DpiFn)(void *)GetProcAddress(u32, "SetProcessDpiAwarenessContext") : NULL;
    if (f) f((HANDLE)-4 /* DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 */);
  }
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
  // Vorschaufenster für die Taskleiste (unsichtbar; Windows fragt es nach Vorschaubildern)
  WNDCLASSW vc = {};
  vc.lpfnWndProc = vorschauproc;
  vc.hInstance = inst;
  vc.lpszClassName = L"AmberwaveVorschau";
  vc.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1));
  RegisterClassW(&vc);
  vorschau = CreateWindowExW(WS_EX_TOOLWINDOW, vc.lpszClassName, L"Amberwave", WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX, -32000, -32000, 10, 10, NULL, NULL, inst, NULL);
  if (vorschau) {
    BOOL ja = TRUE;
    DwmSetWindowAttribute(vorschau, DWMWA_FORCE_ICONIC_REPRESENTATION, &ja, sizeof ja);
    DwmSetWindowAttribute(vorschau, DWMWA_HAS_ICONIC_BITMAP, &ja, sizeof ja);
    msg_knopf_da = RegisterWindowMessageW(L"TaskbarButtonCreated");
  }
  melden("bereit");

  CreateThread(NULL, 0, leser, fenster, 0, NULL);
  MSG m;
  while (GetMessageW(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
  vorschauAbmelden();
  freigeben(taskleiste);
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
