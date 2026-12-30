// Fork BAD-2261: what the phone says when an answer or cancel came after its question was over.
import { translate } from '../../i18n/mobile-i18n'

export const forkQuestionOverText = (): string =>
  translate('fork.questionOver', 'This question is over. Nothing was sent.')
