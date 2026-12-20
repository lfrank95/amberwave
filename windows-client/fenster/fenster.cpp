// amberwave-fenster.node – kleines Node-API-Modul für den Hauptprozess des Clients: das Cover als Vorschaubild in der
// Taskleiste. Electron kann dort nur einen Ausschnitt des Fensters zeigen; Windows erlaubt ein eigenes Vorschaubild nur dem
// Prozess, dem das Fenster gehört – also muss es im Client selbst laufen.
//
// Ablauf: iconisch(hwnd, true) sagt Windows, dass das Fenster seine Vorschaubilder selbst liefert. Windows schickt dann
// WM_DWMSENDICONICTHUMBNAIL (Vorschau in der Taskleiste) und WM_DWMSENDICONICLIVEPREVIEWBITMAP (großes Bild beim Drüberfahren);
// main.js fängt beide mit hookWindowMessage ab und ruft vorschaubild(hwnd, datei, breite, hoehe) bzw. livebild(hwnd).
//
// Die Node-API-Funktionen holt sich das Modul zur Laufzeit aus dem Programm, das es lädt (Electron bzw. node.exe) – so braucht
// der Bau keine Node-Header und keine Import-Bibliothek.
#ifndef UNICODE
#define UNICODE
#endif
#undef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <stdint.h>
#include <algorithm>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

static napi_status (*p_get_cb_info)(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
static napi_status (*p_get_buffer_info)(napi_env, napi_value, void **, size_t *);
static napi_status (*p_get_value_string_utf16)(napi_env, napi_value, char16_t *, size_t, size_t *);
static napi_status (*p_get_value_int32)(napi_env, napi_value, int32_t *);
static napi_status (*p_get_value_bool)(napi_env, napi_value, bool *);
static napi_status (*p_create_function)(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
static napi_status (*p_set_named_property)(napi_env, napi_value, const char *, napi_value);
static napi_status (*p_create_int32)(napi_env, int32_t, napi_value *);

template <class T> static bool holen(T &f, const char *name) {
  f = (T)(void *)GetProcAddress(GetModuleHandleW(NULL), name);
  return f != nullptr;
}

static napi_value zahl(napi_env env, int32_t v) {
  napi_value r = nullptr;
  p_create_int32(env, v, &r);
  return r;
}

/** Argumente: hwnd (Buffer aus getNativeWindowHandle) und weitere */
static HWND fensterAus(napi_env env, napi_value v) {
  void *d = nullptr;
  size_t n = 0;
  if (p_get_buffer_info(env, v, &d, &n) != 0 || !d || n < sizeof(HWND)) return NULL;
  HWND h;
  memcpy(&h, d, sizeof h);
  return IsWindow(h) ? h : NULL;
}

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

/** Bilddatei mit WIC einpassen (höchstens b × h, Seitenverhältnis bleibt), premultiplied BGRA */
static HBITMAP bildLaden(const wchar_t *pfad, int b, int h) {
  if (!pfad || !*pfad || b < 8 || h < 8) return NULL;
  bool coInit = SUCCEEDED(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED));
  IWICImagingFactory *wic = nullptr;
  HBITMAP bmp = NULL;
  if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, IID_IWICImagingFactory, (void **)&wic)) && wic) {
    IWICBitmapDecoder *dec = nullptr;
    IWICBitmapFrameDecode *frame = nullptr;
    IWICBitmapScaler *skal = nullptr;
    IWICFormatConverter *konv = nullptr;
    UINT qb = 0, qh = 0;
    if (SUCCEEDED(wic->CreateDecoderFromFilename(pfad, NULL, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &dec)) && dec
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
  }
  if (coInit) CoUninitialize();
  return bmp;
}

/** iconisch(hwnd, an): Vorschaubilder selbst liefern (an) oder wieder Windows überlassen. Rückgabe: HRESULT */
static napi_value iconisch(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2] = {};
  p_get_cb_info(env, info, &argc, argv, NULL, NULL);
  HWND h = argc >= 1 ? fensterAus(env, argv[0]) : NULL;
  bool an = false;
  if (argc >= 2) p_get_value_bool(env, argv[1], &an);
  if (!h) return zahl(env, (int32_t)E_INVALIDARG);
  BOOL w = an ? TRUE : FALSE;
  HRESULT hr = DwmSetWindowAttribute(h, DWMWA_FORCE_ICONIC_REPRESENTATION, &w, sizeof w);
  if (SUCCEEDED(hr)) hr = DwmSetWindowAttribute(h, DWMWA_HAS_ICONIC_BITMAP, &w, sizeof w);
  if (an && SUCCEEDED(hr)) DwmInvalidateIconicBitmaps(h);
  return zahl(env, (int32_t)hr);
}

/** vorschaubild(hwnd, datei, maxBreite, maxHoehe): Cover als Vorschaubild. Rückgabe: HRESULT */
static napi_value vorschaubild(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4] = {};
  p_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 4) return zahl(env, (int32_t)E_INVALIDARG);
  HWND h = fensterAus(env, argv[0]);
  char16_t pfad[1024] = {};
  size_t n = 0;
  int32_t mb = 0, mh = 0;
  if (!h || p_get_value_string_utf16(env, argv[1], pfad, 1024, &n) != 0 || p_get_value_int32(env, argv[2], &mb) != 0 || p_get_value_int32(env, argv[3], &mh) != 0)
    return zahl(env, (int32_t)E_INVALIDARG);
  int s = std::min(mb, mh);
  HBITMAP bmp = bildLaden((const wchar_t *)pfad, s, s);
  if (!bmp) return zahl(env, (int32_t)E_FAIL);
  HRESULT hr = DwmSetIconicThumbnail(h, bmp, 0);
  DeleteObject(bmp);
  return zahl(env, (int32_t)hr);
}

/** livebild(hwnd): großes Vorschaubild beim Drüberfahren – das Fenster selbst, abgefilmt. Rückgabe: HRESULT */
static napi_value livebild(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {};
  p_get_cb_info(env, info, &argc, argv, NULL, NULL);
  HWND h = argc >= 1 ? fensterAus(env, argv[0]) : NULL;
  RECT r;
  if (!h || IsIconic(h) || !GetWindowRect(h, &r)) return zahl(env, (int32_t)E_INVALIDARG);
  int b = r.right - r.left, hh = r.bottom - r.top;
  if (b < 8 || hh < 8) return zahl(env, (int32_t)E_INVALIDARG);
  void *bits = nullptr;
  HBITMAP bmp = dib(b, hh, &bits);
  if (!bmp) return zahl(env, (int32_t)E_OUTOFMEMORY);
  HDC dc = CreateCompatibleDC(NULL);
  HGDIOBJ alt = SelectObject(dc, bmp);
  BOOL ok = PrintWindow(h, dc, 2 /* PW_RENDERFULLCONTENT */);
  SelectObject(dc, alt);
  DeleteDC(dc);
  HRESULT hr = E_FAIL;
  if (ok) {
    for (int i = 0, n = b * hh; i < n; i++) ((BYTE *)bits)[i * 4 + 3] = 255;
    hr = DwmSetIconicLivePreviewBitmap(h, bmp, NULL, 0);
  }
  DeleteObject(bmp);
  return zahl(env, (int32_t)hr);
}

/** neu(hwnd): Windows soll die Vorschaubilder neu anfordern (neues Cover) */
static napi_value neu(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1] = {};
  p_get_cb_info(env, info, &argc, argv, NULL, NULL);
  HWND h = argc >= 1 ? fensterAus(env, argv[0]) : NULL;
  return zahl(env, (int32_t)(h ? DwmInvalidateIconicBitmaps(h) : E_INVALIDARG));
}

extern "C" __declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  if (!holen(p_get_cb_info, "napi_get_cb_info") || !holen(p_get_buffer_info, "napi_get_buffer_info")
      || !holen(p_get_value_string_utf16, "napi_get_value_string_utf16") || !holen(p_get_value_int32, "napi_get_value_int32")
      || !holen(p_get_value_bool, "napi_get_value_bool") || !holen(p_create_function, "napi_create_function")
      || !holen(p_set_named_property, "napi_set_named_property") || !holen(p_create_int32, "napi_create_int32"))
    return exports;   // Programm ohne Node-API: leeres Modul (main.js nimmt dann Electrons Vorschau)
  struct { const char *name; napi_callback f; } fn[] = {{"iconisch", iconisch}, {"vorschaubild", vorschaubild}, {"livebild", livebild}, {"neu", neu}};
  for (auto &x : fn) {
    napi_value v = nullptr;
    if (p_create_function(env, x.name, (size_t)-1, x.f, NULL, &v) == 0) p_set_named_property(env, exports, x.name, v);
  }
  return exports;
}

extern "C" __declspec(dllexport) int32_t node_api_module_get_api_version_v1(void) { return 8; }
