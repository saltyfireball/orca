// BAD-1950: upstream's unit tests assert upstream's own copy ("About Orca"), so the Blackfish brand
// rewrite is off under vitest; the brand tests turn it on (setForkBrandEnabled(true)).
import { setForkBrandEnabled } from '../../../src/shared/fork/brand/fork-brand'

setForkBrandEnabled(false)
