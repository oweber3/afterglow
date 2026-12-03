; Extra uninstall step for the Afterglow installer (electron-builder includes this file).
;
; "Launch at Windows startup" (Electron's app.setLoginItemSettings) adds a value to the
; user's Run key, named after the app's AppUserModelID ("electron.app.Afterglow", or
; "electron.app.Afterglow Dev" for the dev build: ${PRODUCT_NAME} keeps each to its own), and
; Windows keeps an enabled/disabled flag for it under StartupApproved. Remove both when
; Afterglow is uninstalled, so no dead startup entry is left behind. Not on an update
; (the updater runs the old uninstaller first): the setting must survive that.
; Your settings (%APPDATA%\Afterglow\config.json) and caches (%LOCALAPPDATA%\Afterglow)
; are kept, like most apps do; delete those folders by hand to remove them too.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.${PRODUCT_NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "electron.app.${PRODUCT_NAME}"
  ${endIf}
!macroend
