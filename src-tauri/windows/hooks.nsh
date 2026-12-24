; Installer hooks and pages for the setup program (NSIS).
;
; The setup program shows what's new before it copies the files, and walks
; through the setup once they are there. Neither shows during a silent (/S) or
; passive (/P) install.

!include nsDialogs.nsh

!define FLOAT_SOURCE "${__FILEDIR__}\..\.."
!define FLOAT_COMPANION "$DOCUMENTS\FLOAT"

Var FloatY
Var FloatBold
Var FloatField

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

; A line of text to copy, with its button.
!macro FLOAT_COPY text onclick
  IntOp $FloatY $FloatY - 2
  ${NSD_CreateText} 0 $FloatYu 68% 12u "${text}"
  Pop $FloatField
  SendMessage $FloatField ${EM_SETREADONLY} 1 0
  ${NSD_CreateButton} 70% $FloatYu 30% 13u "Copy"
  Pop $0
  ${NSD_OnClick} $0 ${onclick}
  IntOp $FloatY $FloatY + 18
!macroend

; Copy the whole of the field in ${field}.
!macro FLOAT_COPY_FIELD field
  SendMessage ${field} ${EM_SETSEL} 0 -1
  SendMessage ${field} ${WM_COPY} 0 0
!macroend

; The installation page is where the template lets pages in around it.
!macroundef MUI_PAGE_INSTFILES
!macro MUI_PAGE_INSTFILES
  Page custom FloatWhatsNew
  !insertmacro MUI_PAGE_INIT
  !insertmacro MUI_PAGEDECLARATION_INSTFILES
  Page custom FloatSetupBrowser
  Page custom FloatSetupWindows
  Page custom FloatSetupAgents

  Var FloatAddress
  Var FloatFolder

  Function FloatWhatsNew
    !insertmacro FLOAT_PAGE "What's new in FLOAT ${VERSION}" "The short version. The setup steps come after the files are copied."
    !insertmacro FLOAT_ITEM "Agents tab" "The live checklist of every Claude Code and Antigravity run, step by step." 9
    !insertmacro FLOAT_ITEM "Browser extension without pairing" "Load it once. Media tabs, live streams, downloads and unread Gmail follow." 9
    !insertmacro FLOAT_ITEM "Downloads you can pause" "Pause, resume or cancel Chrome downloads from the island." 9
    !insertmacro FLOAT_ITEM "Bluetooth in place" "Connect, disconnect and add devices inside the island." 9
    !insertmacro FLOAT_ITEM "Notifications that open the right page" "A click on a Chrome notification goes to that email or chat." 9
    !insertmacro FLOAT_ITEM "Calmer" "Media leaves the island when nothing plays. New calendar tab. Auto-hide in Settings." 9
    nsDialogs::Show
  FunctionEnd

  Function FloatSetupBrowser
    !insertmacro FLOAT_PAGE "Set up FLOAT, step 1 of 3: your browser" "For media tabs, live streams, downloads and Gmail. Chrome, Edge and Brave."
    !insertmacro FLOAT_ITEM "1.  Open this address in your browser and turn on Developer mode" "Edge uses edge://extensions. The switch is in a corner of that page." 9
    !insertmacro FLOAT_COPY "chrome://extensions" FloatCopyAddress
    StrCpy $FloatAddress $FloatField
    !insertmacro FLOAT_ITEM "2.  Choose Load unpacked and pick this folder" "Keep the folder: the browser runs the extension from it." 9
    !insertmacro FLOAT_COPY "${FLOAT_COMPANION}\chrome-extension" FloatCopyFolder
    StrCpy $FloatFolder $FloatField
    !insertmacro FLOAT_ITEM "3.  Done" "It links to FLOAT by itself. Gmail shows up if that browser is signed in to it; there is no key or password to enter." 18
    nsDialogs::Show
  FunctionEnd

  Function FloatCopyAddress
    Pop $0
    !insertmacro FLOAT_COPY_FIELD $FloatAddress
  FunctionEnd

  Function FloatCopyFolder
    Pop $0
    !insertmacro FLOAT_COPY_FIELD $FloatFolder
  FunctionEnd

  Function FloatSetupWindows
    !insertmacro FLOAT_PAGE "Set up FLOAT, step 2 of 3: Windows" "One permission, for notifications."
    !insertmacro FLOAT_ITEM "Notifications" "To show them on the island, Windows has to let FLOAT read them. Turn on notification access, and FLOAT in the list below it once it has been started." 18
    ${NSD_CreateButton} 0 $FloatYu 60% 14u "Open notification access"
    Pop $0
    ${NSD_OnClick} $0 FloatOpenNotificationAccess
    IntOp $FloatY $FloatY + 24
    !insertmacro FLOAT_ITEM "Bluetooth and Wi-Fi" "Nothing to set up. Open the island, then Controls, to connect a device or join a network." 9
    !insertmacro FLOAT_ITEM "Keep the island out of the way" "Settings, Island, Auto-hide pill: it slides in when the pointer touches the top middle of the screen." 18
    nsDialogs::Show
  FunctionEnd

  Function FloatOpenNotificationAccess
    Pop $0
    ExecShell "open" "ms-settings:privacy-notifications"
  FunctionEnd

  Function FloatSetupAgents
    !insertmacro FLOAT_PAGE "Set up FLOAT, step 3 of 3: agents and calendar" "The last step."
    !insertmacro FLOAT_ITEM "Claude Code and Antigravity" "Nothing to set up. Their running tasks appear in the island's Agents tab with every step." 9
    !insertmacro FLOAT_ITEM "Calendar" "Paste your calendar's private ICS link in Settings, Calendar && Weather." 9
    !insertmacro FLOAT_ITEM "See that it all works" "Settings, Live Status shows what each feature is doing right now. This guide is there too, as Setup Guide." 18
    nsDialogs::Show
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Quit a running FLOAT so its files can be replaced (an update from inside
  ; FLOAT has already closed it).
  nsExec::Exec 'taskkill /IM float.exe /F'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; The setup pages point at this folder, so it has to exist by then.
  SetOutPath "${FLOAT_COMPANION}\chrome-extension"
  File "${FLOAT_SOURCE}\chrome-extension\*.*"
  SetOutPath "${FLOAT_COMPANION}"
  File "${FLOAT_SOURCE}\scripts\float-task.ps1"
  SetOutPath $INSTDIR
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; "Open at login" for the setup version is a Run entry; don't leave Windows
  ; trying to start a FLOAT that's gone.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FLOAT"
!macroend
