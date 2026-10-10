import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';

/** moduły kodu QR jako jedna ścieżka SVG (ta sama biblioteka co panel WWW, SourcesPage › Qr) */
export function qrPath(text: string): { n: number; d: string } {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c},${r}h1v1h-1z`;
  return { n, d };
}

/** kod QR na białym tle (czytelny też w ciemnym motywie), do pokazania ratownikowi albo nauczycielce */
export function Qr({ text, size = 220, label }: { text: string; size?: number; label: string }) {
  const { n, d } = useMemo(() => qrPath(text), [text]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: size, height: size, alignSelf: 'center', backgroundColor: '#ffffff', borderRadius: 12, overflow: 'hidden' }}>
      <Svg width={size} height={size} viewBox={`-2 -2 ${n + 4} ${n + 4}`}>
        <Rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#ffffff" />
        <Path d={d} fill="#14201E" />
      </Svg>
    </View>
  );
}
