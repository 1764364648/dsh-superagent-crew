// `turndown-plugin-gfm` ships no declarations; these are the five plugins it exports.
declare module 'turndown-plugin-gfm' {
  import TurndownService = require('turndown')
  export const gfm: TurndownService.Plugin
  export const tables: TurndownService.Plugin
  export const strikethrough: TurndownService.Plugin
  export const taskListItems: TurndownService.Plugin
  export const highlightedCodeBlock: TurndownService.Plugin
}
