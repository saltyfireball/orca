// Fork (BAD-1993): imported first by the app entry (index.js), before any module that sorts.
import { installArrayCopyMethods } from './array-copy-methods-polyfill'

installArrayCopyMethods()
