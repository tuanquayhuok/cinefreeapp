<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/src/Support.php';
require_once dirname(__DIR__) . '/src/Database.php';
require_once dirname(__DIR__) . '/src/Auth.php';
require_once dirname(__DIR__) . '/src/Push.php';
require_once dirname(__DIR__) . '/src/Api.php';
require_once dirname(__DIR__) . '/src/Admin.php';

$config = app_config();
if (strlen($config['key']) < 32) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'CineFree chưa được cấu hình APP_KEY đủ mạnh.';
    exit;
}

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https';
if ($config['session_secure'] && !$isHttps && $config['environment'] === 'production') {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Trang quản trị yêu cầu HTTPS. Hãy bật SSL cho domain trước khi sử dụng.';
    exit;
}

header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: strict-origin-when-cross-origin');
header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
header("Content-Security-Policy: default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
session_name((string) $config['session_name']);
session_set_cookie_params([
    'lifetime' => 0,
    'path' => $config['base_path'] === '' ? '/' : $config['base_path'],
    'secure' => $config['session_secure'],
    'httponly' => true,
    'samesite' => 'Lax',
]);
ini_set('session.use_strict_mode', '1');
session_start();

$requestUri = (string) ($_SERVER['REQUEST_URI'] ?? '/');
$path = rawurldecode((string) parse_url($requestUri, PHP_URL_PATH));
$basePath = $config['base_path'];
if ($basePath !== '' && ($path === $basePath || strpos($path, $basePath . '/') === 0)) {
    $path = substr($path, strlen($basePath));
}
$path = '/' . trim($path, '/');
if ($path === '//') {
    $path = '/';
}
$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));

try {
    if (strpos($path, '/api/') === 0) {
        handle_api_request($method, $path);
    }
    if (strpos($path, '/admin') === 0) {
        handle_admin_request($method, $path);
    }
    if ($method === 'GET' && $path === '/') {
        redirect_to('/admin/login');
    }
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Not Found';
} catch (Throwable $error) {
    error_log('CineFree backend error: ' . $error->getMessage());
    if (strpos($path, '/api/') === 0) {
        json_response(['error' => 'internal_error', 'message' => 'Máy chủ gặp lỗi. Vui lòng thử lại sau.'], 500);
    }
    http_response_code(500);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><html lang="vi"><meta charset="utf-8"><title>Lỗi máy chủ</title><body><h1>Không thể tải trang</h1><p>Máy chủ gặp lỗi. Vui lòng kiểm tra log và cấu hình database.</p></body></html>';
}
