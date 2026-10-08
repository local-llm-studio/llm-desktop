; Uninstall: ask whether to delete the user's data too. The default is to keep it.
; Not asked during an update (the old version is removed silently then).
; data-location.json is always kept: it points to a data folder moved elsewhere (Settings > Data),
; and without it a new install (and start.bat) would open an empty database instead.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your chats, settings and downloaded models in $APPDATA\LocalLLMStudio?$\r$\n$\r$\nChoose No to keep them (recommended). A data folder you moved somewhere else in Settings is not deleted, and the app will find it again after a new install." /SD IDNO IDYES llmstudio_delete_data
    Goto llmstudio_keep_data
    llmstudio_delete_data:
      IfFileExists "$APPDATA\LocalLLMStudio\data-location.json" 0 llmstudio_no_pointer
        CopyFiles /SILENT "$APPDATA\LocalLLMStudio\data-location.json" "$TEMP\llmstudio-data-location.json"
      llmstudio_no_pointer:
      RMDir /r "$APPDATA\LocalLLMStudio"
      IfFileExists "$TEMP\llmstudio-data-location.json" 0 llmstudio_keep_data
        CreateDirectory "$APPDATA\LocalLLMStudio"
        Rename "$TEMP\llmstudio-data-location.json" "$APPDATA\LocalLLMStudio\data-location.json"
    llmstudio_keep_data:
  ${endIf}
!macroend
