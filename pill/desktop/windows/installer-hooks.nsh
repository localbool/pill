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
!macroend

; Left by an installation a person stopped.
!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\pill-files.part.json"
!macroend
