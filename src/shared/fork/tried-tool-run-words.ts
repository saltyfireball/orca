// Fork (BAD-2324): "Tried to edit 1 file", for steps of a kind that were all declined, stopped or
// failed. Fork copy stays out of the locale catalogs, so the desktop and the phone share this table.
import { DEFAULT_UI_LOCALE, matchUiLocaleParts, type SupportedUiLocale } from '../i18n/ui-locale'
import type { NativeChatToolCategory } from '../native-chat/tools/native-chat-tool-icon'

type Forms = { one: string; other: string; few?: string }
type Words = Record<NativeChatToolCategory, string | Forms>

const forms = (one: string, other = one, few?: string): Forms => ({ one, other, few })

/** `#` stands for the count. */
const WORDS: Record<SupportedUiLocale, Words> = {
  en: {
    read: forms('Tried to read # file', 'Tried to read # files'),
    search: 'Tried to search',
    listFiles: forms('Tried to list # directory', 'Tried to list # directories'),
    unknown: forms('Tried to run # command', 'Tried to run # commands'),
    fileChange: forms('Tried to edit # file', 'Tried to edit # files'),
    webSearch: 'Tried to search the web',
    browser: 'Tried to use the browser',
    mcpToolCall: forms('Tried to use # integration', 'Tried to use # integrations'),
    subAgentActivity: forms('Tried to run # agent', 'Tried to run # agents'),
    todoList: 'Tried to update the plan',
    other: forms('Tried to use # tool', 'Tried to use # tools')
  },
  de: {
    read: forms('Versucht, # Datei zu lesen', 'Versucht, # Dateien zu lesen'),
    search: 'Versucht zu suchen',
    listFiles: forms(
      'Versucht, # Verzeichnis aufzulisten',
      'Versucht, # Verzeichnisse aufzulisten'
    ),
    unknown: forms('Versucht, # Befehl auszuführen', 'Versucht, # Befehle auszuführen'),
    fileChange: forms('Versucht, # Datei zu bearbeiten', 'Versucht, # Dateien zu bearbeiten'),
    webSearch: 'Versucht, im Web zu suchen',
    browser: 'Versucht, den Browser zu verwenden',
    mcpToolCall: forms(
      'Versucht, # Integration zu verwenden',
      'Versucht, # Integrationen zu verwenden'
    ),
    subAgentActivity: forms('Versucht, # Agenten auszuführen'),
    todoList: 'Versucht, den Plan zu aktualisieren',
    other: forms('Versucht, # Werkzeug zu verwenden', 'Versucht, # Werkzeuge zu verwenden')
  },
  es: {
    read: forms('Se intentó leer # archivo', 'Se intentó leer # archivos'),
    search: 'Se intentó buscar',
    listFiles: forms('Se intentó listar # directorio', 'Se intentó listar # directorios'),
    unknown: forms('Se intentó ejecutar # comando', 'Se intentó ejecutar # comandos'),
    fileChange: forms('Se intentó editar # archivo', 'Se intentó editar # archivos'),
    webSearch: 'Se intentó buscar en la web',
    browser: 'Se intentó usar el navegador',
    mcpToolCall: forms('Se intentó usar # integración', 'Se intentó usar # integraciones'),
    subAgentActivity: forms('Se intentó ejecutar # agente', 'Se intentó ejecutar # agentes'),
    todoList: 'Se intentó actualizar el plan',
    other: forms('Se intentó usar # herramienta', 'Se intentó usar # herramientas')
  },
  fr: {
    read: forms('Tentative de lecture de # fichier', 'Tentative de lecture de # fichiers'),
    search: 'Tentative de recherche',
    listFiles: forms(
      'Tentative de listage de # répertoire',
      'Tentative de listage de # répertoires'
    ),
    unknown: forms("Tentative d'exécution de # commande", "Tentative d'exécution de # commandes"),
    fileChange: forms(
      'Tentative de modification de # fichier',
      'Tentative de modification de # fichiers'
    ),
    webSearch: 'Tentative de recherche sur le Web',
    browser: "Tentative d'utilisation du navigateur",
    mcpToolCall: forms(
      "Tentative d'utilisation de # intégration",
      "Tentative d'utilisation de # intégrations"
    ),
    subAgentActivity: forms(
      "Tentative d'exécution de # agent",
      "Tentative d'exécution de # agents"
    ),
    todoList: 'Tentative de mise à jour du plan',
    other: forms("Tentative d'utilisation de # outil", "Tentative d'utilisation de # outils")
  },
  pt: {
    read: forms('Tentou ler # arquivo', 'Tentou ler # arquivos'),
    search: 'Tentou buscar',
    listFiles: forms('Tentou listar # diretório', 'Tentou listar # diretórios'),
    unknown: forms('Tentou executar # comando', 'Tentou executar # comandos'),
    fileChange: forms('Tentou editar # arquivo', 'Tentou editar # arquivos'),
    webSearch: 'Tentou buscar na web',
    browser: 'Tentou usar o navegador',
    mcpToolCall: forms('Tentou usar # integração', 'Tentou usar # integrações'),
    subAgentActivity: forms('Tentou executar # agente', 'Tentou executar # agentes'),
    todoList: 'Tentou atualizar o plano',
    other: forms('Tentou usar # ferramenta', 'Tentou usar # ferramentas')
  },
  ru: {
    read: forms(
      'Попытка прочитать # файл',
      'Попытка прочитать # файлов',
      'Попытка прочитать # файла'
    ),
    search: 'Попытка поиска',
    listFiles: forms(
      'Попытка просмотреть # папку',
      'Попытка просмотреть # папок',
      'Попытка просмотреть # папки'
    ),
    unknown: forms(
      'Попытка выполнить # команду',
      'Попытка выполнить # команд',
      'Попытка выполнить # команды'
    ),
    fileChange: forms(
      'Попытка изменить # файл',
      'Попытка изменить # файлов',
      'Попытка изменить # файла'
    ),
    webSearch: 'Попытка поиска в интернете',
    browser: 'Попытка использовать браузер',
    mcpToolCall: forms(
      'Попытка использовать # интеграцию',
      'Попытка использовать # интеграций',
      'Попытка использовать # интеграции'
    ),
    subAgentActivity: forms(
      'Попытка запустить # агента',
      'Попытка запустить # агентов',
      'Попытка запустить # агента'
    ),
    todoList: 'Попытка обновить план',
    other: forms(
      'Попытка использовать # инструмент',
      'Попытка использовать # инструментов',
      'Попытка использовать # инструмента'
    )
  },
  tr: {
    read: forms('# dosya okunmaya çalışıldı'),
    search: 'Arama yapılmaya çalışıldı',
    listFiles: forms('# dizin listelenmeye çalışıldı'),
    unknown: forms('# komut çalıştırılmaya çalışıldı'),
    fileChange: forms('# dosya düzenlenmeye çalışıldı'),
    webSearch: "Web'de arama yapılmaya çalışıldı",
    browser: 'Tarayıcı kullanılmaya çalışıldı',
    mcpToolCall: forms('# entegrasyon kullanılmaya çalışıldı'),
    subAgentActivity: forms('# ajan çalıştırılmaya çalışıldı'),
    todoList: 'Plan güncellenmeye çalışıldı',
    other: forms('# araç kullanılmaya çalışıldı')
  },
  ja: {
    read: forms('# 件のファイルの読み込みを試みました'),
    search: '検索を試みました',
    listFiles: forms('# 件のディレクトリの一覧表示を試みました'),
    unknown: forms('# 件のコマンドの実行を試みました'),
    fileChange: forms('# 件のファイルの編集を試みました'),
    webSearch: 'ウェブ検索を試みました',
    browser: 'ブラウザの使用を試みました',
    mcpToolCall: forms('# 件の連携の使用を試みました'),
    subAgentActivity: forms('# 個の Agent の実行を試みました'),
    todoList: '計画の更新を試みました',
    other: forms('# 個のツールの使用を試みました')
  },
  ko: {
    read: forms('파일 #개 읽기 시도'),
    search: '검색 시도',
    listFiles: forms('디렉터리 #개 나열 시도'),
    unknown: forms('명령 #개 실행 시도'),
    fileChange: forms('파일 #개 편집 시도'),
    webSearch: '웹 검색 시도',
    browser: '브라우저 사용 시도',
    mcpToolCall: forms('통합 #개 사용 시도'),
    subAgentActivity: forms('에이전트 #개 실행 시도'),
    todoList: '계획 업데이트 시도',
    other: forms('도구 #개 사용 시도')
  },
  zh: {
    read: forms('尝试读取 # 个文件'),
    search: '尝试搜索',
    listFiles: forms('尝试列出 # 个目录'),
    unknown: forms('尝试运行 # 条命令'),
    fileChange: forms('尝试编辑 # 个文件'),
    webSearch: '尝试搜索网页',
    browser: '尝试使用浏览器',
    mcpToolCall: forms('尝试使用 # 项集成'),
    subAgentActivity: forms('尝试运行 # 个智能体'),
    todoList: '尝试更新计划',
    other: forms('尝试使用 # 个工具')
  },
  'zh-Hant': {
    read: forms('嘗試讀取 # 個檔案'),
    search: '嘗試搜尋',
    listFiles: forms('嘗試列出 # 個目錄'),
    unknown: forms('嘗試執行 # 個命令'),
    fileChange: forms('嘗試編輯 # 個檔案'),
    webSearch: '嘗試搜尋網路',
    browser: '嘗試使用瀏覽器',
    mcpToolCall: forms('嘗試使用 # 個整合服務'),
    subAgentActivity: forms('嘗試執行 # 個代理程式'),
    todoList: '嘗試更新計畫',
    other: forms('嘗試使用 # 個工具')
  }
}

function wordsLocale(tag: string): SupportedUiLocale {
  const [language = '', ...subtags] = tag.split('-u-')[0]!.split('-')
  return (
    matchUiLocaleParts({
      language,
      script: subtags.find((part) => part.length === 4),
      region: subtags.find((part) => part.length === 2)
    }) ?? DEFAULT_UI_LOCALE
  )
}

// Hermes has no Intl.PluralRules on every phone, and only Russian needs more than one and other.
function form(locale: SupportedUiLocale, count: number): keyof Forms {
  if (locale !== 'ru') {
    return count === 1 ? 'one' : 'other'
  }
  const tens = count % 100
  const units = count % 10
  if (tens >= 11 && tens <= 14) {
    return 'other'
  }
  return units === 1 ? 'one' : units >= 2 && units <= 4 ? 'few' : 'other'
}

export function forkTriedToolRunWords(
  category: NativeChatToolCategory,
  count: number,
  localeTag: string
): string {
  const locale = wordsLocale(localeTag)
  const words = WORDS[locale][category]
  if (typeof words === 'string') {
    return words
  }
  return (words[form(locale, count)] ?? words.other).replace('#', String(count))
}
