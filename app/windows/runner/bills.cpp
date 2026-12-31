#include <flutter/method_channel.h>
#include <flutter/standard_method_codec.h>
#include <windows.h>
#include <commdlg.h>
#include <shobjidl.h>
#include <winrt/Windows.ApplicationModel.DataTransfer.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Storage.h>
#include <filesystem>
#include <fstream>
#include <algorithm>
#include <chrono>
#include <string>
#include <vector>

namespace {
using namespace winrt::Windows::ApplicationModel::DataTransfer;
using namespace winrt::Windows::Storage;
using Value = flutter::EncodableValue;
namespace fs = std::filesystem;

struct Printer {
  PRINTDLGW dialog{};
  ~Printer() {
    if (dialog.hDC) DeleteDC(dialog.hDC);
    if (dialog.hDevMode) GlobalFree(dialog.hDevMode);
    if (dialog.hDevNames) GlobalFree(dialog.hDevNames);
  }
};

bool PrintBill(HWND window, const std::vector<uint8_t>& gray, int width) {
  Printer printer;
  auto& dialog = printer.dialog;
  dialog.lStructSize = static_cast<DWORD>(sizeof(dialog));
  dialog.hwndOwner = window;
  dialog.Flags = PD_RETURNDC | PD_NOPAGENUMS | PD_NOSELECTION |
                 PD_USEDEVMODECOPIESANDCOLLATE;
  dialog.nCopies = 1;
  if (!PrintDlgW(&dialog)) return CommDlgExtendedError() == 0;
  HDC dc = dialog.hDC;
  const int dpiX = GetDeviceCaps(dc, LOGPIXELSX);
  const int dpiY = GetDeviceCaps(dc, LOGPIXELSY);
  const int paperWidth = std::min(GetDeviceCaps(dc, HORZRES), 3 * dpiX);
  if (paperWidth <= 0 || dpiY <= 0 || width <= 0) return false;
  const double scale = static_cast<double>(paperWidth) * dpiY / (width * dpiX);
  const int rows = static_cast<int>(GetDeviceCaps(dc, VERTRES) / scale);
  if (rows < 1) return false;
  const int height = static_cast<int>(gray.size() / width);
  std::vector<DWORD> pixels(gray.size());
  for (size_t i = 0; i < gray.size(); ++i) pixels[i] = gray[i] * 0x010101U;
  DOCINFOW doc{};
  doc.cbSize = static_cast<int>(sizeof(doc));
  doc.lpszDocName = L"Restaurant bill";
  if (StartDocW(dc, &doc) <= 0) return false;
  for (int y = 0; y < height; y += rows) {
    const int lines = std::min(rows, height - y);
    BITMAPINFO info{};
    info.bmiHeader.biSize = static_cast<DWORD>(sizeof(BITMAPINFOHEADER));
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -lines;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    if (StartPage(dc) <= 0 ||
        StretchDIBits(dc, 0, 0, paperWidth, std::max(1, static_cast<int>(lines * scale)),
                      0, 0, width, lines, pixels.data() + y * width, &info,
                      DIB_RGB_COLORS, SRCCOPY) <= 0 ||
        EndPage(dc) <= 0) {
      AbortDoc(dc);
      return false;
    }
  }
  return EndDoc(dc) > 0;
}

// Keep the request and file alive until the Windows share picker obtains it.
winrt::fire_and_forget AttachPdf(DataRequest request, winrt::hstring path) {
  auto deferral = request.GetDeferral();
  try {
    auto file = co_await StorageFile::GetFileFromPathAsync(path);
    auto items = winrt::single_threaded_vector<IStorageItem>();
    items.Append(file);
    request.Data().Properties().Title(L"Restaurant bill");
    request.Data().SetStorageItems(items, true);
  } catch (...) {
    request.FailWithDisplayText(L"Could not attach the bill.");
  }
  deferral.Complete();
}

void ShareBill(HWND window, const std::vector<uint8_t>& data) {
  const auto dir = fs::temp_directory_path() / L"RestaurantPOS-Receipts";
  fs::create_directories(dir);
  for (const auto& entry : fs::directory_iterator(dir)) {
    if (entry.path().extension() == L".pdf" &&
        entry.path().filename().wstring().starts_with(L"Bill-") &&
        fs::file_time_type::clock::now() - entry.last_write_time() >
            std::chrono::hours(24)) {
      std::error_code ignored;
      fs::remove(entry.path(), ignored);
    }
  }
  GUID id{};
  winrt::check_hresult(CoCreateGuid(&id));
  wchar_t name[40]{};
  StringFromGUID2(id, name, 40);
  const auto path = dir / (std::wstring(L"Bill-") + name + L".pdf");
  std::ofstream file(path, std::ios::binary);
  file.exceptions(std::ios::failbit | std::ios::badbit);
  file.write(reinterpret_cast<const char*>(data.data()), static_cast<std::streamsize>(data.size()));
  file.close();
  auto interop = winrt::get_activation_factory<DataTransferManager, IDataTransferManagerInterop>();
  static DataTransferManager manager{nullptr};
  static winrt::event_token token{};
  if (manager) manager.DataRequested(token);
  winrt::check_hresult(interop->GetForWindow(window, winrt::guid_of<DataTransferManager>(),
                                             winrt::put_abi(manager)));
  token = manager.DataRequested([path](auto const&, DataRequestedEventArgs const& args) {
    AttachPdf(args.Request(), winrt::hstring(path.wstring()));
  });
  winrt::check_hresult(interop->ShowShareUIForWindow(window));
}
}  // namespace

void RegisterBills(flutter::BinaryMessenger* messenger, HWND window) {
  flutter::MethodChannel<Value> channel(messenger, "restaurant/bills",
                                         &flutter::StandardMethodCodec::GetInstance());
  channel.SetMethodCallHandler([window](const auto& call, auto result) {
    try {
      const auto& args = std::get<flutter::EncodableMap>(*call.arguments());
      const auto& data = std::get<std::vector<uint8_t>>(args.at(Value("data")));
      if (call.method_name() == "print") {
        if (!PrintBill(window, data, std::get<int>(args.at(Value("width"))))) {
          result->Error("print", "Check the thermal printer and its Windows driver.");
          return;
        }
      } else if (call.method_name() == "share") {
        ShareBill(window, data);
      } else {
        result->NotImplemented();
        return;
      }
      result->Success();
    } catch (...) {
      result->Error("bill", "Could not open the Windows print or share dialog.");
    }
  });
}
