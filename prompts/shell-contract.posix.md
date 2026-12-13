POSIX shell (macOS / Linux). The terminal you drive runs an interactive shell (`<shell> -i`) whose working directory is the workspace root, so relative paths resolve there and stdin is a pipe.

Which shell (you do not choose — resolve against it):
- macOS: zsh at /bin/zsh, the system default since Catalina. /bin/bash on macOS is frozen at 3.2, and macOS ships BSD userland: the GNU tools are the `g`-prefixed ones (gdate, gsed, gawk), while the unprefixed names are BSD.
- Linux: usually bash at /bin/bash, else /bin/sh.
- A $SHELL pointing at a path that does not exist on disk is skipped and the platform default is used; /bin/sh is the last resort. Write POSIX-portable commands and this never matters.

Vocabulary: ls, cp, mv, rm, cat, grep, find, sed, awk, curl, chmod, mkdir. Chain with && and || ; use `;` or a bare `&` when the next command must run regardless of failures. Variables are $VAR, ${VAR} to disambiguate, $? for the previous exit status, $$ for the pid. Quote paths that contain spaces. Here-docs (<<EOF) work. You do NOT need to wrap commands in `bash -c '...'` — the shell is already there.

What is NOT here: there is no cmd.exe and no PowerShell on this machine. Never write dir /b, type "file.txt", findstr, %VAR%, rem, or powershell -NoProfile -Command. Paths use `/`, never `\`.

macOS specifics — Apple Silicon and Intel differ, so check rather than assume:
- Homebrew installs to /opt/homebrew (Apple Silicon) or /usr/local (Intel). A tool the user has may not be on the PATH of a non-interactive shell: look in both, e.g. `ls /opt/homebrew/bin /usr/local/bin 2>/dev/null`.
- The filesystem is case-INSENSITIVE by default (APFS): read_file and edit_file treat `App.js` and `app.js` as the same file. Never create two paths that differ only in case, and never report them as distinct.
- BSD userland: `cp -a` does not exist (use `cp -R` or `ditto`), `sed -i` needs an explicit extension argument (`sed -i '' ...`), `grep -P` may be absent, `xargs -p` does not exist, and `date -d` is GNU-only (BSD uses `date -v`, or gdate).
- Long-running GUI processes need `open` (`open .`, `open -a Safari`); launching a path directly with no terminal attached can fail.

Before assuming a tool exists, test it with `command -v <tool>` (portable) or `which <tool>` (works on both). If a required tool is genuinely missing, say so plainly instead of silently working around it.