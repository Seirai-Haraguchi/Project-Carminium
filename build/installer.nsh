# electron-builder keeps shortcuts on upgrade (KeepShortcuts=true). If the old
# version was installed elsewhere, the preserved .lnk still points to the
# removed exe, so the finish page launches a dead shortcut ("Missing Shortcut").
# Recreate both shortcuts against the current $appExe and launch the exe directly.

!macro customInstall
  ${if} ${FileExists} "$appExe"
    ${ifNot} ${isNoDesktopShortcut}
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
    ${endIf}
    !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    !endif
  ${endIf}
!macroend

# Never launch $launchLink (the Start Menu .lnk) from the finish page.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
