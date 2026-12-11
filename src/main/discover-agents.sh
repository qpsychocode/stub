# POSIX sh, sent over an authenticated SSH connection. Only emit path metadata.
set -eu
case "$HOME" in /*) ;; *) exit 2 ;; esac
PATH="$PATH:$HOME/.local/bin:$HOME/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.factory/bin:$HOME/.agy/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin"
for bin in "$HOME/.nvm/versions/node/"*/bin; do
  [ ! -d "$bin" ] || PATH="$PATH:$bin"
done
printf 'STUB-AGENTS-1\000%s\000' "$HOME"
emit() { printf '%s\000%s\000%s\000' "$provider" "$exe" "$1"; }
for provider in codex claude opencode antigravity droid; do
  command_name=$provider
  [ "$provider" != antigravity ] || command_name=agy
  exe=$(command -v "$command_name") || continue
  case "$exe" in /*) ;; *) continue ;; esac
  [ -f "$exe" ] && [ -x "$exe" ] || continue
  emit ''
  case "$provider" in
    codex) envdir=${CODEX_HOME:-}; standard="$HOME/.codex" ;;
    claude) envdir=${CLAUDE_CONFIG_DIR:-}; standard="$HOME/.claude" ;;
    opencode) envdir=${XDG_DATA_HOME:-}; standard="$HOME/.local/share" ;;
    *) continue ;;
  esac
  # The empty profile above uses the environment of the default CLI.
  # Pin explicit roots as well so users can reuse them across launch contexts.
  for dir in "$envdir" "$standard" "$HOME/.$provider"-* "$HOME/.$provider"_* "$HOME/.$provider"[0-9]* "$HOME/.$provider/profiles/"* "$HOME/.$provider-profiles/"*; do
    [ -n "$dir" ] && [ -d "$dir" ] || continue
    if [ "$dir" = "$standard" ] && { [ -z "$envdir" ] || [ "$envdir" = "$standard" ]; }; then continue; fi
    case "$provider" in
      codex) [ -f "$dir/config.toml" ] || [ -f "$dir/auth.json" ] || [ -d "$dir/sessions" ] || continue ;;
      claude) [ -f "$dir/settings.json" ] || [ -f "$dir/.claude.json" ] || [ -f "$dir/.credentials.json" ] || [ -d "$dir/projects" ] || continue ;;
      opencode) [ -d "$dir/opencode" ] || continue ;;
    esac
    emit "$dir"
  done
  previous_root=''
  for root in "${XDG_CONFIG_HOME:-$HOME/.config}/stub" "${XDG_CONFIG_HOME:-$HOME/.config}/STUB" "$HOME/Library/Application Support/STUB"; do
    [ -d "$root" ] || continue
    if [ -n "$previous_root" ] && [ "$root" -ef "$previous_root" ]; then continue; fi
    previous_root=$root
    for dir in "$root/chat-profiles/$provider-"*; do
      [ -d "$dir" ] && emit "$dir"
    done
  done
done
printf 'END\000'
