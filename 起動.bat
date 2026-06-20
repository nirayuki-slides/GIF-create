@echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo 依存が未インストールです。先に「初回セットアップ.bat」を実行してください。
  pause
  goto :end
)

echo GIF作成ツールを起動します... ブラウザが自動で開きます。
echo 終了するにはこのウィンドウで Ctrl+C を押すか、ウィンドウを閉じてください。
start "" /b cmd /c "timeout /t 2 >nul & start """" http://localhost:5174"
call npm start

:end
endlocal
