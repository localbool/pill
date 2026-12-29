; What Pill adds to the installer Tauri makes (its NSIS template includes this
; file before anything of its own). build-windows-desktop.sh names it in the
; bundle's configuration and makes the list it packs.

; A file that cannot be written ends the installation: a person is asked to try
; again or to stop, and a silent one (Pill's own update) fails and is undone.
; NSIS would by itself leave the file out and go on to say all went well.
AllowSkipFiles off

; The list of what is put in, first of all: an installation cut short is undone
; by it (pill/desktop/src/shipped.rs). The one that stays, pill-files.json, is
; among the app's own files; this one goes once they are all there.
!define PILL_FILES_LIST "${__FILEDIR__}/../resources/pill-files.json"

!macro NSIS_HOOK_PREINSTALL
  File "/oname=pill-files.part.json" "${PILL_FILES_LIST}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Delete "$INSTDIR\pill-files.part.json"
  ; The uninstaller speaks the language kept here, and asks for one where none is.
  ; NSIS keeps it as its last page closes, which a silent installation has none
  ; of. Only an installer with Chinese in it (chinese/tauri.windows.json) has a
  ; language to ask for.
  !ifdef LANG_SIMPCHINESE
    WriteRegStr ${MUI_LANGDLL_REGISTRY_ROOT} "${MUI_LANGDLL_REGISTRY_KEY}" "${MUI_LANGDLL_REGISTRY_VALUENAME}" $LANGUAGE
  !endif
!macroend

; Left by an installation a person stopped.
!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\pill-files.part.json"
!macroend

; Removes the folder PATH with all in it: a folder itself, never a link to one,
; which no update of Pill's made. By cmd's rd, which takes a link within it away
; as a link: RMDir /r goes through one, and empties the folder it leads to.
!macro PILL_REMOVE_FOLDER PATH
  System::Call 'kernel32::GetFileAttributesW(w "${PATH}") i .r0'
  ${If} $0 <> -1
    IntOp $0 $0 & 0x410 ; FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_DIRECTORY
    ${If} $0 = 0x10
      ExecShellWait "open" "$SYSDIR\cmd.exe" '/d /c rd /s /q "${PATH}"' SW_HIDE
    ${EndIf}
  ${EndIf}
!macroend

; What an update keeps beside the app (pill/desktop/src/swap_dir.rs): the
; version before, until the new one has come up, and what it could not remove
; yet. And its entry in RunOnce (win_swap.rs), first: at the next sign-in it
; would put the version before back. An update runs no uninstaller of its own,
; but one told it is part of one leaves them.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "PillShellUpdate"
    ${GetParent} "$INSTDIR" $R0
    ${GetFileName} "$INSTDIR" $R1
    ${If} $R0 != ""
    ${AndIf} $R1 != ""
      !insertmacro PILL_REMOVE_FOLDER "$R0\.$R1.pill-old"
      !insertmacro PILL_REMOVE_FOLDER "$R0\.$R1.pill-gone"
    ${EndIf}
  ${EndIf}
!macroend
