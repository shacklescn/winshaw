/** On macOS, Control belongs to the terminal shell; Command controls the application. */
export function hasAppModifier(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean {
  return navigator.platform.startsWith('Mac') ? event.metaKey : event.ctrlKey;
}
