# CineFree Web Backend

Backend PHP độc lập cho CineFree, gồm API JSON, MySQL, tài khoản người dùng, trang quản trị responsive và thông báo admin qua Expo Push Service.

## Yêu cầu hosting

- PHP 7.4 trở lên; extensions `pdo_mysql`, `json`, `openssl`, `session`, `mbstring` (khuyên dùng) và `curl` (để phát push và chạy crawler).
- MySQL 5.7.8+ hoặc MariaDB có hỗ trợ kiểu cột `JSON`, InnoDB và `utf8mb4`.
- Apache `mod_rewrite` hoặc web server cấu hình mọi route về `public/index.php`.
- Domain đã bật HTTPS. Không đưa dữ liệu tài khoản lên HTTP.

## Cài đặt

1. Tạo database MySQL và tài khoản database riêng; chỉ cấp quyền trên database CineFree này.
2. Import `database/schema.sql` bằng phpMyAdmin hoặc MySQL CLI. Với database đã tạo trước đó, import lần lượt các migration còn thiếu trong `database/migrations/` (`001_movie_crawler_state.sql`, `002_catalog_visit_events.sql`, `003_admin_audit_logs.sql`) một lần. Migration audit đảm bảo thao tác quản trị ghi log được.
3. Cấu hình database, danh sách origin web được phép (nhiều origin cách nhau bằng dấu phẩy) và `APP_KEY` ngẫu nhiên tối thiểu 32 byte. Có thể sao chép `.env.example` thành `.env` để điền thông tin thật, hoặc dùng `config/local.php`. Ví dụ tạo `APP_KEY` bằng PHP CLI:

   ```sh
   php -r "echo bin2hex(random_bytes(32)), PHP_EOL;"
   ```

   Không commit `.env`, không gửi `APP_KEY`/mật khẩu database qua chat. Nếu dùng cả `.env` và `config/local.php`, file `local.php` sẽ ưu tiên hơn `.env`; biến môi trường do hosting cung cấp sẽ ưu tiên cao nhất. `config/local.php` đã được ignore bởi Git và bị chặn truy cập web. Với cPanel, có thể sao chép `config/local.php.example` thành `config/local.php`, sau đó thay prefix database/user bằng đúng tên hiển thị trong **MySQL Databases**. Host thường là `localhost`.

4. Cách khuyên dùng: trỏ document root của subdomain vào thư mục `web-cine/public`. Nếu cPanel không cho đổi document root và đang trỏ vào `web-cine`, `.htaccess` ở thư mục gốc sẽ chuyển tiếp request sang `public/` trong Apache có bật `mod_rewrite`. Nếu đặt app dưới đường dẫn như `https://example.com/cine`, đặt `APP_BASE_PATH=/cine`.
5. Tạo admin đầu tiên từ SSH/PHP CLI:

   ```sh
   php bin/create-admin.php admin@example.com "CineFree Admin"
   ```

   Mật khẩu nhập tại prompt, tối thiểu 12 ký tự. Không tạo trang đăng ký admin công khai.
6. Mở `https://example.com/admin/login`, đăng nhập và thêm phim/thông báo. Kiểm tra API health tại `/api/v1/health`.
7. Không bật directory listing. Với Nginx hoặc hosting không cho phép `mod_rewrite`/`.htaccess`, phải cấu hình document root/rewrite theo hướng dẫn của hosting; `.htaccess` chỉ có tác dụng trên Apache/LiteSpeed.

## API v1

JSON request/response; lỗi có dạng `{ "error": "code", "message": "..." }`. Gọi API từ app qua HTTPS. Với endpoint yêu cầu đăng nhập, gửi header `Authorization` theo dạng `Bearer {access_token}`; token nhận từ API đăng nhập/đăng ký.

| Method | Endpoint | Quyền | Mục đích |
|---|---|---|---|
| GET | `/api/v1/health` | Công khai | Health check |
| GET | `/api/v1/movies?page=1&limit=24&q=mai` | Công khai | Danh sách phim đã phát hành |
| POST | `/api/v1/movies/sync` | Công khai, tối đa 120 yêu cầu mỗi 15 phút/IP | Đồng bộ metadata-only từ client (tối đa 250 phim/request) |
| POST | `/api/v1/movies/import-ghien-vietnam` | Công khai, tối đa 40 yêu cầu mỗi 15 phút/IP | Tìm và lưu metadata phim Việt Nam từ API GhienPhimz (`limit`: 1–20) |
| GET | `/api/v1/movies/{slug}` | Công khai | Chi tiết phim |
| GET | `/api/v1/announcements` | Công khai | Thông báo admin đã phát hành |
| POST | `/api/v1/auth/register` | Công khai | Tạo tài khoản: `display_name`, `email`, `password` (tối thiểu 8 ký tự) |
| POST | `/api/v1/auth/login` | Công khai | Đăng nhập và nhận bearer token |
| POST | `/api/v1/auth/logout` | Đăng nhập | Thu hồi token hiện tại |
| GET | `/api/v1/me` | Đăng nhập | Hồ sơ của tài khoản hiện tại |
| PATCH | `/api/v1/me` | Đăng nhập | Cập nhật `display_name`, `avatar_url`, `bio` |
| POST | `/api/v1/devices` | Đăng nhập | Đăng ký Expo push token: `expo_push_token`, `platform`, `device_name` |

Token tài khoản được tạo ngẫu nhiên, chỉ lưu hash trong database và hết hạn sau 30 ngày. API đăng ký/đăng nhập có giới hạn tốc độ cơ bản. Các API admin được thực hiện qua phiên đăng nhập quản trị, không nhận quyền admin từ client.

Client CineFree tải toàn bộ catalog công khai theo trang từ `/api/v1/movies`, cache bản gần nhất và đồng bộ lại mỗi phút. Không đặt giới hạn tổng số phim. Khi cài bản app mới lần đầu trên thiết bị, app gửi catalog metadata nền và dữ liệu cào local đã lưu lên server một lần; những phim người dùng tìm/cào thành công sau đó cũng được gửi metadata để mọi người cùng nhận. Endpoint đồng bộ chỉ nhận title, slug, poster, năm, mô tả và metadata cho phép; không nhận/lưu link stream, HLS hay embed. Tab **Add Movie** gọi endpoint import GhienPhimz từ backend để vượt CORS của trình duyệt, tìm với từ khóa `phim viet nam`, rồi lưu metadata được chọn trực tiếp vào catalog dùng chung. Hosting cần bật PHP cURL để endpoint này hoạt động. CORS cần có origin đang chạy của bản web, ví dụ `http://localhost:8082`, trong `APP_ALLOWED_ORIGIN`. App native không gửi Origin trình duyệt.

Trang **Trang chủ** trong Admin có biểu đồ cột khách truy cập catalog 14 ngày, biểu đồ tròn tỷ lệ phim công khai/đang ẩn và danh sách phim được mở nhiều. Biểu đồ dùng CSS/SVG bên ngoài để tương thích Content Security Policy của trang; nếu bảng thống kê chưa được tạo, dashboard vẫn hiển thị với số liệu 0 và hướng dẫn migration. Trên database đang dùng, import `database/migrations/002_catalog_visit_events.sql` sau khi cập nhật backend để tạo bảng ghi nhận lượt xem. Chỉ các API danh sách/chi tiết phim được tính; mỗi địa chỉ mạng được HMAC băm bằng `APP_KEY` và chỉ tính một lần/ngày cho cùng loại trang. Không lưu địa chỉ IP gốc. Dữ liệu thống kê cũ hơn 90 ngày được dọn cùng lần chạy crawler. Kết quả thêm/sửa/xóa phim và lỗi CSRF hết hạn hiển thị bằng popup; thao tác phim được commit trước khi ghi audit nên thiếu bảng audit không chặn sửa/xóa. Nếu ghi audit thất bại, popup báo rõ cần nhập `database/migrations/003_admin_audit_logs.sql`.

### Crawler tự động mỗi 5 phút

Sau khi import migration và kiểm tra PHP CLI có `curl`, mở **cPanel → Cron Jobs**, thêm lịch `*/5 * * * *` với lệnh (thay `CPANEL_USER` bằng tên tài khoản hosting):

```sh
php /home/CPANEL_USER/dev.quangtrongtuan.id.vn/bin/crawl-one-movie.php
```

Mỗi lần chạy, crawler đọc một trang metadata mới từ PhimAPI, bỏ qua slug đã có, thêm tối đa một phim mới vào MySQL rồi tiến con trỏ. MySQL advisory lock ngăn hai cron chạy đồng thời; kiểm tra thời gian trong database cũng ngăn thêm quá một phim trong 5 phút. Catalog không tự xóa phim cũ. Đây là metadata catalog; thông tin luồng phát không được thu thập hay đồng bộ bởi crawler.

## Gửi thông báo admin

Trang **Thông báo** lưu thông báo công khai trong database và gửi push qua Expo tới token thiết bị đã đăng ký. Ứng dụng iOS/Android cần xin quyền, lấy Expo push token và gọi `POST /api/v1/devices` bằng bearer token. Build phải cấu hình EAS project và push credentials theo hướng dẫn Expo. Khi thiết bị chưa đăng ký token, thông báo vẫn được lưu trong API nhưng sẽ không có push tới thiết bị đó.

## Dữ liệu và giới hạn

- Backend lưu email, tên hiển thị, hash mật khẩu, avatar URL, tiểu sử, token phiên đã hash, thiết bị push, phim và thông báo admin.
- Không lưu mật khẩu rõ, không cho admin xem mật khẩu/token, không có API nâng quyền VIP.
- Phim quản lý hiện qua trang admin và lưu các metadata cơ bản; nguồn phim ngoài/luồng phát không tự crawl hoặc mirror.
- Để khởi tạo catalog server trước khi có người mở bản app mới: trong app mở **Menu Tiện Ích → Xuất catalog phim để nhập backend (JSON)**, sau đó vào **Admin → Kho phim → Nhập catalog từ app CineFree** và tải file JSON lên. Import hỗ trợ tối đa 1000 mục/2 MB mỗi lần, cập nhật lặp an toàn theo slug; tổng số phim trong catalog không bị giới hạn.
- Đồng bộ server hiện áp dụng cho catalog metadata; hồ sơ, cài đặt cá nhân, lịch sử/xem sau, thanh toán VIP và feed xã hội vẫn là local hoặc chưa triển khai phía server.
- Bản triển khai ZIP không chứa `config/local.php` hay `.env`; sao lưu và giữ riêng các file cấu hình có secret khi cập nhật backend.
- Admin khóa tài khoản sẽ thu hồi các phiên API và gỡ thiết bị khỏi danh sách nhận push. Thao tác quản trị được ghi audit.
- Trước khi đưa vào vận hành: bật HTTPS, sao lưu database, khóa quyền file cấu hình, giới hạn truy cập SSH, cập nhật PHP/MySQL và kiểm tra chính sách lưu trữ dữ liệu cá nhân.
