<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/src/Support.php';
require_once dirname(__DIR__) . '/src/Database.php';

function crawler_log(string $message): void
{
    fwrite(STDOUT, '[' . gmdate('Y-m-d H:i:s') . ' UTC] ' . $message . PHP_EOL);
}

function fetch_crawler_page(int $page): array
{
    if (!function_exists('curl_init')) {
        throw new RuntimeException('PHP cURL extension is required for catalog crawling.');
    }
    $url = 'https://phimapi.com/v1/api/danh-sach/phim-moi-cap-nhat?page=' . $page . '&limit=1';
    $curl = curl_init($url);
    if ($curl === false) {
        throw new RuntimeException('Could not initialize the catalog API request.');
    }
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT => 15,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
        CURLOPT_USERAGENT => 'CineFreeCatalogSync/1.0',
    ]);
    $body = curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $error = curl_error($curl);
    curl_close($curl);
    if ($body === false || $status < 200 || $status >= 300) {
        throw new RuntimeException('Catalog provider request failed: ' . ($error ?: 'HTTP ' . $status));
    }
    $payload = json_decode($body, true);
    if (!is_array($payload) || !is_array($payload['data']['items'] ?? null)) {
        throw new RuntimeException('Catalog provider returned an unsupported response.');
    }
    $pagination = $payload['data']['params']['pagination'] ?? [];
    return [
        'items' => $payload['data']['items'],
        'total_pages' => max(1, (int) ($pagination['totalPages'] ?? 1)),
    ];
}

function crawler_names($items): string
{
    if (!is_array($items)) {
        return '';
    }
    $names = [];
    foreach ($items as $item) {
        if (is_array($item) && isset($item['name']) && is_scalar($item['name'])) {
            $names[] = trim((string) $item['name']);
        }
    }
    return text_substr(implode(', ', array_filter($names)), 0, 1000);
}

$pdo = db();
$lock = $pdo->query("SELECT GET_LOCK('cinefree_movie_catalog_crawler', 0)")->fetchColumn();
if ((int) $lock !== 1) {
    crawler_log('Another crawler process is already running; skipped.');
    exit(0);
}

try {
    $state = $pdo->query('SELECT next_page, last_run_at FROM movie_crawler_state WHERE id = 1')->fetch();
    if (!$state) {
        throw new RuntimeException('Crawler state table is missing. Import database/migrations/001_movie_crawler_state.sql first.');
    }
    if (!empty($state['last_run_at'])) {
        $lastRun = strtotime((string) $state['last_run_at'] . ' UTC');
        if ($lastRun !== false && $lastRun > time() - 285) {
            crawler_log('Five-minute interval has not elapsed; skipped.');
            exit(0);
        }
    }
    $pdo->exec('DELETE FROM catalog_visit_events WHERE event_date < UTC_DATE() - INTERVAL 90 DAY');

    $page = max(1, (int) $state['next_page']);
    $insert = $pdo->prepare(
        'INSERT IGNORE INTO movies
          (slug, title, original_title, poster_url, year, description, source, source_id, metadata_json, is_published)
         VALUES
          (:slug, :title, :original_title, :poster_url, :year, NULL, "phimapi-auto", :source_id, :metadata_json, 1)'
    );
    $addedMovie = null;
    $nextPage = $page;
    $totalPages = 1;
    for ($attempt = 0; $attempt < 50; $attempt++) {
        $result = fetch_crawler_page($page);
        $totalPages = $result['total_pages'];
        $item = $result['items'][0] ?? null;
        $nextPage = $page >= $totalPages ? 1 : $page + 1;
        if (!is_array($item)) {
            $page = $nextPage;
            break;
        }

        $slug = strtolower(trim((string) ($item['slug'] ?? '')));
        $title = trim((string) ($item['name'] ?? ''));
        if (
            preg_match('/^[a-z0-9][a-z0-9-]{0,179}$/', $slug) !== 1
            || $title === ''
            || text_length($title) > 240
        ) {
            $page = $nextPage;
            continue;
        }

        $poster = (string) ($item['poster_url'] ?? $item['thumb_url'] ?? '');
        if ($poster !== '' && !preg_match('#^https?://#i', $poster)) {
            $poster = 'https://phimimg.com/' . ltrim($poster, '/');
        }
        if ($poster !== '' && (!valid_http_url($poster) || strlen($poster) > 1000)) {
            $poster = '';
        }
        $yearValue = filter_var($item['year'] ?? null, FILTER_VALIDATE_INT, [
            'options' => ['min_range' => 1888, 'max_range' => (int) gmdate('Y') + 5],
        ]);
        $metadata = [
            'duration' => text_substr((string) ($item['time'] ?? ''), 0, 1000),
            'rating' => text_substr((string) ($item['tmdb']['vote_average'] ?? ''), 0, 1000),
            'chapter' => text_substr((string) ($item['episode_current'] ?? ''), 0, 1000),
            'type' => text_substr((string) ($item['type'] ?? ''), 0, 1000),
            'category' => crawler_names($item['category'] ?? []),
            'country' => crawler_names($item['country'] ?? []),
        ];
        $metadata = array_filter($metadata, static fn (string $value): bool => $value !== '');
        $insert->execute([
            'slug' => $slug,
            'title' => $title,
            'original_title' => isset($item['origin_name']) ? text_substr((string) $item['origin_name'], 0, 240) : null,
            'poster_url' => $poster !== '' ? $poster : null,
            'year' => $yearValue === false ? null : $yearValue,
            'source_id' => text_substr((string) ($item['_id'] ?? $slug), 0, 180),
            'metadata_json' => $metadata ? json_encode($metadata, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null,
        ]);
        if ($insert->rowCount() > 0) {
            $addedMovie = ['slug' => $slug, 'title' => $title];
            break;
        }
        $page = $nextPage;
    }

    $pdo->beginTransaction();
    try {
        $update = $pdo->prepare(
            'UPDATE movie_crawler_state SET next_page = :next_page, last_run_at = UTC_TIMESTAMP() WHERE id = 1'
        );
        $update->execute(['next_page' => $addedMovie ? $nextPage : $page]);
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
    if ($addedMovie) {
        crawler_log('Added metadata: ' . $addedMovie['title'] . ' (' . $addedMovie['slug'] . ').');
    } else {
        crawler_log('No unseen movie found in the scanned pages; next cursor ' . $page . ' of ' . $totalPages . '.');
    }
} catch (Throwable $error) {
    error_log('CineFree catalog crawler failed: ' . $error->getMessage());
    fwrite(STDERR, 'CineFree catalog crawler failed: ' . $error->getMessage() . PHP_EOL);
    exit(1);
} finally {
    $pdo->query("SELECT RELEASE_LOCK('cinefree_movie_catalog_crawler')");
}
