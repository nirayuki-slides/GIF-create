@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   GIF作成ツール - 初回セットアップ
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [エラー] Node.js が見つかりません。
  echo   https://nodejs.org/ から LTS 版をインストールしてください。
  pause
  goto :end
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [警告] ffmpeg が見つかりません。GIF変換には ffmpeg が必要です。
  echo   インストール例: winget install Gyan.FFmpeg
  echo   ※ 入れずに進めることもできますが、変換時にエラーになります。
  echo.
)

echo 依存パッケージをインストールしています...
call npm install
if errorlevel 1 (
  echo [エラー] npm install に失敗しました。
  pause
  goto :end
)

echo.
echo セットアップ完了。次回からは「起動.bat」をダブルクリックしてください。
echo.
choice /c YN /m "今すぐ起動しますか？ (Y=はい / N=いいえ)"
if errorlevel 2 goto :end

start "" /b cmd /c "timeout /t 2 >nul & start """" http://localhost:5174"
call npm start

:end
endlocal
