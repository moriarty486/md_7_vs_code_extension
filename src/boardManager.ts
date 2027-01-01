import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { TerminalManager } from './terminalManager';
import { resolveFlashPort } from './md7Ports';

export interface BoardConfig {
    id: string;
    name: string;
    projectPath: string;
    port: string;
    target: string;
    baudRate: number;       // monitor baud rate (from sdkconfig)
    flashBaudRate: number;  // flash baud rate (usually 460800 for faster flashing)
}

export class BoardManager {
    private context: vscode.ExtensionContext;
    private boardsKey = 'espBoardToolbar.boards';
    /** Self-contained local ESP-IDF env discovered at runtime (idf clone + sibling tools/) */
    private localIdfEnv?: { idfPath: string; toolsPath?: string };

    constructor(context: vscode.ExtensionContext) {
        this.context = context;
    }

    /** Get terminal name for a board */
    private getTerminalName(boardId: string): string {
        const board = this.getBoard(boardId);
        return board ? `Board ${boardId} (${board.name.split('(')[1]?.replace(')', '') || board.target})` : `Board ${boardId}`;
    }

    /** Get or create a VS Code terminal for a board */
    private getOrCreateTerminal(boardId: string, cwd: string, env: { [key: string]: string }): vscode.Terminal {
        const name = this.getTerminalName(boardId);
        // Reuse existing terminal if available
        const existing = vscode.window.terminals.find(t => t.name === name);
        if (existing) {
            existing.show(true);
            return existing;
        }
        const terminal = vscode.window.createTerminal({
            name,
            cwd,
            env,
        });
        terminal.show(true);
        return terminal;
    }

    /** Check if a board's terminal exists */
    isMonitorRunning(boardId: string): boolean {
        const name = this.getTerminalName(boardId);
        return vscode.window.terminals.some(t => t.name === name);
    }

    /** Find a board's terminal if it exists */
    private getBoardTerminal(boardId: string): vscode.Terminal | undefined {
        const name = this.getTerminalName(boardId);
        return vscode.window.terminals.find(t => t.name === name);
    }

    /**
     * Stop the monitor process by sending Ctrl+].
     * Keeps the terminal window open — it can be reused.
     */
    stopMonitor(boardId: string, terminalManager: TerminalManager): void {
        const terminal = this.getBoardTerminal(boardId);
        if (terminal) {
            terminalManager.append(boardId, '\n⏹ Stopping monitor...\n');
            terminal.sendText('\x1d'); // Ctrl+] exits idf_monitor
        }
    }

    /** Stop all board monitors (keeps terminal windows) */
    stopAllMonitors(terminalManager: TerminalManager): void {
        for (const board of this.getBoards()) {
            this.stopMonitor(board.id, terminalManager);
        }
    }

    /** Get all board configurations */
    getBoards(): BoardConfig[] {
        const config = vscode.workspace.getConfiguration();
        return config.get<BoardConfig[]>(this.boardsKey) || [];
    }

    /** Update a specific board configuration */
    async updateBoard(boardId: string, updates: Partial<BoardConfig>): Promise<void> {
        const config = vscode.workspace.getConfiguration();
        const boards = this.getBoards();
        const idx = boards.findIndex(b => b.id === boardId);
        if (idx === -1) {
            vscode.window.showErrorMessage(`Board "${boardId}" not found.`);
            return;
        }
        boards[idx] = { ...boards[idx], ...updates };
        await config.update(this.boardsKey, boards, vscode.ConfigurationTarget.Workspace);
    }

    /** Get a single board config */
    getBoard(boardId: string): BoardConfig | undefined {
        return this.getBoards().find(b => b.id === boardId);
    }

    /**
     * Resolve the port esptool should use for this board.
     *
     * Board A normally runs USB MIDI on its Power In port, which hides the
     * USB-Serial-JTAG console esptool needs.  The firmware exposes a CDC
     * control console beside MIDI; sending `umd0` there releases Power In
     * and the console port appears — no need to switch Settings → Developer
     * → Debug Mode first.  A changed port is saved back to the board config.
     */
    private async ensureFlashPort(
        boardId: string,
        terminalManager: TerminalManager,
        quiet = false
    ): Promise<string | undefined> {
        const board = this.getBoard(boardId);
        if (!board) { return undefined; }
        const isBoardA = boardId.toUpperCase() === 'A';
        const result = await resolveFlashPort({
            configuredPort: board.port,
            wakeWithUmd0: isBoardA,
            log: msg => terminalManager.append(boardId, `\n${msg}\n`),
        });
        if (result.port) {
            if (result.changed) {
                await this.updateBoard(boardId, { port: result.port });
                terminalManager.append(boardId, `Board ${boardId}: port set to ${result.port}\n`);
            }
            return result.port;
        }
        if (!quiet) {
            vscode.window.showErrorMessage(
                isBoardA
                    ? `Board ${boardId}: Power In is not reachable over USB. Check the USB-C cable (or enable Settings → Developer → Debug Mode on the MD-7 to use its console port directly).`
                    : `Board ${boardId}: serial port ${board.port || '(not set)'} is not available.`
            );
        }
        return undefined;
    }

    // ── Build / Flash / Monitor Operations (VS Code built-in terminals) ──

    async build(context: vscode.ExtensionContext, boardId: string, terminalManager: TerminalManager): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board?.projectPath || !fs.existsSync(board.projectPath)) {
            vscode.window.showErrorMessage(`Board ${boardId}: No valid project path.`);
            return;
        }
        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Pause any running monitor, reuse the terminal window
        this.stopMonitor(boardId, terminalManager);
        await new Promise(r => setTimeout(r, 1500));

        const env = this.buildIdfEnv(idfPath, board.target);
        const pythonPath = this.getPythonPath();
        this.runWithTempScript(boardId, board.projectPath, env,
            `${this.quote(pythonPath)} ${this.quote(path.join(idfPath, 'tools', 'idf.py'))} build`,
            terminalManager, `BUILD ${board.name}`);
    }

    async flash(context: vscode.ExtensionContext, boardId: string, terminalManager: TerminalManager): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board?.projectPath || !fs.existsSync(board.projectPath)) {
            vscode.window.showErrorMessage(`Board ${boardId}: No valid project path.`);
            return;
        }
        if (!board.port) {
            const action = await vscode.window.showWarningMessage(
                `Board ${boardId}: No serial port set. Auto-detect?`, 'Auto-Detect', 'Select Manually', 'Cancel');
            if (action === 'Auto-Detect') {
                const { SerialPortManager } = await import('./serialPortManager');
                await new SerialPortManager().autoDetectPort(boardId, this);
            } else if (action === 'Select Manually') {
                const { SerialPortManager } = await import('./serialPortManager');
                await new SerialPortManager().selectPortForBoard(boardId, this);
            } else { return; }
            const updated = this.getBoard(boardId);
            if (!updated?.port) { return; }
        }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Pause any running monitor, reuse the terminal window
        this.stopMonitor(boardId, terminalManager);
        await new Promise(r => setTimeout(r, 1500));

        // Board A may still be running USB MIDI on Power In: release it now
        // (umd0 on the CDC control console) so the console port is present.
        const flashPort = await this.ensureFlashPort(boardId, terminalManager);
        if (!flashPort) { return; }

        const b = this.getBoard(boardId)!;
        const env = this.buildIdfEnv(idfPath, b.target);
        const pythonPath = this.getPythonPath();
        const flashBaud = b.flashBaudRate || b.baudRate;
        this.runWithTempScript(boardId, b.projectPath, env,
            `${this.quote(pythonPath)} ${this.quote(path.join(idfPath, 'tools', 'idf.py'))} flash -p ${flashPort} -b ${flashBaud}`,
            terminalManager, `FLASH ${b.name}`);
    }

    async monitor(context: vscode.ExtensionContext, boardId: string, terminalManager: TerminalManager): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board?.port) { vscode.window.showErrorMessage(`Board ${boardId}: No serial port set.`); return; }
        if (!board?.projectPath) { vscode.window.showErrorMessage(`Board ${boardId}: No project path set.`); return; }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Stop any running monitor first, wait for it to exit
        this.stopMonitor(boardId, terminalManager);
        await new Promise(r => setTimeout(r, 1500));

        // Board A: release USB MIDI on Power In (umd0) so the USB-Serial-JTAG
        // console is the monitor port — same mechanism as Flash.
        const port = await this.ensureFlashPort(boardId, terminalManager);
        if (!port) { return; }
        const isBoardA = boardId.toUpperCase() === 'A';

        const env = this.buildIdfEnv(idfPath, board.target);
        const pythonPath = this.getPythonPath();

        // --no-reset keeps the firmware's MIDI hold alive: a reset clears it
        // and USB MIDI would take the port back 10 s after boot.
        const monitorCmd = this.monitorShellCommand(pythonPath, idfPath, port, board.baudRate, isBoardA);
        let commands = monitorCmd;
        if (isBoardA) {
            const consoleTool = `${this.quote(pythonPath)} ${this.quote(this.md7ConsoleScriptPath())}`;
            commands = [
                `${consoleTool} send ${this.quote(port)} umd0 || true`,
                `${monitorCmd} || true`,
                `${consoleTool} send ${this.quote(port)} umd1 || true`,
            ].join('\n');
        }

        // Write env + monitor command to temp script, then wrap with `script` for TTY
        this.runWithTempScript(boardId, board.projectPath, env, commands,
            terminalManager, `MONITOR ${board.name} (${port} @ ${board.baudRate})`);
    }

    async buildFlashMonitor(context: vscode.ExtensionContext, boardId: string, terminalManager: TerminalManager): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board?.projectPath || !fs.existsSync(board.projectPath)) {
            vscode.window.showErrorMessage(`Board ${boardId}: No valid project path.`); return;
        }
        if (!board.port) {
            const action = await vscode.window.showWarningMessage(
                `Board ${boardId}: No serial port set. Auto-detect?`, 'Auto-Detect', 'Select Manually', 'Cancel');
            if (action === 'Auto-Detect') {
                const { SerialPortManager } = await import('./serialPortManager');
                await new SerialPortManager().autoDetectPort(boardId, this);
            } else if (action === 'Select Manually') {
                const { SerialPortManager } = await import('./serialPortManager');
                await new SerialPortManager().selectPortForBoard(boardId, this);
            } else { return; }
        }

        const b = this.getBoard(boardId);
        if (!b?.port || !b?.projectPath) { return; }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Stop any running monitor first, wait for it to exit
        this.stopMonitor(boardId, terminalManager);
        await new Promise(r => setTimeout(r, 1500));

        // Board A may still be running USB MIDI on Power In: release it now
        // (umd0 on the CDC control console) so the console port is present.
        const flashPort = await this.ensureFlashPort(boardId, terminalManager);
        if (!flashPort) { return; }

        const env = this.buildIdfEnv(idfPath, b.target);
        const pythonPath = this.getPythonPath();
        const idfPy = this.quote(path.join(idfPath, 'tools', 'idf.py'));
        const isBoardA = boardId.toUpperCase() === 'A';
        const monitorCmd = this.monitorShellCommand(pythonPath, idfPath, flashPort, b.baudRate, isBoardA);
        // After the flash reset Board A boots with MIDI auto-start (~10 s).
        // Hold it off on the console before monitoring; restore it afterwards.
        const consoleTool = `${this.quote(pythonPath)} ${this.quote(this.md7ConsoleScriptPath())}`;
        const boardAConsole = isBoardA
            ? `${consoleTool} hold ${this.quote(flashPort)} || true\n${monitorCmd}\n${consoleTool} send ${this.quote(flashPort)} umd1 || true`
            : monitorCmd;

        terminalManager.append(boardId, `\n=== BUILD + FLASH + MONITOR ${b.name} ===\nTarget: ${b.target} | Port: ${flashPort}\n\n`);

        // Write to temp script to avoid terminal echo corruption on long commands
        const scriptPath = path.join(b.projectPath, '.esp_toolbar_build.sh');
        const scriptContent = `#!/bin/bash
set -e
${this.envExports(env)}
echo "=== Build+Flash+Monitor ${b.name} ==="
${pythonPath} ${idfPy} build
${pythonPath} ${idfPy} flash -p ${flashPort} -b ${b.flashBaudRate || b.baudRate}
${boardAConsole}
`;
        fs.writeFileSync(scriptPath, scriptContent, { mode: 0o755 });

        const terminal = this.getOrCreateTerminal(boardId, b.projectPath, env);
        terminal.sendText('bash .esp_toolbar_build.sh');
        terminal.show(true);
        await vscode.commands.executeCommand('workbench.action.terminal.focus');
        await vscode.commands.executeCommand('workbench.action.terminal.focus');
    }

    async clean(context: vscode.ExtensionContext, boardId: string, terminalManager: TerminalManager): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board?.projectPath) { vscode.window.showErrorMessage(`Board ${boardId}: No project path set.`); return; }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Pause any running monitor, reuse the terminal window
        this.stopMonitor(boardId, terminalManager);
        await new Promise(r => setTimeout(r, 1500));

        const env = this.buildIdfEnv(idfPath, board.target);
        const pythonPath = this.getPythonPath();
        this.runWithTempScript(boardId, board.projectPath, env,
            `${this.quote(pythonPath)} ${this.quote(path.join(idfPath, 'tools', 'idf.py'))} fullclean`,
            terminalManager, `CLEAN ${board.name}`);
    }

    /**
     * Open monitor terminals for all configured boards.
     * All terminals get proper names; drag tabs to arrange in a split grid.
     * VS Code remembers your split layout across sessions.
     */
    async monitorAllBoards(context: vscode.ExtensionContext, terminalManager: TerminalManager): Promise<void> {
        const boards = this.getBoards().filter(b => b.projectPath && b.port);
        if (boards.length === 0) {
            vscode.window.showErrorMessage('No boards configured with both project path and serial port.');
            return;
        }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Pause all existing monitors (don't dispose terminals)
        this.stopAllMonitors(terminalManager);
        await new Promise(r => setTimeout(r, 2000)); // wait for monitors to exit

        const pythonPath = this.getPythonPath();

        for (let i = 0; i < boards.length; i++) {
            const board = boards[i];
            const isBoardA = board.id.toUpperCase() === 'A';
            // Board A: wake the USB-Serial-JTAG console from USB MIDI (umd0)
            // and restore MIDI (umd1) when the monitor exits.
            if (isBoardA) {
                const resolved = await this.ensureFlashPort(board.id, terminalManager, true);
                if (resolved) { board.port = resolved; }
            }
            const env = this.buildIdfEnv(idfPath, board.target);
            const monitorCmd = this.monitorShellCommand(pythonPath, idfPath, board.port, board.baudRate, isBoardA);
            let monCmd = `${this.envExports(env)}; ${monitorCmd}`;
            if (isBoardA) {
                const consoleTool = `${this.quote(pythonPath)} ${this.quote(this.md7ConsoleScriptPath())}`;
                monCmd = `${this.envExports(env)}; ${consoleTool} send ${this.quote(board.port)} umd0 || true; ${monitorCmd} || true; ${consoleTool} send ${this.quote(board.port)} umd1 || true`;
            }

            // Reuse existing terminal or create new one
            const terminal = this.getOrCreateTerminal(board.id, board.projectPath, env);
            if (i === 0) { terminal.show(true); }
            terminal.sendText(monCmd);
            terminalManager.append(board.id, `\n=== MONITOR ${board.name} ===\nPort: ${board.port} @ ${board.baudRate}\n\n`);
            await new Promise(r => setTimeout(r, 300));
        }
    }

    /**
     * Build, flash, and monitor ALL configured boards simultaneously.
     * Each board reuses its own terminal window.
     */
    async buildFlashMonitorAllBoards(context: vscode.ExtensionContext, terminalManager: TerminalManager): Promise<void> {
        const boards = this.getBoards().filter(b => b.projectPath && b.port);
        if (boards.length === 0) {
            vscode.window.showErrorMessage('No boards configured with both project path and serial port.');
            return;
        }

        const idfPath = await this.getIdfPath();
        if (!idfPath) { vscode.window.showErrorMessage('ESP-IDF path not found.'); return; }

        // Exit any running monitors first — send Ctrl+] to each, then wait
        for (const board of boards) {
            const terminal = this.getBoardTerminal(board.id);
            if (terminal) {
                terminalManager.append(board.id, '\n⏹ Stopping monitor...\n');
                terminal.sendText('\x1d'); // Ctrl+] exits idf_monitor
            }
        }
        // Wait for monitors to fully exit before sending new commands
        await new Promise(r => setTimeout(r, 3000));

        const pythonPath = this.getPythonPath();
        const idfPy = this.quote(path.join(idfPath, 'tools', 'idf.py'));

        for (let i = 0; i < boards.length; i++) {
            const board = boards[i];
            // Release Board A from USB MIDI if needed (no-op for B/C).
            const resolvedPort = await this.ensureFlashPort(board.id, terminalManager, true);
            if (resolvedPort) { board.port = resolvedPort; }
            const env = this.buildIdfEnv(idfPath, board.target);
            const isBoardA = board.id.toUpperCase() === 'A';
            const monitorCmd = this.monitorShellCommand(pythonPath, idfPath, board.port, board.baudRate, isBoardA);
            const consoleTool = `${this.quote(pythonPath)} ${this.quote(this.md7ConsoleScriptPath())}`;
            const boardAConsole = isBoardA
                ? `${consoleTool} hold ${this.quote(board.port)} || true\n${monitorCmd}\n${consoleTool} send ${this.quote(board.port)} umd1 || true`
                : monitorCmd;

            terminalManager.append(board.id, `\n=== BUILD + FLASH + MONITOR ${board.name} ===\nTarget: ${board.target} | Port: ${board.port}\n\n`);

            const scriptPath = path.join(board.projectPath, '.esp_toolbar_build.sh');
            const scriptContent = `#!/bin/bash
set -e
${this.envExports(env)}
echo "=== Build+Flash+Monitor ${board.name} ==="
${pythonPath} ${idfPy} build
${pythonPath} ${idfPy} flash -p ${board.port} -b ${board.flashBaudRate || board.baudRate}
${boardAConsole}
`;
            fs.writeFileSync(scriptPath, scriptContent, { mode: 0o755 });

            const terminal = this.getOrCreateTerminal(board.id, board.projectPath, env);
            terminal.sendText('bash .esp_toolbar_build.sh');

            if (i === 0) {
                terminal.show(true);
                await vscode.commands.executeCommand('workbench.action.terminal.focus');
            }

            if (i < boards.length - 1) {
                await new Promise(r => setTimeout(r, 500));
            }
        }
    }

    // ── Workspace Configuration ──

    async autoConfigureIfNeeded(): Promise<void> {
        const boards = this.getBoards();
        const hasAnyConfigured = boards.some(b => b.projectPath !== '');
        if (!hasAnyConfigured) {
            const action = await vscode.window.showInformationMessage(
                'ESP Board Toolbar: No boards configured. Auto-configure workspace?',
                'Yes', 'Not Now'
            );
            if (action === 'Yes') {
                await this.autoConfigureWorkspace();
            }
        }
    }

    async autoConfigureWorkspace(): Promise<void> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            vscode.window.showErrorMessage('No workspace folders open. Open an ESP-IDF workspace first.');
            return;
        }

        // Find all CMakeLists.txt files that look like ESP-IDF projects
        const espProjects: { name: string; path: string; target: string; baudRate: number; flashBaudRate: number }[] = [];

        for (const folder of workspaceFolders) {
            const cmakePath = path.join(folder.uri.fsPath, 'CMakeLists.txt');
            if (fs.existsSync(cmakePath)) {
                const content = fs.readFileSync(cmakePath, 'utf-8');
                if (content.includes('idf.py') || content.includes('IDF_PATH') || content.includes('project.cmake') || content.includes('esp-idf')) {
                    // Detect target and baud rate from sdkconfig
                    let target = 'esp32';
                    let baudRate = 115200;      // monitor baud: must match firmware console baud
                    let flashBaudRate = 460800; // flash baud can be high
                    const sdkconfigPath = path.join(folder.uri.fsPath, 'sdkconfig');
                    if (fs.existsSync(sdkconfigPath)) {
                        const sdkconfig = fs.readFileSync(sdkconfigPath, 'utf-8');
                        if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32S3')) {
                            target = 'esp32s3';
                        } else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32C3')) {
                            target = 'esp32c3';
                        } else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32C6')) {
                            target = 'esp32c6';
                        } else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32S2')) {
                            target = 'esp32s2';
                        }
                        // Extract monitor baud rate
                        const baudMatch = sdkconfig.match(/CONFIG_ESPTOOLPY_MONITOR_BAUD=(\d+)/);
                        if (baudMatch) {
                            baudRate = parseInt(baudMatch[1], 10);
                        }
                        // Extract flash baud rate (separate from monitor)
                        const flashBaudMatch = sdkconfig.match(/CONFIG_ESPTOOLPY_BAUD[^_](\d+)/);
                        if (!flashBaudMatch) {
                            // Try alternative key
                            const altMatch = sdkconfig.match(/CONFIG_ESPTOOLPY_FLASH_BAUD=(\d+)/);
                            if (altMatch) { flashBaudRate = parseInt(altMatch[1], 10); }
                        }
                    }
                    // Also check CMakeLists for explicit target
                    if (content.includes('IDF_TARGET "esp32s3"') || content.includes('IDF_TARGET esp32s3')) {
                        target = 'esp32s3';
                    }

                    espProjects.push({
                        name: path.basename(folder.uri.fsPath),
                        path: folder.uri.fsPath,
                        target,
                        baudRate,
                        flashBaudRate
                    });
                }
            }
        }

        if (espProjects.length === 0) {
            vscode.window.showInformationMessage('No ESP-IDF projects found in workspace. Add a CMakeLists.txt with ESP-IDF configuration.');
            return;
        }

        // Map to boards A, B, C
        const boards = this.getBoards();
        for (let i = 0; i < Math.min(espProjects.length, boards.length); i++) {
            boards[i].projectPath = espProjects[i].path;
            boards[i].target = espProjects[i].target;
            boards[i].baudRate = espProjects[i].baudRate;
            boards[i].flashBaudRate = espProjects[i].flashBaudRate;
            boards[i].name = `Board ${boards[i].id} (${espProjects[i].name})`;
        }

        const config = vscode.workspace.getConfiguration();
        await config.update(this.boardsKey, boards, vscode.ConfigurationTarget.Workspace);

        const names = espProjects.slice(0, 3).map(p => p.name).join(', ');
        vscode.window.showInformationMessage(`Auto-configured ${Math.min(espProjects.length, 3)} board(s): ${names}`);

        // Now try to auto-detect ports
        const { SerialPortManager } = await import('./serialPortManager');
        const sm = new SerialPortManager();
        for (let i = 0; i < Math.min(espProjects.length, boards.length); i++) {
            await sm.autoDetectPort(boards[i].id, this);
        }
    }

    async selectProjectFolder(boardId: string): Promise<void> {
        const result = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            openLabel: `Select ${boardId} Project Folder`,
            title: `Select project folder for Board ${boardId}`
        });

        if (result && result.length > 0) {
            const folderPath = result[0].fsPath;
            // Verify it looks like an ESP-IDF project
            const cmakePath = path.join(folderPath, 'CMakeLists.txt');
            if (!fs.existsSync(cmakePath)) {
                const proceed = await vscode.window.showWarningMessage(
                    'No CMakeLists.txt found in selected folder. Use anyway?',
                    'Yes', 'Cancel'
                );
                if (proceed !== 'Yes') { return; }
            }
            await this.updateBoard(boardId, { projectPath: folderPath });

            // Try to detect target
            const sdkconfigPath = path.join(folderPath, 'sdkconfig');
            if (fs.existsSync(sdkconfigPath)) {
                const sdkconfig = fs.readFileSync(sdkconfigPath, 'utf-8');
                let target = 'esp32';
                if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32S3')) { target = 'esp32s3'; }
                else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32C3')) { target = 'esp32c3'; }
                else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32C6')) { target = 'esp32c6'; }
                else if (sdkconfig.includes('CONFIG_IDF_TARGET_ESP32S2')) { target = 'esp32s2'; }
                await this.updateBoard(boardId, { target });
            }

            const board = this.getBoard(boardId);
            vscode.window.showInformationMessage(
                `Board ${boardId}: Set project to ${path.basename(folderPath)} (${board?.target || 'esp32'})`
            );
        }
    }

    async openBoardSettings(boardId: string): Promise<void> {
        const board = this.getBoard(boardId);
        if (!board) { return; }

        // Open workspace settings focused on board configuration
        await vscode.commands.executeCommand('workbench.action.openWorkspaceSettings', {
            query: 'espBoardToolbar.boards'
        });
    }

    // ── Helpers ──

    private getPythonPath(): string {
        const config = vscode.workspace.getConfiguration();
        const configured = config.get<string>('espBoardToolbar.pythonPath');
        if (configured && configured !== 'python3') {
            return configured;
        }

        // Try to find the absolute Python from IDF tools
        // Checks the python_env directory (standard IDF tools installer layout)
        const home = process.env.HOME || os.homedir();
        const toolsPath = this.getToolsPath(this.localIdfEnv?.idfPath) || path.join(home, '.espressif');
        const pythonEnvDir = path.join(toolsPath, 'python_env');
        if (fs.existsSync(pythonEnvDir)) {
            try {
                const envDirs = fs.readdirSync(pythonEnvDir, { withFileTypes: true })
                    .filter(d => d.isDirectory() && d.name.startsWith('idf'));
                if (envDirs.length > 0) {
                    // Prefer 'python' (IDF typically configures with this), fallback to 'python3'
                    const pythonBin = path.join(pythonEnvDir, envDirs[0].name, 'bin', 'python');
                    if (fs.existsSync(pythonBin)) {
                        return pythonBin;
                    }
                    const python3Bin = path.join(pythonEnvDir, envDirs[0].name, 'bin', 'python3');
                    if (fs.existsSync(python3Bin)) {
                        return python3Bin;
                    }
                }
            } catch { /* ignore */ }
        }

        return 'python3';
    }

    /**
     * Look for a self-contained ESP-IDF env: a directory containing an `esp-idf`
     * clone (with tools/idf.py) and, optionally, a sibling `tools/` dir holding
     * python_env + toolchains. Searches common developer locations such as
     * ~/Documents/GitHub/esp-idf-env.
     */
    private findLocalIdfEnv(): { idfPath: string; toolsPath?: string } | undefined {
        const home = process.env.HOME || os.homedir();
        const parents = [
            path.join(home, 'Documents', 'GitHub'),
            path.join(home, 'Documents'),
            home,
        ];
        const seen = new Set<string>();
        for (const parent of parents) {
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(parent, { withFileTypes: true });
            } catch { continue; }
            for (const entry of entries) {
                if (!entry.isDirectory()) { continue; }
                const idfPath = path.join(parent, entry.name, 'esp-idf');
                if (seen.has(idfPath)) { continue; }
                seen.add(idfPath);
                if (!fs.existsSync(path.join(idfPath, 'tools', 'idf.py'))) { continue; }
                const toolsPath = path.join(parent, entry.name, 'tools');
                return { idfPath, toolsPath: fs.existsSync(toolsPath) ? toolsPath : undefined };
            }
        }
        return undefined;
    }

    /**
     * Resolve the IDF tools directory (IDF_TOOLS_PATH).
     * Order: explicit setting → discovered local env → sibling `tools/` next to
     * the IDF clone → ~/.espressif.
     */
    private getToolsPath(idfPath?: string): string | undefined {
        const config = vscode.workspace.getConfiguration();
        const configured = config.get<string>('espBoardToolbar.idfToolsPath');
        if (configured && fs.existsSync(configured)) {
            return configured;
        }
        const home = process.env.HOME || os.homedir();
        const candidates = [
            this.localIdfEnv?.toolsPath,
            idfPath ? path.join(path.dirname(idfPath), 'tools') : undefined,
            path.join(home, '.espressif'),
        ];
        for (const candidate of candidates) {
            if (candidate && (fs.existsSync(path.join(candidate, 'python_env')) || fs.existsSync(path.join(candidate, 'tools')))) {
                return candidate;
            }
        }
        return undefined;
    }

    async getIdfPath(): Promise<string | undefined> {
        // 1. Check VS Code setting first
        const config = vscode.workspace.getConfiguration();
        const configuredPath = config.get<string>('espBoardToolbar.idfPath');
        if (configuredPath && fs.existsSync(configuredPath) && fs.existsSync(path.join(configuredPath, 'tools', 'idf.py'))) {
            return configuredPath;
        }

        // 2. Check environment variable (inherited from parent process)
        if (process.env.IDF_PATH && fs.existsSync(process.env.IDF_PATH) && fs.existsSync(path.join(process.env.IDF_PATH, 'tools', 'idf.py'))) {
            return process.env.IDF_PATH;
        }

        // 3. Look for a self-contained local env (e.g. ~/Documents/GitHub/esp-idf-env)
        const localEnv = this.findLocalIdfEnv();
        if (localEnv) {
            this.localIdfEnv = localEnv;
            return localEnv.idfPath;
        }

        // 4. Try shell-based detection — source the user's shell rc file and echo IDF_PATH
        const shellIdf = await this.detectIdfFromShell();
        if (shellIdf) { return shellIdf; }

        // 5. Try which idf.py and derive path
        const whichIdf = await this.detectIdfFromWhich();
        if (whichIdf) { return whichIdf; }

        // 6. Check common locations (with globbing)
        const home = process.env.HOME || os.homedir();
        const commonPatterns = [
            // .espressif layout (ESP-IDF tools installer)
            path.join(home, '.espressif', 'v5.5.3', 'esp-idf'),
            path.join(home, '.espressif', 'v5.5', 'esp-idf'),
            path.join(home, '.espressif', 'v5.4', 'esp-idf'),
            path.join(home, '.espressif', 'v5.3', 'esp-idf'),
            // Standard install
            path.join(home, 'esp', 'esp-idf'),
            path.join(home, 'esp-idf'),
            // Versioned installs
            path.join(home, 'esp', 'v5.5.3'),
            path.join(home, 'esp', 'v5.5'),
            path.join(home, 'esp', 'v5.4'),
            path.join(home, 'esp', 'v5.3'),
            path.join(home, 'esp', 'v5.2'),
            path.join(home, 'esp', 'v5.1'),
            path.join(home, 'esp', 'v5.0'),
            path.join(home, 'esp', 'v4.4'),
            // Framework-specific
            path.join(home, 'esp', 'esp-idf-v5.2.2'),
            // System
            '/opt/esp/idf',
        ];

        // Also try to glob ~/.espressif/v*/esp-idf/ directories
        try {
            const espressifDir = path.join(home, '.espressif');
            if (fs.existsSync(espressifDir)) {
                const entries = fs.readdirSync(espressifDir, { withFileTypes: true });
                for (const entry of entries) {
                    if (entry.isDirectory() && entry.name.startsWith('v')) {
                        const idfPath = path.join(espressifDir, entry.name, 'esp-idf');
                        if (fs.existsSync(path.join(idfPath, 'tools', 'idf.py'))) {
                            return idfPath;
                        }
                    }
                }
            }
        } catch { /* ignore */ }

        // Also try to glob ~/esp/v* directories
        try {
            const espDir = path.join(home, 'esp');
            if (fs.existsSync(espDir)) {
                const entries = fs.readdirSync(espDir, { withFileTypes: true });
                for (const entry of entries) {
                    if (entry.isDirectory()) {
                        const p = path.join(espDir, entry.name);
                        if (fs.existsSync(path.join(p, 'tools', 'idf.py'))) {
                            return p;
                        }
                    }
                }
            }
        } catch { /* ignore */ }

        // Check exact paths from the common list
        for (const p of commonPatterns) {
            if (fs.existsSync(p) && fs.existsSync(path.join(p, 'tools', 'idf.py'))) {
                return p;
            }
        }

        // 7. Still not found — prompt the user
        const action = await vscode.window.showErrorMessage(
            'ESP-IDF not found. The IDF_PATH environment variable is not set and no installation was auto-detected.',
            'Set IDF Path...', 'Run export.sh first', 'Help'
        );

        if (action === 'Set IDF Path...') {
            const result = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: 'Select ESP-IDF folder',
                title: 'Select the root folder of ESP-IDF (contains tools/idf.py)'
            });
            if (result && result.length > 0) {
                const selected = result[0].fsPath;
                if (fs.existsSync(path.join(selected, 'tools', 'idf.py'))) {
                    await config.update('espBoardToolbar.idfPath', selected, vscode.ConfigurationTarget.Workspace);
                    vscode.window.showInformationMessage(`IDF_PATH set to: ${selected}`);
                    return selected;
                } else {
                    vscode.window.showErrorMessage('Selected folder does not contain tools/idf.py. Is this the ESP-IDF root?');
                }
            }
        } else if (action === 'Run export.sh first') {
            vscode.window.showInformationMessage(
                'Run this in your terminal first:\n\n. $IDF_PATH/export.sh\n\nThen reload VS Code (Cmd+Shift+P → Reload Window).'
            );
        } else if (action === 'Help') {
            vscode.env.openExternal(vscode.Uri.parse('https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/index.html'));
        }

        return undefined;
    }

    /**
     * Try to detect IDF_PATH by sourcing the user's shell config and echoing the variable.
     * This reads the env that would be available in a normal terminal.
     */
    private async detectIdfFromShell(): Promise<string | undefined> {
        try {
            const shell = process.env.SHELL || '/bin/zsh';

            // Try to source common profile files and echo IDF_PATH
            const home = process.env.HOME || os.homedir();
            const profileFiles = [
                path.join(home, '.zshrc'),
                path.join(home, '.bashrc'),
                path.join(home, '.bash_profile'),
                path.join(home, '.profile'),
                path.join(home, 'esp', 'esp-idf', 'export.sh'),
            ];

            // Find which profile files exist
            const existingProfiles = profileFiles.filter(p => fs.existsSync(p));

            // Build a command that sources profiles and echoes IDF_PATH
            let sourceCmd = '';
            for (const pf of existingProfiles) {
                sourceCmd += `[ -f "${pf}" ] && . "${pf}" 2>/dev/null; `;
            }
            sourceCmd += 'echo "IDF_PATH=$IDF_PATH"';

            const childProcess = await import('child_process');
            const result = childProcess.execSync(sourceCmd, {
                shell,
                encoding: 'utf-8',
                timeout: 5000,
                env: { ...process.env as any, HOME: home }
            });

            const match = result.match(/IDF_PATH=(.+)/);
            if (match && match[1] && match[1].trim()) {
                const idfPath = match[1].trim();
                if (fs.existsSync(idfPath) && fs.existsSync(path.join(idfPath, 'tools', 'idf.py'))) {
                    return idfPath;
                }
            }
        } catch {
            // Shell detection failed — not critical
        }
        return undefined;
    }

    /**
     * Try to find IDF by locating idf.py on PATH and deriving the IDF root.
     */
    private async detectIdfFromWhich(): Promise<string | undefined> {
        try {
            const childProcess = await import('child_process');
            const result = childProcess.execSync('which idf.py 2>/dev/null || true', {
                encoding: 'utf-8',
                timeout: 3000
            }).trim();

            if (result) {
                // idf.py is at $IDF_PATH/tools/idf.py
                const idfPyPath = result;
                // Resolve symlinks
                let realPath = idfPyPath;
                try {
                    realPath = fs.realpathSync(idfPyPath);
                } catch { /* ignore */ }
                // Go up from tools/idf.py to get IDF root
                const idfRoot = path.dirname(path.dirname(realPath));
                if (fs.existsSync(path.join(idfRoot, 'tools', 'idf.py'))) {
                    return idfRoot;
                }
            }
        } catch {
            // which failed — not critical
        }
        return undefined;
    }

    private buildIdfEnv(idfPath: string, target?: string): { [key: string]: string } {
        const env: { [key: string]: string } = { ...process.env as { [key: string]: string } };
        env.IDF_PATH = idfPath;
        // Set the target chip (esp32, esp32s3, etc.) — prevents "IDF_TARGET is set to esp32" errors
        if (target) {
            env.IDF_TARGET = target;
        }

        // Locate the ESP-IDF tools directory (setting → local env → sibling tools/ → ~/.espressif)
        const toolsPath = this.getToolsPath(idfPath);
        if (toolsPath) {
            env.IDF_TOOLS_PATH = toolsPath;

            // Auto-detect Python virtual env (handles py3.9, py3.11, py3.12, etc.)
            const pythonEnvDir = path.join(toolsPath, 'python_env');
            if (fs.existsSync(pythonEnvDir)) {
                try {
                    const envDirs = fs.readdirSync(pythonEnvDir, { withFileTypes: true })
                        .filter(d => d.isDirectory() && d.name.startsWith('idf'));
                    if (envDirs.length > 0) {
                        const pythonEnvPath = path.join(pythonEnvDir, envDirs[0].name);
                        const pythonBin = path.join(pythonEnvPath, 'bin');
                        if (fs.existsSync(pythonBin)) {
                            env.PATH = `${pythonBin}:${env.PATH || ''}`;
                            // IDF_PYTHON_ENV_PATH is required by idf.py
                            env.IDF_PYTHON_ENV_PATH = pythonEnvPath;
                        }
                    }
                } catch { /* ignore */ }
            }

            // Also add .espressif/tools to PATH for toolchain binaries
            const toolsBinDir = path.join(toolsPath, 'tools');
            if (fs.existsSync(toolsBinDir)) {
                try {
                    const toolDirs = fs.readdirSync(toolsBinDir, { withFileTypes: true })
                        .filter(d => d.isDirectory());
                    for (const toolDir of toolDirs) {
                        const toolPath = path.join(toolsBinDir, toolDir.name);
                        // Pattern 1: tool/bin/ — e.g. esp-clang/bin/
                        const binPath = path.join(toolPath, 'bin');
                        if (fs.existsSync(binPath)) {
                            env.PATH = `${binPath}:${env.PATH || ''}`;
                        }
                        // Pattern 2: tool/version/ — binaries directly in version dir
                        // e.g. ninja/1.12.1/ninja, openocd-esp32/v0.12.0-esp32-20241016/openocd
                        try {
                            const versionDirs = fs.readdirSync(toolPath, { withFileTypes: true })
                                .filter(d => d.isDirectory());
                            for (const vDir of versionDirs) {
                                const vPath = path.join(toolPath, vDir.name);
                                // Check if this dir contains executables (not just subdirs)
                                const hasFiles = fs.readdirSync(vPath, { withFileTypes: true })
                                    .some(f => f.isFile());
                                if (hasFiles) {
                                    env.PATH = `${vPath}:${env.PATH || ''}`;
                                }
                                // Also check for bin/ inside version dir
                                const vBinPath = path.join(vPath, 'bin');
                                if (fs.existsSync(vBinPath)) {
                                    env.PATH = `${vBinPath}:${env.PATH || ''}`;
                                }
                                // Pattern 3: tool/version/tool-name/bin/
                                // e.g. xtensa-esp-elf/14.2.0_20251107/xtensa-esp-elf/bin/
                                const subDirs = fs.readdirSync(vPath, { withFileTypes: true })
                                    .filter(d => d.isDirectory());
                                for (const subDir of subDirs) {
                                    const subBinPath = path.join(vPath, subDir.name, 'bin');
                                    if (fs.existsSync(subBinPath)) {
                                        env.PATH = `${subBinPath}:${env.PATH || ''}`;
                                    }
                                    // Pattern 4: macOS app bundle — tool/version/App.app/Contents/bin/
                                    // e.g. cmake/3.30.2/CMake.app/Contents/bin/
                                    if (subDir.name.endsWith('.app')) {
                                        const appBinPath = path.join(vPath, subDir.name, 'Contents', 'bin');
                                        if (fs.existsSync(appBinPath)) {
                                            env.PATH = `${appBinPath}:${env.PATH || ''}`;
                                        }
                                    }
                                }
                            }
                        } catch { /* ignore */ }
                    }
                } catch { /* ignore */ }
            }
        }

        return env;
    }

    /**
     * Build a shell export prefix from the environment object.
     * Includes PATH, IDF_PATH, IDF_TOOLS_PATH, IDF_PYTHON_ENV_PATH, IDF_TARGET.
     * This ensures all toolchain and Python binaries are findable.
     */
    private envExports(env: { [key: string]: string }): string {
        const vars = [
            { key: 'PATH', value: env.PATH },
            { key: 'IDF_PATH', value: env.IDF_PATH },
            { key: 'IDF_TOOLS_PATH', value: env.IDF_TOOLS_PATH },
            { key: 'IDF_PYTHON_ENV_PATH', value: env.IDF_PYTHON_ENV_PATH },
            { key: 'IDF_TARGET', value: env.IDF_TARGET },
        ];
        return vars
            .filter(v => v.value)
            .map(v => `export ${v.key}=${this.quote(v.value!)}`)
            .join('; ');
    }

    // ── Helpers ──

    /**
     * Write a temp script with env exports and a command, then run it in the terminal.
     * Avoids terminal sendText truncation on very long commands.
     */
    private runWithTempScript(
        boardId: string,
        projectPath: string,
        env: { [key: string]: string },
        commands: string,
        terminalManager: TerminalManager,
        label: string
    ): void {
        const scriptPath = path.join(projectPath, '.esp_toolbar_cmd.sh');
        const content = `#!/bin/bash
set -e
${this.envExports(env)}
${commands}
`;
        fs.writeFileSync(scriptPath, content, { mode: 0o755 });
        terminalManager.append(boardId, `\n=== ${label} ===\n`);
        const terminal = this.getOrCreateTerminal(boardId, projectPath, env);
        terminal.sendText('bash .esp_toolbar_cmd.sh');
        terminal.show(true);
        vscode.commands.executeCommand('workbench.action.terminal.focus');
    }

    /** Wrap a path in single quotes for shell safety */
    private quote(s: string): string {
        return `'${s.replace(/'/g, "'\\''")}'`;
    }

    /** Python helper that sends umd0/umd1 on an MD-7 console port. */
    private md7ConsoleScriptPath(): string {
        return path.join(__dirname, '..', 'scripts', 'md7_console.py');
    }

    /**
     * `idf.py monitor` wrapped in `script` so it gets a TTY.
     * Board A runs with --no-reset: a reset would clear the firmware's MIDI
     * hold set by `umd0`, and USB MIDI would reclaim the console port ~10 s
     * after boot.
     */
    private monitorShellCommand(pythonPath: string, idfPath: string, port: string, baudRate: number, noReset: boolean): string {
        const idfPy = path.join(idfPath, 'tools', 'idf.py');
        const inner = `"${pythonPath}" "${idfPy}" monitor${noReset ? ' --no-reset' : ''} -p "${port}" -b ${baudRate}`;
        return `script -q /dev/null /bin/zsh -c '${this.escapeShell(inner)}'`;
    }

    /** Escape a value for use inside single-quoted shell strings */
    private escapeShell(s: string): string {
        return s.replace(/'/g, "'\\''");
    }
}
