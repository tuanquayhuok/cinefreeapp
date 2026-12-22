# 🎬 CineFree — Ứng Dụng Xem Phim Trực Tuyến (Holiday Edition)

Ứng dụng xem phim đa nền tảng (**iOS**, **Android**, **Web**) xây dựng bằng **React Native + Expo**, tối ưu trải nghiệm mượt mà trên điện thoại thật với trình phát video **HLS (`.m3u8`) & Embed** tích hợp trực tiếp trong app qua `WebView` (không cần mở trình duyệt ngoài).

---

## ✨ Tính Năng Nổi Bật

- **Giao Diện NoelFlix / CineFree Holiday Edition**:
  - Logo **CineFree** chính thức, Header tinh gọn và thanh phân loại nhanh (**Trang chủ**, **Phim Mới Cập Nhật**, **Phim Thịnh Hành**, **Phim Giáng Sinh**, **Phim Lẻ**, **Phim Bộ**).
  - **Top 10 Thịnh Hành Tuần Này**: Danh sách trượt ngang tự động mỗi 3.2 giây kèm số thứ hạng SVG sắc nét và nút điều hướng `<` `>`.
  - **Popup Chi Tiết Phim & Trailer 16:9**: Xem trực tiếp Trailer / trích đoạn ngay phía trên popup, chọn tập, thêm vào Xem Sau.
- **Xem Phim Trực Tiếp Trên Điện Thoại**:
  - Hỗ trợ phát **HLS `.m3u8`** (qua HTML5 + `hls.js` không quảng cáo) và **Web Embed Player** ngay trong `react-native-webview` nội bộ.
  - Hỗ trợ tua nhanh `-10s / +10s`, chỉnh tốc độ `1.0x – 2.0x`, phóng to khung hình và Picture-in-Picture (PiP).
- **6 Theme Hệ Thống & Hiệu Ứng Rơi SVG**:
  - `Mặc Định` (Đỏ Netflix), `Giáng Sinh` (Tuyết rơi), `Tết 2026` (Hoa mai & Lì xì), `Halloween` (Bí ngô), `Cyberpunk` (Neon), `Valentine` (Trái tim).
  - Hỗ trợ đồng bộ chế độ **Sáng / Tối / Theo Thiết Bị**, cỡ chữ và ngôn ngữ.
- **Kho Phim & Bảng Xếp Hạng & Cào API Trực Tiếp**:
  - Quản lý danh sách **Xem Sau** (tạo playlist riêng), **Lịch Sử Xem**, **Yêu Thích**.
  - Bảng xếp hạng Top phim theo lượt xem & điểm đánh giá.
  - Cào API trực tiếp từ nguồn mới nhất (`PhimAPI`, `OPhim`, `NguonC`, ...).
- **Hệ Thống Debug Lỗi Tự Động (Global Error Boundary + Popup)**:
  - Tự động bắt lỗi JS toàn cục, Promise lỗi, và lỗi tải video/WebView trên điện thoại thật, hiển thị popup chi tiết lỗi kèm nút sao chép nhanh.

## 🔐 Hồ Sơ & Đăng Nhập

- CineFree là client độc lập; không dùng chung namespace dữ liệu `LockX`.
- Hồ sơ hiện được lưu cục bộ trên thiết bị bằng AsyncStorage. Mật khẩu không được lưu, nhưng phiên bản này **chưa có máy chủ xác thực**, nên đăng nhập chưa xác minh danh tính và không đồng bộ giữa các thiết bị.
- Yêu cầu tích xanh hiện được ghi nhận cục bộ trên thiết bị và hiển thị trạng thái chờ duyệt. Kết nối gửi yêu cầu đến admin và cập nhật kết quả duyệt cần backend, sẽ được bổ sung sau.
- Trang Khám Phá hỗ trợ bài viết và lượt thích lưu cục bộ; thông báo phim mới lấy từ danh sách phim tải về. Thông báo admin và bảng tin cộng đồng dùng chung cần backend, hiện chưa đồng bộ giữa người dùng/thiết bị.
- Gói Free giới hạn 3 bài Khám Phá mỗi ngày theo hồ sơ lưu trên thiết bị; VIP Standard và VIP Kim Cương không áp dụng giới hạn này. Mỗi hồ sơ có thể chọn avatar dựng sẵn miễn phí; tải ảnh từ thiết bị yêu cầu VIP và giới hạn ảnh 1 MB. Thanh toán VIP và xác thực quyền lợi vẫn cần backend, nên các giới hạn hiện tại chỉ được kiểm tra ở client.
- Trang gói phân biệt quyền lợi theo chất lượng phát tối đa của nguồn phim, avatar tải lên và giới hạn bài đăng; kỳ VIP dự kiến 30 ngày. Trang có ngày hết hạn và lịch sử giao dịch theo hồ sơ, nhưng chỉ hiển thị giao dịch được tích hợp hợp lệ; hiện chưa có cổng thanh toán hoặc backend để mua/kích hoạt gói.
- Bản iOS/Android xin quyền thông báo khi mở app lần đầu; trên thiết bị thật, hệ điều hành sẽ hiện hộp thoại quyền. Khi lần cập nhật danh mục sau đó phát hiện phim chưa từng thấy, app gửi một thông báo cục bộ tóm tắt các phim mới. Khám phá phim mới hiện dựa trên lúc app mở hoặc người dùng làm mới danh mục, chưa chạy nền liên tục.
- Thông báo admin khi app đóng cần backend push, token thiết bị và dịch vụ gửi thông báo; các thành phần này chưa được cấu hình nên chưa thể gửi thông báo admin từ xa. Thay đổi cấu hình/thông báo cần build IPA mới để cài lên iPhone.
- Các thao tác cá nhân như lưu phim, yêu thích, bình luận và Watch Party được yêu cầu mở hồ sơ trong giao diện. Đây là giới hạn UX phía client, không phải cơ chế bảo mật cho dữ liệu nhạy cảm.

---

## 🌐 PHP Backend & Admin

- Backend PHP/MySQL độc lập được đặt trong [`web-cine/`](./web-cine/): API v1 cho phim/tài khoản/thông báo, trang quản trị phong cách Apple và gửi push admin qua Expo khi client đăng ký thiết bị.
- Hướng dẫn cài đặt, cấu hình hosting và API nằm trong [`web-cine/README.md`](./web-cine/README.md). Cần cấu hình database/HTTPS và tạo tài khoản admin trước khi dùng.
- App hiện tải catalog phim từ API backend và làm mới định kỳ; cần deploy bản app mới để bật đồng bộ catalog. Đồng bộ hồ sơ người dùng, lịch sử cá nhân và các dữ liệu khác vẫn chưa triển khai.

---

## 🚀 Chạy Local (Phát Triển)

```bash
# 1. Cài đặt thư viện
npm install --legacy-peer-deps

# 2. Chạy Web hoặc Expo Dev Server
npx expo start --web --port 8082
```

---

## 📱 Đóng Gói File Cài Đặt `.IPA` (iOS) Qua GitHub Actions

Dự án đã tích hợp sẵn workflow tại [`.github/workflows/build-ios.yml`](.github/workflows/build-ios.yml):

1. Mỗi lần `push` lên nhánh `main` (hoặc `action-build-ipa` / tag `v*`), GitHub Actions tự động chạy trên `macos-latest`.
2. Hệ thống thực hiện:
   - `npm install --legacy-peer-deps`
   - `npx expo prebuild --platform ios --clean`
   - `pod install`
   - `xcodebuild archive` (unsigned) + đóng gói `main.jsbundle` + ad-hoc `codesign`
   - Xuất file **`CineFree.ipa`** tại mục **Artifacts** và **GitHub Releases**.
3. Tải `CineFree.ipa` và cài trực tiếp lên iPhone qua **TrollStore / AltStore / Sideloadly / Esign / Scarlet**.

---

## 🛠️ Công Nghệ Sử Dụng

- **Expo SDK 57** (`~57.0.24`) & **React Native** (`0.86.3`)
- **react-native-webview** (Phát video HLS/Embed & Trailer nội bộ trên iOS/Android)
- **react-native-svg** (100% icon vector sắc nét & hiệu ứng rơi theo mùa)
- **@react-native-async-storage/async-storage** (Lưu cấu hình, tài khoản & kho phim offline)
