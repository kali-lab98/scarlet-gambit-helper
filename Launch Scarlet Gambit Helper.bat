@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"
title Scarlet Gambit Helper — Desktop Companion

echo ========================================================
echo   Scarlet Gambit Helper — Desktop Companion (Phase 4)
echo ========================================================

REM 1. Build dist\index.html if missing (falls back cleanly to standalone HTML if Node is unavailable)
if not exist "dist\index.html" (
    where npm.cmd >nul 2>&1
    if !errorlevel! equ 0 (
        if not exist "node_modules" (
            echo [Setup] Installing frontend dependencies...
            call npm.cmd install
            if !errorlevel! neq 0 (
                echo [Warn] npm install failed; continuing with standalone Scarlet Gambit Helper.html fallback.
            )
        )
        if exist "node_modules" (
            echo [Build] Building companion bundle ^(dist\index.html^)...
            call npm.cmd run build
            if !errorlevel! neq 0 (
                echo [Warn] Build failed; continuing with standalone Scarlet Gambit Helper.html fallback.
            )
        )
    ) else (
        echo [Info] Node.js not found; desktop host will serve Scarlet Gambit Helper.html directly.
    )
)

REM 2. Create Python venv and install desktop requirements if missing
if not exist "desktop\.venv\Scripts\python.exe" (
    echo [Setup] Creating Python virtual environment in desktop\.venv...
    where py >nul 2>&1
    if !errorlevel! equ 0 (
        py -3 -m venv desktop\.venv
    ) else (
        python -m venv desktop\.venv
    )
    if !errorlevel! neq 0 (
        echo [Error] Could not create Python virtual environment. Please install Python 3.11+ and retry.
        pause
        exit /b 1
    )
    echo [Setup] Installing desktop host dependencies...
    desktop\.venv\Scripts\python.exe -m pip install --upgrade pip
    desktop\.venv\Scripts\python.exe -m pip install -r desktop\requirements.txt
    if !errorlevel! neq 0 (
        echo [Error] Failed to install desktop\requirements.txt.
        pause
        exit /b 1
    )
)

REM 3. Start the native desktop host + click-through overlay + companion UI
echo [Launch] Starting Scarlet Gambit Helper Desktop Host...
desktop\.venv\Scripts\python.exe -m desktop.main %*
set EXIT_CODE=%errorlevel%
if not "%EXIT_CODE%"=="0" (
    echo.
    echo [Error] Desktop host exited with code %EXIT_CODE%.
    pause
)
exit /b %EXIT_CODE%
