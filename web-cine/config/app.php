<?php
declare(strict_types=1);

$localConfig = __DIR__ . '/local.php';
$dotenvPath = dirname(__DIR__) . '/.env';
$runtimeEnvironment = getenv();
$runtimeEnvironment = is_array($runtimeEnvironment) ? $runtimeEnvironment : [];
if (is_file($dotenvPath) && is_readable($dotenvPath)) {
    foreach (file($dotenvPath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
        $line = trim($line);
        if ($line === '' || strpos($line, '#') === 0 || strpos($line, '=') === false) {
            continue;
        }
        [$key, $value] = explode('=', $line, 2);
        $key = trim($key);
        $value = trim($value);
        if (preg_match('/^[A-Z][A-Z0-9_]*$/', $key) === 1 && getenv($key) === false) {
            if (strlen($value) >= 2 && (($value[0] === '"' && $value[-1] === '"') || ($value[0] === "'" && $value[-1] === "'"))) {
                $value = substr($value, 1, -1);
            }
            putenv($key . '=' . $value);
        }
    }
}
if (is_file($localConfig)) {
    $local = require $localConfig;
    if (is_array($local)) {
        foreach ($local as $key => $value) {
            if (
                is_string($key)
                && is_scalar($value)
                && preg_match('/^[A-Z][A-Z0-9_]*$/', $key) === 1
                && !array_key_exists($key, $runtimeEnvironment)
            ) {
                putenv($key . '=' . (string) $value);
            }
        }
    }
}

function env_value(string $key, ?string $default = null): ?string
{
    $value = getenv($key);
    return $value === false ? $default : $value;
}

function app_config(): array
{
    $basePath = trim((string) env_value('APP_BASE_PATH', ''), '/');
    return [
        'environment' => env_value('APP_ENV', 'production'),
        'url' => rtrim((string) env_value('APP_URL', ''), '/'),
        'base_path' => $basePath === '' ? '' : '/' . $basePath,
        'key' => (string) env_value('APP_KEY', ''),
        'allowed_origin' => trim((string) env_value('APP_ALLOWED_ORIGIN', ''), '/'),
        'database' => [
            'host' => env_value('DB_HOST', 'localhost'),
            'port' => env_value('DB_PORT', '3306'),
            'name' => env_value('DB_NAME', ''),
            'user' => env_value('DB_USER', ''),
            'password' => env_value('DB_PASSWORD', ''),
        ],
        'session_name' => env_value('SESSION_NAME', 'cinefree_admin'),
        'session_secure' => env_value('SESSION_SECURE_COOKIE', '1') === '1',
    ];
}
