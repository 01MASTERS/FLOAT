; Installer hooks for the setup program (NSIS).

; "Open at login" is a Run entry. Updating can run the old version's
; uninstaller, which removes it: remember it before the first page and put it
; back once the new version is in place.
Var FloatLogin
!define MUI_CUSTOMFUNCTION_GUIINIT FloatRememberLogin
Function FloatRememberLogin
  ReadRegStr $FloatLogin HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FLOAT"
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Quit a running FLOAT so its files can be replaced (an update from inside
  ; FLOAT has already closed it).
  nsExec::Exec 'taskkill /IM float.exe /F'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $FloatLogin != ""
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FLOAT" '"$INSTDIR\${MAINBINARYNAME}.exe"'
  ${EndIf}
!macroend
