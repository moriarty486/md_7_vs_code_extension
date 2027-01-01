import * as vscode from 'vscode';
import * as child_process from 'child_process';
import { BoardManager } from './boardManager';
import { listMd7Ports } from './md7Ports';

export interface SerialPortEntry {
    path: string;
    manufacturer?: string;
    serialNumber?: string;
    vendorId?: string;
    productId?: string;
}

export class SerialPortManager {
    /**
     * List available serial ports on the system.
     */
    async listPorts(): Promise<SerialPortEntry[]> {
        try {
            // serialport's metadata (VID/PID/serial) is what tells an MD-7
            // Power In control port from its USB-Serial-JTAG console.
            const ports = await listMd7Ports();
            if (ports.length > 0) {
                return ports.map(p => ({
                    path: p.path,
                    manufacturer: p.manufacturer,
                    serialNumber: p.serialNumber,
                    vendorId: p.vendorId,
                    productId: p.productId,
                }));
            }
        } catch {
            // Fall through to system command
        }

        // Fallback: use system commands
        return this.listPortsFallback();
    }

    private listPortsFallback(): SerialPortEntry[] {
        const ports: SerialPortEntry[] = [];

        try {
            if (process.platform === 'darwin') {
                const result = child_process.execSync('ls /dev/cu.* 2>/dev/null || true', { encoding: 'utf-8' });
                const lines = result.trim().split('\n').filter(Boolean);
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed) {
                        ports.push({ path: trimmed });
                    }
                }
            } else if (process.platform === 'linux') {
                const result = child_process.execSync('ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true', { encoding: 'utf-8' });
                const lines = result.trim().split('\n').filter(Boolean);
                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed) {
                        ports.push({ path: trimmed });
                    }
                }
            } else if (process.platform === 'win32') {
                // Windows: use wmic or PowerShell
                try {
                    const result = child_process.execSync(
                        'powershell -Command "[System.IO.Ports.SerialPort]::GetPortNames()"',
                        { encoding: 'utf-8' }
                    );
                    const lines = result.trim().split('\n').filter(Boolean);
                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (trimmed) {
                            ports.push({ path: trimmed });
                        }
                    }
                } catch {
                    // If PowerShell fails, try mode command
                    try {
                        const result = child_process.execSync('mode', { encoding: 'utf-8' });
                        const regex = /(COM\d+):/g;
                        let match;
                        while ((match = regex.exec(result)) !== null) {
                            ports.push({ path: match[1] });
                        }
                    } catch {
                        // Give up
                    }
                }
            }
        } catch {
            // Ignore errors
        }

        return ports;
    }

    /**
     * Auto-detect the serial port for a board. For ESP32, looks for
     * common USB-UART chips (CP210x, CH340, FTDI, etc.)
     */
    async autoDetectPort(boardId: string, boardManager: BoardManager): Promise<void> {
        const ports = await this.listPorts();

        if (ports.length === 0) {
            vscode.window.showWarningMessage(
                `Board ${boardId}: No serial ports detected. Connect your board and try again.`
            );
            return;
        }

        if (ports.length === 1) {
            const port = ports[0].path;
            await boardManager.updateBoard(boardId, { port });
            vscode.window.showInformationMessage(
                `Board ${boardId}: Auto-detected port ${port}`
            );
            return;
        }

        // Multiple ports – try to identify ESP32 by common patterns
        // On macOS: /dev/cu.usbserial-*, /dev/cu.SLAB_USBtoUART, /dev/cu.wchusbserial*
        // On Linux: /dev/ttyUSB*, /dev/ttyACM*
        const espPatterns = [
            /usbserial/i, /usbmodem/i, /SLAB/i, /wchusb/i,
            /ttyUSB/i, /ttyACM/i, /usb-serial/i
        ];

        const likelyEspPorts = ports.filter(p =>
            espPatterns.some(pattern => pattern.test(p.path))
        );

        if (likelyEspPorts.length === 1) {
            const port = likelyEspPorts[0].path;
            await boardManager.updateBoard(boardId, { port });
            vscode.window.showInformationMessage(
                `Board ${boardId}: Auto-detected port ${port}`
            );
            return;
        }

        // Still ambiguous – show picker with all ports
        await this.selectPortForBoard(boardId, boardManager);
    }

    /**
     * Show a quick-pick to manually select a serial port for a board.
     */
    async selectPortForBoard(boardId: string, boardManager: BoardManager): Promise<void> {
        const board = boardManager.getBoard(boardId);
        const ports = await this.listPorts();

        if (ports.length === 0) {
            vscode.window.showWarningMessage('No serial ports detected. Connect your board first.');
            return;
        }

        const items = ports.map(p => ({
            label: p.path,
            description: [p.manufacturer, p.vendorId && p.productId ? `${p.vendorId}:${p.productId}` : '']
                .filter(Boolean).join(' · '),
            detail: p.serialNumber || '',
            portPath: p.path
        }));

        // Pre-select current port if set
        if (board?.port) {
            const currentIdx = items.findIndex(i => i.portPath === board.port);
            if (currentIdx >= 0) {
                // Move to top
                const current = items.splice(currentIdx, 1)[0];
                current.description = '(current) ' + current.description;
                items.unshift(current);
            }
        }

        const selected = await vscode.window.showQuickPick(items, {
            placeHolder: `Select serial port for Board ${boardId}`,
            matchOnDescription: true
        });

        if (selected) {
            await boardManager.updateBoard(boardId, { port: selected.portPath });
            vscode.window.showInformationMessage(
                `Board ${boardId}: Port set to ${selected.portPath}`
            );
        }
    }
}
