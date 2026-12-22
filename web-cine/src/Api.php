<?php
declare(strict_types=1);

function handle_api_request(string $method, string $path): void
{
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    $allowedOrigins = array_values(array_filter(array_map(
        static fn (string $value): string => rtrim(trim($value), '/'),
        explode(',', app_config()['allowed_origin'])
    )));
    if ($origin !== '') {
        $requestOrigin = rtrim($origin, '/');
        if (!in_array($requestOrigin, $allowedOrigins, true)) {
            api_error('origin_not_allowed', 'Origin này chưa được cấp quyền gọi API.', 403);
        }
        header('Access-Control-Allow-Origin: ' . $requestOrigin);
        header('Vary: Origin');
    }
    header('Access-Control-Allow-Methods: GET, POST, PATCH, OPTIONS');
    header('Access-Control-Allow-Headers: Authorization, Content-Type');
    header('X-Content-Type-Options: nosniff');
    if ($method === 'OPTIONS') {
        http_response_code(204);
        exit;
    }

    if ($method === 'GET' && $path === '/api/v1/health') {
        json_response(['data' => ['status' => 'ok', 'service' => 'CineFree API']]);
    }
    if ($method === 'POST' && $path === '/api/v1/auth/register') {
        api_register();
    }
    if ($method === 'POST' && $path === '/api/v1/auth/login') {
        api_login();
    }
    if ($method === 'POST' && $path === '/api/v1/auth/logout') {
        $user = authenticated_user();
        $statement = db()->prepare('DELETE FROM user_tokens WHERE token_hash = :token_hash AND user_id = :user_id');
        $statement->execute([
            'token_hash' => hash('sha256', bearer_token()),
            'user_id' => $user['id'],
        ]);
        json_response(['data' => ['message' => 'Đã đăng xuất.']]);
    }
    if ($method === 'GET' && $path === '/api/v1/me') {
        $user = authenticated_user();
        unset($user['status']);
        json_response(['data' => $user]);
    }
    if ($method === 'PATCH' && $path === '/api/v1/me') {
        api_update_profile();
    }
    if ($method === 'POST' && $path === '/api/v1/devices') {
        api_register_device();
    }
    if ($method === 'POST' && $path === '/api/v1/movies/sync') {
        api_sync_movie_metadata();
    }
    if ($method === 'POST' && $path === '/api/v1/movies/import-ghien-vietnam') {
        api_import_ghien_vietnam_movies();
    }
    if ($method === 'GET' && $path === '/api/v1/announcements') {
        $statement = db()->query(
            'SELECT id, title, body, published_at FROM announcements
             WHERE status = "published" ORDER BY published_at DESC, id DESC LIMIT 100'
        );
        json_response(['data' => $statement->fetchAll()]);
    }
    if ($method === 'GET' && $path === '/api/v1/movies') {
        api_list_movies();
    }
    if ($method === 'GET' && preg_match('#^/api/v1/movies/([a-z0-9][a-z0-9-]{0,179})$#', $path, $matches) === 1) {
        api_get_movie($matches[1]);
    }
    api_error('not_found', 'API endpoint không tồn tại.', 404);
}

function api_register(): void
{
    enforce_auth_rate_limit('register', 6, 60);
    $input = json_body();
    $name = trim((string) ($input['display_name'] ?? ''));
    $email = strtolower(trim((string) ($input['email'] ?? '')));
    $password = (string) ($input['password'] ?? '');

    if ($name === '' || text_length($name) > 80) {
        api_error('invalid_display_name', 'Tên hiển thị cần có từ 1 đến 80 ký tự.', 422);
    }
    if (filter_var($email, FILTER_VALIDATE_EMAIL) === false || strlen($email) > 254) {
        api_error('invalid_email', 'Email không hợp lệ.', 422);
    }
    if (strlen($password) < 8 || strlen($password) > 200) {
        api_error('invalid_password', 'Mật khẩu cần có ít nhất 8 ký tự.', 422);
    }

    $pdo = db();
    $exists = $pdo->prepare('SELECT id FROM users WHERE email = :email LIMIT 1');
    $exists->execute(['email' => $email]);
    if ($exists->fetch()) {
        api_error('email_unavailable', 'Không thể tạo tài khoản với email này.', 409);
    }

    $pdo->beginTransaction();
    try {
        $insert = $pdo->prepare(
            'INSERT INTO users (display_name, email, password_hash) VALUES (:display_name, :email, :password_hash)'
        );
        $insert->execute([
            'display_name' => $name,
            'email' => $email,
            'password_hash' => password_hash($password, PASSWORD_DEFAULT),
        ]);
        $userId = (int) $pdo->lastInsertId();
        $token = issue_user_token($userId);
        $pdo->commit();
    } catch (PDOException $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        if ($error->getCode() === '23000') {
            api_error('email_unavailable', 'Không thể tạo tài khoản với email này.', 409);
        }
        throw $error;
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }

    json_response([
        'data' => [
            'token' => $token,
            'expires_in' => 30 * 24 * 60 * 60,
            'user' => ['id' => $userId, 'display_name' => $name, 'email' => $email, 'avatar_url' => null, 'bio' => ''],
        ],
    ], 201);
}

function api_login(): void
{
    enforce_auth_rate_limit('login', 10, 15);
    $input = json_body();
    $email = strtolower(trim((string) ($input['email'] ?? '')));
    $password = (string) ($input['password'] ?? '');
    $statement = db()->prepare(
        'SELECT id, display_name, email, avatar_url, bio, password_hash, status
         FROM users WHERE email = :email LIMIT 1'
    );
    $statement->execute(['email' => $email]);
    $user = $statement->fetch();
    if (!$user || $user['status'] !== 'active' || !password_verify($password, (string) $user['password_hash'])) {
        api_error('invalid_credentials', 'Email hoặc mật khẩu không chính xác.', 401);
    }

    if (password_needs_rehash((string) $user['password_hash'], PASSWORD_DEFAULT)) {
        $rehash = db()->prepare('UPDATE users SET password_hash = :password_hash WHERE id = :id');
        $rehash->execute(['password_hash' => password_hash($password, PASSWORD_DEFAULT), 'id' => $user['id']]);
    }
    $resetLimit = db()->prepare('DELETE FROM auth_rate_limits WHERE ip_hash = :ip_hash AND action = "login"');
    $resetLimit->execute(['ip_hash' => request_ip_key()]);
    $token = issue_user_token((int) $user['id']);
    unset($user['password_hash'], $user['status']);
    json_response(['data' => ['token' => $token, 'expires_in' => 30 * 24 * 60 * 60, 'user' => $user]]);
}

function issue_user_token(int $userId): string
{
    $token = rtrim(strtr(base64_encode(random_bytes(48)), '+/', '-_'), '=');
    $statement = db()->prepare(
        'INSERT INTO user_tokens (user_id, token_hash, expires_at)
         VALUES (:user_id, :token_hash, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY))'
    );
    $statement->execute(['user_id' => $userId, 'token_hash' => hash('sha256', $token)]);
    return $token;
}

function api_update_profile(): void
{
    $user = authenticated_user();
    $input = json_body();
    $allowed = ['display_name', 'avatar_url', 'bio'];
    if (array_diff(array_keys($input), $allowed)) {
        api_error('unsupported_fields', 'Chỉ được cập nhật tên hiển thị, avatar URL và tiểu sử.', 422);
    }
    $fields = [];
    $params = ['id' => $user['id']];
    if (array_key_exists('display_name', $input)) {
        $name = trim((string) $input['display_name']);
        if ($name === '' || text_length($name) > 80) {
            api_error('invalid_display_name', 'Tên hiển thị cần có từ 1 đến 80 ký tự.', 422);
        }
        $fields[] = 'display_name = :display_name';
        $params['display_name'] = $name;
    }
    if (array_key_exists('avatar_url', $input)) {
        $avatarUrl = trim((string) $input['avatar_url']);
        if ($avatarUrl !== '' && (!valid_http_url($avatarUrl) || strlen($avatarUrl) > 1000)) {
            api_error('invalid_avatar_url', 'Avatar cần là URL HTTP/HTTPS hợp lệ, tối đa 1000 ký tự.', 422);
        }
        $fields[] = 'avatar_url = :avatar_url';
        $params['avatar_url'] = $avatarUrl === '' ? null : $avatarUrl;
    }
    if (array_key_exists('bio', $input)) {
        $bio = trim((string) $input['bio']);
        if (text_length($bio) > 500) {
            api_error('invalid_bio', 'Tiểu sử không được vượt quá 500 ký tự.', 422);
        }
        $fields[] = 'bio = :bio';
        $params['bio'] = $bio;
    }
    if ($fields) {
        $statement = db()->prepare('UPDATE users SET ' . implode(', ', $fields) . ' WHERE id = :id');
        $statement->execute($params);
    }
    $statement = db()->prepare('SELECT id, display_name, email, avatar_url, bio, created_at FROM users WHERE id = :id');
    $statement->execute(['id' => $user['id']]);
    json_response(['data' => $statement->fetch()]);
}

function api_register_device(): void
{
    $user = authenticated_user();
    $input = json_body();
    $token = trim((string) ($input['expo_push_token'] ?? ''));
    if (preg_match('/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{8,200}\]$/', $token) !== 1) {
        api_error('invalid_push_token', 'Expo push token không hợp lệ.', 422);
    }
    $platform = (string) ($input['platform'] ?? 'unknown');
    if (!in_array($platform, ['ios', 'android', 'web', 'unknown'], true)) {
        api_error('invalid_platform', 'Nền tảng thiết bị không hợp lệ.', 422);
    }
    $deviceName = trim((string) ($input['device_name'] ?? ''));
    if (text_length($deviceName) > 120) {
        api_error('invalid_device_name', 'Tên thiết bị không được vượt quá 120 ký tự.', 422);
    }
    $statement = db()->prepare(
        'INSERT INTO user_devices (user_id, expo_push_token, platform, device_name)
         VALUES (:user_id, :token, :platform, :device_name)
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), platform = VALUES(platform),
           device_name = VALUES(device_name), last_seen_at = UTC_TIMESTAMP()'
    );
    $statement->execute([
        'user_id' => $user['id'],
        'token' => $token,
        'platform' => $platform,
        'device_name' => $deviceName === '' ? null : $deviceName,
    ]);
    json_response(['data' => ['registered' => true]], 201);
}

function api_sync_movie_metadata(): void
{
    enforce_auth_rate_limit('movie-sync', 120, 15);
    $contentLength = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($contentLength > 1024 * 1024) {
        api_error('payload_too_large', 'Tổng dữ liệu đồng bộ tối đa 1 MB mỗi lần.', 413);
    }
    $input = json_body();
    $items = $input['movies'] ?? null;
    if (!is_array($items) || !$items || count($items) > 250) {
        api_error('invalid_movies', 'movies cần có từ 1 đến 250 phim.', 422);
    }

    $insert = db()->prepare(
        'INSERT IGNORE INTO movies
          (slug, title, original_title, poster_url, year, description, source, source_id, metadata_json, is_published)
         VALUES
          (:slug, :title, :original_title, :poster_url, :year, :description, "app-sync", :source_id, :metadata_json, 1)'
    );
    $added = 0;
    $existing = 0;
    $invalid = 0;
    $pdo = db();
    $pdo->beginTransaction();
    try {
        foreach ($items as $item) {
            if (!is_array($item)) {
                $invalid++;
                continue;
            }
            $slugValue = $item['slug'] ?? $item['code'] ?? '';
            $titleValue = $item['title'] ?? $item['name'] ?? '';
            if (!is_scalar($slugValue) || !is_scalar($titleValue)) {
                $invalid++;
                continue;
            }
            $slug = strtolower(trim((string) $slugValue));
            $title = trim((string) $titleValue);
            if (
                preg_match('/^[a-z0-9][a-z0-9-]{0,179}$/', $slug) !== 1
                || $title === ''
                || text_length($title) > 240
            ) {
                $invalid++;
                continue;
            }

            $originalValue = $item['original_title'] ?? $item['origin_name'] ?? '';
            $posterValue = $item['poster_url'] ?? $item['image'] ?? '';
            $descriptionValue = $item['description'] ?? '';
            $yearValue = $item['year'] ?? '';
            if (!is_scalar($originalValue) || !is_scalar($posterValue) || !is_scalar($descriptionValue) || !is_scalar($yearValue)) {
                $invalid++;
                continue;
            }
            $originalTitle = trim((string) $originalValue);
            $posterUrl = trim((string) $posterValue);
            $description = trim((string) $descriptionValue);
            $yearText = trim((string) $yearValue);
            $year = $yearText === '' ? null : filter_var($yearText, FILTER_VALIDATE_INT, [
                'options' => ['min_range' => 1888, 'max_range' => (int) gmdate('Y') + 5],
            ]);
            if (
                text_length($originalTitle) > 240
                || text_length($description) > 20000
                || ($posterUrl !== '' && (!valid_http_url($posterUrl) || strlen($posterUrl) > 1000))
                || ($yearText !== '' && $year === false)
            ) {
                $invalid++;
                continue;
            }

            $metadata = [];
            $providedMetadata = $item['metadata'] ?? [];
            if (is_array($providedMetadata)) {
                foreach (['duration', 'rating', 'chapter', 'director', 'cast', 'type', 'category', 'country'] as $key) {
                    if (isset($providedMetadata[$key]) && is_scalar($providedMetadata[$key])) {
                        $metadata[$key] = text_substr(trim((string) $providedMetadata[$key]), 0, 1000);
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
            if ($insert->rowCount() > 0) {
                $added++;
            } else {
                $existing++;
            }
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
    json_response(['data' => ['added' => $added, 'existing' => $existing, 'invalid' => $invalid]], 201);
}

function api_import_ghien_vietnam_movies(): void
{
    enforce_auth_rate_limit('ghien-vietnam-import', 40, 15);
    if (!function_exists('curl_init')) {
        api_error('curl_unavailable', 'Máy chủ chưa bật PHP cURL để lấy dữ liệu GhienPhimz.', 503);
    }

    $input = json_body();
    $limit = filter_var($input['limit'] ?? 5, FILTER_VALIDATE_INT);
    if ($limit === false || $limit < 1 || $limit > 20) {
        api_error('invalid_limit', 'Số phim cần thêm phải từ 1 đến 20.', 422);
    }

    $fetchGhienMovies = static function (array $request): array {
        $curl = curl_init('https://ghienphimz.lat/webapi/index');
        if ($curl === false) {
            throw new RuntimeException('Không thể khởi tạo kết nối tới GhienPhimz.');
        }
        curl_setopt_array($curl, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode($request, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_HTTPHEADER => ['Accept: application/json', 'Content-Type: application/json'],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_USERAGENT => 'CineFree Catalog Import/1.0',
        ]);
        $response = curl_exec($curl);
        $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        $error = curl_error($curl);
        curl_close($curl);
        if (!is_string($response) || $status < 200 || $status >= 300) {
            throw new RuntimeException('GhienPhimz trả HTTP ' . $status . ($error === '' ? '' : ': ' . $error));
        }
        $movies = json_decode($response, true);
        if (!is_array($movies)) {
            throw new RuntimeException('API GhienPhimz trả về JSON không hợp lệ.');
        }
        return $movies;
    };

    try {
        $categoryMovies = $fetchGhienMovies([
            'actionType' => 'getFilterArticle',
            'filter' => '98bacz79e816',
            'limit' => 1000,
            'personal' => '',
            'lightweight' => true,
        ]);
        $keywordMovies = $fetchGhienMovies([
            'actionType' => 'searchArticleByKeyword',
            'q' => 'phim viet nam',
            'limit' => 100,
        ]);
    } catch (Throwable $error) {
        error_log('GhienPhimz import source error: ' . $error->getMessage());
        api_error('source_unavailable', 'Không lấy được danh sách phim Việt Nam từ API GhienPhimz.', 502);
    }

    $sourceMoviesBySlug = [];
    foreach ($categoryMovies as $sourceMovie) {
        if (!is_array($sourceMovie)) {
            continue;
        }
        $slug = strtolower(trim((string) ($sourceMovie['article_code'] ?? '')));
        if ($slug !== '') {
            $sourceMoviesBySlug[$slug] = $sourceMovie;
        }
    }
    foreach ($keywordMovies as $sourceMovie) {
        if (!is_array($sourceMovie)) {
            continue;
        }
        $slug = strtolower(trim((string) ($sourceMovie['article_code'] ?? '')));
        $title = normalize_import_text((string) ($sourceMovie['article_title'] ?? ''));
        if (
            $slug !== ''
            && (strpos($title, 'phim viet nam') !== false || strpos($title, 'phim viet') !== false || strpos($slug, 'viet-nam') !== false)
        ) {
            $sourceMoviesBySlug[$slug] = $sourceMovie;
        }
    }
    $sourceMovies = array_values($sourceMoviesBySlug);
    shuffle($sourceMovies);

    $pdo = db();
    $find = $pdo->prepare('SELECT id FROM movies WHERE slug = :slug OR title = :title LIMIT 1');
    $insert = $pdo->prepare(
        'INSERT IGNORE INTO movies
          (slug, title, original_title, poster_url, year, description, source, source_id, metadata_json, is_published)
         VALUES
          (:slug, :title, NULL, :poster_url, :year, NULL, "ghienphimz", :source_id, :metadata_json, 1)'
    );
    $added = 0;
    $existing = 0;
    $importedMovies = [];
    $pdo->beginTransaction();
    try {
        foreach ($sourceMovies as $sourceMovie) {
            if ($added >= $limit) {
                break;
            }
            if (!is_array($sourceMovie)) {
                continue;
            }
            $slugValue = $sourceMovie['article_code'] ?? '';
            $titleValue = $sourceMovie['article_title'] ?? '';
            $posterValue = $sourceMovie['article_image'] ?? '';
            if (!is_scalar($slugValue) || !is_scalar($titleValue) || !is_scalar($posterValue)) {
                continue;
            }
            $slug = strtolower(trim((string) $slugValue));
            $sourceTitle = trim(strip_tags((string) $titleValue));
            $posterUrl = trim((string) $posterValue);
            if (
                preg_match('/^[a-z0-9][a-z0-9-]{0,179}$/', $slug) !== 1
                || $sourceTitle === ''
                || text_length($sourceTitle) > 240
                || ($posterUrl !== '' && (!valid_http_url($posterUrl) || strlen($posterUrl) > 1000))
            ) {
                continue;
            }
            $year = null;
            if (preg_match('/\\b((?:18|19|20|21)\\d{2})\\b/', $sourceTitle, $yearMatch) === 1) {
                $candidateYear = (int) $yearMatch[1];
                if ($candidateYear >= 1888 && $candidateYear <= (int) gmdate('Y') + 5) {
                    $year = $candidateYear;
                }
            }
            $title = preg_replace('/\\s*-\\s*phim\\s+vi[eệ]t\\s+nam\\s*/iu', ' ', $sourceTitle) ?? $sourceTitle;
            if ($year !== null) {
                $title = preg_replace('/\\s*\\(?\\b' . preg_quote((string) $year, '/') . '\\b\\)?/u', '', $title) ?? $title;
            }
            $title = trim(preg_replace('/\\s*[-–|]\\s*[0-9]+(?:[,.][0-9]+)?\\s*$/u', '', $title) ?? $title);
            $title = trim(preg_replace('/\\s+/u', ' ', $title) ?? $title);
            if ($title === '') {
                $title = $sourceTitle;
            }

            $find->execute(['slug' => $slug, 'title' => $title]);
            if ($find->fetch()) {
                $existing++;
                continue;
            }
            $metadata = json_encode(
                ['category' => 'Phim Việt Nam', 'country' => 'Việt Nam'],
                JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
            ) ?: '{}';
            $insert->execute([
                'slug' => $slug,
                'title' => $title,
                'poster_url' => $posterUrl === '' ? null : $posterUrl,
                'year' => $year,
                'source_id' => $slug,
                'metadata_json' => $metadata,
            ]);
            if ($insert->rowCount() > 0) {
                $added++;
                $importedMovies[] = [
                    'slug' => $slug,
                    'title' => $title,
                    'original_title' => '',
                    'poster_url' => $posterUrl,
                    'year' => $year === null ? '' : (string) $year,
                    'description' => '',
                    'metadata' => ['category' => 'Phim Việt Nam', 'country' => 'Việt Nam'],
                ];
            } else {
                $existing++;
            }
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        error_log('GhienPhimz import database error: ' . $error->getMessage());
        api_error('catalog_write_failed', 'Không thể lưu phim Việt Nam vào database. Hãy kiểm tra schema và quyền ghi của database.', 500);
    }

    json_response(['data' => [
        'added' => $added,
        'existing' => $existing,
        'available' => count($sourceMovies),
        'movies' => $importedMovies,
    ]], $added > 0 ? 201 : 200);
}

function normalize_import_text(string $value): string
{
    $value = function_exists('mb_strtolower') ? mb_strtolower($value, 'UTF-8') : strtolower($value);
    if (function_exists('iconv')) {
        $normalized = iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $value);
        if (is_string($normalized)) {
            $value = $normalized;
        }
    }
    return strtolower(preg_replace('/[^a-z0-9]+/', ' ', $value) ?? '');
}

function api_list_movies(): void
{
    $pageValue = filter_var($_GET['page'] ?? 1, FILTER_VALIDATE_INT);
    if ($pageValue === false || $pageValue < 1 || $pageValue > 1000000) {
        api_error('invalid_page', 'Trang cần là số nguyên từ 1 đến 1000000.', 422);
    }
    $page = $pageValue;
    $limit = min(100, max(1, (int) ($_GET['limit'] ?? 24)));
    $query = trim((string) ($_GET['q'] ?? ''));
    if (text_length($query) > 100) {
        api_error('query_too_long', 'Từ khóa tìm kiếm tối đa 100 ký tự.', 422);
    }
    record_catalog_visit('catalog');
    $where = 'is_published = 1';
    $params = [];
    if ($query !== '') {
        $where .= ' AND (title LIKE :title_query OR original_title LIKE :original_query OR slug LIKE :slug_query)';
        $escapedQuery = '%' . addcslashes($query, '%_\\') . '%';
        $params['title_query'] = $escapedQuery;
        $params['original_query'] = $escapedQuery;
        $params['slug_query'] = $escapedQuery;
    }
    $pdo = db();
    $count = $pdo->prepare('SELECT COUNT(*) FROM movies WHERE ' . $where);
    $count->execute($params);
    $total = (int) $count->fetchColumn();
    $statement = $pdo->prepare(
        'SELECT id, slug, title, original_title, poster_url, year, description, source, metadata_json, updated_at
         FROM movies WHERE ' . $where . ' ORDER BY updated_at DESC, id DESC
         LIMIT :limit OFFSET :offset'
    );
    foreach ($params as $key => $value) {
        $statement->bindValue(':' . $key, $value, PDO::PARAM_STR);
    }
    $statement->bindValue(':limit', $limit, PDO::PARAM_INT);
    $statement->bindValue(':offset', ($page - 1) * $limit, PDO::PARAM_INT);
    $statement->execute();
    json_response([
        'data' => array_map('serialize_movie', $statement->fetchAll()),
        'meta' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'pages' => (int) ceil($total / $limit)],
    ]);
}

function api_get_movie(string $slug): void
{
    $statement = db()->prepare(
        'SELECT id, slug, title, original_title, poster_url, year, description, source, metadata_json, updated_at
         FROM movies WHERE slug = :slug AND is_published = 1 LIMIT 1'
    );
    $statement->execute(['slug' => $slug]);
    $movie = $statement->fetch();
    if (!$movie) {
        api_error('movie_not_found', 'Không tìm thấy phim.', 404);
    }
    record_catalog_visit('movie:' . (int) $movie['id']);
    json_response(['data' => serialize_movie($movie)]);
}

function record_catalog_visit(string $pageKey): void
{
    $statement = db()->prepare(
        'INSERT IGNORE INTO catalog_visit_events (event_date, page_key, visitor_hash)
         VALUES (UTC_DATE(), :page_key, :visitor_hash)'
    );
    $statement->execute([
        'page_key' => $pageKey,
        'visitor_hash' => request_ip_key(),
    ]);
}

function serialize_movie(array $movie): array
{
    if (isset($movie['metadata_json']) && is_string($movie['metadata_json'])) {
        $movie['metadata'] = json_decode($movie['metadata_json'], true) ?: new stdClass();
    } else {
        $movie['metadata'] = new stdClass();
    }
    unset($movie['metadata_json']);
    return $movie;
}
