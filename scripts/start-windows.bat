@echo off
rem Starts the speech server and the agent server in two windows.
rem Run from anywhere; set up first as in docs/windows.md.
cd /d "%~dp0.."
start "Speech server" .venv\Scripts\python.exe speech\server.py --port 8890
start "Agent server" node server\server.js
