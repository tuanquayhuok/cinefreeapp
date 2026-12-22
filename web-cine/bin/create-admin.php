<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    fwrite(STDERR, "Script này chỉ chạy từ PHP CLI.\n");
    exit(1);
}

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/src/Support.php';
require_once dirname(__DIR__) . '/src/Database.php';

$email = strtolower(trim((string) ($argv[1] ?? '')));
$displayName = trim((string) ($argv[2] ?? ''));
if (filter_var($email, FILTER_VALIDATE_EMAIL) === false || $displayName === '' || text_length($displayName) > 80) {
    fwrite(STDERR, "Cách dùng: php bin/create-admin.php admin@example.com \"Tên quản trị\"\n");
    exit(1);
}

fwrite(STDOUT, "Mật khẩu mới (tối thiểu 12 ký tự): ");
$password = rtrim((string) fgets(STDIN), "\r\n");
if (strlen($password) < 12 || strlen($password) > 200) {
    fwrite(STDERR, "\nMật khẩu cần dài từ 12 đến 200 ký tự.\n");
    exit(1);
}

$statement = db()->prepare(
    'INSERT INTO admin_users (email, display_name, password_hash)
     VALUES (:email, :display_name, :password_hash)'
);
$statement->execute([
    'email' => $email,
    'display_name' => $displayName,
    'password_hash' => password_hash($password, PASSWORD_DEFAULT),
]);
fwrite(STDOUT, "Đã tạo tài khoản quản trị. Hãy xóa/thu hồi tài khoản CLI nếu bạn không còn cần dùng.\n");
