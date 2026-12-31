@echo off
setlocal
set "PATH=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer;%PATH%"
for /f "usebackq tokens=*" %%i in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%i"
if not defined VS (echo Install the VS 2022 Desktop development with C++ tools and Windows 11 SDK. & exit /b 1)
call "%VS%\Common7\Tools\VsDevCmd.bat" -arch=x64 -no_logo || exit /b 1
pushd "%~dp0..\..\.venv" || exit /b 1
cl /nologo /EHsc /W4 /O2 /std:c++17 /LD "%~dp0tap.cpp" /link mmdevapi.lib ole32.lib /out:tap.dll
exit /b %errorlevel%
