# ESP Board Toolbar

**This extension is for the MD-7 board only.**

It makes writing and debugging code on the MD-7 a one-click workflow: build, flash, and monitor straight from the toolbar.

## Flashing Board A without Debug Mode

Board A normally runs USB MIDI on its Power In port, which hides the USB-Serial-JTAG console that esptool flashes. The toolbar handles this automatically: before flashing Board A it sends `umd0` over the CDC control console that sits beside USB MIDI, waits for the console port to appear, and flashes it. The reset after flashing starts USB MIDI again, so no Settings → Developer → Debug Mode toggle is needed. If the selected port is already the USB-Serial-JTAG console (Debug Mode ON, or the board is in ROM/download mode), it is used directly.

**Monitor** uses the same release: it sends `umd0`, runs `idf.py monitor --no-reset` on the USB-Serial-JTAG console (the `--no-reset` keeps the firmware's in-RAM MIDI hold alive, otherwise USB MIDI would take the port back 10 s after boot), and sends `umd1` when the monitor exits so USB MIDI returns. **Build, Flash, Monitor** re-holds MIDI off after the flash reset and restores it when the monitor exits. While a monitor is open USB MIDI is off — the board is in its console mode.

## Release

Packaged builds are published on the [releases page](https://github.com/moriarty486/md_7_vs_code_extension/releases/latest). Download the latest `esp-board-toolbar-<version>.vsix`, then install it:

```bash
code --install-extension esp-board-toolbar-<version>.vsix
```

Or in VS Code: Extensions view → `...` → **Install from VSIX...**
