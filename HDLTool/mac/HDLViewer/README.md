# HDL Viewer

A native macOS waveform viewer for VCD files (from Icarus Verilog and other simulators), with an editor-style interface in dark and light themes.

## Build

```bash
./build_app.sh            # builds build/HDL Viewer.app
./build_app.sh --install  # also copies it to ~/Applications
```

Needs only the Command Line Tools (Swift 6), not Xcode.

## Use

- Drag a `.vcd` onto the window or Dock icon, or press ⌘O. Each file opens in its own tab.
- **Explorer** (left): click a scope, then double-click or drag signals into the waveform. ⇧⌘F searches all signals.
- The waveform **reloads automatically** when the file changes, so re-running `vvp` refreshes it. Your signal list is remembered for each file.

| Action | How |
|---|---|
| Pan | Two-finger swipe sideways, Shift+wheel, or drag the ruler |
| Zoom | Pinch, ⌘/⌥+scroll, drag across the waves to zoom to that range, ⌘= / ⌘- |
| Zoom to fit | ⌘0 or `F` |
| Cursor / marker | Click / Shift-click (snaps to nearby edges); `M` puts the marker at the cursor |
| Jump to edges | ← / → (selected signals, or all signals) |
| Select / reorder | Click, ⌘-click, Shift-click; ⌥↑ / ⌥↓ or drag the names |
| Remove | ⌫ |
| Radix & color | Right-click a signal name |
| Theme | Gear icon (Dark, Dark Classic, Light) |

The status bar shows the time between the cursor and the marker, and the matching frequency.

### Analog view (macOS app)

Right-click a bus → **Display** to plot it as an analog trace with full scale = 1:

| Mode | Scaling | Range |
|---|---|---|
| Analog Unsigned | code / 2ᴺ | 0 … 1 (max code = 1 − 1 LSB) |
| Analog Signed | two's complement code / 2ᴺ⁻¹ | −1 … +1 (0x80…0 = −1 exactly, 0x7F…F = +1 − 1 LSB) |
| Analog (auto range) | the value itself, scaled to the data's min/max | also available for `real` signals |

- **Interpolation**: Step (sample & hold, like a DAC output) or Linear.
- **Row Height**: 1× to 12×. Analog rows default to 4×.
- The VALUE column shows the analog level at the cursor, with enough decimals for one LSB, plus the raw code underneath. X/Z samples break the trace and are shaded red.
- Display mode, interpolation and height are remembered per file. See `examples/analog/analog_tb.v` for a demo.

## Electron version

An Electron version with the same features and look runs on Windows and Linux. Its Linux sources are in [`../../linux/HDLViewer`](../../linux/HDLViewer) (see [`../../linux/README.md`](../../linux/README.md)); the Windows sources and installer are not part of this repository. On Windows and Linux the shortcuts use Ctrl instead of ⌘; on Windows the ☰ button in the title bar opens the app menu.

The macOS and Electron apps do not share settings: each keeps its own signal layouts and recent files.

## Example

```bash
cd examples && iverilog -o sim counter_tb.v && vvp sim   # writes counter.vcd
```
