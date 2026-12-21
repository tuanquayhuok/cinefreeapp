# 🚀 Đóng gói CineFree thành IPA bằng GitHub Actions

Máy này không phải macOS/Xcode nên **build iOS phải chạy trên GitHub Actions** (miễn phí, repo public 2000 phút/tháng).
Toàn bộ code + workflow đã nằm trong thư mục này, **không cần sửa gì thêm**.

---

## Cách 1 — Làm trên điện thoại / trình duyệt (nhanh nhất, không cần cài git)

1. Giải nén file `CineFree-2.1.0-github-ready.zip` ra một thư mục.
2. Vào **https://github.com/new** → đặt tên repo (vd `cinefree`) → chọn **Public** → **KHÔNG** tick "Add a README" → **Create repository**.
3. Ở trang repo mới, bấm **"uploading an existing file"** (dòng chữ ở giữa trang).
4. **Kéo toàn bộ nội dung** bên trong thư mục vừa giải nén (kéo chính các file/thư mục con, gồm cả thư mục ẩn `.github`) thả vào khung upload.
   - Trên điện thoại: dùng app GitHub → repo → **⋯** → **Upload files**, chọn lần lượt các file và thư mục.
   - ⚠️ Phải có thư mục `.github/workflows/build-ios.yml`, thiếu là không build được.
5. Bấm **Commit changes**.
6. Vào tab **Actions** → workflow **Build iOS IPA** tự chạy (nếu không, bấm *Run workflow* → nhánh `main`).
7. Đợi **20–35 phút** → mở tab **Releases** tải thẳng `CineFree.ipa`, hoặc **Actions → Build iOS IPA → Artifacts → CineFree-IPA** (tải về là .zip, giải nén ra .ipa).

## Cách 2 — Máy có git (1 lệnh)

```bash
cd CineFree-2.1.0-github-ready
bash push-and-build.sh https://github.com/<user>/<repo>.git
```

Script tự init, commit, push và build chạy ngay sau đó.

---

## Cài IPA lên iPhone

| Công cụ | Ghi chú |
|---|---|
| **TrollStore** | Tốt nhất, không cần ký, không hết hạn (iOS 14–17.x tuỳ bản) |
| **Esign / Scarlet** | Cần chứng chỉ (cert) miễn phí hoặc trả phí |
| **Sideloadly / AltStore** | Cắm máy tính, cần Apple ID, hết hạn sau 7 ngày (dùng Apple ID dev thì 1 năm) |

---

## Đã sửa trong bản 2.1.0 này

- ❌ `ophim1.com` đã chết hoàn toàn → thay bằng bộ nguồn mới trong `lib/sources.ts`:
  `phimapi.com`, `motchill10.app`, `ophim.gt.tc`, `ghienphimz.lat`, `phim.nguonc.com`
- 🔁 **Tự chuyển nguồn**: nguồn nào chết/treo sẽ bị đánh dấu lỗi và nhảy sang nguồn kế tiếp (`SOURCE_PRIORITY`)
- ▶️ **Sửa lỗi bấm "Xem" bị đen màn hình**: player nhận `m3u8`/`embed` đúng field, có fallback khi link hỏng
- 🎧 **Tách 2 luồng Vietsub / Lồng tiếng**: phim nhiều tập chia theo `AudioLang` thay vì gộp chung, có nút chuyển luồng
- 💾 **Sửa lỗi cào API xong không lưu được phim**: normalize dữ liệu trước khi ghi vào kho
- 🛠 Workflow build: dùng Node 22, có fallback bundle JS (`expo export:embed` → `react-native bundle`),
  fallback `archive` → `build` nếu Xcode ký/archive lỗi, kiểm tra `main.jsbundle` không rỗng trước khi đóng IPA.

---

## Khi cần đổi nguồn phim (domain chết)

Chỉ sửa **một chỗ duy nhất**: `lib/sources.ts` → object `SOURCE_REGISTRY`.

```ts
export const SOURCE_REGISTRY = {
  phimapi:   { origin: 'https://phimapi.com',     kind: 'json' },
  motchill:  { origin: 'https://motchill10.app',  kind: 'hub' },
  ophim:     { origin: 'https://ophim.gt.tc',     kind: 'wordpress' },
  ghienphimz:{ origin: 'https://ghienphimz.lat',  kind: 'wordpress' },
  nguonc:    { origin: 'https://phim.nguonc.com', kind: 'json' },
};
```

Đổi xong push lại → GitHub Actions tự build bản mới.

---

## Lỗi thường gặp

| Lỗi | Nguyên nhân | Xử lý |
|---|---|---|
| `Invalid workflow file` | thiếu/sai `.github/workflows/build-ios.yml` | upload lại đúng thư mục, giữ nguyên tên file |
| `pod install` timeout | repo CocoaPods chậm | bấm *Re-run failed jobs* |
| `main.jsbundle` rỗng | bước bundle lỗi | workflow đã có fallback; nếu vẫn lỗi xem log bước "Ensure JS bundle" |
| Build xong, cài vào trắng màn hình | dùng IPA đã ký hỏng / thiếu bundle | tải lại đúng `CineFree.ipa` từ Releases |
| `xcodebuild` fail vì signing | Xcode mới bắt buộc team | workflow đã set `CODE_SIGNING_ALLOWED=NO` + fallback |
