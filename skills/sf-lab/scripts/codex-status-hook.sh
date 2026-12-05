#!/bin/sh
# Codex hook: tell Herdr when Codex is waiting on its ask-the-user tool.
# Codex itself keeps reporting "working" while a question is open (FINDINGS H2.4).
# Usage in a Codex hook: codex-status-hook.sh pre|post   (hook event JSON on stdin)
# Set CODEX_HOOK_LOG=/path to record which tool names Codex sends.
phase="$1"
event="$(cat)"
tool="$(printf '%s' "$event" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_name",""))' 2>/dev/null)"
[ -n "$CODEX_HOOK_LOG" ] && printf '%s %s\n' "$phase" "$tool" >> "$CODEX_HOOK_LOG"
[ "$phase" = pre ] || exit 0
# Codex's question tool (request_user_input_async) returns at once and Codex then
# sleeps (clocksleep) until answered, so "post" and sleep calls must not clear blocked.
case "$tool" in
  request_user_input*|*[Qq]uestion*|*ask_user*) state=blocked ;;
  *sleep*|*wait*) exit 0 ;;
  *) state=working ;;
esac
# OSC 7501 is Herdr's status signal; it must reach the terminal, not Codex's captured stdout.
# Codex runs hooks without a controlling terminal, so /dev/tty is not available:
# write to the terminal device of the nearest ancestor that has one.
pid=$$; tty=
while [ -z "$tty" ] && [ "$pid" -gt 1 ]; do
  t="$(ps -o tty= -p "$pid" 2>/dev/null | tr -d ' ')"
  case "$t" in ''|'??'|'?'|-) pid="$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')"; [ -n "$pid" ] || break ;; *) tty="/dev/$t" ;; esac
done
[ -n "$CODEX_HOOK_LOG" ] && printf '  -> %s to %s\n' "$state" "${tty:-no-tty}" >> "$CODEX_HOOK_LOG"
[ -n "$tty" ] && { printf '\033]7501;state=%s:app=codex\033\\' "$state" > "$tty"; } 2>/dev/null
exit 0
