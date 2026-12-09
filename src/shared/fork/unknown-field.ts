// BAD-1638: one field of a value read over a boundary (settings, a gh reply), the way Reflect.get
// reads it, for code that checks the field's type itself.
export function isObjectValue(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null
}

/** The field `key` of an object value; undefined for anything that is not an object. */
export function unknownField(value: unknown, key: PropertyKey): unknown {
  return isObjectValue(value) ? value[key] : undefined
}
