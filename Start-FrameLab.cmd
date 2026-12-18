@echo off
setlocal
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.10+ is required. Add Python to PATH, then try again.
  pause
  exit /b 1
)
echo FrameLab local address: http://127.0.0.1:18765/
echo Keep this window open while using FrameLab. Press Ctrl+C to stop.
python -B "%~dp0app.py"
if errorlevel 1 pause
