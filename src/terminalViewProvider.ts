import * as vscode from 'vscode';
import { TerminalManager } from './terminalManager';

/**
 * Webview-based terminal view that shows build/flash/monitor output
 * with tabs for each board (A/B/C).
 */
export class TerminalViewProvider implements vscode.WebviewViewProvider {
    private _view?: vscode.WebviewView;
    private pendingOutput: Map<string, string[]> = new Map();
    private activeBoard: string = 'A';

    constructor(
        private context: vscode.ExtensionContext,
        private terminalManager: TerminalManager
    ) {}

    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri]
        };

        webviewView.webview.html = this.getHtml();

        // Handle messages from webview
        webviewView.webview.onDidReceiveMessage((msg) => {
            switch (msg.command) {
                case 'switchBoard':
                    this.activeBoard = msg.boardId;
                    this.sendOutputToWebview();
                    break;
                case 'clear':
                    this.terminalManager.clearBoard(msg.boardId);
                    this.sendOutputToWebview();
                    break;
                case 'clearAll':
                    this.terminalManager.clear();
                    this.sendOutputToWebview();
                    break;
                case 'autoScroll':
                    // Handled client-side
                    break;
            }
        });

        // Flush any pending output
        this.flushPending();
    }

    /** Append output for a board (called from extension) */
    appendOutput(boardId: string, text: string): void {
        if (text === '__CLEAR__') {
            if (this._view) {
                this._view.webview.postMessage({ command: 'clearBoard', boardId });
            }
            return;
        }
        if (text === '__CLEAR_ALL__') {
            if (this._view) {
                this._view.webview.postMessage({ command: 'clearAll' });
            }
            return;
        }

        if (this._view) {
            this._view.webview.postMessage({
                command: 'append',
                boardId,
                text
            });
        } else {
            // Buffer until view is ready
            if (!this.pendingOutput.has(boardId)) {
                this.pendingOutput.set(boardId, []);
            }
            this.pendingOutput.get(boardId)!.push(text);
        }
    }

    clear(): void {
        if (this._view) {
            this._view.webview.postMessage({ command: 'clearAll' });
        }
    }

    private flushPending(): void {
        if (!this._view) { return; }
        for (const [boardId, texts] of this.pendingOutput) {
            for (const text of texts) {
                this._view.webview.postMessage({ command: 'append', boardId, text });
            }
        }
        this.pendingOutput.clear();
    }

    private sendOutputToWebview(): void {
        if (!this._view) { return; }
        // Send current board output
        const output = this.terminalManager.getOutput(this.activeBoard);
        this._view.webview.postMessage({
            command: 'setOutput',
            boardId: this.activeBoard,
            text: output
        });
    }

    private getHtml(): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
        :root {
            --bg: var(--vscode-editor-background, #1e1e1e);
            --fg: var(--vscode-editor-foreground, #d4d4d4);
            --border: var(--vscode-panel-border, #3c3c3c);
            --tab-bg: var(--vscode-tab-inactiveBackground, #2d2d2d);
            --tab-active-bg: var(--vscode-tab-activeBackground, #1e1e1e);
            --tab-active-fg: var(--vscode-tab-activeForeground, #ffffff);
            --tab-fg: var(--vscode-tab-inactiveForeground, #999);
            --toolbar-bg: var(--vscode-toolbar-activeBackground, #333);
            --button-bg: var(--vscode-button-background, #0e639c);
            --button-fg: var(--vscode-button-foreground, #fff);
            --button-hover: var(--vscode-button-hoverBackground, #1177bb);
            --error: #f44747;
            --success: #4ec9b0;
            --warn: #cca700;
        }

        * { margin: 0; padding: 0; box-sizing: border-box; }

        body {
            background: var(--bg);
            color: var(--fg);
            font-family: var(--vscode-editor-font-family, 'Menlo', 'Consolas', monospace);
            font-size: var(--vscode-editor-font-size, 12px);
            height: 100vh;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }

        /* Tab bar */
        .tab-bar {
            display: flex;
            background: var(--toolbar-bg);
            border-bottom: 1px solid var(--border);
            flex-shrink: 0;
        }
        .tab {
            padding: 4px 16px;
            cursor: pointer;
            background: var(--tab-bg);
            color: var(--tab-fg);
            border-right: 1px solid var(--border);
            font-size: 11px;
            font-weight: 600;
            user-select: none;
            transition: background 0.15s;
        }
        .tab:hover { background: var(--button-hover); color: #fff; }
        .tab.active {
            background: var(--tab-active-bg);
            color: var(--tab-active-fg);
            border-bottom: 2px solid var(--button-bg);
        }
        .tab-badge {
            display: inline-block;
            width: 8px;
            height: 8px;
            border-radius: 50%;
            margin-left: 6px;
            vertical-align: middle;
        }
        .tab-badge.active-badge { background: var(--success); }
        .tab-badge.idle { background: #555; }

        /* Output area */
        .output-container {
            flex: 1;
            overflow-y: auto;
            overflow-x: auto;
            padding: 8px 12px;
            white-space: pre-wrap;
            word-break: normal;
            overflow-wrap: break-word;
            font-family: var(--vscode-editor-font-family, 'Menlo', 'Consolas', monospace);
            font-size: 11px;
            line-height: 1.4;
        }
        .output-container:empty::after {
            content: 'Build output will appear here. Click actions in the Boards panel.';
            color: #666;
            font-style: italic;
        }

        /* Bottom toolbar */
        .bottom-bar {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 4px 8px;
            background: var(--toolbar-bg);
            border-top: 1px solid var(--border);
            flex-shrink: 0;
        }
        .bottom-bar button {
            background: transparent;
            color: var(--fg);
            border: 1px solid var(--border);
            padding: 2px 8px;
            border-radius: 3px;
            cursor: pointer;
            font-size: 10px;
            transition: background 0.15s;
        }
        .bottom-bar button:hover {
            background: var(--button-hover);
            color: #fff;
        }
        .bottom-bar .status {
            flex: 1;
            font-size: 10px;
            color: #888;
            text-align: right;
        }

        /* Scrollbar styling */
        .output-container::-webkit-scrollbar {
            width: 6px;
        }
        .output-container::-webkit-scrollbar-track {
            background: transparent;
        }
        .output-container::-webkit-scrollbar-thumb {
            background: var(--border);
            border-radius: 3px;
        }
        .output-container::-webkit-scrollbar-thumb:hover {
            background: #555;
        }

        /* Paused overlay */
        .paused-overlay {
            display: none;
            position: absolute;
            top: 0; left: 0; right: 0;
            background: rgba(204, 167, 0, 0.85);
            color: #000;
            text-align: center;
            padding: 3px 0;
            font-size: 10px;
            font-weight: 700;
            z-index: 10;
            pointer-events: none;
        }
        .paused-overlay.visible { display: block; }
        .output-wrapper { position: relative; flex: 1; display: flex; flex-direction: column; overflow: hidden; }

        /* Pause button highlight */
        .bottom-bar button.pause-active {
            background: var(--warn);
            color: #000;
            border-color: var(--warn);
            font-weight: 700;
        }
        .bottom-bar button.copy-flash {
            background: var(--success);
            color: #000;
            border-color: var(--success);
            transition: background 0.3s;
        }
    </style>
</head>
<body>
    <div class="tab-bar" id="tabBar">
        <div class="tab active" data-board="A">Board A<span class="tab-badge idle"></span></div>
        <div class="tab" data-board="B">Board B<span class="tab-badge idle"></span></div>
        <div class="tab" data-board="C">Board C<span class="tab-badge idle"></span></div>
    </div>

    <div class="output-wrapper">
        <div class="paused-overlay" id="pausedOverlay">⏸ PAUSED — new data buffered</div>
        <div class="output-container" id="output"></div>
    </div>

    <div class="bottom-bar">
        <button id="btnPause" title="Pause/resume incoming data">⏯ Pause</button>
        <button id="btnCopy" title="Copy current board output to clipboard">📋 Copy</button>
        <button id="btnClear" title="Clear current board output">Clear</button>
        <button id="btnClearAll" title="Clear all output">Clear All</button>
        <button id="btnScrollLock" title="Toggle auto-scroll">📌 Auto-scroll</button>
        <span class="status" id="statusText">Ready</span>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        let activeBoard = 'A';
        let autoScroll = true;
        let paused = false;
        const outputs = { A: '', B: '', C: '' };
        const pauseBuffers = { A: '', B: '', C: '' };
        const activityTimers = { A: 0, B: 0, C: 0 };

        const tabBar = document.getElementById('tabBar');
        const outputEl = document.getElementById('output');
        const pausedOverlay = document.getElementById('pausedOverlay');
        const statusEl = document.getElementById('statusText');
        const btnPause = document.getElementById('btnPause');
        const btnCopy = document.getElementById('btnCopy');
        const btnClear = document.getElementById('btnClear');
        const btnClearAll = document.getElementById('btnClearAll');
        const btnScrollLock = document.getElementById('btnScrollLock');

        // Tab switching
        tabBar.addEventListener('click', (e) => {
            const tab = e.target.closest('.tab');
            if (!tab) { return; }
            const boardId = tab.dataset.board;
            switchToBoard(boardId);
            vscode.postMessage({ command: 'switchBoard', boardId });
        });

        function switchToBoard(boardId) {
            activeBoard = boardId;
            document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
            const tab = document.querySelector('[data-board="' + boardId + '"]');
            if (tab) { tab.classList.add('active'); }
            renderOutput();
            if (autoScroll && !paused) { scrollToBottom(); }
            updateActivityBadge(boardId, false);
        }

        function updateActivityBadge(boardId, active) {
            const badge = document.querySelector('[data-board="' + boardId + '"] .tab-badge');
            if (badge) {
                badge.className = 'tab-badge ' + (active ? 'active-badge' : 'idle');
            }
            if (active) {
                clearTimeout(activityTimers[boardId]);
                activityTimers[boardId] = setTimeout(() => updateActivityBadge(boardId, false), 2000);
            }
        }

        function scrollToBottom() {
            outputEl.scrollTop = outputEl.scrollHeight;
        }

        function renderOutput() {
            const raw = outputs[activeBoard] || '';
            // Strip ANSI escape codes and render as plain text
            // This is simpler and more reliable than HTML color conversion
            outputEl.textContent = stripAnsi(raw);
        }

        // ── Strip ANSI escape codes for clean text display ──

        function stripAnsi(text) {
            if (!text) { return ''; }
            // Remove ANSI escape sequences: ESC[...m
            return text.replace(/\x1b\[[\d;]*m/g, '');
        }

        // ── Pause / Resume ──

        function setPaused(state) {
            paused = state;
            if (paused) {
                btnPause.textContent = '▶ Resume';
                btnPause.classList.add('pause-active');
                pausedOverlay.classList.add('visible');
                statusEl.textContent = '⏸ Paused';
            } else {
                btnPause.textContent = '⏯ Pause';
                btnPause.classList.remove('pause-active');
                pausedOverlay.classList.remove('visible');
                statusEl.textContent = 'Ready';
                // Flush buffered data
                for (const boardId of ['A', 'B', 'C']) {
                    if (pauseBuffers[boardId]) {
                        outputs[boardId] = (outputs[boardId] || '') + pauseBuffers[boardId];
                        pauseBuffers[boardId] = '';
                    }
                }
                renderOutput();
                if (autoScroll) { scrollToBottom(); }
            }
        }

        btnPause.addEventListener('click', () => {
            setPaused(!paused);
        });

        // Keyboard shortcut: Space to toggle pause
        document.addEventListener('keydown', (e) => {
            if (e.code === 'Space' && !e.target.closest('input,textarea')) {
                e.preventDefault();
                setPaused(!paused);
            }
        });

        // ── Copy ──

        btnCopy.addEventListener('click', async () => {
            const text = outputs[activeBoard] || '';
            if (!text) {
                statusEl.textContent = 'Nothing to copy';
                return;
            }
            try {
                await navigator.clipboard.writeText(text);
                btnCopy.classList.add('copy-flash');
                statusEl.textContent = '✓ Copied ' + text.length.toLocaleString() + ' chars';
                setTimeout(() => btnCopy.classList.remove('copy-flash'), 800);
            } catch {
                // Fallback for webview: select and use execCommand
                outputEl.focus();
                const range = document.createRange();
                range.selectNodeContents(outputEl);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);
                document.execCommand('copy');
                sel.removeAllRanges();
                statusEl.textContent = '✓ Copied (fallback)';
            }
        });

        // ── Auto-pause on text selection ──

        let selectionTimer = 0;
        document.addEventListener('selectionchange', () => {
            const sel = window.getSelection();
            if (sel && sel.toString().length > 0 && !paused) {
                // User started selecting — auto-pause
                setPaused(true);
                statusEl.textContent = '⏸ Auto-paused (selecting text)';
            }
            clearTimeout(selectionTimer);
            // Resume 3 seconds after selection is cleared
            selectionTimer = setTimeout(() => {
                const sel2 = window.getSelection();
                if (paused && (!sel2 || sel2.toString().length === 0)) {
                    // Don't auto-resume — user must manually resume
                }
            }, 500);
        });

        // ── Handle messages from extension ──

        window.addEventListener('message', (event) => {
            const msg = event.data;
            switch (msg.command) {
                case 'append':
                    if (!outputs[msg.boardId]) { outputs[msg.boardId] = ''; }
                    if (paused) {
                        // Buffer the data instead of displaying
                        if (!pauseBuffers[msg.boardId]) { pauseBuffers[msg.boardId] = ''; }
                        pauseBuffers[msg.boardId] += msg.text;
                        // Update status to show buffer size
                        const bufSize = (pauseBuffers[msg.boardId] || '').length;
                        if (msg.boardId === activeBoard && bufSize > 100) {
                            statusEl.textContent = '⏸ Paused — buffered ' + bufSize.toLocaleString() + ' chars';
                        }
                    } else {
                        outputs[msg.boardId] += msg.text;
                        if (msg.boardId === activeBoard) {
                            renderOutput();
                            if (autoScroll) { scrollToBottom(); }
                        }
                    }
                    updateActivityBadge(msg.boardId, true);
                    break;
                case 'setOutput':
                    outputs[msg.boardId] = msg.text || '';
                    if (msg.boardId === activeBoard && !paused) {
                        renderOutput();
                        if (autoScroll) { scrollToBottom(); }
                    }
                    break;
                case 'clearBoard':
                    outputs[msg.boardId] = '';
                    pauseBuffers[msg.boardId] = '';
                    if (msg.boardId === activeBoard) {
                        outputEl.textContent = '';
                    }
                    break;
                case 'clearAll':
                    outputs.A = ''; outputs.B = ''; outputs.C = '';
                    pauseBuffers.A = ''; pauseBuffers.B = ''; pauseBuffers.C = '';
                    outputEl.textContent = '';
                    break;
            }
        });

        // Bottom bar buttons
        btnClear.addEventListener('click', () => {
            outputs[activeBoard] = '';
            pauseBuffers[activeBoard] = '';
            outputEl.textContent = '';
            vscode.postMessage({ command: 'clear', boardId: activeBoard });
        });

        btnClearAll.addEventListener('click', () => {
            outputs.A = ''; outputs.B = ''; outputs.C = '';
            pauseBuffers.A = ''; pauseBuffers.B = ''; pauseBuffers.C = '';
            outputEl.textContent = '';
            vscode.postMessage({ command: 'clearAll' });
        });

        btnScrollLock.addEventListener('click', () => {
            autoScroll = !autoScroll;
            btnScrollLock.textContent = autoScroll ? '📌 Auto-scroll' : '📌 Scroll Lock';
        });

        // Track scrolling
        outputEl.addEventListener('scroll', () => {
            const atBottom = outputEl.scrollHeight - outputEl.scrollTop - outputEl.clientHeight < 20;
            if (!atBottom) { autoScroll = false; btnScrollLock.textContent = '📌 Scroll Lock'; }
            else { autoScroll = true; btnScrollLock.textContent = '📌 Auto-scroll'; }
        });

        // Initial state
        statusEl.textContent = 'Ready — Select a board and click an action';
    </script>
</body>
</html>`;
    }
}
