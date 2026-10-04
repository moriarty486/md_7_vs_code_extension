import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { BoardManager, BoardConfig } from './boardManager';
import { SerialPortManager } from './serialPortManager';

/**
 * Tree data provider for the Boards view in the bottom panel.
 * Uses iconPath (ThemeIcon) for all icons — no inline $(codicon) in labels.
 */
export class BoardsTreeProvider implements vscode.TreeDataProvider<BoardTreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<BoardTreeItem | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    constructor(
        private boardManager: BoardManager,
        private serialManager: SerialPortManager
    ) {}

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: BoardTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: BoardTreeItem): Promise<BoardTreeItem[]> {
        if (element) {
            return this.getBoardDetailItems(element.boardId);
        }

        const boards = this.boardManager.getBoards();
        const items: BoardTreeItem[] = [];

        const anyConfigured = boards.some(b => b.projectPath !== '');
        if (!anyConfigured) {
            const welcomeItem = new BoardTreeItem(
                'Getting Started',
                '__welcome__',
                vscode.TreeItemCollapsibleState.Expanded
            );
            welcomeItem.contextValue = 'welcome';
            welcomeItem.tooltip = 'Follow these steps to set up your boards';
            welcomeItem.iconPath = new vscode.ThemeIcon('info');
            items.push(welcomeItem);
        } else {
            // Global actions — always visible at the top
            const globalActions = new BoardTreeItem(
                'All Boards',
                '__global__',
                vscode.TreeItemCollapsibleState.Expanded
            );
            globalActions.iconPath = new vscode.ThemeIcon('symbol-module');
            globalActions.contextValue = 'globalActions';
            globalActions.tooltip = 'Actions that apply to all boards at once';
            items.push(globalActions);
        }

        for (const board of boards) {
            items.push(this.createBoardRootItem(board));
        }
        return items;
    }

    private createBoardRootItem(board: BoardConfig): BoardTreeItem {
        const hasProject = board.projectPath && fs.existsSync(board.projectPath);
        const hasPort = !!board.port;

        let statusIcon = 'circle-slash';
        let statusText = 'Not configured';
        if (hasProject && hasPort) {
            statusIcon = 'check';
            statusText = 'Ready';
        } else if (hasProject) {
            statusIcon = 'warning';
            statusText = 'No port set';
        } else if (hasPort) {
            statusIcon = 'warning';
            statusText = 'No project';
        }

        // Check if monitor is running
        const isMonitoring = this.boardManager.isMonitorRunning(board.id);
        if (isMonitoring) {
            statusIcon = 'record';
            statusText = 'Monitoring...';
        }

        const item = new BoardTreeItem(
            board.name,
            board.id,
            vscode.TreeItemCollapsibleState.Expanded
        );
        item.contextValue = 'board';
        item.tooltip = `${board.name}\nTarget: ${board.target}\nProject: ${board.projectPath || '(not set)'}\nPort: ${board.port || '(not set)'}\nStatus: ${statusText}`;
        const monSuffix = isMonitoring ? ' ⏺ Monitoring' : '';
        item.description = `${board.target} | ${board.port || 'no port'}${monSuffix}`;
        item.iconPath = new vscode.ThemeIcon(statusIcon);
        item.command = undefined;
        return item;
    }

    private makeItem(
        label: string,
        boardId: string,
        iconName: string,
        command?: { command: string; title: string; arguments: string[] },
        tooltip?: string,
        contextValue?: string
    ): BoardTreeItem {
        const item = new BoardTreeItem(label, boardId, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(iconName);
        if (command) { item.command = command; }
        if (tooltip) { item.tooltip = tooltip; }
        if (contextValue) { item.contextValue = contextValue; }
        return item;
    }

    private getBoardDetailItems(boardId: string): BoardTreeItem[] {
        if (boardId === '__welcome__') {
            return this.getWelcomeItems();
        }
        if (boardId === '__global__') {
            return this.getGlobalActionItems();
        }

        const board = this.boardManager.getBoard(boardId);
        if (!board) { return []; }

        const items: BoardTreeItem[] = [];

        // Project path
        const projectLabel = board.projectPath
            ? `Project: ${path.basename(board.projectPath)}`
            : 'Project: (not set — click to select)';
        items.push(this.makeItem(projectLabel, boardId, 'folder',
            { command: 'esp-board-toolbar.selectBoardFolder', title: 'Select Project Folder', arguments: [boardId] },
            board.projectPath || 'No project folder selected',
            'boardDetail'
        ));

        // Port
        const portLabel = board.port
            ? `Port: ${board.port} @ ${board.baudRate}`
            : 'Port: (not set — click to select)';
        items.push(this.makeItem(portLabel, boardId, 'plug',
            { command: 'esp-board-toolbar.selectSerialPort', title: 'Select Serial Port', arguments: [boardId] },
            board.port ? `Serial port: ${board.port} @ ${board.baudRate} baud` : 'No serial port selected',
            'boardDetail'
        ));

        // Target
        items.push(this.makeItem(
            `Target: ${board.target}`, boardId, 'symbol-parameter',
            undefined, `Chip target: ${board.target}`, 'boardDetail'
        ));

        // Separator
        const sep = new BoardTreeItem('', boardId, vscode.TreeItemCollapsibleState.None);
        sep.description = '─── Actions ───';
        sep.contextValue = 'separator';
        items.push(sep);

        // Action buttons
        items.push(this.makeItem('Build', boardId, 'gear',
            { command: 'esp-board-toolbar.build', title: 'Build', arguments: [boardId] },
            'Build the project firmware', 'actionButton'));

        items.push(this.makeItem('Flash', boardId, 'zap',
            { command: 'esp-board-toolbar.flash', title: 'Flash', arguments: [boardId] },
            'Flash firmware to the board', 'actionButton'));

        items.push(this.makeItem('Monitor', boardId, 'output',
            { command: 'esp-board-toolbar.monitor', title: 'Monitor', arguments: [boardId] },
            'Open serial monitor', 'actionButton'));

        items.push(this.makeItem('Build, Flash & Monitor', boardId, 'play-circle',
            { command: 'esp-board-toolbar.buildFlashMonitor', title: 'Build, Flash & Monitor', arguments: [boardId] },
            'Full workflow: build, flash, and start monitor', 'actionButton'));

        items.push(this.makeItem('Clean', boardId, 'trash',
            { command: 'esp-board-toolbar.clean', title: 'Clean', arguments: [boardId] },
            'Clean build directory (fullclean)', 'actionButton'));

        // Stop Monitor — only shown when monitor is running
        if (this.boardManager.isMonitorRunning(boardId)) {
            items.push(this.makeItem('⏹ Stop Monitor', boardId, 'debug-stop',
                { command: 'esp-board-toolbar.stopMonitor', title: 'Stop Monitor', arguments: [boardId] },
                'Stop the running serial monitor', 'actionButton'));
        }

        return items;
    }

    /** Welcome / getting-started steps shown when no boards are configured */
    private getWelcomeItems(): BoardTreeItem[] {
        const items: BoardTreeItem[] = [];

        const step1 = new BoardTreeItem(
            '1. Open multi-root workspace with your ESP-IDF projects',
            '__welcome__', vscode.TreeItemCollapsibleState.None);
        step1.iconPath = new vscode.ThemeIcon('folder-opened');
        step1.tooltip = 'Use File > Open Workspace from File... and select esp-boards.code-workspace';
        step1.contextValue = 'welcomeStep';
        items.push(step1);

        const step2 = new BoardTreeItem(
            '2. Click "Auto-Configure Workspace"',
            '__welcome__', vscode.TreeItemCollapsibleState.None);
        step2.iconPath = new vscode.ThemeIcon('settings-gear');
        step2.command = { command: 'esp-board-toolbar.configureWorkspace', title: 'Auto-Configure' };
        step2.tooltip = 'Automatically detects ESP-IDF projects and assigns them to boards A/B/C';
        step2.contextValue = 'welcomeStep';
        items.push(step2);

        const step3 = new BoardTreeItem(
            '3. Pick serial port for each board',
            '__welcome__', vscode.TreeItemCollapsibleState.None);
        step3.iconPath = new vscode.ThemeIcon('plug');
        step3.tooltip = 'Right-click a board → Select Serial Port, or use Auto-Detect';
        step3.contextValue = 'welcomeStep';
        items.push(step3);

        const step4 = new BoardTreeItem(
            '4. Build, Flash & Monitor!',
            '__welcome__', vscode.TreeItemCollapsibleState.None);
        step4.iconPath = new vscode.ThemeIcon('play-circle');
        step4.tooltip = 'Click Build, Flash, or Monitor on any configured board';
        step4.contextValue = 'welcomeStep';
        items.push(step4);

        return items;
    }

    /** Global action items shown under "All Boards" */
    private getGlobalActionItems(): BoardTreeItem[] {
        const items: BoardTreeItem[] = [];
        const anyBoard = 'A'; // dummy boardId for global actions

        items.push(this.makeItem('Monitor All Boards', anyBoard, 'eye',
            { command: 'esp-board-toolbar.monitorAll', title: 'Monitor All', arguments: [anyBoard] },
            'Open monitor terminals for all configured boards'));

        items.push(this.makeItem('Build, Flash & Monitor All', anyBoard, 'run',
            { command: 'esp-board-toolbar.buildFlashMonitorAll', title: 'Build, Flash & Monitor All', arguments: [anyBoard] },
            'Build, flash, and start monitor for ALL boards simultaneously'));

        items.push(this.makeItem('Auto-Configure Workspace', anyBoard, 'gear',
            { command: 'esp-board-toolbar.configureWorkspace', title: 'Auto-Configure', arguments: [] },
            'Auto-detect ESP-IDF projects and assign to boards'));

        items.push(this.makeItem('Stop All Monitors', anyBoard, 'circle-slash',
            { command: 'esp-board-toolbar.stopAllMonitors', title: 'Stop All', arguments: [] },
            'Stop all running monitor processes'));

        return items;
    }
}

export class BoardTreeItem extends vscode.TreeItem {
    boardId: string;

    constructor(
        label: string,
        boardId: string,
        collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(label, collapsibleState);
        this.boardId = boardId;
    }
}
