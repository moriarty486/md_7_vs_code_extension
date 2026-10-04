import * as vscode from 'vscode';
import { BoardManager } from './boardManager';

/**
 * Simple tree view listing VS Code terminals for each board.
 * Click an active terminal to focus it.
 * Click an inactive terminal to auto-launch monitor for that board.
 */
export class TerminalsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    constructor(private boardManager: BoardManager) {
        vscode.window.onDidOpenTerminal(() => this.refresh());
        vscode.window.onDidCloseTerminal(() => this.refresh());
    }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(): Promise<vscode.TreeItem[]> {
        const items: vscode.TreeItem[] = [];
        const boards = this.boardManager.getBoards();

        for (const board of boards) {
            const name = `Board ${board.id} (${board.name.split('(')[1]?.replace(')', '') || board.target})`;
            const terminal = vscode.window.terminals.find(t => t.name === name);

            const item = new vscode.TreeItem(
                name,
                vscode.TreeItemCollapsibleState.None
            );

            if (terminal) {
                item.description = '● Active';
                item.iconPath = new vscode.ThemeIcon('terminal');
                item.command = {
                    command: 'esp-board-toolbar.focusTerminal',
                    title: 'Focus Terminal',
                    arguments: [board.id]
                };
                item.contextValue = 'terminalActive';
            } else {
                item.description = 'Click to start monitor';
                item.iconPath = new vscode.ThemeIcon('circle-slash');
                // Clicking auto-starts monitor for this board
                item.command = {
                    command: 'esp-board-toolbar.initTerminal',
                    title: 'Start Monitor',
                    arguments: [board.id]
                };
                item.contextValue = 'terminalInactive';
            }

            item.tooltip = terminal
                ? `Click to focus "${name}" terminal — right-click to close`
                : `Click to start monitor for ${board.name}`;

            items.push(item);
        }

        if (items.length === 0) {
            const empty = new vscode.TreeItem('No boards configured', vscode.TreeItemCollapsibleState.None);
            empty.description = 'Run Auto-Configure Workspace';
            empty.command = { command: 'esp-board-toolbar.configureWorkspace', title: 'Configure' };
            items.push(empty);
        }

        return items;
    }
}
