<?php
declare(strict_types=1);

function send_expo_push(array $tokens, string $title, string $body, array $data = []): array
{
    $tokens = array_values(array_unique(array_filter($tokens, static fn ($token) => is_string($token) && $token !== '')));
    if (!$tokens) {
        return ['sent' => 0, 'invalid' => 0, 'warning' => 'Chưa có thiết bị đăng ký nhận thông báo.'];
    }
    if (!function_exists('curl_init')) {
        return ['sent' => 0, 'invalid' => 0, 'warning' => 'Hosting chưa bật PHP cURL nên chưa gửi được push.'];
    }

    $sent = 0;
    $invalidTokens = [];
    foreach (array_chunk($tokens, 100) as $chunk) {
        $messages = array_map(static fn (string $token) => [
            'to' => $token,
            'title' => text_substr($title, 0, 120),
            'body' => text_substr($body, 0, 1000),
            'sound' => 'default',
            'data' => $data,
        ], $chunk);
        $curl = curl_init('https://exp.host/--/api/v2/push/send');
        if ($curl === false) {
            return ['sent' => $sent, 'invalid' => count($invalidTokens), 'warning' => 'Không thể khởi tạo kết nối gửi thông báo.'];
        }
        curl_setopt_array($curl, [
            CURLOPT_POST => true,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HTTPHEADER => ['Accept: application/json', 'Content-Type: application/json'],
            CURLOPT_POSTFIELDS => json_encode($messages, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 15,
        ]);
        $responseBody = curl_exec($curl);
        $curlError = curl_error($curl);
        $statusCode = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        curl_close($curl);
        if ($responseBody === false || $statusCode < 200 || $statusCode >= 300) {
            error_log('CineFree Expo push transport error: ' . ($curlError ?: 'HTTP ' . $statusCode));
            return ['sent' => $sent, 'invalid' => count($invalidTokens), 'warning' => 'Dịch vụ push tạm thời không phản hồi. Thông báo vẫn đã được lưu trên hệ thống.'];
        }
        $decoded = json_decode($responseBody, true);
        if (!is_array($decoded) || !is_array($decoded['data'] ?? null)) {
            error_log('CineFree Expo push returned an invalid response.');
            return ['sent' => $sent, 'invalid' => count($invalidTokens), 'warning' => 'Phản hồi dịch vụ push không hợp lệ.'];
        }
        foreach ($decoded['data'] as $index => $ticket) {
            if (($ticket['status'] ?? '') === 'ok') {
                $sent++;
            } elseif (($ticket['details']['error'] ?? '') === 'DeviceNotRegistered' && isset($chunk[$index])) {
                $invalidTokens[] = $chunk[$index];
            } else {
                error_log('CineFree Expo push ticket error: ' . (string) ($ticket['message'] ?? 'unknown'));
            }
        }
    }

    if ($invalidTokens) {
        $placeholders = implode(',', array_fill(0, count($invalidTokens), '?'));
        $statement = db()->prepare('DELETE FROM user_devices WHERE expo_push_token IN (' . $placeholders . ')');
        $statement->execute($invalidTokens);
    }
    return ['sent' => $sent, 'invalid' => count($invalidTokens), 'warning' => null];
}

function write_admin_audit(int $adminId, string $action, string $entityType, ?int $entityId, array $details = []): void
{
    $statement = db()->prepare(
        'INSERT INTO admin_audit_logs (admin_id, action, entity_type, entity_id, details_json)
         VALUES (:admin_id, :action, :entity_type, :entity_id, :details_json)'
    );
    $statement->execute([
        'admin_id' => $adminId,
        'action' => $action,
        'entity_type' => $entityType,
        'entity_id' => $entityId,
        'details_json' => $details ? json_encode($details, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
    ]);
}
