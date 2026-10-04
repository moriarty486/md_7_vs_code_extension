import * as vscode from 'vscode';
import { BoardManager } from './boardManager';
import { SerialPortManager } from './serialPortManager';
import { TerminalManager } from './terminalManager';
import { BoardsTreeProvider } from './boardsTreeProvider';
import { TerminalsTreeProvider } from './terminalsTreeProvider';

export function activate(context: vscode.ExtensionContext) {
    console.log('ESP Board Toolbar extension activated');

    // Initialize managers
    const boardManager = new BoardManager(context);
    const serialManager = new SerialPortManager();
    const terminalManager = new TerminalManager();

    // Initialize tree view provider
    const boardsTreeProvider = new BoardsTreeProvider(boardManager, serialManager);
    const boardsTreeView = vscode.window.createTreeView('esp-board-toolbar.boardsView', {
        treeDataProvider: boardsTreeProvider,
        showCollapseAll: false
    });
    context.subscriptions.push(boardsTreeView);

    // Initialize terminals tree view (replaces the old webview)
    const terminalsTreeProvider = new TerminalsTreeProvider(boardManager);
    const terminalsTreeView = vscode.window.createTreeView('esp-board-toolbar.terminalView', {
        treeDataProvider: terminalsTreeProvider,
        showCollapseAll: false
    });
    context.subscriptions.push(terminalsTreeView);

    // ── Register Commands ──

    // Build
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.build', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.build(context, boardId, terminalManager);
            boardsTreeProvider.refresh();
        })
    );

    // Flash
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.flash', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.flash(context, boardId, terminalManager);
            boardsTreeProvider.refresh();
        })
    );

    // Monitor
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.monitor', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.monitor(context, boardId, terminalManager);
            boardsTreeProvider.refresh();
        })
    );

    // Build, Flash & Monitor
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.buildFlashMonitor', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.buildFlashMonitor(context, boardId, terminalManager);
            boardsTreeProvider.refresh();
        })
    );

    // Clean
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.clean', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.clean(context, boardId, terminalManager);
            boardsTreeProvider.refresh();
        })
    );

    // Select Serial Port
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.selectSerialPort', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await serialManager.selectPortForBoard(boardId, boardManager);
            boardsTreeProvider.refresh();
        })
    );

    // Auto-Detect Serial Port
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.autoDetectPort', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await serialManager.autoDetectPort(boardId, boardManager);
            boardsTreeProvider.refresh();
        })
    );

    // Auto-Configure Workspace
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.configureWorkspace', async () => {
            await boardManager.autoConfigureWorkspace();
            boardsTreeProvider.refresh();
        })
    );

    // Select Board Project Folder
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.selectBoardFolder', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.selectProjectFolder(boardId);
            boardsTreeProvider.refresh();
        })
    );

    // Open Board Settings
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.openBoardSettings', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            await boardManager.openBoardSettings(boardId);
        })
    );

    // Focus Terminal (click on terminal list item)
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.focusTerminal', (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, terminalsTreeView);
            if (!boardId) { return; }
            const board = boardManager.getBoard(boardId);
            if (!board) { return; }
            const name = `Board ${boardId} (${board.name.split('(')[1]?.replace(')', '') || board.target})`;
            const terminal = vscode.window.terminals.find(t => t.name === name);
            if (terminal) {
                terminal.show(true);
            }
        })
    );

    // Close Terminal
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.closeTerminal', (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, terminalsTreeView);
            if (!boardId) { return; }
            boardManager.stopMonitor(boardId, terminalManager);
            terminalsTreeProvider.refresh();
            boardsTreeProvider.refresh();
        })
    );

    // Monitor All Boards (split view)
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.monitorAll', async () => {
            await boardManager.monitorAllBoards(context, terminalManager);
            boardsTreeProvider.refresh();
            terminalsTreeProvider.refresh();
        })
    );

    // Build, Flash & Monitor All Boards
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.buildFlashMonitorAll', async () => {
            await boardManager.buildFlashMonitorAllBoards(context, terminalManager);
            boardsTreeProvider.refresh();
            terminalsTreeProvider.refresh();
        })
    );

    // Init Terminal — auto-start monitor when clicking an inactive terminal item
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.initTerminal', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, terminalsTreeView);
            if (!boardId) { return; }
            await boardManager.monitor(context, boardId, terminalManager);
            terminalsTreeProvider.refresh();
            boardsTreeProvider.refresh();
        })
    );

    // Refresh
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.refreshBoards', () => {
            boardsTreeProvider.refresh();
            terminalsTreeProvider.refresh();
        })
    );

    // Stop Monitor (per board)
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.stopMonitor', async (boardItem?: any) => {
            const boardId = resolveBoardId(boardItem, boardsTreeView);
            if (!boardId) { return; }
            boardManager.stopMonitor(boardId, terminalManager);
            boardsTreeProvider.refresh();
            terminalsTreeProvider.refresh();
        })
    );

    // Stop All Monitors
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.stopAllMonitors', () => {
            boardManager.stopAllMonitors(terminalManager);
            boardsTreeProvider.refresh();
            terminalsTreeProvider.refresh();
        })
    );

    // Show Panel — reveals the ESP Board Toolbar panel
    context.subscriptions.push(
        vscode.commands.registerCommand('esp-board-toolbar.showPanel', () => {
            vscode.commands.executeCommand('workbench.view.extension.esp-board-toolbar');
        })
    );

    // ── Status Bar Item ──
    const statusBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        100
    );
    statusBarItem.command = 'esp-board-toolbar.showPanel';
    statusBarItem.text = '$(circuit-board) ESP Boards';
    statusBarItem.tooltip = 'Open ESP Board Toolbar — Build, Flash & Monitor';
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // Auto-configure on first launch if no boards configured
    boardManager.autoConfigureIfNeeded();
}

export function deactivate() {
    // Clean up any running PTY processes
    // Note: boardManager isn't accessible here, but VS Code will kill child processes
    console.log('ESP Board Toolbar extension deactivated');
}

/**
 * Resolve board ID from a tree item argument or the tree selection.
 */
function resolveBoardId(boardItem: any, treeView: vscode.TreeView<any>): string | undefined {
    // If argument is a string (boardId passed directly)
    if (typeof boardItem === 'string') {
        return boardItem;
    }
    // If argument is a TreeItem with boardId property
    if (boardItem && boardItem.boardId) {
        return boardItem.boardId;
    }
    // Otherwise try to get from tree selection
    if (treeView.selection.length > 0) {
        const sel = treeView.selection[0];
        if (sel && sel.boardId) {
            return sel.boardId;
        }
    }
    // Fallback: ask user to pick a board
    vscode.window.showWarningMessage('Please select a board first.');
    return undefined;
}
