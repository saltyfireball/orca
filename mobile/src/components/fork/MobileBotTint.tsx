// Fork (BAD-1159): a bot's or group's color on its Bots list row: a faint wash on the row, a left edge
// and a ring on the picture (MobileBotRowView.tsx).
import type React from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

/** The row's upstream style with its wash on top, or as it is without a color. */
export function forkTintWash(row: StyleProp<ViewStyle>, tint: string | null): StyleProp<ViewStyle> {
  return tint ? [row, { backgroundColor: `${tint}14` }] : row
}

/** The picture in its upstream box, with the edge before it and the ring on it when tinted. */
export function ForkTintedAvatar({
  tint,
  style,
  avatar
}: {
  tint: string | null
  style: StyleProp<ViewStyle>
  avatar: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {tint ? <View style={[styles.edge, { backgroundColor: tint }]} /> : null}
      <View style={[style, tint ? [styles.ring, { borderColor: tint }] : null]}>{avatar}</View>
    </>
  )
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 2 },
  ring: { borderWidth: 2, borderRadius: 8, margin: -2 }
})
