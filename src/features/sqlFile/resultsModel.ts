import type { QueryResults } from '../../common/types';
import type { QueryExecutionErrorPayload } from '../../services/execution/queryExecutionTypes';

/** What the results view shows. Shared by the extension and the webview; plain data only. */

export type RunStatus = 'idle' | 'running' | 'done' | 'failed' | 'cancelled' | 'lost' | 'stale';

export type ResultTab = {
  id: string;
  label: string;
  pinned: boolean;
} & (
  | { kind: 'result'; data: QueryResults; truncated: boolean }
  | { kind: 'error'; data: QueryExecutionErrorPayload; canJump: boolean }
  | { kind: 'message'; text: string }
);

export interface ResultsFile {
  uri: string;
  /** File name, or `Query Studio`. */
  name: string;
  connection: string;
  environment?: string;
  readOnly: boolean;
  status: RunStatus;
  /** `T` open transaction, `E` failed transaction. */
  transaction?: 'T' | 'E';
  tabs: ResultTab[];
  activeTab?: string;
  /** Results of the last run that were not kept, because of `MAX_RESULT_TABS`. */
  notShown: number;
}

export type ToResultsView =
  | { type: 'files'; files: ResultsFile[]; active?: string }
  | { type: 'file'; file: Omit<ResultsFile, 'tabs'>; tabIds: string[] }
  | { type: 'tab'; uri: string; tab: ResultTab }
  | { type: 'active'; uri: string };

export type FromResultsView =
  | { type: 'ready' }
  | { type: 'selectFile' | 'closeFile' | 'run' | 'cancel' | 'explain' | 'commit' | 'rollback' | 'runAgain'; uri: string }
  | { type: 'selectTab' | 'pin' | 'closeTab' | 'jump' | 'loadAll'; uri: string; tab: string }
  | { type: 'export'; uri: string; tab: string; format: string }
  | { type: 'showErrorMessage'; message: string };

/** Results kept per run. A file with more statements says how many are not shown. */
export const MAX_RESULT_TABS = 10;
export const MAX_FILES = 20;
