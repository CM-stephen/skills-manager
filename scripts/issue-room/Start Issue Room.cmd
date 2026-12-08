@echo off
cd /d "%~dp0..\.."
call npm.cmd run issue-room
if errorlevel 1 pause
