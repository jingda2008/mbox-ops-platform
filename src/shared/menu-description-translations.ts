export const menuLanguages = { en:'English', ja:'日本語', ko:'한국어', fr:'Français', de:'Deutsch', ru:'Русский' } as const

export function menuDescriptionTranslations(value: unknown, description: string): Record<string,string> {
  if (!value || typeof value!=='object' || !description) return {}
  const stored=value as {source?:unknown;translations?:Record<string,unknown>}
  if (stored.source!==description || !stored.translations || typeof stored.translations!=='object') return {}
  const result:Record<string,string>={}
  for (const language of Object.keys(menuLanguages)) {
    const text=stored.translations[language]
    if (typeof text==='string' && text.trim() && text.length<=1000) result[language]=text
  }
  return result
}
