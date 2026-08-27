@echo off
chcp 65001 >nul
title Crit ^& Combat - DragonSword
cd /d "%~dp0"
if not exist node_modules ( echo Ставлю зависимости... && npm install )
node server.js
pause
