; Installer hooks and pages for the setup program (NSIS).
;
; The setup program shows what's new before it copies the files, unless it runs
; silent (/S) or passive (/P). Setting up is done in the island, on first start.

!include nsDialogs.nsh

Var FloatY
Var FloatBold

!macro FLOAT_PAGE title subtitle
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "${title}" "${subtitle}"
  nsDialogs::Create 1018
  Pop $0
  CreateFont $FloatBold "$(^Font)" "$(^FontSize)" "700"
  StrCpy $FloatY 0
!macroend

; A bold line with its explanation below; `height` is that of the explanation.
!macro FLOAT_ITEM title text height
  ${NSD_CreateLabel} 0 $FloatYu 100% 9u "${title}"
  Pop $0
  SendMessage $0 ${WM_SETFONT} $FloatBold 1
  IntOp $FloatY $FloatY + 9
  ${NSD_CreateLabel} 0 $FloatYu 100% ${height}u "${text}"
  Pop $0
  IntOp $FloatY $FloatY + ${height}
  IntOp $FloatY $FloatY + 5
!macroend

; The installation page is where the template lets pages in around it.
!macroundef MUI_PAGE_INSTFILES
!macro MUI_PAGE_INSTFILES
  Page custom FloatWhatsNew
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_INSTFILES

  Function FloatWhatsNew
    !insertmacro FLOAT_PAGE "What's new in FLOAT ${VERSION}" "The short version. FLOAT helps you set up the rest when it starts."
    !insertmacro FLOAT_ITEM "Copy a code in one tap" "Sign-in codes in WhatsApp, mail and other messages get a Copy button." 9
    !insertmacro FLOAT_ITEM "Setup in the island" "Browser extension and notifications in three short steps, inside FLOAT." 9
    !insertmacro FLOAT_ITEM "Every agent tab on its own" "Side questions no longer show up as copies of the run they came from." 9
    !insertmacro FLOAT_ITEM "No message missed" "Popups wait their turn behind other banners. The list is newest first." 9
    nsDialogs::Show
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Quit a running FLOAT so its files can be replaced (an update from inside
  ; FLOAT has already closed it).
  nsExec::Exec 'taskkill /IM float.exe /F'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; "Open at login" for the setup version is a Run entry; don't leave Windows
  ; trying to start a FLOAT that's gone.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FLOAT"
!macroend
