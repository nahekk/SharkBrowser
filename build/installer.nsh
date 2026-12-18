; Registers Shark as a web browser so it shows up in Windows Settings → Default apps.
; Windows 10/11 never lets an installer take over http/https directly: the user picks
; the default browser in Settings (Shark → Settings → "Make default" opens that page).

!define SHARK_CLIENT "Software\Clients\StartMenuInternet\Shark"
!define SHARK_EXE "$INSTDIR\${APP_EXECUTABLE_FILENAME}"

!macro sharkProgId ID NAME
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}" "" "${NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}" "FriendlyTypeName" "${NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}\Application" "ApplicationName" "Shark"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}\Application" "ApplicationIcon" "${SHARK_EXE},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}\DefaultIcon" "" "${SHARK_EXE},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${ID}\shell\open\command" "" '"${SHARK_EXE}" "%1"'
!macroend

!macro customInstall
  ; ProgIDs Windows uses when Shark is chosen for links and files
  !insertmacro sharkProgId "SharkURL" "Shark URL"
  WriteRegStr SHELL_CONTEXT "Software\Classes\SharkURL" "URL Protocol" ""
  !insertmacro sharkProgId "SharkHTML" "Shark HTML Document"
  !insertmacro sharkProgId "SharkPDF" "Shark PDF Document"

  ; Browser registration (Default apps)
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}" "" "Shark"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\DefaultIcon" "" "${SHARK_EXE},0"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\shell\open\command" "" '"${SHARK_EXE}"'
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities" "ApplicationName" "Shark"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities" "ApplicationIcon" "${SHARK_EXE},0"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities" "ApplicationDescription" "Fast, private and beautiful web browser"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\StartMenu" "StartMenuInternet" "Shark"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\URLAssociations" "http" "SharkURL"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\URLAssociations" "https" "SharkURL"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\FileAssociations" ".htm" "SharkHTML"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\FileAssociations" ".html" "SharkHTML"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\FileAssociations" ".xhtml" "SharkHTML"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\FileAssociations" ".svg" "SharkHTML"
  WriteRegStr SHELL_CONTEXT "${SHARK_CLIENT}\Capabilities\FileAssociations" ".pdf" "SharkPDF"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "Shark" "${SHARK_CLIENT}\Capabilities"

  ; Let Explorer pick up the new registration
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  ; Auto-updates run the old uninstaller too; customInstall of the new version writes these back.
  DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "Shark"
  DeleteRegKey SHELL_CONTEXT "${SHARK_CLIENT}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\SharkURL"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\SharkHTML"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\SharkPDF"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
