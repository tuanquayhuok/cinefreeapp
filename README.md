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
