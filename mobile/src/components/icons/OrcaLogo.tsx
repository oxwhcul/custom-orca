import Svg, { Path } from 'react-native-svg'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

type Props = {
  size?: number
  color?: string
}

// Generic hexagon mark, matching the launcher icon.
export function OrcaLogo({ size = 24, color: colorProp }: Props) {
  const colors = useMobileColors()
  const color = colorProp ?? colors.textPrimary
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Path
        fill={color}
        fillRule="evenodd"
        d="M50 0 L93.3 25 V75 L50 100 L6.7 75 V25 Z M50 18 L22.29 34 V66 L50 82 L77.71 66 V34 Z"
      />
      <Path fill={color} d="M50 32 L65.59 41 V59 L50 68 L34.41 59 V41 Z" />
    </Svg>
  )
}
