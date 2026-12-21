#!/usr/bin/env bash
# ------------------------------------------------------------------
# CineFree — đẩy code lên GitHub và kích hoạt build IPA bằng GitHub Actions
#
# Cách dùng (máy có git):
#   bash push-and-build.sh https://github.com/<user>/<repo>.git
#
# Nếu repo đã có sẵn nội dung (README...) thì script vẫn đẩy đè lên main được.
# Build chạy trên server GitHub, ~20-35 phút, sau đó tải .ipa ở tab Releases
# hoặc tab Actions -> Artifacts.
# ------------------------------------------------------------------
set -euo pipefail

REPO_URL="${1:-}"
if [ -z "$REPO_URL" ]; then
  echo "Thiếu URL repo."
  echo "Dùng: bash push-and-build.sh https://github.com/<user>/<repo>.git"
  exit 1
fi

cd "$(dirname "$0")"

if [ ! -f package.json ]; then
  echo "Không thấy package.json — chạy script này trong thư mục project."
  exit 1
fi

# Không đẩy node_modules lên (nặng + GitHub Actions tự cài lại)
if [ ! -f .gitignore ] || ! grep -q "node_modules" .gitignore; then
  printf "\nnode_modules/\n.expo/\ndist/\nbuild/\nios/Pods/\n.DS_Store\n" >> .gitignore
fi

if [ ! -d .git ]; then
  git init -q
fi

git add -A
git -c user.name="CineFree Builder" -c user.email="builder@local" \
    commit -m "CineFree 2.1.0 — fix nguồn cào API, player, tách Vietsub/Lồng tiếng" || true

BRANCH="main"
git branch -M "$BRANCH"

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "$REPO_URL"
else
  git remote add origin "$REPO_URL"
fi

echo "→ Đang đẩy code lên $REPO_URL (nhánh $BRANCH)..."
git push -u origin "$BRANCH" --force

echo ""
echo "✅ Đã đẩy code. GitHub Actions sẽ tự chạy workflow 'Build iOS IPA'."
echo "   Theo dõi: $REPO_URL/actions"
echo "   Tải file:  mở tab Releases sau khi build xong (~20-35 phút)."
echo ""
echo "Nếu máy có GitHub CLI (gh) và đã đăng nhập, có thể xem log trực tiếp:"
echo "   gh run watch --repo \$(echo $REPO_URL | sed 's#https://github.com/##; s#\\.git\$##')"
