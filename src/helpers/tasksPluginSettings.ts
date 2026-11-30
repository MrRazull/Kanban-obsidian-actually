/**
 * Read Tasks settings from the registered EditorSuggestor when available.
 * Tasks 8.6.x keeps its settings on that suggestor; older integrations exposed
 * them directly on the plugin instance, so retain that shape as a fallback.
 */
export function resolveTasksPluginSettings(targetApp: any): any | null {
  const suggests = targetApp?.workspace?.editorSuggest?.suggests;
  if (Array.isArray(suggests)) {
    const editorSuggestor = suggests.find((suggest: any) =>
      suggest?.settings && suggest.settings.taskFormat !== undefined
    );
    if (editorSuggestor) return editorSuggestor.settings;
  }

  return targetApp?.plugins?.plugins?.['obsidian-tasks-plugin']?.settings ?? null;
}
