#!/usr/bin/env bash
# 拉取「仅本地演示」用的厂商车模资产。
#
# 背景：小鹏 G6 的 GLB 来自官方活动页，属于厂商版权资产，因此**不随本仓库分发**
# （见 README「版权说明」）。想复现完整演示（车系下拉里的 g6-official）时，
# 在本机执行一次本脚本即可从官方公开地址取回。
#
# 用法：bash scripts/fetch-demo-vehicles.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/apps/web/public/vehicles/g6"
BASE="https://xps01.xiaopeng.com/event/glb"

mkdir -p "$DEST"

fetch() {
  local name="$1"
  if [ -f "$DEST/$name" ]; then
    echo "已存在，跳过：$name"
    return
  fi
  echo "下载 $name …"
  curl -fL --retry 2 --connect-timeout 15 -o "$DEST/$name" "$BASE/$name"
}

fetch "G6.glb"
fetch "G6_20_wheel.glb"

echo
echo "完成。文件在："
ls -lh "$DEST"
echo
echo "注意：这些是厂商版权资产，仅用于本地演示，不可商用、不可再分发。"
