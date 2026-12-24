@echo off
rem Runs install.ps1 even where PowerShell scripts are not allowed to start by double-click.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
pause
