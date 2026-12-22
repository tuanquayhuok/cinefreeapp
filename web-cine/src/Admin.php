<?php
declare(strict_types=1);

function admin_url(string $path): string
{
    return app_config()['base_path'] . '/admin' . $path;
}

function handle_admin_request(string $method, string $path): void
{
    if ($path === '/admin/login') {
        admin_login_route($method);
    }

    $admin = require_admin_page();
    if ($method === 'POST' && $path === '/admin/logout') {
        require_csrf();
        $_SESSION = [];
        session_regenerate_id(true);
        set_flash('success', 'Bạn đã đăng xuất an toàn.');
        redirect_to('/admin/login');
    }
    if ($method === 'POST' && $path === '/admin/movies/save') {
        admin_save_movie((int) $admin['id']);
    }
    if ($method === 'POST' && $path === '/admin/movies/import') {
        admin_import_movies((int) $admin['id']);
    }
    if ($method === 'POST' && $path === '/admin/movies/delete') {
        admin_delete_movie((int) $admin['id']);
    }
    if ($method === 'POST' && $path === '/admin/users/toggle') {
        admin_toggle_user((int) $admin['id']);
    }
    if ($method === 'POST' && $path === '/admin/announcements/create') {
        admin_create_announcement((int) $admin['id']);
    }
    if ($method !== 'GET') {
        http_response_code(405);
        header('Allow: GET, POST');
        echo 'Method Not Allowed';
        exit;
    }

    switch ($path) {
        case '/admin':
            admin_dashboard($admin);
            break;
        case '/admin/movies':
            admin_movies_page($admin);
            break;
        case '/admin/users':
            admin_users_page($admin);
            break;
        case '/admin/announcements':
            admin_announcements_page($admin);
            break;
        case '/admin/login':
            redirect_to('/admin');
            break;
        default:
            admin_not_found();
    }
}

function admin_login_route(string $method): void
{
    if (!empty($_SESSION['admin_id'])) {
        redirect_to('/admin');
    }
    $error = '';
    if ($method === 'POST') {
        require_csrf();
        enforce_admin_login_rate_limit();
        $email = strtolower(trim((string) ($_POST['email'] ?? '')));
        $password = (string) ($_POST['password'] ?? '');
        $statement = db()->prepare(
            'SELECT id, email, display_name, password_hash, status FROM admin_users WHERE email = :email LIMIT 1'
        );
        $statement->execute(['email' => $email]);
        $admin = $statement->fetch();
        if ($admin && $admin['status'] === 'active' && password_verify($password, (string) $admin['password_hash'])) {
            session_regenerate_id(true);
            $_SESSION['admin_id'] = (int) $admin['id'];
            $_SESSION['admin_name'] = (string) $admin['display_name'];
            $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
            $update = db()->prepare('UPDATE admin_users SET last_login_at = UTC_TIMESTAMP() WHERE id = :id');
            $update->execute(['id' => $admin['id']]);
            $resetLimit = db()->prepare('DELETE FROM auth_rate_limits WHERE ip_hash = :ip_hash AND action = "admin-login"');
            $resetLimit->execute(['ip_hash' => request_ip_key()]);
            redirect_to('/admin');
        }
        $error = 'Email hoặc mật khẩu không chính xác.';
    } elseif ($method !== 'GET') {
        http_response_code(405);
        header('Allow: GET, POST');
        echo 'Method Not Allowed';
        exit;
    }

    render_admin_login($error);
}

function enforce_admin_login_rate_limit(): void
{
    $pdo = db();
    $ipHash = request_ip_key();
    $action = 'admin-login';
    $pdo->beginTransaction();
    try {
        $statement = $pdo->prepare(
            'SELECT attempts, window_started_at FROM auth_rate_limits
             WHERE ip_hash = :ip_hash AND action = :action FOR UPDATE'
        );
        $statement->execute(['ip_hash' => $ipHash, 'action' => $action]);
        $row = $statement->fetch();
        $withinWindow = $row && strtotime((string) $row['window_started_at'] . ' UTC') > time() - 900;
        if ($withinWindow && (int) $row['attempts'] >= 8) {
            $pdo->commit();
            http_response_code(429);
            render_admin_login('Bạn thử đăng nhập quá nhiều lần. Hãy đợi 15 phút rồi thử lại.');
        }
        if (!$row) {
            $insert = $pdo->prepare(
                'INSERT INTO auth_rate_limits (ip_hash, action, attempts, window_started_at)
                 VALUES (:ip_hash, :action, 1, UTC_TIMESTAMP())'
            );
            $insert->execute(['ip_hash' => $ipHash, 'action' => $action]);
        } elseif (!$withinWindow) {
            $reset = $pdo->prepare(
                'UPDATE auth_rate_limits SET attempts = 1, window_started_at = UTC_TIMESTAMP()
                 WHERE ip_hash = :ip_hash AND action = :action'
            );
            $reset->execute(['ip_hash' => $ipHash, 'action' => $action]);
        } else {
            $increment = $pdo->prepare(
                'UPDATE auth_rate_limits SET attempts = attempts + 1
                 WHERE ip_hash = :ip_hash AND action = :action'
            );
            $increment->execute(['ip_hash' => $ipHash, 'action' => $action]);
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
}

function admin_save_movie(int $adminId): void
{
    require_csrf();
    $id = (int) ($_POST['id'] ?? 0);
    $title = trim((string) ($_POST['title'] ?? ''));
    $slug = strtolower(trim((string) ($_POST['slug'] ?? '')));
    $originalTitle = trim((string) ($_POST['original_title'] ?? ''));
    $posterUrl = trim((string) ($_POST['poster_url'] ?? ''));
    $description = trim((string) ($_POST['description'] ?? ''));
    $source = trim((string) ($_POST['source'] ?? 'admin'));
    $yearValue = trim((string) ($_POST['year'] ?? ''));
    $published = isset($_POST['is_published']) ? 1 : 0;
    if ($title === '' || text_length($title) > 240) {
        set_flash('error', 'Tên phim là bắt buộc và tối đa 240 ký tự.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }
    if (preg_match('/^[a-z0-9][a-z0-9-]{0,179}$/', $slug) !== 1) {
        set_flash('error', 'Slug chỉ được gồm chữ thường, số và dấu gạch ngang.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }
    if ($posterUrl !== '' && (!valid_http_url($posterUrl) || strlen($posterUrl) > 1000)) {
        set_flash('error', 'Poster URL cần là HTTP/HTTPS hợp lệ và tối đa 1000 ký tự.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }
    if (text_length($originalTitle) > 240 || text_length($source) > 80 || text_length($description) > 20000) {
        set_flash('error', 'Một trong các trường phim vượt quá độ dài cho phép.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }
    $year = $yearValue === '' ? null : filter_var($yearValue, FILTER_VALIDATE_INT, [
        'options' => ['min_range' => 1888, 'max_range' => (int) gmdate('Y') + 5],
    ]);
    if ($yearValue !== '' && $year === false) {
        set_flash('error', 'Năm phim không hợp lệ.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }

    $pdo = db();
    try {
        $pdo->beginTransaction();
        if ($id > 0) {
            $statement = $pdo->prepare(
                'UPDATE movies SET slug = :slug, title = :title, original_title = :original_title,
                 poster_url = :poster_url, year = :year, description = :description, source = :source,
                 is_published = :is_published WHERE id = :id'
            );
            $statement->execute([
                'slug' => $slug, 'title' => $title, 'original_title' => $originalTitle ?: null,
                'poster_url' => $posterUrl ?: null, 'year' => $year, 'description' => $description ?: null,
                'source' => $source ?: 'admin', 'is_published' => $published, 'id' => $id,
            ]);
            $auditAction = 'movie.updated';
            $auditId = $id;
        } else {
            $statement = $pdo->prepare(
                'INSERT INTO movies (slug, title, original_title, poster_url, year, description, source, is_published)
                 VALUES (:slug, :title, :original_title, :poster_url, :year, :description, :source, :is_published)'
            );
            $statement->execute([
                'slug' => $slug, 'title' => $title, 'original_title' => $originalTitle ?: null,
                'poster_url' => $posterUrl ?: null, 'year' => $year, 'description' => $description ?: null,
                'source' => $source ?: 'admin', 'is_published' => $published,
            ]);
            $movieId = (int) $pdo->lastInsertId();
            $auditAction = 'movie.created';
            $auditId = $movieId;
        }
        $pdo->commit();
    } catch (PDOException $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ($error->getCode() === '23000') {
            set_flash('error', 'Slug này đã được sử dụng cho một phim khác.');
            redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
        }
        error_log('CineFree admin movie save failed: ' . $error->getMessage());
        set_flash('error', 'Không thể lưu phim do lỗi máy chủ. Dữ liệu chưa được xác nhận là đã lưu.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('CineFree admin movie save failed: ' . $error->getMessage());
        set_flash('error', 'Không thể lưu phim do lỗi máy chủ. Dữ liệu chưa được xác nhận là đã lưu.');
        redirect_to('/admin/movies' . ($id > 0 ? '?edit=' . $id : ''));
    }
    $auditWarning = record_movie_audit($adminId, $auditAction, $auditId, ['slug' => $slug]);
    $message = $auditAction === 'movie.updated' ? 'Đã cập nhật phim.' : 'Đã thêm phim vào API.';
    if ($auditWarning !== '') {
        $message .= ' ' . $auditWarning;
    }
    set_flash($auditWarning !== '' ? 'warning' : 'success', $message);
    redirect_to('/admin/movies');
}

function admin_delete_movie(int $adminId): void
{
    require_csrf();
    $id = filter_var($_POST['id'] ?? null, FILTER_VALIDATE_INT);
    if (!$id || $id < 1) {
        set_flash('error', 'Mã phim không hợp lệ.');
        redirect_to('/admin/movies');
    }
    $pdo = db();
    try {
        $pdo->beginTransaction();
        $statement = $pdo->prepare('DELETE FROM movies WHERE id = :id');
        $statement->execute(['id' => $id]);
        if ($statement->rowCount() > 0) {
            $pdo->commit();
            $auditWarning = record_movie_audit($adminId, 'movie.deleted', (int) $id);
            set_flash(
                $auditWarning !== '' ? 'warning' : 'success',
                'Đã xóa phim.' . ($auditWarning !== '' ? ' ' . $auditWarning : '')
            );
        } else {
            $pdo->rollBack();
            set_flash('error', 'Không tìm thấy phim cần xóa; dữ liệu không thay đổi.');
        }
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('CineFree admin movie delete failed: ' . $error->getMessage());
        set_flash('error', 'Không thể xóa phim do lỗi máy chủ. Dữ liệu chưa được xác nhận là đã thay đổi.');
    }
    redirect_to('/admin/movies');
}

function record_movie_audit(int $adminId, string $action, int $movieId, array $details = []): string
{
    try {
        write_admin_audit($adminId, $action, 'movie', $movieId, $details);
        return '';
    } catch (Throwable $error) {
        error_log('CineFree movie audit log failed: ' . $error->getMessage());
        return 'Lưu phim thành công nhưng chưa ghi được nhật ký quản trị. Hãy kiểm tra database/migrations/003_admin_audit_logs.sql.';
    }
}

function admin_import_movies(int $adminId): void
{
    require_csrf();
    $upload = $_FILES['movies_json'] ?? null;
    if (!is_array($upload) || (int) ($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        set_flash('error', 'Không nhận được file JSON. Hãy chọn file đã xuất từ app CineFree.');
        redirect_to('/admin/movies');
    }
    if ((int) ($upload['size'] ?? 0) < 1 || (int) $upload['size'] > 2 * 1024 * 1024) {
        set_flash('error', 'File JSON phải nhỏ hơn 2 MB.');
        redirect_to('/admin/movies');
    }
    $temporaryPath = (string) ($upload['tmp_name'] ?? '');
    if ($temporaryPath === '' || !is_uploaded_file($temporaryPath)) {
        set_flash('error', 'File tải lên không hợp lệ.');
        redirect_to('/admin/movies');
    }
    $raw = file_get_contents($temporaryPath);
    if ($raw === false) {
        set_flash('error', 'Không thể đọc file JSON vừa tải lên.');
        redirect_to('/admin/movies');
    }
    try {
        $decoded = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException $error) {
        set_flash('error', 'File không chứa JSON hợp lệ.');
        redirect_to('/admin/movies');
    }
    $items = is_array($decoded) && isset($decoded['movies']) && is_array($decoded['movies'])
        ? $decoded['movies']
        : $decoded;
    if (!is_array($items) || !$items || count($items) > 1000) {
        set_flash('error', 'File cần có từ 1 đến 1000 phim trong mảng movies.');
        redirect_to('/admin/movies');
    }

    $pdo = db();
    $insert = $pdo->prepare(
        'INSERT INTO movies
          (slug, title, original_title, poster_url, year, description, source, source_id, metadata_json, is_published)
         VALUES
          (:slug, :title, :original_title, :poster_url, :year, :description, "cinefree-app", :source_id, :metadata_json, 1)
         ON DUPLICATE KEY UPDATE
          title = VALUES(title), original_title = VALUES(original_title), poster_url = VALUES(poster_url),
          year = VALUES(year), description = VALUES(description), source = VALUES(source),
          source_id = VALUES(source_id), metadata_json = VALUES(metadata_json), is_published = 1'
    );
    $imported = 0;
    $skipped = 0;
    $pdo->beginTransaction();
    try {
        foreach ($items as $item) {
            if (!is_array($item)) {
                $skipped++;
                continue;
            }
            $titleValue = $item['title'] ?? $item['name'] ?? '';
            $slugValue = $item['code'] ?? $item['slug'] ?? '';
            if (!is_scalar($titleValue) || !is_scalar($slugValue)) {
                $skipped++;
                continue;
            }
            $title = trim((string) $titleValue);
            $slug = strtolower(trim((string) $slugValue));
            if (
                $title === ''
                || text_length($title) > 240
                || preg_match('/^[a-z0-9][a-z0-9-]{0,179}$/', $slug) !== 1
            ) {
                $skipped++;
                continue;
            }

            $originalTitleValue = $item['original_title'] ?? $item['origin_name'] ?? '';
            $posterValue = $item['poster_url'] ?? $item['image'] ?? $item['poster'] ?? '';
            $descriptionValue = $item['description'] ?? $item['content'] ?? '';
            $yearRaw = $item['year'] ?? '';
            if (!is_scalar($originalTitleValue) || !is_scalar($posterValue) || !is_scalar($descriptionValue) || !is_scalar($yearRaw)) {
                $skipped++;
                continue;
            }
            $originalTitle = trim((string) $originalTitleValue);
            $posterUrl = trim((string) $posterValue);
            $description = trim((string) $descriptionValue);
            $yearValue = trim((string) $yearRaw);
            $year = $yearValue === '' ? null : filter_var($yearValue, FILTER_VALIDATE_INT, [
                'options' => ['min_range' => 1888, 'max_range' => (int) gmdate('Y') + 5],
            ]);
            if (
                text_length($originalTitle) > 240
                || text_length($description) > 20000
                || ($posterUrl !== '' && (!valid_http_url($posterUrl) || strlen($posterUrl) > 1000))
                || ($yearValue !== '' && $year === false)
            ) {
                $skipped++;
                continue;
            }

            $metadata = [];
            $inputMetadata = $item['metadata'] ?? [];
            if (is_array($inputMetadata)) {
                foreach (['duration', 'rating', 'chapter', 'director', 'cast', 'type'] as $key) {
                    if (isset($inputMetadata[$key]) && is_scalar($inputMetadata[$key])) {
                        $value = trim((string) $inputMetadata[$key]);
                        if ($value !== '') {
                            $metadata[$key] = text_substr($value, 0, 1000);
                        }
                    }
                }
            }
            $insert->execute([
                'slug' => $slug,
                'title' => $title,
                'original_title' => $originalTitle === '' ? null : $originalTitle,
                'poster_url' => $posterUrl === '' ? null : $posterUrl,
                'year' => $year,
                'description' => $description === '' ? null : $description,
                'source_id' => $slug,
                'metadata_json' => $metadata ? json_encode($metadata, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
            ]);
            $imported++;
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }

    write_admin_audit($adminId, 'movies.imported', 'movie', null, ['imported' => $imported, 'skipped' => $skipped]);
    set_flash('success', 'Đã nhập/cập nhật ' . $imported . ' phim.' . ($skipped ? ' Bỏ qua ' . $skipped . ' dòng không hợp lệ.' : ''));
    redirect_to('/admin/movies');
}

function admin_toggle_user(int $adminId): void
{
    require_csrf();
    $id = filter_var($_POST['id'] ?? null, FILTER_VALIDATE_INT);
    $status = (string) ($_POST['status'] ?? '');
    if (!$id || $id < 1 || !in_array($status, ['active', 'disabled'], true)) {
        set_flash('error', 'Thao tác tài khoản không hợp lệ.');
        redirect_to('/admin/users');
    }
    $statement = db()->prepare('UPDATE users SET status = :status WHERE id = :id');
    $statement->execute(['status' => $status, 'id' => $id]);
    if ($status === 'disabled') {
        $tokens = db()->prepare('DELETE FROM user_tokens WHERE user_id = :id');
        $tokens->execute(['id' => $id]);
        $devices = db()->prepare('DELETE FROM user_devices WHERE user_id = :id');
        $devices->execute(['id' => $id]);
    }
    write_admin_audit($adminId, 'user.status_changed', 'user', (int) $id, ['status' => $status]);
    set_flash('success', $status === 'disabled' ? 'Đã khóa tài khoản và thu hồi phiên đăng nhập.' : 'Đã mở khóa tài khoản.');
    redirect_to('/admin/users');
}

function admin_create_announcement(int $adminId): void
{
    require_csrf();
    $title = trim((string) ($_POST['title'] ?? ''));
    $body = trim((string) ($_POST['body'] ?? ''));
    if ($title === '' || text_length($title) > 180 || $body === '' || text_length($body) > 4000) {
        set_flash('error', 'Tiêu đề (1–180 ký tự) và nội dung (1–4000 ký tự) là bắt buộc.');
        redirect_to('/admin/announcements');
    }
    $statement = db()->prepare(
        'INSERT INTO announcements (title, body, status, published_at, created_by)
         VALUES (:title, :body, "published", UTC_TIMESTAMP(), :admin_id)'
    );
    $statement->execute(['title' => $title, 'body' => $body, 'admin_id' => $adminId]);
    $announcementId = (int) db()->lastInsertId();
    write_admin_audit($adminId, 'announcement.published', 'announcement', $announcementId);

    $deviceQuery = db()->query('SELECT expo_push_token FROM user_devices');
    $tokens = array_column($deviceQuery->fetchAll(), 'expo_push_token');
    $pushResult = send_expo_push($tokens, $title, $body, [
        'screen' => 'notifications',
        'announcement_id' => $announcementId,
    ]);
    $message = 'Thông báo đã lưu và xuất hiện trong API.';
    if ($pushResult['sent'] > 0) {
        $message .= ' Đã gửi tới ' . $pushResult['sent'] . ' thiết bị.';
    }
    if ($pushResult['warning']) {
        $message .= ' ' . $pushResult['warning'];
    }
    set_flash($pushResult['warning'] ? 'warning' : 'success', $message);
    redirect_to('/admin/announcements');
}

function admin_dashboard(array $admin): void
{
    $pdo = db();
    $today = gmdate('Y-m-d');
    $startDate = gmdate('Y-m-d', time() - 13 * 86400);
    $stats = [
        'movies' => (int) $pdo->query('SELECT COUNT(*) FROM movies WHERE is_published = 1')->fetchColumn(),
        'hidden_movies' => (int) $pdo->query('SELECT COUNT(*) FROM movies WHERE is_published = 0')->fetchColumn(),
        'users' => (int) $pdo->query('SELECT COUNT(*) FROM users WHERE status = "active"')->fetchColumn(),
        'visitors_today' => 0,
        'movie_opens' => 0,
    ];
    $trackingAvailable = $pdo->query("SHOW TABLES LIKE 'catalog_visit_events'")->fetchColumn() !== false;
    if ($trackingAvailable) {
        $todayVisitors = $pdo->prepare(
            'SELECT COUNT(DISTINCT visitor_hash) FROM catalog_visit_events WHERE event_date = :event_date'
        );
        $todayVisitors->execute(['event_date' => $today]);
        $stats['visitors_today'] = (int) $todayVisitors->fetchColumn();
        $movieOpens = $pdo->prepare(
            'SELECT COUNT(*) FROM catalog_visit_events
             WHERE event_date >= :start_date AND page_key LIKE "movie:%"'
        );
        $movieOpens->execute(['start_date' => $startDate]);
        $stats['movie_opens'] = (int) $movieOpens->fetchColumn();
    }

    $trend = array_fill_keys(
        array_map(static function (int $offset): string {
            return gmdate('Y-m-d', time() - $offset * 86400);
        }, range(13, 0)),
        0
    );
    if ($trackingAvailable) {
        $dailyVisits = $pdo->prepare(
            'SELECT event_date, COUNT(DISTINCT visitor_hash) AS visits
             FROM catalog_visit_events WHERE event_date >= :start_date
             GROUP BY event_date ORDER BY event_date'
        );
        $dailyVisits->execute(['start_date' => $startDate]);
        foreach ($dailyVisits->fetchAll() as $row) {
            $date = (string) $row['event_date'];
            if (array_key_exists($date, $trend)) {
                $trend[$date] = (int) $row['visits'];
            }
        }
        $topMovies = $pdo->prepare(
            'SELECT m.id, m.title, m.slug, COUNT(*) AS views
             FROM catalog_visit_events e
             INNER JOIN movies m ON e.page_key = CONCAT("movie:", m.id)
             WHERE e.event_date >= :start_date
             GROUP BY m.id, m.title, m.slug
             ORDER BY views DESC, m.title ASC LIMIT 5'
        );
        $topMovies->execute(['start_date' => $startDate]);
        $topMovies = $topMovies->fetchAll();
    } else {
        $topMovies = [];
    }

    $movies = $pdo->query('SELECT id, title, slug, year, is_published, updated_at FROM movies ORDER BY updated_at DESC LIMIT 8')->fetchAll();
    $users = $pdo->query('SELECT display_name, email, created_at FROM users ORDER BY created_at DESC LIMIT 6')->fetchAll();
    $content = '<section class="welcome"><div><p class="eyebrow">CINEFREE CONTROL CENTER</p><h1>Chào ' . escape_html($admin['display_name']) . '.</h1><p>Tổng quan lượt truy cập catalog và hoạt động hệ thống.</p></div><a class="button button-primary" href="' . escape_html(admin_url('/movies')) . '">Quản lý phim <span aria-hidden="true">→</span></a></section>';
    $content .= '<section class="stat-grid">';
    foreach ([
        ['Phim công khai', $stats['movies'], '▣', '/movies'],
        ['Khách truy cập hôm nay', $stats['visitors_today'], '↗', ''],
        ['Khách mở chi tiết · 14 ngày', $stats['movie_opens'], '▶', '/movies'],
        ['Tài khoản hoạt động', $stats['users'], '◎', '/users'],
    ] as [$label, $value, $icon, $href]) {
        $card = '<span class="stat-icon">' . $icon . '</span><span class="stat-label">' . escape_html($label) . '</span><strong>' . number_format((int) $value) . '</strong><span class="stat-foot">' . ($href !== '' ? 'Mở chi tiết <span aria-hidden="true">↗</span>' : 'Khách riêng biệt theo ngày') . '</span>';
        $content .= $href !== ''
            ? '<a class="stat-card" href="' . escape_html(admin_url($href)) . '">' . $card . '</a>'
            : '<div class="stat-card">' . $card . '</div>';
    }
    $maximumVisits = max(1, max($trend));
    $publishedAndHidden = $stats['movies'] + $stats['hidden_movies'];
    $publishedPercent = $publishedAndHidden > 0
        ? (int) round(($stats['movies'] / $publishedAndHidden) * 100)
        : 0;
    $hiddenPercent = $publishedAndHidden > 0 ? 100 - $publishedPercent : 0;
    $pieCircumference = 314.16;
    $publishedArc = round($pieCircumference * $publishedPercent / 100, 2);
    $hiddenArc = round($pieCircumference - $publishedArc, 2);
    $content .= '</section>';
    if (!$trackingAvailable) {
        $content .= '<div class="flash flash-warning" role="status">Biểu đồ sẽ nhận dữ liệu sau khi nhập database/migrations/002_catalog_visit_events.sql trong phpMyAdmin.</div>';
    }
    $content .= '<section class="dashboard-chart-grid"><article class="panel"><div class="panel-heading"><div><p class="eyebrow">LƯỢT TRUY CẬP API</p><h2>Khách truy cập catalog · 14 ngày</h2></div><span class="chart-caption">Khách riêng biệt mỗi ngày</span></div><div class="visit-chart" role="img" aria-label="Biểu đồ cột khách truy cập catalog theo ngày trong 14 ngày gần đây">';
    foreach ($trend as $date => $visits) {
        $heightBucket = (int) min(10, ceil(((int) $visits / $maximumVisits) * 10));
        $label = gmdate('d/m', strtotime($date));
        $content .= '<div class="visit-chart-day" title="' . escape_html($label . ': ' . number_format((int) $visits) . ' khách') . '"><span class="visit-chart-value">' . number_format((int) $visits) . '</span><span class="visit-chart-track"><span class="visit-chart-bar visit-chart-bar-' . $heightBucket . '"></span></span><span class="visit-chart-label">' . escape_html($label) . '</span></div>';
    }
    $content .= '</div><p class="helper-text">Mỗi khách được tính một lần/ngày. Địa chỉ IP không được lưu trực tiếp.</p></article><article class="panel"><div class="panel-heading"><div><p class="eyebrow">TRẠNG THÁI CATALOG</p><h2>Tỷ lệ phim công khai</h2></div></div><div class="movie-pie-layout"><div class="movie-pie" role="img" aria-label="Phim công khai ' . $publishedPercent . ' phần trăm, phim đang ẩn ' . $hiddenPercent . ' phần trăm"><svg viewBox="0 0 120 120" aria-hidden="true" focusable="false"><circle class="movie-pie-track" cx="60" cy="60" r="50"></circle><circle class="movie-pie-published" cx="60" cy="60" r="50" stroke-dasharray="' . $publishedArc . ' ' . $hiddenArc . '" transform="rotate(-90 60 60)"></circle></svg><div class="movie-pie-center"><strong>' . number_format($publishedAndHidden) . '</strong><span>Tổng phim</span></div></div><div class="movie-pie-legend"><div><span class="legend-dot legend-published"></span><span>Đang công khai</span><strong>' . number_format($stats['movies']) . '</strong></div><div><span class="legend-dot legend-hidden"></span><span>Đang ẩn</span><strong>' . number_format($stats['hidden_movies']) . '</strong></div></div></div></article></section>';
    $content .= '<section class="content-grid"><article class="panel"><div class="panel-heading"><div><p class="eyebrow">CATALOG</p><h2>Phim cập nhật gần đây</h2></div><a href="' . escape_html(admin_url('/movies')) . '">Tất cả →</a></div>';
    $content .= '<div class="table-wrap"><table><thead><tr><th>Tên phim</th><th>Năm</th><th>Trạng thái</th><th>Cập nhật</th></tr></thead><tbody>';
    foreach ($movies as $movie) {
        $content .= '<tr><td><a class="movie-title-link" href="' . escape_html(admin_url('/movies?edit=' . (int) $movie['id'])) . '"><strong>' . escape_html($movie['title']) . '</strong><small>/' . escape_html($movie['slug']) . '</small></a></td><td>' . escape_html((string) ($movie['year'] ?: '—')) . '</td><td><span class="badge ' . ((int) $movie['is_published'] ? 'badge-green' : 'badge-gray') . '">' . ((int) $movie['is_published'] ? 'Đang phát hành' : 'Bản nháp') . '</span></td><td>' . escape_html(date('d/m/Y', strtotime($movie['updated_at']))) . '</td></tr>';
    }
    if (!$movies) {
        $content .= '<tr><td colspan="4" class="empty-cell">Chưa có phim. Thêm phim đầu tiên để API có dữ liệu.</td></tr>';
    }
    $content .= '</tbody></table></div></article><aside class="panel"><div class="panel-heading"><div><p class="eyebrow">PHIM ĐƯỢC QUAN TÂM</p><h2>Khách mở / phim · 14 ngày</h2></div></div><div class="member-list">';
    foreach ($topMovies as $movie) {
        $content .= '<a class="member-row top-movie-row" href="' . escape_html(admin_url('/movies?edit=' . (int) $movie['id'])) . '"><span class="rank-badge">' . number_format((int) $movie['views']) . '</span><span class="member-meta"><strong>' . escape_html($movie['title']) . '</strong><small>/' . escape_html($movie['slug']) . '</small></span><span class="row-arrow" aria-hidden="true">→</span></a>';
    }
    if (!$topMovies) {
        $content .= '<p class="empty-cell">Chưa có lượt mở chi tiết phim được ghi nhận.</p>';
    }
    $content .= '</div></aside></section><section class="panel"><div class="panel-heading"><div><p class="eyebrow">MEMBERS</p><h2>Thành viên mới</h2></div><a href="' . escape_html(admin_url('/users')) . '">Tất cả →</a></div><div class="member-list">';
    foreach ($users as $user) {
        $initial = text_upper(text_substr((string) $user['display_name'], 0, 1));
        $content .= '<div class="member-row"><span class="avatar">' . escape_html($initial) . '</span><span class="member-meta"><strong>' . escape_html($user['display_name']) . '</strong><small>' . escape_html($user['email']) . '</small></span><time>' . escape_html(date('d/m', strtotime($user['created_at']))) . '</time></div>';
    }
    if (!$users) {
        $content .= '<p class="empty-cell">Chưa có thành viên đăng ký.</p>';
    }
    $content .= '</div></section>';
    render_admin_page('Trang chủ', 'dashboard', $content);
}

function admin_movies_page(array $admin): void
{
    $pdo = db();
    $editingId = filter_var($_GET['edit'] ?? null, FILTER_VALIDATE_INT) ?: 0;
    $editing = null;
    if ($editingId > 0) {
        $find = $pdo->prepare('SELECT * FROM movies WHERE id = :id');
        $find->execute(['id' => $editingId]);
        $editing = $find->fetch() ?: null;
        if (!$editing) {
            set_flash('warning', 'Không tìm thấy phim cần chỉnh sửa; bạn có thể chọn một phim khác trong danh sách.');
        }
    }
    $query = trim((string) ($_GET['q'] ?? ''));
    $sql = 'SELECT id, slug, title, original_title, poster_url, year, description, source, is_published, updated_at FROM movies';
    $params = [];
    if ($query !== '') {
        $sql .= ' WHERE title LIKE :title_query OR slug LIKE :slug_query OR source LIKE :source_query';
        $escapedQuery = '%' . addcslashes($query, '%_\\') . '%';
        $params = ['title_query' => $escapedQuery, 'slug_query' => $escapedQuery, 'source_query' => $escapedQuery];
    }
    $sql .= ' ORDER BY updated_at DESC, id DESC LIMIT 200';
    $statement = $pdo->prepare($sql);
    $statement->execute($params);
    $movies = $statement->fetchAll();
    $content = '<section class="welcome"><div><p class="eyebrow">CATALOG</p><h1>Thư viện phim</h1><p>Quản lý dữ liệu mà API CineFree phục vụ cho client.</p></div></section>';
    $content .= '<section class="panel form-panel"><div class="panel-heading"><div><p class="eyebrow">' . ($editing ? 'EDIT MOVIE' : 'NEW MOVIE') . '</p><h2>' . ($editing ? 'Chỉnh sửa phim' : 'Thêm phim vào kho') . '</h2></div></div>';
    $content .= '<form method="post" action="' . escape_html(admin_url('/movies/save')) . '" class="form-grid">' . csrf_input();
    $content .= '<input type="hidden" name="id" value="' . escape_html((string) ($editing['id'] ?? '')) . '">';
    $content .= form_field('title', 'Tên phim *', (string) ($editing['title'] ?? ''), 'required maxlength="240"');
    $content .= form_field('slug', 'Slug API *', (string) ($editing['slug'] ?? ''), 'required maxlength="180" pattern="[a-z0-9][a-z0-9-]{0,179}"');
    $content .= form_field('original_title', 'Tên gốc', (string) ($editing['original_title'] ?? ''), 'maxlength="240"');
    $content .= form_field('year', 'Năm', (string) ($editing['year'] ?? ''), 'type="number" min="1888" max="' . ((int) gmdate('Y') + 5) . '"');
    $content .= form_field('poster_url', 'Poster URL', (string) ($editing['poster_url'] ?? ''), 'type="url" maxlength="1000" placeholder="https://"');
    $content .= form_field('source', 'Nguồn dữ liệu', (string) ($editing['source'] ?? 'admin'), 'maxlength="80"');
    $content .= '<label class="field field-full"><span>Mô tả</span><textarea name="description" rows="3" maxlength="20000">' . escape_html((string) ($editing['description'] ?? '')) . '</textarea></label>';
    $content .= '<label class="check-field"><input type="checkbox" name="is_published" value="1"' . (!$editing || (int) $editing['is_published'] ? ' checked' : '') . '> Hiển thị trong API công khai</label>';
    $content .= '<div class="form-actions"><button class="button button-primary" type="submit">' . ($editing ? 'Lưu thay đổi' : 'Thêm phim') . '</button>' . ($editing ? '<a class="button button-secondary" href="' . escape_html(admin_url('/movies')) . '">Hủy</a>' : '') . '</div></form></section>';
    $content .= '<section class="panel form-panel"><div class="panel-heading"><div><p class="eyebrow">BULK IMPORT</p><h2>Nhập catalog từ app CineFree</h2></div></div><form method="post" action="' . escape_html(admin_url('/movies/import')) . '" enctype="multipart/form-data" class="form-grid">' . csrf_input();
    $content .= '<label class="field field-full"><span>File catalog JSON</span><input type="file" name="movies_json" accept=".json,application/json" required><small>Xuất file trong app qua “Xuất catalog phim để nhập backend”. Tối đa 2 MB / 1000 phim. Chỉ nhập metadata và poster; link phát không được lưu.</small></label><div class="form-actions"><button class="button button-primary" type="submit">Nhập / cập nhật phim</button></div></form></section>';
    $content .= '<section class="panel"><div class="panel-heading"><div><p class="eyebrow">DATABASE</p><h2>Danh sách phim</h2></div><form class="search-form" method="get" action="' . escape_html(admin_url('/movies')) . '"><input name="q" value="' . escape_html($query) . '" placeholder="Tìm phim…"><button class="button button-secondary">Tìm</button></form></div>';
    $content .= '<div class="table-wrap"><table><thead><tr><th>Phim</th><th>Năm</th><th>Nguồn</th><th>Trạng thái</th><th>Thao tác</th></tr></thead><tbody>';
    foreach ($movies as $movie) {
        $editUrl = admin_url('/movies?edit=' . (int) $movie['id']);
        $content .= '<tr><td><a class="movie-title-link" href="' . escape_html($editUrl) . '"><strong>' . escape_html($movie['title']) . '</strong><small>/' . escape_html($movie['slug']) . '</small></a></td><td>' . escape_html((string) ($movie['year'] ?: '—')) . '</td><td>' . escape_html($movie['source']) . '</td><td><span class="badge ' . ((int) $movie['is_published'] ? 'badge-green' : 'badge-gray') . '">' . ((int) $movie['is_published'] ? 'Công khai' : 'Ẩn') . '</span></td><td><div class="row-actions"><a class="action-button" href="' . escape_html($editUrl) . '">Chỉnh sửa</a><form method="post" action="' . escape_html(admin_url('/movies/delete')) . '" data-confirm="Bạn có chắc muốn xóa phim “' . escape_html($movie['title']) . '” không? Thao tác này không thể hoàn tác.">' . csrf_input() . '<input type="hidden" name="id" value="' . (int) $movie['id'] . '"><button class="action-button action-delete" type="submit">Xóa</button></form></div></td></tr>';
    }
    if (!$movies) {
        $content .= '<tr><td colspan="5" class="empty-cell">Không có phim phù hợp.</td></tr>';
    }
    $content .= '</tbody></table></div><p class="helper-text">Hiển thị tối đa 200 kết quả; API công khai chỉ trả về phim đã phát hành.</p></section>';
    render_admin_page('Thư viện phim', 'movies', $content);
}

function admin_users_page(array $admin): void
{
    $users = db()->query(
        'SELECT u.id, u.display_name, u.email, u.status, u.created_at,
          (SELECT COUNT(*) FROM user_devices d WHERE d.user_id = u.id) AS device_count
         FROM users u ORDER BY u.created_at DESC LIMIT 300'
    )->fetchAll();
    $content = '<section class="welcome"><div><p class="eyebrow">ACCOUNTS</p><h1>Tài khoản người dùng</h1><p>Quản lý trạng thái tài khoản và phiên đăng nhập.</p></div></section><section class="panel"><div class="panel-heading"><div><p class="eyebrow">PRIVACY FIRST</p><h2>Thành viên (' . count($users) . ' gần nhất)</h2></div></div><div class="table-wrap"><table><thead><tr><th>Thành viên</th><th>Thiết bị</th><th>Ngày tạo</th><th>Trạng thái</th><th>Thao tác</th></tr></thead><tbody>';
    foreach ($users as $user) {
        $confirm = $user['status'] === 'active' ? ' data-confirm="Khóa tài khoản và thu hồi phiên đăng nhập của thành viên này?"' : '';
        $content .= '<tr><td><strong>' . escape_html($user['display_name']) . '</strong><small>' . escape_html($user['email']) . '</small></td><td>' . (int) $user['device_count'] . '</td><td>' . escape_html(date('d/m/Y', strtotime($user['created_at']))) . '</td><td><span class="badge ' . ($user['status'] === 'active' ? 'badge-green' : 'badge-red') . '">' . ($user['status'] === 'active' ? 'Hoạt động' : 'Đã khóa') . '</span></td><td><form method="post" action="' . escape_html(admin_url('/users/toggle')) . '"' . $confirm . '>' . csrf_input() . '<input type="hidden" name="id" value="' . (int) $user['id'] . '"><input type="hidden" name="status" value="' . ($user['status'] === 'active' ? 'disabled' : 'active') . '"><button class="text-link ' . ($user['status'] === 'active' ? 'text-danger' : '') . '" type="submit">' . ($user['status'] === 'active' ? 'Khóa tài khoản' : 'Mở khóa') . '</button></form></td></tr>';
    }
    if (!$users) {
        $content .= '<tr><td colspan="5" class="empty-cell">Chưa có tài khoản đăng ký.</td></tr>';
    }
    $content .= '</tbody></table></div><p class="helper-text">Khóa tài khoản sẽ thu hồi phiên API và gỡ thiết bị khỏi danh sách nhận push. Không hiển thị mật khẩu hoặc token bí mật.</p></section>';
    render_admin_page('Tài khoản', 'users', $content);
}

function admin_announcements_page(array $admin): void
{
    $announcements = db()->query(
        'SELECT a.id, a.title, a.body, a.published_at, u.display_name AS author
         FROM announcements a LEFT JOIN admin_users u ON u.id = a.created_by
         WHERE a.status = "published" ORDER BY a.published_at DESC, a.id DESC LIMIT 100'
    )->fetchAll();
    $content = '<section class="welcome"><div><p class="eyebrow">PUSH & UPDATES</p><h1>Thông báo hệ thống</h1><p>Gửi push qua Expo tới những thiết bị đã đăng ký token.</p></div></section>';
    $content .= '<section class="panel form-panel"><div class="panel-heading"><div><p class="eyebrow">NEW ANNOUNCEMENT</p><h2>Soạn thông báo</h2></div></div><form method="post" action="' . escape_html(admin_url('/announcements/create')) . '" class="form-grid">' . csrf_input();
    $content .= form_field('title', 'Tiêu đề *', '', 'required maxlength="180" placeholder="CineFree vừa cập nhật…"');
    $content .= '<label class="field field-full"><span>Nội dung *</span><textarea name="body" rows="4" required maxlength="4000" placeholder="Viết nội dung ngắn gọn cho thành viên…"></textarea></label><div class="field-full notice notice-info"><strong>Thông báo sẽ được công khai</strong><span>Nội dung được lưu trong API và push gửi tới thiết bị đã đăng ký. Không gửi thông tin nhạy cảm trong thông báo.</span></div><div class="form-actions"><button class="button button-primary" type="submit">Phát hành thông báo</button></div></form></section>';
    $content .= '<section class="panel"><div class="panel-heading"><div><p class="eyebrow">HISTORY</p><h2>Đã phát hành</h2></div></div>';
    if (!$announcements) {
        $content .= '<p class="empty-cell">Chưa có thông báo nào.</p>';
    } else {
        $content .= '<div class="announcement-list">';
        foreach ($announcements as $announcement) {
            $content .= '<article class="announcement-item"><div><strong>' . escape_html($announcement['title']) . '</strong><time>' . escape_html(date('d/m/Y H:i', strtotime($announcement['published_at'] . ' UTC'))) . ' UTC</time></div><p>' . nl2br(escape_html($announcement['body'])) . '</p><small>Đăng bởi ' . escape_html($announcement['author'] ?? 'Admin') . '</small></article>';
        }
        $content .= '</div>';
    }
    $content .= '</section>';
    render_admin_page('Thông báo', 'announcements', $content);
}

function render_admin_login(string $error): void
{
    $flash = take_flash();
    $html = '<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>Đăng nhập quản trị · CineFree</title><link rel="stylesheet" href="' . escape_html(app_config()['base_path'] . '/assets/admin.css') . '"></head><body class="login-page"><main class="login-card"><div class="brand-mark">C</div><p class="eyebrow">CINEFREE ADMIN</p><h1>Chào mừng trở lại.</h1><p class="login-subtitle">Đăng nhập vào trung tâm quản trị CineFree.</p>';
    if ($flash) {
        $html .= flash_markup($flash);
    }
    if ($error !== '') {
        $html .= '<div class="flash flash-error">' . escape_html($error) . '</div>';
    }
    $html .= '<form method="post" action="' . escape_html(admin_url('/login')) . '" class="stack-form">' . csrf_input();
    $html .= '<label class="field"><span>Email quản trị</span><input type="email" name="email" autocomplete="username" maxlength="254" required autofocus></label>';
    $html .= '<label class="field"><span>Mật khẩu</span><input type="password" name="password" autocomplete="current-password" required></label>';
    $html .= '<button class="button button-primary button-wide" type="submit">Đăng nhập <span aria-hidden="true">→</span></button></form><p class="login-foot">Chỉ dành cho quản trị viên được cấp quyền.</p></main></body></html>';
    echo $html;
    exit;
}

function render_admin_page(string $title, string $active, string $content): void
{
    $flash = take_flash();
    $base = app_config()['base_path'];
    $nav = [
        ['dashboard', '/admin', '⌂', 'Trang chủ'],
        ['movies', '/admin/movies', '▣', 'Kho phim'],
        ['users', '/admin/users', '◎', 'Người dùng'],
        ['announcements', '/admin/announcements', '◉', 'Thông báo'],
    ];
    $html = '<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="robots" content="noindex,nofollow"><title>' . escape_html($title) . ' · CineFree</title><link rel="stylesheet" href="' . escape_html($base . '/assets/admin.css') . '"></head><body class="admin-body"><div class="app-shell"><aside class="sidebar"><a class="brand" href="' . escape_html(admin_url('')) . '"><span class="brand-mark">C</span><span><strong>CineFree</strong><small>ADMIN CONSOLE</small></span></a><p class="nav-caption">WORKSPACE</p><nav aria-label="Điều hướng quản trị">';
    foreach ($nav as [$key, $path, $icon, $label]) {
        $html .= '<a class="nav-item' . ($active === $key ? ' is-active' : '') . '" href="' . escape_html($base . $path) . '"><span class="nav-icon">' . $icon . '</span><span>' . escape_html($label) . '</span>' . ($active === $key ? '<span class="nav-indicator"></span>' : '') . '</a>';
    }
    $html .= '</nav><div class="sidebar-bottom"><div class="secure-mark">✓</div><span><strong>Bảo mật phiên</strong><small>Kết nối quản trị có CSRF</small></span></div></aside><main class="main-area"><header class="topbar"><div><span class="breadcrumb">CineFree</span><span class="breadcrumb-separator">/</span><strong>' . escape_html($title) . '</strong></div><div class="admin-menu"><span class="avatar avatar-small">' . escape_html(text_upper(text_substr((string) ($_SESSION['admin_name'] ?? 'A'), 0, 1))) . '</span><span class="admin-name">' . escape_html((string) ($_SESSION['admin_name'] ?? 'Admin')) . '</span><form method="post" action="' . escape_html($base . '/admin/logout') . '">' . csrf_input() . '<button class="logout-button" type="submit">Đăng xuất</button></form></div></header><div class="page-content">';
    if ($flash) {
        $html .= flash_markup($flash);
    }
    $html .= $content . '</div><footer class="page-footer"><span>CineFree Admin</span><span>Dữ liệu được lưu trên máy chủ của bạn.</span></footer></main></div><script src="' . escape_html($base . '/assets/admin.js') . '" defer></script></body></html>';
    echo $html;
    exit;
}

function csrf_input(): string
{
    return '<input type="hidden" name="_csrf" value="' . escape_html(csrf_token()) . '">';
}

function form_field(string $name, string $label, string $value, string $attributes = ''): string
{
    return '<label class="field"><span>' . escape_html($label) . '</span><input name="' . escape_html($name) . '" value="' . escape_html($value) . '" ' . $attributes . '></label>';
}

function flash_markup(array $flash): string
{
    $type = in_array($flash['type'] ?? '', ['success', 'error', 'warning', 'info'], true) ? $flash['type'] : 'info';
    $labels = ['success' => 'Thành công', 'error' => 'Thất bại', 'warning' => 'Cần chú ý', 'info' => 'Thông báo'];
    $icons = ['success' => '✓', 'error' => '!', 'warning' => '!', 'info' => 'i'];
    $role = $type === 'error' ? 'alert' : 'status';
    return '<div class="toast toast-' . $type . '" role="' . $role . '" aria-live="' . ($type === 'error' ? 'assertive' : 'polite') . '"><span class="toast-icon" aria-hidden="true">' . $icons[$type] . '</span><span class="toast-copy"><strong>' . $labels[$type] . '</strong><span>' . escape_html((string) ($flash['message'] ?? '')) . '</span></span><button class="toast-close" type="button" aria-label="Đóng thông báo">×</button></div>';
}

function admin_not_found(): void
{
    http_response_code(404);
    render_admin_page('Không tìm thấy', '', '<section class="panel"><h1>Không tìm thấy trang</h1><p>Đường dẫn quản trị không tồn tại.</p><a class="button button-primary" href="' . escape_html(admin_url('')) . '">Về trang chủ</a></section>');
}
