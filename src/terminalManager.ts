import * as vscode from 'vscode';

type OutputCallback = (boardId: string, text: string) => void;

/**
 * Manages terminal output buffers for each board.
 * Notifies listeners (webview) when new output arrives.
 */
export class TerminalManager {
    private buffers: Map<string, string[]> = new Map();
    private listeners: OutputCallback[] = [];
    private maxLines = 5000; // Per board

    /** Register a callback for output changes */
    onOutputChange(callback: OutputCallback): void {
        this.listeners.push(callback);
    }

    /** Append text to a board's output buffer */
    append(boardId: string, text: string): void {
        if (!this.buffers.has(boardId)) {
            this.buffers.set(boardId, []);
        }
        const buffer = this.buffers.get(boardId)!;

        // Split by lines and add
        const lines = text.split('\n');
        for (const line of lines) {
            buffer.push(line);
        }

        // Trim old lines if exceeding max
        while (buffer.length > this.maxLines) {
            buffer.shift();
        }

        // Notify listeners
        for (const listener of this.listeners) {
            try {
                listener(boardId, text);
            } catch {
                // Ignore listener errors
            }
        }
    }

    /** Get the full output for a board */
    getOutput(boardId: string): string {
        const buffer = this.buffers.get(boardId);
        if (!buffer) { return ''; }
        return buffer.join('\n');
    }

    /** Get output for a specific board as array of lines */
    getOutputLines(boardId: string): string[] {
        return this.buffers.get(boardId) || [];
    }

    /** Get all board IDs that have output */
    getActiveBoards(): string[] {
        return Array.from(this.buffers.keys());
    }

    /** Clear output for a specific board */
    clearBoard(boardId: string): void {
        this.buffers.set(boardId, []);
        for (const listener of this.listeners) {
            try {
                listener(boardId, '__CLEAR__');
            } catch {
                // Ignore
            }
        }
    }

    /** Clear all output */
    clear(): void {
        this.buffers.clear();
        for (const listener of this.listeners) {
            try {
                listener('', '__CLEAR_ALL__');
            } catch {
                // Ignore
            }
        }
    }
}
