# ESP Board Toolbar

VS Code extension providing a bottom panel toolbar for ESP32 development:

- **Build** – Compile firmware for each board
- **Flash** – Flash compiled firmware to the board  
- **Monitor** – Open serial monitor for the board
- **Build, Flash & Monitor** – One-click full workflow
- **Auto-detect serial ports** or manual port selection
- **Workspace auto-configuration** – detects your ESP-IDF projects
- **Per-board terminal output** – separate output channels for each board

## Setup

1. Install the extension
2. Open the "ESP Board Toolbar" panel from the bottom bar
3. Click the gear icon to auto-configure workspace (finds ESP-IDF projects)
4. Or manually assign project folders per board via right-click → "Select Board Project Folder"
5. Click "Auto-Detect Serial Port" or manually select ports per board

## Requirements

- ESP-IDF installed. It is auto-detected from a self-contained local env
  (e.g. `~/Documents/GitHub/esp-idf-env`), the `IDF_PATH` variable, or
  `~/.espressif`. Override with the `espBoardToolbar.idfPath` and
  `espBoardToolbar.idfToolsPath` settings.
- Python 3 with `idf.py` available
- USB serial drivers for your ESP32 boards
