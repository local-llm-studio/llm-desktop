; Uninstall: ask whether to delete the user's data too. The default is to keep it.
; Not asked during an update (the old version is removed silently then).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your chats, settings and downloaded models in $APPDATA\LocalLLMStudio?$\r$\n$\r$\nChoose No to keep them (recommended). A data folder you moved somewhere else in Settings is not deleted." /SD IDNO IDYES llmstudio_delete_data
    Goto llmstudio_keep_data
    llmstudio_delete_data:
      RMDir /r "$APPDATA\LocalLLMStudio"
    llmstudio_keep_data:
  ${endIf}
!macroend
