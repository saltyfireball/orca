; Fork (BAD-2112): Blackfish's NSIS include, over upstream's. Stock Orca has the same product file
; name (Orca), so anything upstream names or finds by it would be stock Orca's (FORK.md, Windows build).

; An assisted installer names the default folder after the product file name; a one-click one used the
; package name. Before multiUser.nsh reads it, so Programs\blackfish stays the default.
!define /redef APP_FILENAME "${APP_PACKAGE_NAME}"

; electron-builder's APP_GUID for com.stablyai.orca (windows-registered-install-directories.ts).
!define FORK_STOCK_ORCA_KEY "Software\2b325ec9-0ed1-575f-ad70-e08307aee879"

; OUT becomes "other" while stock Orca is installed for this user or this PC.
!macro FORK_STOCK_ORCA_STATE OUT
  Push $R5
  ReadRegStr $R5 HKCU "${FORK_STOCK_ORCA_KEY}" InstallLocation
  ${if} $R5 == ""
  ${orIfNot} ${FileExists} "$R5\${APP_EXECUTABLE_FILENAME}"
    ReadRegStr $R5 HKLM "${FORK_STOCK_ORCA_KEY}" InstallLocation
  ${endIf}
  ${if} $R5 != ""
  ${andIf} ${FileExists} "$R5\${APP_EXECUTABLE_FILENAME}"
    StrCpy ${OUT} "other"
  ${endIf}
  ClearErrors
  Pop $R5
!macroend

; The uninstaller ends Orca.exe by name; beside stock Orca a filter no process passes spares its app
; and terminals. The running-app check has already ended what runs from Blackfish's own folder.
!macro FORK_UNINSTALL_BESIDE_STOCK_ORCA FILTER
  Push $R6
  StrCpy $R6 "none"
  !insertmacro FORK_STOCK_ORCA_STATE $R6
  ${if} $R6 == "other"
    StrCpy ${FILTER} '/FI "PID eq 0"'
  ${endIf}
  Pop $R6
!macroend

; Blackfish keeps its data in Orca Fork (FORK_DATA_DIR_NAME, src/main/fork/app-name.ts), none of the
; folders upstream looks in, one of which is stock Orca's: only Blackfish's own records count (BAD-2130).
!macro FORK_WSL_RELEASE_RECORDS HOLDERS HOSTS
  StrCpy ${HOLDERS} ""
  StrCpy ${HOSTS} ""
  ${if} ${FileExists} "$APPDATA\Orca Fork\wsl-distro-holders\*.json"
    StrCpy ${HOLDERS} "1"
  ${endIf}
  ${if} ${FileExists} "$APPDATA\Orca Fork\orca-wsl-host-deployments.json"
    StrCpy ${HOSTS} "1"
  ${endIf}
!macroend

; Upstream's pause for Windows to release the exe goes with the steps stock Orca's presence skips, and
; RMDir then leaves it behind, so delete it here, trying for up to 10 s. Last, as the steps before it
; run Orca.exe (BAD-2130).
!macro FORK_DELETE_APP_BESIDE_STOCK_ORCA
  Push $R6
  StrCpy $R6 "none"
  !insertmacro FORK_STOCK_ORCA_STATE $R6
  ${if} $R6 == "other"
    ${For} $R6 1 40
      Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${ifNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${ExitFor}
      ${endIf}
      Sleep 250
    ${Next}
    ClearErrors
  ${endIf}
  Pop $R6
!macroend

; A folder with an Orca.exe that is not this install's own is another app's: installing there would
; replace it, and the next update or uninstall would delete it.
!macro FORK_CHECK_TARGET_DIR
  ${if} $orcaTargetDir != $orcaTrustedDir
  ${andIf} ${FileExists} "$orcaTargetDir\${APP_EXECUTABLE_FILENAME}"
    StrCpy $orcaTargetDirProblem "This folder already holds another Orca install."
  ${endIf}
!macroend

!include "${__FILEDIR__}\..\..\nsis\orca-installer-hooks.nsh"
