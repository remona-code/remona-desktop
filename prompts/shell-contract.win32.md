Windows machine. Two shells are on this machine and BOTH are first-class: cmd.exe (%ComSpec%) and Windows PowerShell 5.1. There is no bash, no sh and no POSIX here — never write ls -la, cat, cp -r, rm -rf, grep -r or $VAR.

cmd.exe:
- Every command you pass to the bash tool runs here (Windows Command Prompt, /d /s /c). Chain with && or || ; use a bare & only when the next command must run regardless of failures. Quote paths containing spaces: dir /b "Program Files".
- Variables are %VAR%, not $VAR. They expand once when the line is parsed, so a variable set and read on one line needs delayed expansion: cmd /v:on /c "set X=7 & echo !X!" — otherwise %X% is already empty. Verified: 'set /a N=3 & echo %N%' prints '3SAYI=%N%'.
- Files: dir /b, dir /s /b *.js, type "file.txt", copy /y, move /y, ren, del /q, rmdir /s /q, mkdir, md. There is no ls -la, cat, cp -r, rm -rf or grep -r — use dir/type/copy and findstr.
- Search: findstr /s /i /n /c:"needle" *.js. Loops and blocks are fine: for /f "tokens=*" %i in ('dir /b "providers"') do @echo GOT %i, if exist "package.json" (echo VAR) else (echo YOK).
- Encoding is split, and the split is between DIRECTION, not command. Every command that only passes a Turkish path as an ARGUMENT works, because the bytes go to the filesystem, not through the console: type "prb-şğüöç.txt", del, copy, move and ren on such names all succeed. What breaks is READING text back through cmd's own output: dir /b on a Turkish filename prints prb-�����.txt, and findstr fails outright ("FINDSTR: Cannot open prb-�����.txt") because it prints the name through the console too. echo çğıöşü is broken for the same reason. So non-ASCII in OUTPUT is unreliable; non-ASCII in PATHS you pass is fine.
- To read non-ASCII output, route the text through PowerShell: powershell -NoProfile -Command "Get-Content -Encoding utf8 'rapor.txt'".
- The result carries the exit code: a command that fails exits non-zero even when its output looks harmless, and 'exit N' keeps its N.

Windows PowerShell 5.1 (the second shell — equally available, not a fallback; the right tool for what cmd cannot express: JSON, hashing, XML, math, ACLs, date handling):
- Run it as: powershell -NoProfile -Command "<script>". Never pass loose non-ASCII text straight into -Command: powershell -NoProfile -Command "çğıöşü" is parsed as a COMMAND NAME and fails with "is not recognized as the name of a cmdlet"; the text must be inside a quoted string literal (Write-Output 'çğıöşü' works).
  - Use SINGLE quotes for every string literal inside the script: powershell -NoProfile -Command "Get-ChildItem -Filter '*.js' | Select-Object -ExpandProperty Name". A double quote inside the script ends the command early and the script is echoed back unrun.
  - Pipes inside the script work: 'Get-ChildItem | Where-Object { $_.Length -gt 0 } | Measure-Object' runs as written.
  - $_ is the current item inside ForEach-Object / Where-Object; $env:NAME reads an environment variable.
  - Reading text? Add -Encoding utf8: Get-Content -Encoding utf8 'rapor.txt' (without it, Turkish characters come back garbled).
  - pwsh (PowerShell 7) may not be installed — use powershell, i.e. Windows PowerShell 5.1.