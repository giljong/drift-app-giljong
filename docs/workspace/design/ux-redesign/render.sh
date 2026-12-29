#!/bin/sh
# 설계 이미지를 다시 만든다: sh render.sh (Edge 또는 Chrome 경로를 BROWSER로 준다)
cd "$(dirname "$0")" || exit 1
here="$(pwd -W 2>/dev/null || pwd)"
i=0
for s in new-chat new-chat-mode new-chat-settings review home project-settings usage mobile; do
  i=$((i + 1)); w=1100; [ $s = mobile ] && w=760
  "$BROWSER" --headless=new --disable-gpu --hide-scrollbars --user-data-dir="${TMPDIR:-/tmp}/drift-wire-$s" --window-size=$w,820 --screenshot="$here/$i-$s.png" "file:///$here/wireframes.html#$s" >/dev/null 2>&1 &
done
wait
