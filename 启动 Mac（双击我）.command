#!/bin/bash
# 双击启动：先起本地服务器，再自动开浏览器。
# 必须是 http://localhost 才能用摄像头，直接双击 index.html 是打不开摄像头的。

cd "$(dirname "$0")" || exit 1

# command -v 找到的 python 有可能是坏的（只剩个壳），所以真跑一句再算数
have_py() {
  command -v "$1" >/dev/null 2>&1 || return 1
  "$1" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 7) else 1)' >/dev/null 2>&1
}

if have_py python3; then exec python3 serve.py; fi
if have_py python;  then exec python  serve.py; fi

cat <<'EOF'

没有找到可用的 python3，网页服务没起来。

在「终端」里执行这一句，装好后再双击本文件：
    xcode-select --install

这是苹果自带的命令行工具，装一次就行。
EOF
read -n 1 -s -r -p "按任意键关闭…"
echo
