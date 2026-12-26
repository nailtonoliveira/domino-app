declare module 'node:sqlite' {
  export type SQLInputValue = string | number | bigint | Uint8Array | null;
  export type SQLOutputValue = string | number | bigint | Uint8Array | null;
  export type SQLRow = Record<string, SQLOutputValue>;

  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export interface StatementSync {
    run(...params: SQLInputValue[]): StatementResultingChanges;
    get(...params: SQLInputValue[]): SQLRow | undefined;
    all(...params: SQLInputValue[]): SQLRow[];
  }

  export interface DatabaseSyncOptions {
    open?: boolean;
    readOnly?: boolean;
    enableForeignKeyConstraints?: boolean;
  }

  export class DatabaseSync {
    readonly isOpen: boolean;
    constructor(location: string, options?: DatabaseSyncOptions);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
