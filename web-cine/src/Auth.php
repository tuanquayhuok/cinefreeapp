<?php
declare(strict_types=1);

function bearer_token(): string
{
    $header = (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    if (preg_match('/^Bearer\s+([A-Za-z0-9_-]{40,100})$/i', $header, $matches) !== 1) {
        api_error('unauthorized', 'Vui lòng đăng nhập để tiếp tục.', 401);
    }
    return $matches[1];
}

function authenticated_user(): array
{
    $hash = hash('sha256', bearer_token());
    $statement = db()->prepare(
        'SELECT u.id, u.display_name, u.email, u.avatar_url, u.bio, u.status, u.created_at
         FROM user_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = :token_hash AND t.expires_at > UTC_TIMESTAMP()'
    );
    $statement->execute(['token_hash' => $hash]);
    $user = $statement->fetch();
    if (!$user || $user['status'] !== 'active') {
        api_error('unauthorized', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.', 401);
    }
    return $user;
}

function require_admin_page(): array
{
    $adminId = $_SESSION['admin_id'] ?? null;
    if (!is_int($adminId) && !ctype_digit((string) $adminId)) {
        redirect_to('/admin/login');
    }
    $statement = db()->prepare('SELECT id, email, display_name FROM admin_users WHERE id = :id AND status = "active" LIMIT 1');
    $statement->execute(['id' => (int) $adminId]);
    $admin = $statement->fetch();
    if (!$admin) {
        unset($_SESSION['admin_id']);
        redirect_to('/admin/login');
    }
    return $admin;
}

function enforce_auth_rate_limit(string $action, int $maxAttempts = 10, int $windowMinutes = 15): void
{
    $pdo = db();
    $ipHash = request_ip_key();
    $pdo->beginTransaction();
    try {
        $select = $pdo->prepare(
            'SELECT attempts, window_started_at FROM auth_rate_limits
             WHERE ip_hash = :ip_hash AND action = :action FOR UPDATE'
        );
        $select->execute(['ip_hash' => $ipHash, 'action' => $action]);
        $row = $select->fetch();
        $windowSeconds = $windowMinutes * 60;
        if ($row && strtotime((string) $row['window_started_at'] . ' UTC') > time() - $windowSeconds && (int) $row['attempts'] >= $maxAttempts) {
            $pdo->commit();
            api_error('rate_limited', 'Bạn thử quá nhiều lần. Vui lòng đợi rồi thử lại.', 429);
        }

        if (!$row) {
            $insert = $pdo->prepare(
                'INSERT INTO auth_rate_limits (ip_hash, action, attempts, window_started_at)
                 VALUES (:ip_hash, :action, 1, UTC_TIMESTAMP())'
            );
            $insert->execute(['ip_hash' => $ipHash, 'action' => $action]);
        } elseif (strtotime((string) $row['window_started_at'] . ' UTC') <= time() - $windowSeconds) {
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
