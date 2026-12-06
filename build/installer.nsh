!macro customUnInstall
  ; Stop any running VelaSpool or tunnel processes before removing files
  nsExec::ExecToLog 'taskkill /F /IM "VelaSpool.exe" /T'
  nsExec::ExecToLog 'taskkill /F /IM "cloudflared.exe" /T'
  nsExec::ExecToLog 'taskkill /F /IM "ngrok.exe" /T'

  ; Remove VelaSpool Remote Printer (elevated only if present) and C:\ProgramData\VelaSpool
  nsExec::ExecToLog 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "if (Get-Printer -Name ''VelaSpool Remote Printer'' -ErrorAction SilentlyContinue) { Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ''-NoProfile'',''-ExecutionPolicy'',''Bypass'',''-Command'',''Remove-Printer -Name ''''VelaSpool Remote Printer'''' -ErrorAction SilentlyContinue; Remove-PrinterPort -Name ''''C:\ProgramData\VelaSpool\spool\spool.pdf'''' -ErrorAction SilentlyContinue; Remove-Item -Path ''''C:\ProgramData\VelaSpool'''' -Recurse -Force -ErrorAction SilentlyContinue'' } else { Remove-Item -Path ''C:\ProgramData\VelaSpool'' -Recurse -Force -ErrorAction SilentlyContinue }"'

  ; Delete all VelaSpool user data, SQLite DB, auth tokens, Chromium caches, and startup key
  RMDir /r "$APPDATA\VelaSpool"
  RMDir /r "$LOCALAPPDATA\VelaSpool"
  RMDir /r "$LOCALAPPDATA\velaspool-updater"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VelaSpool"
!macroend
