// Blackfish art (BAD-1950, FORK.md "Blackfish art"): the mark inline, for places that draw it in
// the text colour (the phone preview's top bar, the share card), and the landing page's brand.
import { useId } from 'react'
import type React from 'react'
import {
  FORK_BRAND_MARK_BODY,
  FORK_BRAND_MARK_GRADIENT,
  FORK_BRAND_MARK_VIEWBOX,
  FORK_BRAND_MARK_WAVE,
  FORK_BRAND_MARK_WAVE_LOW
} from '../../../../shared/fork/brand/fork-brand-mark'
import { FORK_BRAND_NAME } from '../../../../shared/fork/brand/fork-brand'
import { FORK_BRAND_INK, FORK_BRAND_LINE, FORK_BRAND_MARK_COLOR_URL } from './fork-brand-art'

type ForkBrandMarkProps = {
  className?: string
  style?: React.CSSProperties
  width?: number
  height?: number
  /** The pink to violet gradient instead of the text colour. */
  gradient?: boolean
}

export function ForkBrandMark({
  className,
  style,
  width,
  height,
  gradient = false
}: ForkBrandMarkProps): React.JSX.Element {
  const id = `blackfish-gradient-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const paint = gradient ? `url(#${id})` : 'currentColor'
  return (
    <svg
      className={className}
      style={style}
      width={width}
      height={height}
      viewBox={FORK_BRAND_MARK_VIEWBOX}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      {gradient ? (
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor={FORK_BRAND_MARK_GRADIENT[0]} />
            <stop offset="1" stopColor={FORK_BRAND_MARK_GRADIENT[1]} />
          </linearGradient>
        </defs>
      ) : null}
      <path fill={paint} d={FORK_BRAND_MARK_BODY} />
      <path
        fill="none"
        stroke={paint}
        strokeWidth={33}
        strokeLinecap="round"
        d={FORK_BRAND_MARK_WAVE}
      />
      <path
        fill="none"
        stroke={paint}
        strokeWidth={24}
        strokeLinecap="round"
        opacity={0.55}
        d={FORK_BRAND_MARK_WAVE_LOW}
      />
    </svg>
  )
}

/** The landing page's brand: the mark on the brand kit's ink, and the name in the app font. */
export function ForkLandingBrand(): React.JSX.Element {
  return (
    <>
      <div
        className="flex items-center justify-center size-20 rounded-2xl border shadow-lg shadow-black/40"
        style={{ backgroundColor: FORK_BRAND_INK, borderColor: FORK_BRAND_LINE }}
      >
        <img src={FORK_BRAND_MARK_COLOR_URL} alt={FORK_BRAND_NAME} className="w-14 h-auto" />
      </div>
      <h1 className="text-4xl font-bold text-foreground tracking-tight">{FORK_BRAND_NAME}</h1>
    </>
  )
}
