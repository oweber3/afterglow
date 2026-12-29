; Extra uninstall step for the Afterglow installer (electron-builder includes this file).
;
; "Launch at Windows startup" (Electron's app.setLoginItemSettings) adds a value to the
; user's Run key, named after the app's AppUserModelID ("electron.app.Afterglow", or
; "electron.app.Afterglow Dev" for the dev build: ${PRODUCT_NAME} keeps each to its own), and
; Windows keeps an enabled/disabled flag for it under StartupApproved. Remove both when
; Afterglow is uninstalled, so no dead startup entry is left behind. Not on an update
; (the updater runs the old uninstaller first): the setting must survive that.
;
; A downloaded update that has not installed yet also goes: electron-updater keeps it in
; %LOCALAPPDATA%\<package.json name>-updater\ (pending\ has the installer, and
; pending-install.json says to run it at the next start), and a program that is no longer
; installed must not start itself there. APP_PACKAGE_NAME is that name (afterglow-electron,
; or afterglow-dev for Afterglow Dev), so each build removes only its own folder. Nothing
; else is touched: settings (%APPDATA%\Afterglow\config.json), caches and logs
; (%LOCALAPPDATA%\Afterglow) are kept, like most apps do; delete those folders by hand to
; remove them too.
;
; An update (isUpdated) must leave the updater folder alone: the installer that is running
; at that moment is the one inside it.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "electron.app.${PRODUCT_NAME}"
    !ifdef APP_PACKAGE_NAME
      Delete "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater\pending-install.json"
      RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
    !endif
  ${endIf}
!macroend
