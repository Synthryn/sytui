# Terminal-cell route (xterm.js has no Kitty graphics). Run by render.mjs from its work directory.
Set Shell "bash"
Set FontSize 14
Set Width 1200
Set Height 720
Set Padding 8
Set TypingSpeed 120ms
Set Theme "Builtin Dark"

Hide
Type "node sc/main.js editor-layout"
Enter
Sleep 3s
Show

Sleep 1s
Type "date"
Sleep 800ms
Enter
Sleep 2s
Escape
Sleep 500ms
Type "settings"
Sleep 800ms
Enter
Sleep 2500ms
