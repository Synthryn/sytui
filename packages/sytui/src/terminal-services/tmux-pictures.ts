/**
 * What a developer inside tmux is told when the terminal around it draws pictures and nothing
 * chose a renderer: the opt-in is by hand, because tmux itself cannot be asked safely.
 */
export function tmuxPicturesHint(
  environment: Readonly<Record<string, string | undefined>>,
  renderer: string | undefined,
): string | null {
  const set = (name: string): boolean => (environment[name] ?? "") !== "";
  const chosen = renderer !== undefined || set("SYTUI_RENDERER") || set("SYTUI_GRAPHICS");
  if (chosen || !set("TMUX")) return null;
  if (!set("KITTY_WINDOW_ID") && !set("GHOSTTY_RESOURCES_DIR")) return null;
  return "tmux can show pictures here: add `set -g allow-passthrough all` to tmux.conf and start with SYTUI_GRAPHICS=kitty (see getting started, tmux)";
}
