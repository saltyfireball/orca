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

; "Open with" entries (BAD-2133). Upstream's names are stock Orca's, so Blackfish registers its own.
!define /redef MARKDOWN_PROGID "Blackfish.Markdown"
!define /redef TABULAR_PROGID "Blackfish.Tabular"

; Upstream's also list the extension under Applications\Orca.exe, a key both apps would share.
!macroundef ORCA_REGISTER_DOCUMENT_OPEN_WITH
!macro ORCA_REGISTER_DOCUMENT_OPEN_WITH EXT PROGID
  WriteRegNone SHELL_CONTEXT "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
!macroend
!macroundef ORCA_UNREGISTER_DOCUMENT_OPEN_WITH
!macro ORCA_UNREGISTER_DOCUMENT_OPEN_WITH EXT PROGID
  DeleteRegValue SHELL_CONTEXT "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
!macroend

; Blackfish up to 1.4.323002 registered stock Orca's names, and its uninstaller, which an update runs,
; deletes them whoever they open. So read them before it runs and settle them after. Both apps install
; per user, so these are all in HKCU.
!ifndef BUILD_UNINSTALLER
  Var /GLOBAL forkSharedOpenWith

  !macro FORK_READ_SHARED_OPEN_WITH
    StrCpy $forkSharedOpenWith ""
    ${if} $orcaPreviousInstallDir != ""
      ReadRegStr $forkSharedOpenWith HKCU "Software\Classes\Orca.Markdown\shell\open\command" ""
    ${endIf}
    ClearErrors
  !macroend

  !macro FORK_RESTORE_STOCK_PROGID PROGID NAME EXE
    WriteRegStr HKCU "Software\Classes\${PROGID}" "" "${NAME}"
    WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" "${EXE},0"
    WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open" "" "Open with Orca"
    WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"${EXE}" "%1"'
  !macroend

  !macro FORK_RESTORE_STOCK_OPEN_WITH EXT PROGID
    WriteRegNone HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
    WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" "${EXT}" ""
  !macroend

  ; Beside stock Orca the shared names are its again. Without it they stay Blackfish's, unlisted: a
  ; person's default app for .md may be stored under the old name, which only Windows can change.
  !macro FORK_SETTLE_SHARED_OPEN_WITH
    ${if} $forkSharedOpenWith != ""
      Push $R5
      Push $R6
      Push $R7
      StrCpy $R7 '"$orcaPreviousInstallDir\${APP_EXECUTABLE_FILENAME}" "%1"'
      ReadRegStr $R5 HKCU "${FORK_STOCK_ORCA_KEY}" InstallLocation
      ${if} $R5 != ""
      ${andIf} ${FileExists} "$R5\${APP_EXECUTABLE_FILENAME}"
        ReadRegStr $R6 HKCU "Software\Classes\Orca.Markdown\shell\open\command" ""
        ${if} $R6 == ""
        ${orIf} $R6 == $R7
          StrCpy $R5 "$R5\${APP_EXECUTABLE_FILENAME}"
          !insertmacro FORK_RESTORE_STOCK_PROGID "Orca.Markdown" "Markdown Document" $R5
          !insertmacro FORK_RESTORE_STOCK_PROGID "Orca.Tabular" "Tabular Document" $R5
          !insertmacro FORK_RESTORE_STOCK_OPEN_WITH ".md" "Orca.Markdown"
          !insertmacro FORK_RESTORE_STOCK_OPEN_WITH ".markdown" "Orca.Markdown"
          !insertmacro FORK_RESTORE_STOCK_OPEN_WITH ".mdx" "Orca.Markdown"
          !insertmacro FORK_RESTORE_STOCK_OPEN_WITH ".csv" "Orca.Tabular"
          !insertmacro FORK_RESTORE_STOCK_OPEN_WITH ".tsv" "Orca.Tabular"
        ${endIf}
      ${else}
        StrCpy $R6 "none"
        !insertmacro FORK_STOCK_ORCA_STATE $R6
        ${if} $R6 == "none"
        ${andIf} $forkSharedOpenWith == $R7
          !insertmacro ORCA_REGISTER_DOCUMENT_PROGID "Orca.Markdown" "Markdown Document"
          !insertmacro ORCA_REGISTER_DOCUMENT_PROGID "Orca.Tabular" "Tabular Document"
        ${endIf}
      ${endIf}
      ClearErrors
      Pop $R7
      Pop $R6
      Pop $R5
    ${endIf}
  !macroend
!endif

; A kept old name goes with Blackfish only while it opens this install.
!macro FORK_REMOVE_KEPT_PROGID PROGID
  Push $R5
  Push $R6
  StrCpy $R6 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  ReadRegStr $R5 HKCU "Software\Classes\${PROGID}\shell\open\command" ""
  ${if} $R5 == $R6
    DeleteRegKey HKCU "Software\Classes\${PROGID}"
  ${endIf}
  ClearErrors
  Pop $R6
  Pop $R5
!macroend
